import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import pg from 'pg';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { z, ZodError } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { DATABASE_URL, JWT_SECRET, STAFF_JWT_SECRET, ALLOWED_ORIGINS = '', SITE_URL = 'http://localhost:5500',
        CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, CLOUDINARY_FOLDER = 'alkabar-oasis/documents',
        NOTIFY_EMAIL, SMTP_URL, MAIL_FROM = 'Alkabar Oasis <no-reply@alkabaroasis.com>', PORT = 4000, NODE_ENV } = process.env;
if (!DATABASE_URL || !JWT_SECRET || !STAFF_JWT_SECRET) throw new Error('Set DATABASE_URL, JWT_SECRET, STAFF_JWT_SECRET');
if (NODE_ENV === 'production' && !SMTP_URL) throw new Error('Set SMTP_URL in production so account verification and password recovery emails can be delivered');

const pool = new pg.Pool({ connectionString: DATABASE_URL });
pool.on('error', e => console.error('Unexpected idle PostgreSQL connection error', e));
const mailer = SMTP_URL ? nodemailer.createTransport(SMTP_URL) : null;
const mail = async (to, subject, text) => mailer ? mailer.sendMail({ from: MAIL_FROM, to, subject, text })
                                                   : console.log(`[mail:dev] to=${to} | ${subject}\n${text}`);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rand = () => crypto.randomBytes(32).toString('base64url');
const h = fn => (req, res, next) => fn(req, res, next).catch(next);
const DUMMY_HASH = await argon2.hash('timing-equalizer');
const audit = (actorType, actorId, action, target, meta = {}) =>
  pool.query('INSERT INTO audit_logs(actor_type,actor_id,action,target,meta) VALUES ($1,$2,$3,$4,$5)', [actorType, actorId, action, target, meta]);

/** Run portal queries as role portal_ro with RLS scoped to one customer. */
async function asPortal(entityId, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE portal_ro');
    await c.query("SELECT set_config('app.customer_id', $1, true)", [entityId]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"], scriptSrcAttr: ["'unsafe-inline'"],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ['https://fonts.gstatic.com'],
  imgSrc: ["'self'", 'data:'], connectSrc: ["'self'", 'https://api.cloudinary.com'], upgradeInsecureRequests: null } } }));
app.use(express.json({ limit: '600kb' }));
app.use(cookieParser());
const origins = ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
app.use(cors({ origin: (o, cb) => cb(null, !o || origins.includes(o)), credentials: true }));

const limiter = (max, windowMin) => rateLimit({ windowMs: windowMin * 60_000, max, standardHeaders: true, legacyHeaders: false });
const uuid = z.string().uuid();
const cloudReady = () => Boolean(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET);
const cloudSignature = params => crypto.createHash('sha1').update(Object.keys(params).sort().filter(k => params[k] !== undefined && params[k] !== null && params[k] !== '').map(k => `${k}=${params[k]}`).join('&') + CLOUDINARY_API_SECRET).digest('hex');

// ====================== PUBLIC (website) ======================
const pub = express.Router();
pub.get('/track', limiter(30, 60), h(async (req, res) => {
  const q = z.string().trim().min(5).max(40).parse(req.query.q);
  // Status only. No customer, containers, trucks, documents or money.
  const { rows } = await pool.query(
    `SELECT f.ref, f.route, f.eta, s.name AS stage FROM job_files f JOIN milestone_stages s ON s.code = f.stage
      WHERE upper(f.ref) = upper($1) OR upper(f.bl_no) = upper($1)
         OR EXISTS (SELECT 1 FROM work_orders w WHERE w.file_id = f.id AND upper(w.container_no) = upper($1)) LIMIT 1`, [q]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'No shipment found' });
}));

pub.post('/leads', limiter(10, 60), h(async (req, res) => {
  const b = z.object({ company: z.string().max(120).optional(), contact: z.string().min(2).max(120), email: z.string().email(),
                       phone: z.string().max(40).optional(), message: z.string().max(2000).optional(), website: z.string().optional() }).parse(req.body);
  if (b.website) return res.status(202).json({ ok: true });            // honeypot: bots fill this hidden field
  await pool.query('INSERT INTO leads(company,contact,email,phone,message) VALUES ($1,$2,$3,$4,$5)', [b.company, b.contact, b.email, b.phone, b.message]);
  if (NOTIFY_EMAIL) mail(NOTIFY_EMAIL, `New website lead: ${b.contact}`, `${b.company || ''}\n${b.email} ${b.phone || ''}\n\n${b.message || ''}`).catch(console.error);
  res.status(201).json({ ok: true });
}));
pub.get('/site', h(async (req, res) => {          // everything the website shows comes from here
  const [s, v, st] = await Promise.all([pool.query('SELECT key, value FROM site_settings'),
    pool.query('SELECT id, title, summary FROM services WHERE active ORDER BY sort, title'), pool.query('SELECT code, name FROM milestone_stages ORDER BY code')]);
  res.set('Cache-Control', 'no-cache').json({ settings: Object.fromEntries(s.rows.map(r => [r.key, r.value])), services: v.rows, stages: st.rows });
}));
app.use('/api/public', pub);

// ====================== PORTAL AUTH ======================
const portal = express.Router();
const issueSession = async (res, userId) => {
  const refresh = rand();
  await pool.query(`INSERT INTO refresh_tokens(portal_user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '30 days')`, [userId, sha(refresh)]);
  res.cookie('rt', refresh, { httpOnly: true, secure: NODE_ENV === 'production', sameSite: 'lax', path: '/api/portal', maxAge: 30 * 864e5 });
  return jwt.sign({ sub: userId, typ: 'portal' }, JWT_SECRET, { expiresIn: '15m' });
};

portal.post('/register', limiter(10, 60), h(async (req, res) => {
  const b = z.object({ name: z.string().min(2).max(120), email: z.string().email(), phone: z.string().max(40).optional(),
                       company: z.string().min(2).max(160), client_type: z.string().min(2).max(80),
                       terms_accepted: z.literal(true), password: z.string().min(10).max(128) }).parse(req.body);
  const hash = await argon2.hash(b.password);
  const r = await pool.query(
    `INSERT INTO portal_users(email,name,phone,company_requested,client_type_requested,terms_accepted_at,password_hash)
     VALUES ($1,$2,$3,$4,$5,now(),$6) ON CONFLICT (email) DO NOTHING RETURNING id`,
    [b.email, b.name, b.phone, b.company, b.client_type, hash]);
  if (r.rows[0]) {
    const t = rand();
    await pool.query(`INSERT INTO email_tokens(portal_user_id,purpose,token_hash,expires_at) VALUES ($1,'verify',$2, now() + interval '1 day')`, [r.rows[0].id, sha(t)]);
    await mail(b.email, 'Verify your Alkabar Oasis account', `Confirm your email: ${SITE_URL}/portal/#verify=${t}\n\nOur team will then approve and link your account.`);
    await audit('portal', r.rows[0].id, 'register', b.email);
  }
  res.status(202).json({ ok: true, message: 'Check your email to verify. Your account will then await approval.' });   // same reply either way
}));

portal.post('/verify', limiter(20, 60), h(async (req, res) => {
  const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body);
  const r = await pool.query(`UPDATE email_tokens SET used_at = now() WHERE token_hash=$1 AND purpose='verify' AND used_at IS NULL AND expires_at > now() RETURNING portal_user_id`, [sha(token)]);
  if (!r.rows[0]) return res.status(400).json({ error: 'Link invalid or expired' });
  await pool.query('UPDATE portal_users SET email_verified_at = now() WHERE id=$1', [r.rows[0].portal_user_id]);
  res.json({ ok: true });
}));

portal.post('/forgot-password', limiter(5, 60), h(async (req, res) => {
  const { email } = z.object({ email: z.string().email() }).parse(req.body);
  const u = (await pool.query('SELECT id FROM portal_users WHERE email=$1', [email])).rows[0];
  if (u) {
    const t = rand();
    await pool.query(`INSERT INTO email_tokens(portal_user_id,purpose,token_hash,expires_at) VALUES ($1,'reset',$2,now()+interval '1 hour')`, [u.id, sha(t)]);
    await mail(email, 'Reset your Alkabar Oasis password', `Reset your password: ${SITE_URL}/portal/#reset=${t}`).catch(console.error);
  }
  res.status(202).json({ ok: true, message: 'If that email has a portal account, a reset link will be sent.' });
}));

portal.post('/reset-password', limiter(10, 60), h(async (req, res) => {
  const b = z.object({ token: z.string().min(20).max(100), password: z.string().min(10).max(128) }).parse(req.body);
  const hash = await argon2.hash(b.password), c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await c.query(`UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND purpose='reset' AND used_at IS NULL AND expires_at>now() RETURNING portal_user_id`, [sha(b.token)]);
    if (!r.rows[0]) { await c.query('ROLLBACK'); return res.status(400).json({ error: 'Reset link invalid or expired' }); }
    await c.query('UPDATE portal_users SET password_hash=$2,failed_logins=0,locked_until=NULL WHERE id=$1', [r.rows[0].portal_user_id, hash]);
    await c.query('UPDATE refresh_tokens SET revoked_at=now() WHERE portal_user_id=$1 AND revoked_at IS NULL', [r.rows[0].portal_user_id]);
    await c.query('COMMIT'); res.json({ ok: true });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));

portal.post('/login', limiter(10, 15), h(async (req, res) => {
  const b = z.object({ email: z.string().email(), password: z.string().max(128) }).parse(req.body);
  const { rows } = await pool.query('SELECT * FROM portal_users WHERE email=$1', [b.email]);
  const u = rows[0];
  const ok = await argon2.verify(u?.password_hash ?? DUMMY_HASH, b.password);   // always hash-check: no timing leak
  if (u?.locked_until && u.locked_until > new Date()) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  if (!u || !ok) {
    if (u) await pool.query(`UPDATE portal_users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' END WHERE id=$1`, [u.id]);
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (!u.email_verified_at) return res.status(403).json({ error: 'Please verify your email first' });
  if (u.status === 'pending') return res.status(403).json({ error: 'Your account is awaiting approval by our team' });
  if (u.status !== 'active') return res.status(403).json({ error: 'Account suspended. Contact us.' });
  await pool.query('UPDATE portal_users SET failed_logins = 0, locked_until = NULL WHERE id=$1', [u.id]);
  res.json({ token: await issueSession(res, u.id) });
}));

portal.post('/refresh', h(async (req, res) => {
  const old = req.cookies.rt;
  if (!old) return res.status(401).json({ error: 'No session' });
  const r = await pool.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now() RETURNING portal_user_id`, [sha(old)]);
  if (!r.rows[0]) return res.status(401).json({ error: 'Session expired' });
  res.json({ token: await issueSession(res, r.rows[0].portal_user_id) });           // rotation: each refresh token works once
}));
portal.post('/logout', h(async (req, res) => {
  if (req.cookies.rt) await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1', [sha(req.cookies.rt)]);
  res.clearCookie('rt', { path: '/api/portal' }).json({ ok: true });
}));

// Customer scope comes from the DATABASE on every request, so suspending/unlinking takes effect at once.
const requirePortal = h(async (req, res, next) => {
  let p; try { p = jwt.verify((req.headers.authorization || '').replace(/^Bearer /, ''), JWT_SECRET); } catch { return res.status(401).json({ error: 'Not signed in' }); }
  if (p.typ !== 'portal') return res.status(401).json({ error: 'Not signed in' });
  const { rows } = await pool.query(`SELECT id, name, email, entity_id FROM portal_users WHERE id=$1 AND status='active' AND entity_id IS NOT NULL`, [p.sub]);
  if (!rows[0]) return res.status(401).json({ error: 'Not signed in' });
  req.user = rows[0]; req.eid = rows[0].entity_id; next();
});

// ====================== PORTAL DATA (client sees only their own) ======================
portal.get('/me', requirePortal, h(async (req, res) => {
  const r = await pool.query('SELECT name FROM entities WHERE id=$1', [req.eid]);
  res.json({ name: req.user.name, email: req.user.email, company: r.rows[0]?.name });
}));

portal.get('/files', requirePortal, h(async (req, res) => {
  const r = await asPortal(req.eid, c => c.query(
    `SELECT f.id, f.ref, f.bl_no, f.route, f.commodity, f.eta, f.status, f.stage, s.name AS stage_name
       FROM job_files f JOIN milestone_stages s ON s.code = f.stage WHERE f.customer_id = $1 ORDER BY f.opened_at DESC`, [req.eid]));  // WHERE = belt, RLS = braces
  res.json(r.rows);
}));

portal.get('/files/:id', requirePortal, h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const out = await asPortal(req.eid, async c => {
    const f = (await c.query('SELECT f.id, f.ref, f.file_type, f.bl_no, f.route, f.carrier, f.vessel, f.commodity, f.eta, f.status, f.stage, s.name AS stage_name FROM job_files f JOIN milestone_stages s ON s.code=f.stage WHERE f.id=$1', [id])).rows[0];
    if (!f) return null;                                                             // other customers' files simply do not exist here
    const [containers, events, trips, docs] = await Promise.all([
      c.query('SELECT container_no, size_type FROM work_orders WHERE file_id=$1', [id]),
      c.query('SELECT w.name AS stage, e.public_note, e.occurred_at FROM tracking_events e JOIN milestone_stages w ON w.code=e.stage WHERE e.file_id=$1 ORDER BY e.occurred_at', [id]),
      c.query('SELECT id, truck_plate, driver_name, driver_phone, status, last_location_text, last_lat, last_lng, progress_pct, last_ping_at, eta FROM trips WHERE file_id=$1', [id]),
      c.query('SELECT id, kind, filename, created_at FROM documents WHERE file_id=$1 ORDER BY created_at', [id])]);
    return { ...f, containers: containers.rows, events: events.rows, trips: trips.rows, documents: docs.rows };
  });
  out ? res.json(out) : res.status(404).json({ error: 'Not found' });
}));

portal.get('/invoices', requirePortal, h(async (req, res) => {
  const r = await asPortal(req.eid, c => c.query(`SELECT number, amount, currency, due_date, status, file_id FROM invoices ORDER BY issued_at DESC`));
  res.json(r.rows);
}));

portal.get('/quotes', requirePortal, h(async (req, res) => {
  const r = await asPortal(req.eid, c => c.query(`SELECT q.id,q.number,q.file_type,q.origin,q.destination,q.commodity,q.details,q.status,q.currency,q.valid_until,q.notes,q.created_at,q.sent_at,q.responded_at,
      s.title AS service, coalesce(sum(l.rate*l.qty),0)::numeric(14,2) AS total,
      coalesce(jsonb_agg(jsonb_build_object('description',l.description,'qty',l.qty,'rate',l.rate) ORDER BY l.sort) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines
    FROM quotes q LEFT JOIN services s ON s.id=q.service_id LEFT JOIN quote_lines l ON l.quote_id=q.id
    WHERE q.customer_id=$1 GROUP BY q.id,s.title ORDER BY q.created_at DESC`, [req.eid]));
  res.json(r.rows);
}));

portal.post('/quotes', requirePortal, limiter(10, 60), h(async (req, res) => {
  const b = z.object({ service_id: uuid.optional(), file_type: z.enum(['IM','EX','TRANSIT','TERMCO','TRANS']).default('IM'),
    origin: z.string().min(2).max(100), destination: z.string().min(2).max(100), commodity: z.string().max(160).optional(), details: z.string().max(2000).optional() }).parse(req.body);
  if (b.service_id && !(await pool.query('SELECT 1 FROM services WHERE id=$1 AND active', [b.service_id])).rows[0]) return res.status(400).json({ error: 'Selected service is unavailable' });
  const r = await pool.query(`INSERT INTO quotes(customer_id,requested_by,service_id,file_type,origin,destination,commodity,details)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,number`, [req.eid, req.user.id, b.service_id || null, b.file_type, b.origin, b.destination, b.commodity, b.details]);
  await audit('portal', req.user.id, 'quote.request', r.rows[0].number, { file_type: b.file_type });
  if (NOTIFY_EMAIL) mail(NOTIFY_EMAIL, `New quote request ${r.rows[0].number}`, `${req.user.name} (${req.user.email})\n${b.origin} to ${b.destination}\n${b.details || ''}`).catch(console.error);
  res.status(201).json(r.rows[0]);
}));

portal.post('/quotes/:id/decision', requirePortal, h(async (req, res) => {
  const id = uuid.parse(req.params.id), { decision } = z.object({ decision: z.enum(['accepted','declined']) }).parse(req.body);
  const r = await pool.query(`UPDATE quotes SET status=$3,responded_at=now() WHERE id=$1 AND customer_id=$2 AND status='sent' AND (valid_until IS NULL OR valid_until>=current_date) RETURNING number`, [id, req.eid, decision]);
  if (!r.rows[0]) return res.status(409).json({ error: 'Quote unavailable or no longer awaiting your response' });
  await audit('portal', req.user.id, `quote.${decision}`, r.rows[0].number);
  if (NOTIFY_EMAIL) mail(NOTIFY_EMAIL, `Quote ${r.rows[0].number} ${decision}`, `${req.user.name} ${decision} this quote.`).catch(console.error);
  res.json({ ok: true });
}));

portal.get('/documents/:id/download', requirePortal, h(async (req, res) => {
  const r = await asPortal(req.eid, c => c.query('SELECT filename, storage_key, storage_provider, storage_resource_type, storage_format FROM documents WHERE id=$1', [uuid.parse(req.params.id)]));
  if (!r.rows[0]) return res.status(404).json({ error: 'Not found' });
  const d = r.rows[0];
  if (d.storage_provider !== 'cloudinary' || !cloudReady()) return res.status(503).json({ error: 'Document storage is not configured for this file' });
  const params = { timestamp: Math.floor(Date.now() / 1000), public_id: d.storage_key, format: d.storage_format, type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 300, attachment: true };
  params.signature = cloudSignature(params);
  params.api_key = CLOUDINARY_API_KEY;
  const url = new URL(`https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/${encodeURIComponent(d.storage_resource_type)}/download`);
  for (const [k,v] of Object.entries(params)) url.searchParams.set(k, String(v));
  res.json({ filename: d.filename, url: url.toString(), expires_in: 300 });
}));
app.use('/api/portal', portal);

// ====================== STAFF (ERP back office) ======================
const staff = express.Router();
staff.post('/login', limiter(10, 15), h(async (req, res) => {
  const b = z.object({ email: z.string().email(), password: z.string().max(128) }).parse(req.body);
  const u = (await pool.query('SELECT * FROM staff_users WHERE email=$1 AND active', [b.email])).rows[0];
  const ok = await argon2.verify(u?.password_hash ?? DUMMY_HASH, b.password);
  if (!u || !ok) return res.status(401).json({ error: 'Invalid email or password' });
  res.json({ token: jwt.sign({ sub: u.id, typ: 'staff', role: u.role }, STAFF_JWT_SECRET, { expiresIn: '8h' }), name: u.name, role: u.role });
}));
const need = (...roles) => (req, res, next) => {
  try { const p = jwt.verify((req.headers.authorization || '').replace(/^Bearer /, ''), STAFF_JWT_SECRET);
        if (p.typ !== 'staff' || (roles.length && !roles.includes(p.role))) return res.status(403).json({ error: 'Forbidden' });
        req.staff = p; next(); } catch { res.status(401).json({ error: 'Not signed in' }); }
};

staff.get('/portal-users', need('admin', 'ops_manager'), h(async (req, res) => {
  const s = z.enum(['pending', 'active', 'suspended']).default('pending').parse(req.query.status);
  res.json((await pool.query('SELECT id,name,email,phone,company_requested,client_type_requested,terms_accepted_at,status,email_verified_at,created_at FROM portal_users WHERE status=$1 ORDER BY created_at', [s])).rows);
}));
staff.post('/portal-users/:id/approve', need('admin', 'ops_manager'), h(async (req, res) => {
  const id = uuid.parse(req.params.id), { entity_id } = z.object({ entity_id: z.string().uuid() }).parse(req.body);
  const r = await pool.query(`UPDATE portal_users SET status='active', entity_id=$2, approved_by=$3 WHERE id=$1 AND email_verified_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM entities e WHERE e.id=$2 AND e.role='customer' AND e.active) RETURNING email`, [id, entity_id, req.staff.sub]);
  if (!r.rows[0]) return res.status(400).json({ error: 'User not found or email not verified' });
  await audit('staff', req.staff.sub, 'portal_user.approve', id, { entity_id });
  mail(r.rows[0].email, 'Your Alkabar Oasis portal is active', `You can now sign in: ${SITE_URL}/portal/#login`).catch(console.error);
  res.json({ ok: true });
}));
staff.post('/portal-users/:id/suspend', need('admin', 'ops_manager'), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  await pool.query(`UPDATE portal_users SET status='suspended' WHERE id=$1`, [id]);
  await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE portal_user_id=$1 AND revoked_at IS NULL', [id]);
  await audit('staff', req.staff.sub, 'portal_user.suspend', id); res.json({ ok: true });
}));

staff.post('/files/:id/events', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({ stage: z.number().int().min(0).max(6), public_note: z.string().max(500).optional(),
                       internal_note: z.string().max(1000).optional(), visible_to_client: z.boolean().default(true) }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO tracking_events(file_id,stage,public_note,internal_note,visible_to_client,created_by) VALUES ($1,$2,$3,$4,$5,$6)',
                  [id, b.stage, b.public_note, b.internal_note, b.visible_to_client, req.staff.sub]);
    const f = await c.query(`UPDATE job_files SET stage=$2, status = CASE WHEN $2 = 6 THEN 'completed' ELSE status END WHERE id=$1 RETURNING ref`, [id, b.stage]);
    if (!f.rows[0]) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'File not found' }); }
    await c.query('COMMIT');
    await audit('staff', req.staff.sub, 'file.event', f.rows[0].ref, b);
    // Stage 4 hook: notify the customer by email/WhatsApp when visible_to_client
    res.status(201).json({ ok: true });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));

staff.put('/trips/:id/location', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const b = z.object({ last_location_text: z.string().max(160), last_lat: z.number().min(-90).max(90).optional(), last_lng: z.number().min(-180).max(180).optional(),
                       progress_pct: z.number().int().min(0).max(100), status: z.enum(['assigned', 'loaded', 'on_road', 'at_border', 'delivered']) }).parse(req.body);
  const r = await pool.query(`UPDATE trips SET last_location_text=$2,last_lat=$3,last_lng=$4,progress_pct=$5,status=$6,last_ping_at=now() WHERE id=$1 RETURNING id`,
                             [uuid.parse(req.params.id), b.last_location_text, b.last_lat, b.last_lng, b.progress_pct, b.status]);
  r.rows[0] ? res.json({ ok: true }) : res.status(404).json({ error: 'Trip not found' });
}));

staff.get('/leads', need('admin', 'ops_manager'), h(async (req, res) => res.json((await pool.query('SELECT * FROM leads ORDER BY created_at DESC LIMIT 200')).rows)));
staff.get('/quotes', need(), h(async (req, res) => {
  const status = z.enum(['requested','sent','accepted','declined','converted','expired']).optional().parse(req.query.status);
  const r = await pool.query(`SELECT q.*,e.name AS customer,s.title AS service,
      coalesce(sum(l.rate*l.qty),0)::numeric(14,2) AS total,
      coalesce(jsonb_agg(jsonb_build_object('id',l.id,'description',l.description,'qty',l.qty,'rate',l.rate) ORDER BY l.sort) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines,
      f.id AS file_id,f.ref AS file_ref
    FROM quotes q JOIN entities e ON e.id=q.customer_id LEFT JOIN services s ON s.id=q.service_id LEFT JOIN quote_lines l ON l.quote_id=q.id LEFT JOIN job_files f ON f.quote_id=q.id
    WHERE ($1::quote_status IS NULL OR q.status=$1) GROUP BY q.id,e.name,s.title,f.ref ORDER BY q.created_at DESC LIMIT 300`, [status || null]);
  res.json(r.rows);
}));
staff.post('/quotes/:id/offer', need('admin','ops_manager','finance'), h(async (req, res) => {
  const id = uuid.parse(req.params.id), b = z.object({ currency: z.enum(['KES','USD']), valid_until: z.string().date().optional(), notes: z.string().max(2000).optional(),
    lines: z.array(z.object({ description: z.string().min(2).max(160), qty: z.number().positive(), rate: z.number().min(0) })).min(1).max(40) }).parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const q = (await c.query(`SELECT status,number FROM quotes WHERE id=$1 FOR UPDATE`, [id])).rows[0];
    if (!q || !['requested','sent'].includes(q.status)) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'Only open quote requests can be priced' }); }
    await c.query('DELETE FROM quote_lines WHERE quote_id=$1', [id]);
    for (const [sort, line] of b.lines.entries()) await c.query('INSERT INTO quote_lines(quote_id,description,qty,rate,sort) VALUES ($1,$2,$3,$4,$5)', [id,line.description,line.qty,line.rate,sort]);
    await c.query(`UPDATE quotes SET status='sent',currency=$2,valid_until=$3,notes=$4,sent_at=now() WHERE id=$1`, [id,b.currency,b.valid_until || null,b.notes || null]);
    await c.query('COMMIT'); await audit('staff',req.staff.sub,'quote.send',q.number,{currency:b.currency,lines:b.lines.length});
    const recipient = (await pool.query('SELECT u.email FROM portal_users u JOIN quotes q ON q.requested_by=u.id WHERE q.id=$1',[id])).rows[0]?.email;
    if (recipient) mail(recipient,`Your quote ${q.number} is ready`,`Sign in to your Alkabar Oasis client portal to review and respond.`).catch(console.error);
    res.json({ok:true});
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));
staff.post('/quotes/:id/convert', need('admin','ops_manager','clerk'), h(async (req, res) => {
  const id = uuid.parse(req.params.id), c = await pool.connect();
  try {
    await c.query('BEGIN');
    const q = (await c.query(`SELECT * FROM quotes WHERE id=$1 FOR UPDATE`,[id])).rows[0];
    if (!q || q.status!=='accepted') { await c.query('ROLLBACK'); return res.status(409).json({error:'Only an accepted quote can become a job'}); }
    const exists = (await c.query('SELECT id,ref FROM job_files WHERE quote_id=$1',[id])).rows[0];
    if (exists) { await c.query('ROLLBACK'); return res.status(409).json({error:`Already converted to ${exists.ref}`}); }
    const route = `${q.origin} → ${q.destination}`;
    const f = (await c.query(`INSERT INTO job_files(ref,file_type,customer_id,route,commodity,quote_id,clerk_id)
      VALUES (next_file_ref($1::file_type),$1,$2,$3,$4,$5,$6) RETURNING id,ref`,[q.file_type,q.customer_id,route,q.commodity,id,req.staff.sub])).rows[0];
    await c.query(`INSERT INTO tracking_events(file_id,stage,public_note,created_by) VALUES ($1,0,$2,$3)`,[f.id,`Job opened from accepted quote ${q.number}`,req.staff.sub]);
    await c.query(`UPDATE quotes SET status='converted',converted_at=now() WHERE id=$1`,[id]);
    await c.query('COMMIT'); await audit('staff',req.staff.sub,'quote.convert',q.number,{file_ref:f.ref}); res.status(201).json(f);
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));
staff.get('/entities', need(), h(async (req, res) => {
  const role = z.string().max(30).default('customer').parse(req.query.role);
  res.json((await pool.query('SELECT id, code, name, country FROM entities WHERE role=$1::entity_role AND active ORDER BY name', [role])).rows);
}));

staff.get('/files', need(), h(async (req, res) => {
  const s = `%${z.string().max(60).default('').parse(req.query.search)}%`;
  res.json((await pool.query(
    `SELECT f.id, f.ref, f.file_type, f.bl_no, f.route, f.eta, f.stage, st.name AS stage_name, e.name AS customer
       FROM job_files f JOIN entities e ON e.id=f.customer_id JOIN milestone_stages st ON st.code=f.stage
      WHERE f.ref ILIKE $1 OR f.bl_no ILIKE $1 OR e.name ILIKE $1 OR EXISTS (SELECT 1 FROM work_orders w WHERE w.file_id=f.id AND w.container_no ILIKE $1)
      ORDER BY f.opened_at DESC LIMIT 200`, [s])).rows);
}));

staff.post('/files', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const b = z.object({ file_type: z.enum(['IM', 'EX', 'TRANSIT', 'TERMCO', 'TRANS']), customer_id: z.string().uuid(), route: z.string().min(3).max(120),
                       bl_no: z.string().max(40).optional(), commodity: z.string().max(120).optional(), eta: z.string().date().optional() }).parse(req.body);
  const r = await pool.query(
    `INSERT INTO job_files(ref,file_type,bl_no,customer_id,route,commodity,eta,clerk_id) VALUES (next_file_ref($1::file_type),$1,$2,$3,$4,$5,$6,$7) RETURNING id, ref`,
    [b.file_type, b.bl_no, b.customer_id, b.route, b.commodity, b.eta, req.staff.sub]);
  await pool.query(`INSERT INTO tracking_events(file_id,stage,public_note,created_by) VALUES ($1,0,'File opened',$2)`, [r.rows[0].id, req.staff.sub]);
  await audit('staff', req.staff.sub, 'file.create', r.rows[0].ref); res.status(201).json(r.rows[0]);
}));

staff.get('/files/:id', need(), h(async (req, res) => {          // full staff view: includes internal notes and costing
  const id = uuid.parse(req.params.id);
  const f = (await pool.query('SELECT f.*, e.name AS customer FROM job_files f JOIN entities e ON e.id=f.customer_id WHERE f.id=$1', [id])).rows[0];
  if (!f) return res.status(404).json({ error: 'Not found' });
  const q = t => pool.query(`SELECT * FROM ${t} WHERE file_id=$1 ORDER BY 1`, [id]);
  const [containers, events, trips, documents, costs, invoices] = await Promise.all(['work_orders', 'tracking_events', 'trips', 'documents', 'cost_lines', 'invoices'].map(q));
  res.json({ ...f, containers: containers.rows, events: events.rows, trips: trips.rows, documents: documents.rows, cost_lines: costs.rows, invoices: invoices.rows });
}));

staff.post('/files/:id/documents/upload-signature', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  if (!cloudReady()) return res.status(503).json({ error: 'Configure Cloudinary credentials before uploading documents' });
  const fileId = uuid.parse(req.params.id);
  const b = z.object({ filename: z.string().trim().min(1).max(180), kind: z.string().trim().min(2).max(80) }).parse(req.body);
  if (!/\.(pdf|png|jpe?g|webp|docx?|xlsx?)$/i.test(b.filename)) return res.status(400).json({ error: 'Allowed file formats: PDF, PNG, JPG, WebP, DOC, DOCX, XLS, XLSX' });
  const exists = await pool.query('SELECT 1 FROM job_files WHERE id=$1', [fileId]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Job file not found' });
  const ext = b.filename.split('.').pop().toLowerCase().replace('jpeg','jpg');
  const public_id = `${CLOUDINARY_FOLDER.replace(/^\/+|\/+$/g, '')}/${fileId}/${crypto.randomUUID()}.${ext}`;
  const params = { timestamp: Math.floor(Date.now() / 1000), public_id, overwrite: 'false' };
  res.json({ api_key: CLOUDINARY_API_KEY, upload_url: `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/raw/authenticated/upload`, params, signature: cloudSignature(params), filename: b.filename, kind: b.kind, file_id: fileId });
}));

staff.post('/files/:id/documents', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  if (!cloudReady()) return res.status(503).json({ error: 'Cloudinary is not configured' });
  const fileId = uuid.parse(req.params.id);
  const b = z.object({ filename: z.string().trim().min(1).max(180), kind: z.string().trim().min(2).max(80), public_id: z.string().min(1).max(500), version: z.number().int().positive(), format: z.string().min(1).max(12), signature: z.string().regex(/^[a-f0-9]{40}$/i) }).parse(req.body);
  const prefix = `${CLOUDINARY_FOLDER.replace(/^\/+|\/+$/g, '')}/${fileId}/`;
  const expected = cloudSignature({ public_id: b.public_id, version: b.version });
  if (!b.public_id.startsWith(prefix) || !crypto.timingSafeEqual(Buffer.from(b.signature.toLowerCase()), Buffer.from(expected))) return res.status(400).json({ error: 'Cloudinary upload could not be verified' });
  const r = await pool.query(`INSERT INTO documents(file_id,kind,filename,storage_key,storage_provider,storage_resource_type,storage_format,storage_version,uploaded_by)
    VALUES($1,$2,$3,$4,'cloudinary','raw',$5,$6,$7) RETURNING *`, [fileId, b.kind, b.filename, b.public_id, b.format, b.version, req.staff.sub]);
  await audit('staff', req.staff.sub, 'document.upload', r.rows[0].id, { file_id: fileId, kind: b.kind });
  res.status(201).json(r.rows[0]);
}));

staff.post('/files/:id/approve-estimate', need('admin', 'ops_manager', 'finance'), h(async (req, res) => {
  const id = uuid.parse(req.params.id), c = await pool.connect();
  try {
    await c.query('BEGIN');
    if ((await c.query(`SELECT 1 FROM cost_lines WHERE file_id=$1 AND kind='actual' LIMIT 1`, [id])).rows[0]) { await c.query('ROLLBACK'); return res.status(409).json({ error: 'Actuals already exist' }); }
    await c.query(`UPDATE cost_lines SET approved=true WHERE file_id=$1 AND kind='estimate'`, [id]);
    const r = await c.query(`INSERT INTO cost_lines(file_id,kind,account_type,account_name,rate,qty,approved) SELECT file_id,'actual',account_type,account_name,rate,qty,true FROM cost_lines WHERE file_id=$1 AND kind='estimate'`, [id]);
    await c.query('COMMIT'); await audit('staff', req.staff.sub, 'estimate.approve', id, { lines: r.rowCount }); res.json({ ok: true, lines: r.rowCount });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));

staff.post('/files/:id/invoice', need('admin', 'ops_manager', 'finance'), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const r = await pool.query(
    `INSERT INTO invoices(number,file_id,customer_id,amount,due_date,status,issued_at)
     SELECT 'INV-' || extract(year from now()) || '-' || lpad(nextval('invoice_seq')::text, 4, '0'), f.id, f.customer_id,
            (SELECT coalesce(sum(rate*qty),0) FROM cost_lines WHERE file_id=f.id AND kind='actual' AND account_type='income'), current_date + 30, 'issued', now()
       FROM job_files f WHERE f.id=$1 AND EXISTS (SELECT 1 FROM cost_lines WHERE file_id=f.id AND kind='actual' AND account_type='income') RETURNING number, amount`, [id]);
  if (!r.rows[0]) return res.status(400).json({ error: 'Approve the estimate first (no actual income to invoice)' });
  await audit('staff', req.staff.sub, 'invoice.create', id, r.rows[0]); res.status(201).json(r.rows[0]);
}));

staff.patch('/documents/:id', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const { visible_to_client } = z.object({ visible_to_client: z.boolean() }).parse(req.body);
  const r = await pool.query('UPDATE documents SET visible_to_client=$2 WHERE id=$1 RETURNING id', [uuid.parse(req.params.id), visible_to_client]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Not found' });
  await audit('staff', req.staff.sub, 'document.share', req.params.id, { visible_to_client }); res.json({ ok: true });
}));

const SITE_KEYS = ['brand_name','brand_tagline','logo','color_navy','color_orange','hero_eyebrow','hero_title','hero_text','vision_heading','vision_text','mission_heading','mission_text','contact_phone','contact_email','contact_whatsapp','contact_address','footer_text',
  'portal_eyebrow','portal_headline','portal_intro','portal_badge','portal_login_title','portal_login_subtitle','portal_register_title','portal_register_subtitle','portal_terms_text','portal_client_types'];
const siteAll = async () => ({ settings: Object.fromEntries((await pool.query('SELECT key, value FROM site_settings')).rows.map(r => [r.key, r.value])),
  services: (await pool.query('SELECT * FROM services ORDER BY sort, title')).rows });
staff.get('/site', need('admin', 'ops_manager'), h(async (req, res) => res.json(await siteAll())));
staff.put('/site', need('admin', 'ops_manager'), h(async (req, res) => {
  const b = z.record(z.string(), z.string().max(400000)).parse(req.body);
  const keys = Object.keys(b).filter(k => SITE_KEYS.includes(k));
  for (const k of keys) {
    if (k.startsWith('color_') && !/^#[0-9a-fA-F]{6}$/.test(b[k])) return res.status(400).json({ error: `Invalid colour: ${k}` });
    if (k === 'logo' ? (b[k] && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b[k])) : b[k].length > 2000) return res.status(400).json({ error: `Invalid value: ${k}` });
  }
  for (const k of keys) await pool.query(`INSERT INTO site_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`, [k, b[k]]);
  await audit('staff', req.staff.sub, 'site.update', null, { keys }); res.json({ ok: true, saved: keys.length });
}));
const svc = z.object({ title: z.string().min(2).max(80), summary: z.string().max(400).default(''), sort: z.number().int().default(0), active: z.boolean().default(true) });
staff.post('/services', need('admin', 'ops_manager'), h(async (req, res) => { const b = svc.parse(req.body);
  res.status(201).json((await pool.query('INSERT INTO services(title,summary,sort,active) VALUES ($1,$2,$3,$4) RETURNING *', [b.title, b.summary, b.sort, b.active])).rows[0]); }));
staff.put('/services/:id', need('admin', 'ops_manager'), h(async (req, res) => { const b = svc.parse(req.body);
  const r = await pool.query('UPDATE services SET title=$2,summary=$3,sort=$4,active=$5 WHERE id=$1 RETURNING id', [uuid.parse(req.params.id), b.title, b.summary, b.sort, b.active]);
  r.rows[0] ? res.json({ ok: true }) : res.status(404).json({ error: 'Not found' }); }));
staff.delete('/services/:id', need('admin', 'ops_manager'), h(async (req, res) => { await pool.query('DELETE FROM services WHERE id=$1', [uuid.parse(req.params.id)]); res.json({ ok: true }); }));

staff.get('/dashboard', need(), h(async (req, res) => {
  const n = async sql => (await pool.query(sql)).rows[0].n;
  res.json({ active_files: await n(`SELECT count(*)::int n FROM job_files WHERE status='active'`), containers: await n('SELECT count(*)::int n FROM work_orders'),
    trucks: await n(`SELECT count(*)::int n FROM trips WHERE status<>'delivered'`), pending_users: await n(`SELECT count(*)::int n FROM portal_users WHERE status='pending' AND email_verified_at IS NOT NULL`),
    new_leads: await n(`SELECT count(*)::int n FROM leads WHERE status='New'`), unpaid: await n(`SELECT coalesce(sum(amount),0)::float n FROM invoices WHERE status IN ('issued','overdue')`) });
}));
staff.post('/entities', need('admin', 'ops_manager'), h(async (req, res) => {
  const b = z.object({ name: z.string().min(2).max(160), role: z.enum(['customer','shipper','receiver','carrier','transporter','bond_agent','clearing_agent','bank','authority','other']), country: z.string().max(60).optional() }).parse(req.body);
  const r = await pool.query(`INSERT INTO entities(code,name,role,country) VALUES ('ENT-' || lpad(nextval('entity_seq')::text, 4, '0'),$1,$2,$3) RETURNING id, code`, [b.name, b.role, b.country]);
  await audit('staff', req.staff.sub, 'entity.create', r.rows[0].code); res.status(201).json(r.rows[0]);
}));
staff.post('/files/:id/work-orders', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const b = z.object({ container_no: z.string().min(4).max(20), size_type: z.string().max(20).optional() }).parse(req.body);
  await pool.query(`INSERT INTO work_orders(file_id,wo_no,container_no,size_type) VALUES ($1, 'WO-' || (SELECT count(*)+1 FROM work_orders WHERE file_id=$1), $2, $3)`, [uuid.parse(req.params.id), b.container_no.toUpperCase(), b.size_type]);
  res.status(201).json({ ok: true });
}));
staff.post('/files/:id/trips', need('admin', 'ops_manager', 'clerk'), h(async (req, res) => {
  const b = z.object({ truck_plate: z.string().min(3).max(20), driver_name: z.string().max(80).optional(), driver_phone: z.string().max(30).optional() }).parse(req.body);
  await pool.query('INSERT INTO trips(file_id,truck_plate,driver_name,driver_phone) VALUES ($1,$2,$3,$4)', [uuid.parse(req.params.id), b.truck_plate.toUpperCase(), b.driver_name, b.driver_phone]);
  res.status(201).json({ ok: true });
}));
staff.post('/files/:id/cost-lines', need('admin', 'ops_manager', 'finance'), h(async (req, res) => {
  const b = z.object({ kind: z.enum(['estimate','actual']), account_type: z.enum(['income','expense','disbursement']), account_name: z.string().min(2).max(120), rate: z.number().min(0), qty: z.number().positive().default(1) }).parse(req.body);
  await pool.query('INSERT INTO cost_lines(file_id,kind,account_type,account_name,rate,qty) VALUES ($1,$2,$3,$4,$5,$6)', [uuid.parse(req.params.id), b.kind, b.account_type, b.account_name, b.rate, b.qty]);
  res.status(201).json({ ok: true });
}));
app.use('/api/staff', staff);

// ====================== website + ERP (served by this same server) ======================
const PUBDIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
app.use('/erp', express.static(path.join(PUBDIR, 'erp')));
app.use('/portal', express.static(path.join(PUBDIR, 'portal')));
app.use('/', express.static(path.join(PUBDIR, 'site')));

// ====================== errors ======================
app.get('/api/health', h(async (req, res) => { await pool.query('SELECT 1'); res.json({ ok: true, database: 'connected' }); }));
app.use((err, req, res, next) => {
  if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid input', details: err.issues.map(i => `${i.path.join('.')}: ${i.message}`) });
  console.error(err); res.status(500).json({ error: 'Server error' });
});
if (!process.env.VERCEL) app.listen(PORT, () => console.log(`Alkabar ERP API on :${PORT}`));
export default app;
