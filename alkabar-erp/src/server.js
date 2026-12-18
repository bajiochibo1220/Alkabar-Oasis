import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import pg from "pg";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { z, ZodError } from "zod";
import {
  excelWorkbookLimits,
  workbookCellSchema,
  workbookColumnSchema,
  workbookNameSchema,
  workbookRowCreateSchema,
  workbookRowLinkSchema,
  excelColumnLabel,
} from "./excelWorkbook.js";
import {
  permissionForStaffRoute,
  staffRoutePath,
  workflowSettingsSchema,
} from "./adminSecurity.js";
import {
  entityFinanceSchema,
  entityRoleDetailsSchema,
  entityRolesSchema,
  entityRoleKeySchema,
  entityListFilterSchema,
  getEntityManagementSummary,
} from "./masterData.js";
import {
  crmLeadStatusSchema,
  crmLeadCreateSchema,
  crmLeadUpdateSchema,
  previewAuditEventSchema,
} from "./crmPortal.js";
import { getDashboardOperations } from "./dashboard.js";
import {
  workOrderSchema,
  milestoneDefinitionSchema,
  delayExceptionSchema,
  calendarEventSchema,
  documentRegisterSchema,
  documentRegisterStatusSchema,
  declarationSchema,
  estimateRuleSchema,
  estimateWorksheetSchema,
  shipmentTrackingQuerySchema,
  shipmentTrackingUpdateSchema,
  calculateEstimateOnly,
  estimateOnlyDisclaimer,
} from "./operations.js";
import { createFinanceRouter } from "./financeRoutes.js";
import { createReportsRouter } from "./reports.js";
import { createHrRouter } from "./hr.js";
import {
  portalAgreementCreateSchema,
  portalAgreementStatusSchema,
} from "./portalAgreements.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const {
  DATABASE_URL,
  JWT_SECRET,
  STAFF_JWT_SECRET,
  ALLOWED_ORIGINS = "",
  SITE_URL = "http://localhost:5500",
  CLOUDINARY_CLOUD_NAME,
  CLOUDINARY_API_KEY,
  CLOUDINARY_API_SECRET,
  CLOUDINARY_FOLDER = "alkabar-oasis/documents",
  NOTIFY_EMAIL,
  SMTP_URL,
  TWILIO_ACCOUNT_SID,
  TWILIO_AUTH_TOKEN,
  TWILIO_VERIFY_SERVICE_SID,
  MAIL_FROM = "Alkabar Oasis <no-reply@alkabaroasis.com>",
  PORT = 4000,
  NODE_ENV,
} = process.env;
if (!DATABASE_URL || !JWT_SECRET || !STAFF_JWT_SECRET)
  throw new Error("Set DATABASE_URL, JWT_SECRET, STAFF_JWT_SECRET");
if (NODE_ENV === "production" && !SMTP_URL)
  throw new Error(
    "Set SMTP_URL in production so account verification and password recovery emails can be delivered",
  );
if (NODE_ENV === "production" && !(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_VERIFY_SERVICE_SID))
  throw new Error("Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_VERIFY_SERVICE_SID in production to enable required client phone verification");
if (NODE_ENV === "production") {
  let publicUrl;
  try {
    publicUrl = new URL(SITE_URL);
  } catch {
    throw new Error("Set SITE_URL to the public HTTPS website address in production");
  }
  if (publicUrl.protocol !== "https:" || ["localhost", "127.0.0.1"].includes(publicUrl.hostname))
    throw new Error("Set SITE_URL to the public HTTPS website address in production");
}

function normalizeDatabaseSslMode(connectionString) {
  const url = new URL(connectionString);
  const mode = url.searchParams.get("sslmode");
  // pg-connection-string currently treats these aliases as verify-full and
  // warns that a future major release will change their meaning. Keep the
  // current certificate and hostname verification behavior explicit.
  if (["prefer", "require", "verify-ca"].includes(mode))
    url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}

const pool = new pg.Pool({
  connectionString: normalizeDatabaseSslMode(DATABASE_URL),
});
const siteMediaSelect = "SELECT id,title,alt_text,slot,asset_type,secure_url,format,version,sort FROM site_media ORDER BY sort,created_at DESC";
async function readSiteMedia() {
  try {
    return (await pool.query(siteMediaSelect)).rows;
  } catch (error) {
    // Keep the public site and website-content editor available while an
    // existing production database is waiting for migration 009.
    if (error.code === "42P01" && /site_media/.test(error.message)) return [];
    throw error;
  }
}
async function requireSiteMedia(res) {
  const { rows } = await pool.query("SELECT to_regclass('site_media') AS table_name");
  if (rows[0]?.table_name) return true;
  res.status(503).json({
    error: "Website media storage is not initialized. Run npm run db:migrate:site-media-security against the production database.",
  });
  return false;
}
pool.on("error", (e) =>
  console.error("Unexpected idle PostgreSQL connection error", e),
);
const mailer = SMTP_URL ? nodemailer.createTransport(SMTP_URL) : null;
const mail = async (to, subject, text) => {
  if (!mailer) {
    if (NODE_ENV === "production") throw new Error("Email delivery is not configured");
    console.info(`[development email] To: ${to}\nSubject: ${subject}\n${text}`);
    return { preview: true };
  }
  return mailer.sendMail({ from: MAIL_FROM, to, subject, text });
};
const smsReady = () => Boolean(TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_VERIFY_SERVICE_SID);
async function twilioVerify(resource, values) {
  if (!smsReady()) throw new Error("SMS verification is not configured");
  const url = `https://verify.twilio.com/v2/Services/${encodeURIComponent(TWILIO_VERIFY_SERVICE_SID)}/${resource}`;
  const credentials = Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString("base64");
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Basic ${credentials}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(values),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.error("Twilio Verify request failed", response.status, result.code || "provider error");
    throw new Error("SMS verification could not be completed");
  }
  return result;
}
const sendSmsCode = (phone) => twilioVerify("Verifications", { To: phone, Channel: "sms" });
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const rand = () => crypto.randomBytes(32).toString("base64url");
async function sendVerificationEmail(userId, email, { invitation = false } = {}) {
  if (!mailer) throw new Error("Email delivery is not configured");
  const token = rand();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM portal_users WHERE id=$1 FOR UPDATE", [userId]);
    await client.query(
      `UPDATE email_tokens SET used_at=now() WHERE portal_user_id=$1 AND purpose='verify' AND used_at IS NULL`,
      [userId],
    );
    await client.query(
      `INSERT INTO email_tokens(portal_user_id,purpose,token_hash,expires_at) VALUES ($1,'verify',$2,now()+interval '1 day')`,
      [userId, sha(token)],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  const base = SITE_URL.replace(/\/+$/, "");
  try {
    await mail(
      email,
      invitation
        ? "Set up your Alkabar Oasis client account"
        : "Verify your Alkabar Container Depot account",
      invitation
        ? `Set your password and verify your email address: ${base}/portal/#invite=${token}\n\nYou will also need to verify your phone number. Our team will review your account before enabling sign-in. This link expires in 24 hours.`
        : `Open this link, then click Confirm email to verify your address: ${base}/portal/#verify=${token}\n\nOur team will then review your account. This link expires in 24 hours.`,
    );
  } catch (error) {
    await pool.query("UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL", [sha(token)]).catch((cleanupError) =>
      console.error("Failed to invalidate undelivered verification token:", cleanupError.message),
    );
    throw error;
  }
}
const h = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const DUMMY_HASH = await argon2.hash("timing-equalizer");
const audit = (actorType, actorId, action, target, meta = {}) =>
  pool.query(
    "INSERT INTO audit_logs(actor_type,actor_id,action,target,meta) VALUES ($1,$2,$3,$4,$5)",
    [actorType, actorId, action, target, meta],
  );
const previewAudit = (previewSessionId, staffUserId, entityId, eventType, meta = {}) => {
  previewAuditEventSchema.parse(eventType);
  return Promise.all([
    pool.query(
      `INSERT INTO portal_preview_audit_events(preview_session_id,staff_user_id,entity_id,event_type,meta)
       VALUES ($1,$2,$3,$4,$5)`,
      [previewSessionId, staffUserId, entityId, eventType, meta],
    ),
    audit("staff", staffUserId, `portal_preview.${eventType}`, previewSessionId, {
      entity_id: entityId,
      ...meta,
    }),
  ]);
};
function requestSecurityContext(req) {
  const userAgent = req.get("user-agent") || "";
  const deviceType = /iPad|Tablet/i.test(userAgent)
    ? "Tablet"
    : /Mobi|Android|iPhone|iPod/i.test(userAgent)
      ? "Mobile"
      : userAgent
        ? "Desktop"
        : "Unknown";
  const browser = /Edg\//i.test(userAgent)
    ? "Edge"
    : /OPR\//i.test(userAgent)
      ? "Opera"
      : /CriOS\//i.test(userAgent)
        ? "Chrome (iOS)"
        : /Chrome\//i.test(userAgent)
          ? "Chrome"
          : /Firefox\//i.test(userAgent)
            ? "Firefox"
            : /Safari\//i.test(userAgent)
              ? "Safari"
              : "Unknown";
  const platform = /Android/i.test(userAgent)
    ? "Android"
    : /iPhone|iPad|iPod/i.test(userAgent)
      ? "iOS"
      : /Windows/i.test(userAgent)
        ? "Windows"
        : /Macintosh|Mac OS/i.test(userAgent)
          ? "macOS"
          : /Linux/i.test(userAgent)
            ? "Linux"
            : "Unknown";
  const locationPart = (value) => {
    if (!value) return "";
    let decoded = String(value);
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      decoded = String(value);
    }
    return decoded.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
  };
  const city = locationPart(req.get("x-vercel-ip-city"));
  const region = locationPart(req.get("x-vercel-ip-country-region"));
  const countryCode = String(req.get("x-vercel-ip-country") || "")
    .trim()
    .toUpperCase();
  const country = /^[A-Z]{2}$/.test(countryCode) ? countryCode : "";
  return {
    location: [city, region, country].filter(Boolean).join(", ") || "Unknown",
    location_precision: "approximate",
    device_type: deviceType,
    browser,
    platform,
  };
}
function recordLogin(req, actorType, actorId, email, outcome) {
  return audit(actorType, actorId, "auth.login", email, {
    ...requestSecurityContext(req),
    outcome,
  }).catch((error) =>
    console.error("Authentication audit write failed:", error.message),
  );
}

// Keep portal reads inside one transaction: SET LOCAL ROLE and the customer
// scope must never leak to another request that reuses this pooled connection.
/** Run portal queries as role portal_ro with RLS scoped to one customer. */
async function asPortal(entityId, fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL ROLE portal_ro");
    await c.query("SELECT set_config('app.customer_id', $1, true)", [entityId]);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

const app = express();
app.set("trust proxy", 1);
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        scriptSrcAttr: ["'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "https://images.unsplash.com", "https://alkabaroasis.com", "https://www.alkabaroasis.com", "https://res.cloudinary.com"],
        mediaSrc: ["'self'", "https://alkabaroasis.com", "https://www.alkabaroasis.com", "https://res.cloudinary.com"],
        frameSrc: ["'self'", "https://www.google.com", "https://maps.google.com"],
        connectSrc: ["'self'", "https://api.cloudinary.com", "https://verify.twilio.com"],
        upgradeInsecureRequests: null,
      },
    },
  }),
);
app.use(express.json({ limit: "600kb" }));
app.use(cookieParser());
const origins = ALLOWED_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use(
  cors({
    origin: (o, cb) => cb(null, !o || origins.includes(o)),
    credentials: true,
  }),
);

const limiter = (max, windowMin) =>
  rateLimit({
    windowMs: windowMin * 60_000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
  });
const uuid = z.string().uuid();
const cloudReady = () =>
  Boolean(CLOUDINARY_CLOUD_NAME && CLOUDINARY_API_KEY && CLOUDINARY_API_SECRET);
const cloudSignature = (params) =>
  crypto
    .createHash("sha1")
    .update(
      Object.keys(params)
        .sort()
        .filter(
          (k) =>
            params[k] !== undefined && params[k] !== null && params[k] !== "",
        )
        .map((k) => `${k}=${params[k]}`)
        .join("&") + CLOUDINARY_API_SECRET,
    )
    .digest("hex");

// ====================== PUBLIC (website) ======================
const pub = express.Router();
pub.get(
  "/track",
  limiter(30, 60),
  h(async (req, res) => {
    const q = z.string().trim().min(5).max(40).parse(req.query.q);
    // Status only. No customer, containers, trucks, documents or money.
    const { rows } = await pool.query(
      `SELECT f.ref, f.route, f.eta, s.name AS stage FROM job_files f JOIN milestone_stages s ON s.code = f.stage
      WHERE upper(f.ref) = upper($1) OR upper(f.bl_no) = upper($1)
         OR EXISTS (SELECT 1 FROM work_orders w WHERE w.file_id = f.id AND upper(w.container_no) = upper($1)) LIMIT 1`,
      [q],
    );
    rows[0]
      ? res.json(rows[0])
      : res.status(404).json({ error: "No shipment found" });
  }),
);

pub.post(
  "/leads",
  limiter(10, 60),
  h(async (req, res) => {
    const b = z
      .object({
        company: z.string().max(120).optional(),
        contact: z.string().min(2).max(120),
        email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
        phone: z.string().regex(/^\+[1-9]\d{7,14}$/, "Enter a phone number in international format, for example +254700000000").optional(),
        message: z.string().max(2000).optional(),
        website: z.string().optional(),
      })
      .parse(req.body);
    if (b.website) return res.status(202).json({ ok: true }); // honeypot: bots fill this hidden field
    await pool.query(
      "INSERT INTO leads(company,contact,email,phone,message) VALUES ($1,$2,$3,$4,$5)",
      [b.company, b.contact, b.email, b.phone || null, b.message],
    );
    if (NOTIFY_EMAIL)
      mail(
        NOTIFY_EMAIL,
        `New website lead: ${b.contact}`,
        `${b.company || ""}\n${b.email} ${b.phone || ""}\n\n${b.message || ""}`,
      ).catch(console.error);
    res.status(201).json({ ok: true });
  }),
);
pub.post("/bookings", limiter(8, 60), h(async (req, res) => {
  const b = z.object({
    company: z.string().trim().max(160).optional(),
    contact: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
    phone: z.string().trim().max(40).optional(),
    request_type: z.string().trim().min(2).max(100),
    service: z.string().trim().max(120).optional(),
    origin: z.string().trim().max(160).optional(),
    container_number: z.string().trim().max(40).optional(),
    size: z.string().trim().max(60).optional(),
    shipping_line: z.string().trim().max(100).optional(),
    units: z.number().int().min(1).max(100000).optional(),
    requested_date: z.string().max(20).optional(),
    duration_days: z.number().int().min(1).max(3650).optional(),
    instructions: z.string().trim().max(1500).optional(),
    website: z.string().optional(),
  }).parse(req.body);
  if (b.website) return res.status(202).json({ ok: true });
  const message = [
    `Request type: ${b.request_type}`, `Service: ${b.service || "Not specified"}`,
    `Arriving from: ${b.origin || "Not specified"}`, `Container: ${b.container_number || "Not specified"}`,
    `Size: ${b.size || "Not specified"}`, `Shipping line / owner: ${b.shipping_line || "Not specified"}`,
    `Units: ${b.units || "Not specified"}`, `Requested date: ${b.requested_date || "Not specified"}`,
    `Expected duration (days): ${b.duration_days || "Not specified"}`, `Instructions: ${b.instructions || "None"}`,
  ].join("\n");
  const r = await pool.query(
    `INSERT INTO leads(public_ref,company,contact,email,phone,message,source)
     VALUES ('AK-'||to_char(current_date,'YY')||'-'||lpad(nextval('lead_ref_seq')::text,6,'0'),$1,$2,$3,$4,$5,'Website')
     RETURNING public_ref`,
    [b.company || null, b.contact, b.email, b.phone || null, message],
  );
  const reference = r.rows[0].public_ref;
  if (NOTIFY_EMAIL) mail(NOTIFY_EMAIL, `Website booking request ${reference}: ${b.contact}`, `${b.company || ""}\n${b.email} ${b.phone || ""}\n\n${message}`).catch(console.error);
  res.status(201).json({ ok: true, reference });
}));
pub.post("/bookings/track", limiter(20, 60), h(async (req, res) => {
  const b = z.object({ reference: z.string().trim().min(5).max(32), contact: z.string().trim().min(5).max(200) }).parse(req.body);
  const isEmail = b.contact.includes("@");
  const { rows } = await pool.query(
    `SELECT public_ref AS reference,status,created_at FROM leads
     WHERE (public_ref=$1 OR (source='Website' AND upper(split_part(split_part(message,'Container: ',2),E'\\n',1))=upper($1)))
       AND (( $2::boolean AND lower(email)=lower($3)) OR (NOT $2::boolean AND regexp_replace(coalesce(phone,''),'\\D','','g')=regexp_replace($3,'\\D','','g'))) LIMIT 1`,
    [b.reference.toUpperCase(), isEmail, b.contact],
  );
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: "We could not find a request with that reference and contact detail." });
}));
pub.get(
  "/site",
  h(async (req, res) => {
    // everything the website shows comes from here
    const [s, v, st, media] = await Promise.all([
      pool.query("SELECT key, value FROM site_settings"),
      pool.query(
        "SELECT id, title, summary, details FROM services WHERE active ORDER BY sort, title",
      ),
      pool.query("SELECT code, name FROM milestone_stages ORDER BY code"),
      readSiteMedia(),
    ]);
    res.set("Cache-Control", "no-cache").json({
      settings: Object.fromEntries(s.rows.map((r) => [r.key, r.value])),
      services: v.rows,
      stages: st.rows,
      media: media.rows,
    });
  }),
);
app.use("/api/public", pub);

// ====================== PORTAL AUTH ======================
// Refresh tokens are stored as hashes and rotated on use, so a copied token
// cannot be replayed after a successful refresh.
const portal = express.Router();
const issueSession = async (res, userId) => {
  const refresh = rand();
  await pool.query(
    `INSERT INTO refresh_tokens(portal_user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '30 days')`,
    [userId, sha(refresh)],
  );
  res.cookie("rt", refresh, {
    httpOnly: true,
    secure: NODE_ENV === "production",
    sameSite: "lax",
    path: "/api/portal",
    maxAge: 30 * 864e5,
  });
  return jwt.sign({ sub: userId, typ: "portal" }, JWT_SECRET, {
    expiresIn: "15m",
  });
};

portal.post(
  "/register",
  limiter(10, 60),
  h(async (req, res) => {
    const b = z
      .object({
        name: z.string().min(2).max(120),
        email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
        phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/),
        company: z.string().min(2).max(160),
        client_type: z.string().min(2).max(80),
        terms_accepted: z.literal(true),
        password: z.string().min(10).max(128),
      })
      .parse(req.body);
    if (!mailer || !smsReady())
      return res.status(503).json({ error: "Client registration verification is unavailable. Contact Alkabar support." });
    const hash = await argon2.hash(b.password);
    const r = await pool.query(
      `INSERT INTO portal_users(email,name,phone,company_requested,client_type_requested,terms_accepted_at,password_hash)
     VALUES ($1,$2,$3,$4,$5,now(),$6) ON CONFLICT (email) DO NOTHING
     RETURNING id,phone,email_verified_at,phone_verified_at,status,password_setup_pending`,
      [b.email, b.name, b.phone, b.company, b.client_type, hash],
    );
    const user = r.rows[0] || (
      await pool.query(
        "SELECT id,phone,email_verified_at,phone_verified_at,status,password_setup_pending FROM portal_users WHERE email=$1",
        [b.email],
      )
    ).rows[0];
    if (user?.status === "pending") {
      const deliveries = [];
      if (!user.email_verified_at)
        deliveries.push(["email", () => sendVerificationEmail(user.id, b.email, { invitation: user.password_setup_pending })]);
      if (!user.phone_verified_at)
        deliveries.push(["SMS", () => sendSmsCode(user.phone)]);
      const results = await Promise.allSettled(deliveries.map(([, send]) => send()));
      const failed = results
        .map((result, index) => ({ result, channel: deliveries[index][0] }))
        .filter(({ result }) => result.status === "rejected");
      if (failed.length) {
        console.error(
          "Registration verification delivery failed:",
          failed.map(({ channel, result }) => `${channel}: ${result.reason.message}`).join("; "),
        );
        await audit("portal", user.id, "auth.registration_delivery_failed", b.email, {
          ...requestSecurityContext(req),
          outcome: "delivery_failed",
          channels: failed.map(({ channel }) => channel),
        }).catch((error) =>
          console.error("Registration audit write failed:", error.message),
        );
        return res.status(503).json({
          error: "Your account is saved, but one or more verification messages could not be sent. Use the resend options or contact support.",
        });
      }
      if (r.rows[0])
        await audit("portal", user.id, "register", b.email).catch((error) =>
          console.error("Registration audit write failed:", error.message),
        );
    }
    res.status(202).json({
      ok: true,
      message: "If this registration needs verification, check the email and phone provided or request new verification messages. Both checks and staff approval are required before sign-in.",
    }); // same reply either way
  }),
);

portal.post(
  "/resend-verification",
  limiter(3, 60),
  h(async (req, res) => {
    const { email } = z
      .object({
        email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
      })
      .parse(req.body);
    const user = (
      await pool.query(
        "SELECT id,password_setup_pending FROM portal_users WHERE email=$1 AND email_verified_at IS NULL",
        [email],
      )
    ).rows[0];
    if (user) await sendVerificationEmail(user.id, email, { invitation: user.password_setup_pending });
    res.status(202).json({
      ok: true,
      message: "If that account needs verification, a confirmation email will be sent.",
    });
  }),
);

portal.post("/resend-phone-code", limiter(3, 60), h(async (req, res) => {
  const { email } = z.object({ email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()) }).parse(req.body);
  const user = (await pool.query("SELECT id,phone,phone_verified_at FROM portal_users WHERE email=$1", [email])).rows[0];
  if (user && !user.phone_verified_at) {
    await sendSmsCode(user.phone);
    await audit("portal", user.id, "auth.phone_code_resent", email, {
      ...requestSecurityContext(req),
      outcome: "sent",
    }).catch((error) =>
      console.error("Phone-code audit write failed:", error.message),
    );
  }
  res.status(202).json({ ok: true, message: "If that account needs phone verification, a new code has been sent." });
}));

portal.post("/verify-phone", limiter(10, 15), h(async (req, res) => {
  const b = z.object({
    email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
    code: z.string().trim().regex(/^\d{4,10}$/),
  }).parse(req.body);
  const user = (await pool.query("SELECT id,phone,phone_verified_at FROM portal_users WHERE email=$1", [b.email])).rows[0];
  if (!user) {
    await audit("portal", null, "auth.phone_verification", b.email, {
      ...requestSecurityContext(req),
      outcome: "invalid_or_expired",
    }).catch((error) =>
      console.error("Phone-verification audit write failed:", error.message),
    );
    return res.status(400).json({ error: "The code is invalid or expired." });
  }
  if (user.phone_verified_at) return res.json({ ok: true, message: "Phone number already verified." });
  const result = await twilioVerify("VerificationCheck", { To: user.phone, Code: b.code });
  if (result.status !== "approved") {
    await audit("portal", user.id, "auth.phone_verification", b.email, {
      ...requestSecurityContext(req),
      outcome: "invalid_or_expired",
    }).catch((error) =>
      console.error("Phone-verification audit write failed:", error.message),
    );
    return res.status(400).json({ error: "The code is invalid or expired." });
  }
  await pool.query("UPDATE portal_users SET phone_verified_at=coalesce(phone_verified_at,now()) WHERE id=$1", [user.id]);
  await audit("portal", user.id, "auth.phone_verification", b.email, {
    ...requestSecurityContext(req),
    outcome: "success",
  }).catch((error) =>
    console.error("Phone-verification audit write failed:", error.message),
  );
  res.json({ ok: true, message: "Phone verified. Confirm your email and wait for admin approval." });
}));

portal.post(
  "/complete-invitation",
  limiter(10, 60),
  h(async (req, res) => {
    const b = z
      .object({
        token: z.string().min(20).max(100),
        password: z.string().min(10).max(128),
        terms_accepted: z.literal(true),
      })
      .parse(req.body);
    const passwordHash = await argon2.hash(b.password);
    const client = await pool.connect();
    let invitation;
    try {
      await client.query("BEGIN");
      invitation = (
        await client.query(
          `SELECT t.id,t.portal_user_id,u.email
           FROM email_tokens t
           JOIN portal_users u ON u.id=t.portal_user_id
           WHERE t.token_hash=$1 AND t.purpose='verify' AND t.used_at IS NULL
             AND t.expires_at>now() AND u.password_setup_pending=true
           FOR UPDATE OF t,u`,
          [sha(b.token)],
        )
      ).rows[0];
      if (!invitation) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Invitation link invalid or expired" });
      }
      await client.query("UPDATE email_tokens SET used_at=now() WHERE id=$1", [invitation.id]);
      await client.query(
        `UPDATE portal_users
         SET password_hash=$2,password_setup_pending=false,
             email_verified_at=coalesce(email_verified_at,now()),
             terms_accepted_at=coalesce(terms_accepted_at,now()),
             failed_logins=0,locked_until=NULL
         WHERE id=$1`,
        [invitation.portal_user_id, passwordHash],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await audit("portal", invitation.portal_user_id, "auth.invitation_completed", invitation.email, {
      ...requestSecurityContext(req),
      outcome: "success",
    });
    res.json({ ok: true });
  }),
);

portal.post(
  "/verify",
  limiter(20, 60),
  h(async (req, res) => {
    const { token } = z
      .object({ token: z.string().min(20).max(100) })
      .parse(req.body);
    const r = await pool.query(
      `WITH consumed AS (
         UPDATE email_tokens AS t SET used_at=now()
         WHERE t.token_hash=$1 AND t.purpose='verify' AND t.used_at IS NULL AND t.expires_at>now()
           AND EXISTS (
             SELECT 1 FROM portal_users u
             WHERE u.id=t.portal_user_id AND u.password_setup_pending=false
           )
         RETURNING portal_user_id
       )
       UPDATE portal_users AS u SET email_verified_at=coalesce(u.email_verified_at,now())
       FROM consumed WHERE u.id=consumed.portal_user_id
       RETURNING u.id`,
      [sha(token)],
    );
    if (!r.rows[0])
      return res.status(400).json({ error: "Link invalid or expired" });
    await audit("portal", r.rows[0].id, "auth.email_verification", null, {
      ...requestSecurityContext(req),
      outcome: "success",
    }).catch((error) =>
      console.error("Email-verification audit write failed:", error.message),
    );
    res.json({ ok: true });
  }),
);

portal.post(
  "/forgot-password",
  limiter(5, 60),
  h(async (req, res) => {
    const { email } = z
      .object({ email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()) })
      .parse(req.body);
    const u = (
      await pool.query("SELECT id FROM portal_users WHERE email=$1", [email])
    ).rows[0];
    if (u) {
      const t = rand();
      await pool.query(
        `UPDATE email_tokens SET used_at=now() WHERE portal_user_id=$1 AND purpose='reset' AND used_at IS NULL`,
        [u.id],
      );
      await pool.query(
        `INSERT INTO email_tokens(portal_user_id,purpose,token_hash,expires_at) VALUES ($1,'reset',$2,now()+interval '1 hour')`,
        [u.id, sha(t)],
      );
      try {
        await mail(
          email,
          "Reset your Alkabar Oasis password",
          `Reset your password: ${SITE_URL}/portal/#reset=${t}`,
        );
      } catch (error) {
        await pool.query(
          "UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL",
          [sha(t)],
        ).catch((cleanupError) =>
          console.error("Failed to invalidate undelivered password-reset token:", cleanupError.message),
        );
        await audit("portal", u.id, "auth.password_reset_delivery_failed", email, {
          ...requestSecurityContext(req),
          outcome: "delivery_failed",
        }).catch((auditError) =>
          console.error("Password-reset audit write failed:", auditError.message),
        );
        console.error("Password-reset email delivery failed:", error.message);
      }
    }
    res.status(202).json({
      ok: true,
      message: "If that email has a portal account, a reset link will be sent.",
    });
  }),
);

portal.post(
  "/reset-password",
  limiter(10, 60),
  h(async (req, res) => {
    const b = z
      .object({
        token: z.string().min(20).max(100),
        password: z.string().min(10).max(128),
      })
      .parse(req.body);
    const hash = await argon2.hash(b.password),
      c = await pool.connect();
    try {
      await c.query("BEGIN");
      const r = await c.query(
        `UPDATE email_tokens SET used_at=now() WHERE token_hash=$1 AND purpose='reset' AND used_at IS NULL AND expires_at>now() RETURNING portal_user_id`,
        [sha(b.token)],
      );
      if (!r.rows[0]) {
        await c.query("ROLLBACK");
        return res.status(400).json({ error: "Reset link invalid or expired" });
      }
      const user = await c.query(
        "UPDATE portal_users SET password_hash=$2,failed_logins=0,locked_until=NULL WHERE id=$1 RETURNING email",
        [r.rows[0].portal_user_id, hash],
      );
      await c.query(
        "UPDATE refresh_tokens SET revoked_at=now() WHERE portal_user_id=$1 AND revoked_at IS NULL",
        [r.rows[0].portal_user_id],
      );
      await c.query("COMMIT");
      await audit("portal", r.rows[0].portal_user_id, "auth.password_reset", user.rows[0].email, {
        ...requestSecurityContext(req),
        outcome: "success",
      }).catch((auditError) =>
        console.error("Password-reset audit write failed:", auditError.message),
      );
      res.json({ ok: true });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }),
);

portal.post(
  "/login",
  limiter(10, 15),
  h(async (req, res) => {
    const b = z
      .object({
        email: z.string().trim().email().max(200).transform((v) => v.toLowerCase()),
        password: z.string().max(128),
      })
      .parse(req.body);
    const { rows } = await pool.query(
      "SELECT * FROM portal_users WHERE email=$1",
      [b.email],
    );
    const u = rows[0];
    const ok = await argon2.verify(u?.password_hash ?? DUMMY_HASH, b.password); // always hash-check: no timing leak
    if (u?.locked_until && u.locked_until > new Date())
      {
        await recordLogin(req, "portal", u.id, b.email, "locked");
        return res
          .status(429)
          .json({ error: "Too many attempts. Try again later." });
      }
    if (!u || !ok) {
      if (u)
        await pool.query(
          `UPDATE portal_users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' END WHERE id=$1`,
          [u.id],
        );
      await recordLogin(req, "portal", u?.id || null, b.email, "invalid_credentials");
      return res.status(401).json({ error: "Invalid email or password" });
    }
    if (u.password_setup_pending) {
      await recordLogin(req, "portal", u.id, b.email, "password_setup_pending");
      return res.status(403).json({ error: "Open the account setup link sent to your email and choose a password first." });
    }
    if (!u.email_verified_at) {
      await recordLogin(req, "portal", u.id, b.email, "email_unverified");
      return res.status(403).json({ error: "Please verify your email first" });
    }
    if (!u.phone_verified_at) {
      await recordLogin(req, "portal", u.id, b.email, "phone_unverified");
      return res.status(403).json({ error: "Please verify your phone number using the SMS code." });
    }
    if (u.status === "pending") {
      await recordLogin(req, "portal", u.id, b.email, "awaiting_approval");
      return res
        .status(403)
        .json({ error: "Your account is awaiting approval by our team" });
    }
    if (u.status !== "active") {
      await recordLogin(req, "portal", u.id, b.email, "suspended");
      return res.status(403).json({ error: "Account suspended. Contact us." });
    }
    await pool.query(
      "UPDATE portal_users SET failed_logins = 0, locked_until = NULL WHERE id=$1",
      [u.id],
    );
    const token = await issueSession(res, u.id);
    await recordLogin(req, "portal", u.id, b.email, "success");
    res.json({ token });
  }),
);

portal.post(
  "/refresh",
  h(async (req, res) => {
    const old = req.cookies.rt;
    if (!old) return res.status(401).json({ error: "No session" });
    const r = await pool.query(
      `UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > now() RETURNING portal_user_id`,
      [sha(old)],
    );
    if (!r.rows[0]) return res.status(401).json({ error: "Session expired" });
    res.json({ token: await issueSession(res, r.rows[0].portal_user_id) }); // rotation: each refresh token works once
  }),
);
portal.post(
  "/logout",
  h(async (req, res) => {
    if (req.cookies.rt)
      await pool.query(
        "UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash=$1",
        [sha(req.cookies.rt)],
      );
    res.clearCookie("rt", { path: "/api/portal" }).json({ ok: true });
  }),
);

// Resolve the linked customer from the database for every portal request.
// This makes suspension or unlinking effective without waiting for a JWT expiry.
const requirePortal = h(async (req, res, next) => {
  let p;
  try {
    p = jwt.verify(
      (req.headers.authorization || "").replace(/^Bearer /, ""),
      JWT_SECRET,
    );
  } catch {
    return res.status(401).json({ error: "Not signed in" });
  }
  if (p.typ !== "portal")
    return res.status(401).json({ error: "Not signed in" });
  const { rows } = await pool.query(
    `SELECT id, name, email, entity_id FROM portal_users WHERE id=$1 AND status='active' AND entity_id IS NOT NULL`,
    [p.sub],
  );
  if (!rows[0]) return res.status(401).json({ error: "Not signed in" });
  req.user = rows[0];
  req.eid = rows[0].entity_id;
  next();
});

// ====================== PORTAL DATA (client sees only their own) ======================
// These handlers run through asPortal(); RLS and column grants provide a
// second boundary even if a route query is accidentally too broad.
portal.get(
  "/me",
  requirePortal,
  h(async (req, res) => {
    const r = await pool.query("SELECT name FROM entities WHERE id=$1", [
      req.eid,
    ]);
    res.json({
      name: req.user.name,
      email: req.user.email,
      company: r.rows[0]?.name,
    });
  }),
);

portal.get(
  "/documents",
  requirePortal,
  h(async (req,res)=>{
    const result = await asPortal(req.eid,(c)=>c.query(
      `SELECT r.id,d.id AS document_id,r.file_id,f.ref AS file_ref,r.document_type,
          r.reference_no,r.title,d.filename,r.issue_date,r.expiry_date,r.received_at
       FROM operations_document_register r
       JOIN documents d ON d.id=r.document_id
       JOIN job_files f ON f.id=r.file_id
       WHERE r.status='approved' AND d.visible_to_client AND f.customer_id=$1
       ORDER BY r.received_at DESC NULLS LAST,r.created_at DESC`,
      [req.eid],
    ));
    res.json(result.rows);
  }),
);

portal.get(
  "/agreements",
  requirePortal,
  h(async (req,res)=>{
    const result = await asPortal(req.eid,(c)=>c.query(
      `SELECT agreement_no,title,category,currency,effective_from,effective_to,status
       FROM portal_agreements
       WHERE entity_id=$1 AND status<>'draft'
       ORDER BY effective_from DESC,agreement_no`,
      [req.eid],
    ));
    res.json(result.rows);
  }),
);

portal.get(
  "/files",
  requirePortal,
  h(async (req, res) => {
    const r = await asPortal(req.eid, (c) =>
      c.query(
        `SELECT f.id, f.ref, f.bl_no, f.route, f.commodity, f.eta, f.status, f.stage, s.name AS stage_name
       FROM job_files f JOIN milestone_stages s ON s.code = f.stage WHERE f.customer_id = $1 ORDER BY f.opened_at DESC`,
        [req.eid],
      ),
    ); // WHERE = belt, RLS = braces
    res.json(r.rows);
  }),
);

portal.get(
  "/files/:id",
  requirePortal,
  h(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const out = await asPortal(req.eid, async (c) => {
      const f = (
        await c.query(
          "SELECT f.id, f.ref, f.file_type, f.bl_no, f.route, f.carrier, f.vessel, f.commodity, f.eta, f.status, f.stage, s.name AS stage_name FROM job_files f JOIN milestone_stages s ON s.code=f.stage WHERE f.id=$1",
          [id],
        )
      ).rows[0];
      if (!f) return null; // other customers' files simply do not exist here
      const [containers, events, trips, docs] = await Promise.all([
        c.query(
          "SELECT container_no, size_type FROM work_orders WHERE file_id=$1",
          [id],
        ),
        c.query(
          "SELECT w.name AS stage, e.public_note, e.occurred_at FROM tracking_events e JOIN milestone_stages w ON w.code=e.stage WHERE e.file_id=$1 ORDER BY e.occurred_at",
          [id],
        ),
        c.query(
          "SELECT id, truck_plate, driver_name, driver_phone, status, last_location_text, last_lat, last_lng, progress_pct, last_ping_at, eta FROM trips WHERE file_id=$1",
          [id],
        ),
        c.query(
          "SELECT id, kind, filename, created_at FROM documents WHERE file_id=$1 ORDER BY created_at",
          [id],
        ),
      ]);
      return {
        ...f,
        containers: containers.rows,
        events: events.rows,
        trips: trips.rows,
        documents: docs.rows,
      };
    });
    out ? res.json(out) : res.status(404).json({ error: "Not found" });
  }),
);

portal.get(
  "/invoices",
  requirePortal,
  h(async (req, res) => {
    const r = await asPortal(req.eid, (c) =>
      c.query(
        `SELECT number, amount, currency, due_date, status, file_id FROM invoices ORDER BY issued_at DESC`,
      ),
    );
    res.json(r.rows);
  }),
);

portal.get(
  "/quotes",
  requirePortal,
  h(async (req, res) => {
    const r = await asPortal(req.eid, (c) =>
      c.query(
        `SELECT q.id,q.number,q.file_type,q.origin,q.destination,q.commodity,q.details,q.status,q.currency,q.valid_until,q.notes,q.created_at,q.sent_at,q.responded_at,
      s.title AS service, coalesce(sum(l.rate*l.qty),0)::numeric(14,2) AS total,
      coalesce(jsonb_agg(jsonb_build_object('description',l.description,'qty',l.qty,'rate',l.rate) ORDER BY l.sort) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines
    FROM quotes q LEFT JOIN services s ON s.id=q.service_id LEFT JOIN quote_lines l ON l.quote_id=q.id
    WHERE q.customer_id=$1 GROUP BY q.id,s.title ORDER BY q.created_at DESC`,
        [req.eid],
      ),
    );
    res.json(r.rows);
  }),
);

portal.post(
  "/quotes",
  requirePortal,
  limiter(10, 60),
  h(async (req, res) => {
    const b = z
      .object({
        service_id: uuid.optional(),
        file_type: z
          .enum(["IM", "EX", "TRANSIT", "TRANS", "TRANSPORT"])
          .default("IM"),
        origin: z.string().min(2).max(100),
        destination: z.string().min(2).max(100),
        commodity: z.string().max(160).optional(),
        details: z.string().max(2000).optional(),
      })
      .parse(req.body);
    if (
      b.service_id &&
      !(
        await pool.query("SELECT 1 FROM services WHERE id=$1 AND active", [
          b.service_id,
        ])
      ).rows[0]
    )
      return res.status(400).json({ error: "Selected service is unavailable" });
    const r = await pool.query(
      `INSERT INTO quotes(customer_id,requested_by,service_id,file_type,origin,destination,commodity,details)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,number`,
      [
        req.eid,
        req.user.id,
        b.service_id || null,
        b.file_type,
        b.origin,
        b.destination,
        b.commodity,
        b.details,
      ],
    );
    await audit("portal", req.user.id, "quote.request", r.rows[0].number, {
      file_type: b.file_type,
    });
    if (NOTIFY_EMAIL)
      mail(
        NOTIFY_EMAIL,
        `New quote request ${r.rows[0].number}`,
        `${req.user.name} (${req.user.email})\n${b.origin} to ${b.destination}\n${b.details || ""}`,
      ).catch(console.error);
    res.status(201).json(r.rows[0]);
  }),
);

portal.post(
  "/quotes/:id/decision",
  requirePortal,
  h(async (req, res) => {
    const id = uuid.parse(req.params.id),
      { decision } = z
        .object({ decision: z.enum(["accepted", "declined"]) })
        .parse(req.body);
    const r = await pool.query(
      `UPDATE quotes SET status=$3,responded_at=now() WHERE id=$1 AND customer_id=$2 AND status='sent' AND (valid_until IS NULL OR valid_until>=current_date) RETURNING number`,
      [id, req.eid, decision],
    );
    if (!r.rows[0])
      return res.status(409).json({
        error: "Quote unavailable or no longer awaiting your response",
      });
    await audit("portal", req.user.id, `quote.${decision}`, r.rows[0].number);
    if (NOTIFY_EMAIL)
      mail(
        NOTIFY_EMAIL,
        `Quote ${r.rows[0].number} ${decision}`,
        `${req.user.name} ${decision} this quote.`,
      ).catch(console.error);
    res.json({ ok: true });
  }),
);

portal.get(
  "/documents/:id/download",
  requirePortal,
  h(async (req, res) => {
    const r = await asPortal(req.eid, (c) =>
      c.query(
        "SELECT filename, storage_key, storage_provider, storage_resource_type, storage_format FROM documents WHERE id=$1",
        [uuid.parse(req.params.id)],
      ),
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Not found" });
    const d = r.rows[0];
    if (d.storage_provider !== "cloudinary" || !cloudReady())
      return res
        .status(503)
        .json({ error: "Document storage is not configured for this file" });
    const params = {
      timestamp: Math.floor(Date.now() / 1000),
      public_id: d.storage_key,
      format: d.storage_format,
      type: "authenticated",
      expires_at: Math.floor(Date.now() / 1000) + 300,
      attachment: true,
    };
    params.signature = cloudSignature(params);
    params.api_key = CLOUDINARY_API_KEY;
    const url = new URL(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/${encodeURIComponent(d.storage_resource_type)}/download`,
    );
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    res.json({ filename: d.filename, url: url.toString(), expires_in: 300 });
  }),
);
app.use("/api/portal", portal);

// ====================== STAFF (ERP back office) ======================
// Staff routes use role checks for writes that affect operations, finance,
// customer accounts, and public website content.
const staff = express.Router();
staff.get("/setup-status", h(async (_req, res) => {
  const r = await pool.query("SELECT EXISTS (SELECT 1 FROM staff_users WHERE role='admin') AS configured");
  res.json({ configured: r.rows[0].configured });
}));
staff.post("/setup-admin", limiter(5, 60), h(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254),
    password: z.string().min(12).max(128),
  }).parse(req.body);
  const passwordHash = await argon2.hash(b.password);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(72419031)");
    const exists = await client.query("SELECT EXISTS (SELECT 1 FROM staff_users WHERE role='admin') AS configured");
    if (exists.rows[0].configured) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Initial Super Admin setup has already been completed." });
    }
    const newAdmin = await client.query(
      "INSERT INTO staff_users(email,name,password_hash,role) VALUES ($1,$2,$3,'admin') RETURNING id",
      [b.email, b.name, passwordHash],
    );
    if ((await client.query("SELECT to_regclass('staff_user_roles') AS table_name")).rows[0].table_name)
      await client.query(
        "INSERT INTO staff_user_roles(staff_user_id,role_key) SELECT id,'admin' FROM staff_users WHERE email=$1 ON CONFLICT DO NOTHING",
        [b.email],
      );
    await client.query(
      `INSERT INTO audit_logs(actor_type,action,target)
       VALUES ('system','staff_user.bootstrap',$1)`,
      [newAdmin.rows[0].id],
    );
    await client.query("COMMIT");
    res.status(201).json({ message: "Super Admin account created. Sign in with your email and password." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
}));
staff.post(
  "/login",
  limiter(10, 15),
  h(async (req, res) => {
    const b = z
      .object({
        email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
        password: z.string().max(128),
      })
      .parse(req.body);
    const u = (
      await pool.query("SELECT * FROM staff_users WHERE email=$1", [b.email])
    ).rows[0];
    const ok = await argon2.verify(u?.password_hash ?? DUMMY_HASH, b.password);
    if (u?.locked_until && u.locked_until > new Date()) {
      await recordLogin(req, "staff", u.id, b.email, "locked");
      return res.status(429).json({ error: "Too many attempts. Try again later." });
    }
    if (!u || !ok || !u.active) {
      if (u && !ok)
        await pool.query(
          `UPDATE staff_users SET failed_logins=failed_logins+1,
             locked_until=CASE WHEN failed_logins+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END
           WHERE id=$1`,
          [u.id],
        );
      await recordLogin(
        req,
        "staff",
        u?.id || null,
        b.email,
        !u || !ok ? "invalid_credentials" : "account_disabled",
      );
      return res.status(401).json({ error: "Invalid email or password" });
    }
    await pool.query(
      "UPDATE staff_users SET failed_logins=0,locked_until=NULL WHERE id=$1",
      [u.id],
    );
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = await argon2.hash(code);
    const client = await pool.connect();
    let challenge;
    try {
      await client.query("BEGIN");
      const currentUser = await client.query(
        "SELECT active FROM staff_users WHERE id=$1 FOR UPDATE",
        [u.id],
      );
      if (!currentUser.rows[0]?.active) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Invalid email or password" });
      }
      await client.query(
        "UPDATE staff_mfa_challenges SET consumed_at=now() WHERE staff_user_id=$1 AND consumed_at IS NULL",
        [u.id],
      );
      challenge = await client.query(
        `INSERT INTO staff_mfa_challenges(staff_user_id,code_hash,expires_at)
         VALUES ($1,$2,now()+interval '2 minutes') RETURNING id`,
        [u.id, codeHash],
      );
      await mail(u.email, "Your Alkabar Oasis staff sign-in code", `Your sign-in code is ${code}. It expires in 2 minutes.`);
      challenge = await client.query(
        `UPDATE staff_mfa_challenges
         SET created_at=now(),expires_at=now()+interval '2 minutes'
         WHERE id=$1
         RETURNING id,created_at+interval '2 minutes' AS resend_at`,
        [challenge.rows[0].id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (!mailer || /Email delivery|Email.*not configured/i.test(error.message || "")) {
        return res.status(503).json({ error: "Email-based two-step login is unavailable. Configure SMTP_URL and try again." });
      }
      throw error;
    } finally {
      client.release();
    }
    await recordLogin(req, "staff", u.id, b.email, "mfa_required");
    res.json({ mfa_required: true, challenge_id: challenge.rows[0].id, masked_email: u.email.replace(/^([^@]{2}).*(@.*)$/, "$1***$2"), resend_at: challenge.rows[0].resend_at });
  }),
);
staff.post(
  "/resend-login-code",
  limiter(5, 15),
  h(async (req, res) => {
    const { challenge_id } = z
      .object({ challenge_id: z.string().uuid() })
      .parse(req.body);
    const client = await pool.connect();
    let challenge;
    let staffAccount;
    try {
      await client.query("BEGIN");
      const previous = (
        await client.query(
          `SELECT id,staff_user_id,created_at+interval '2 minutes' AS resend_at
           FROM staff_mfa_challenges
           WHERE id=$1 AND consumed_at IS NULL
           FOR UPDATE`,
          [challenge_id],
        )
      ).rows[0];
      if (!previous) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "The sign-in challenge is invalid or has expired." });
      }
      if (previous.resend_at > new Date()) {
        await client.query("ROLLBACK");
        return res.status(429).json({
          error: "Wait until the two-minute timer ends before requesting another code.",
          resend_at: previous.resend_at,
        });
      }
      staffAccount = (
        await client.query(
          "SELECT id,email,active FROM staff_users WHERE id=$1 FOR UPDATE",
          [previous.staff_user_id],
        )
      ).rows[0];
      if (!staffAccount?.active) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "Invalid email or password" });
      }
      const recent = (
        await client.query(
          `SELECT count(*)::int AS count
           FROM staff_mfa_challenges
           WHERE staff_user_id=$1 AND created_at>now()-interval '15 minutes'`,
          [staffAccount.id],
        )
      ).rows[0].count;
      if (recent >= 5) {
        await client.query("ROLLBACK");
        return res.status(429).json({ error: "Too many sign-in codes requested. Try again later." });
      }
      await client.query(
        "UPDATE staff_mfa_challenges SET consumed_at=now() WHERE staff_user_id=$1 AND consumed_at IS NULL",
        [staffAccount.id],
      );
      const code = String(crypto.randomInt(100000, 1000000));
      const codeHash = await argon2.hash(code);
      challenge = await client.query(
        `INSERT INTO staff_mfa_challenges(staff_user_id,code_hash,expires_at)
         VALUES ($1,$2,now()+interval '2 minutes') RETURNING id`,
        [staffAccount.id, codeHash],
      );
      await mail(
        staffAccount.email,
        "Your Alkabar Oasis staff sign-in code",
        `Your new sign-in code is ${code}. It expires in 2 minutes.`,
      );
      challenge = await client.query(
        `UPDATE staff_mfa_challenges
         SET created_at=now(),expires_at=now()+interval '2 minutes'
         WHERE id=$1
         RETURNING id,created_at+interval '2 minutes' AS resend_at`,
        [challenge.rows[0].id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      if (!mailer || /Email delivery|Email.*not configured/i.test(error.message || "")) {
        return res.status(503).json({ error: "Email-based two-step login is unavailable. Configure SMTP_URL and try again." });
      }
      throw error;
    } finally {
      client.release();
    }
    await recordLogin(req, "staff", staffAccount.id, staffAccount.email, "mfa_code_resent");
    res.json({
      mfa_required: true,
      challenge_id: challenge.rows[0].id,
      masked_email: staffAccount.email.replace(/^([^@]{2}).*(@.*)$/, "$1***$2"),
      resend_at: challenge.rows[0].resend_at,
    });
  }),
);
staff.post(
  "/verify-login",
  limiter(10, 15),
  h(async (req, res) => {
    const b = z.object({
      challenge_id: z.string().uuid(),
      code: z.string().trim().regex(/^\d{6}$/),
    }).parse(req.body);
    const client = await pool.connect();
    let challenge;
    try {
      await client.query("BEGIN");
      challenge = (await client.query(
        `SELECT c.*,u.email,u.name,u.role,u.active,u.id AS user_id
         FROM staff_mfa_challenges c JOIN staff_users u ON u.id=c.staff_user_id
         WHERE c.id=$1 AND c.consumed_at IS NULL AND c.expires_at>now()
         FOR UPDATE OF c`,
        [b.challenge_id],
      )).rows[0];
      if (!challenge || !challenge.active) {
        await client.query("ROLLBACK");
        return res.status(401).json({ error: "The sign-in code is invalid or has expired." });
      }
      if (challenge.attempts >= 5) {
        await client.query("UPDATE staff_mfa_challenges SET consumed_at=now() WHERE id=$1", [b.challenge_id]);
        await client.query("COMMIT");
        return res.status(429).json({ error: "Too many verification attempts." });
      }
      const ok = await argon2.verify(challenge.code_hash, b.code);
      if (!ok) {
        await client.query("UPDATE staff_mfa_challenges SET attempts=attempts+1 WHERE id=$1", [b.challenge_id]);
        await client.query("COMMIT");
        return res.status(401).json({ error: "The sign-in code is incorrect." });
      }
      await client.query("UPDATE staff_mfa_challenges SET consumed_at=now() WHERE id=$1", [b.challenge_id]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await recordLogin(req, "staff", challenge.user_id, challenge.email, "success");
    const permissions = await staffPermissions(challenge.user_id);
    res.json({
      token: jwt.sign(
        { sub: challenge.user_id, typ: "staff", role: challenge.role },
        STAFF_JWT_SECRET,
        { expiresIn: "8h" },
      ),
      id: challenge.user_id,
      name: challenge.name,
      role: challenge.role,
      permissions: permissions ? [...permissions] : [],
    });
  }),
);
async function staffPermissions(staffUserId) {
  try {
    const result = await pool.query(
      `SELECT DISTINCT rp.permission_key
       FROM staff_user_roles ur
       JOIN staff_role_permissions rp ON rp.role_key=ur.role_key
       WHERE ur.staff_user_id=$1`,
      [staffUserId],
    );
    return new Set(result.rows.map((row) => row.permission_key));
  } catch (error) {
    if (error.code === "42P01") return null;
    throw error;
  }
}
const need =
  (...roles) =>
  h(async (req, res, next) => {
    let p;
    try {
      p = jwt.verify(
        (req.headers.authorization || "").replace(/^Bearer /, ""),
        STAFF_JWT_SECRET,
      );
    } catch {
      return res.status(401).json({ error: "Not signed in" });
    }
    if (p.typ !== "staff")
      return res.status(403).json({ error: "Forbidden" });
    const result = await pool.query(
      "SELECT role, active FROM staff_users WHERE id=$1",
      [p.sub],
    );
    const user = result.rows[0];
    if (!user?.active) return res.status(401).json({ error: "Not signed in" });
    const permissions = await staffPermissions(p.sub);
    if (permissions) {
      if (roles.length === 1 && roles[0] === "admin") {
        const adminRole = await pool.query(
          "SELECT 1 FROM staff_user_roles WHERE staff_user_id=$1 AND role_key='admin'",
          [p.sub],
        );
        if (!adminRole.rowCount)
          return res.status(403).json({ error: "Forbidden" });
      }
      const required = permissionForStaffRoute(
        req.method,
        staffRoutePath(req.baseUrl, req.path),
      );
      if (!permissions.has("staff.access") || !permissions.has(required))
        return res.status(403).json({ error: "Forbidden" });
    } else if (roles.length && !roles.includes(user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    req.staff = { ...p, role: user.role, permissions: permissions ? [...permissions] : [] };
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && !req.staffAuditAttached) {
      req.staffAuditAttached = true;
      res.once("finish", () => {
        if (res.statusCode < 400) {
          const action = req.method === "POST"
            ? "staff.create"
            : req.method === "DELETE"
              ? "staff.delete"
              : "staff.update";
          audit("staff", req.staff.sub, action, req.path, {
            method: req.method,
            status: res.statusCode,
            fields: Object.keys(req.body || {}).filter((key) =>
              !/password|token|secret|signature|code|bank_account/i.test(key),
            ).slice(0, 40),
          }).catch((error) =>
            console.error("Staff mutation audit write failed:", error.message),
          );
        }
      });
    }
    next();
  });
const hasStaffPermission = (req, permission, legacyRoles = []) =>
  req.staff.permissions.includes(permission) ||
  (!req.staff.permissions.length && legacyRoles.includes(req.staff.role));
const canViewEntityBankAccount = (req) =>
  hasStaffPermission(req, "staff.finance.read", ["admin", "ops_manager", "finance"]);
const canManageEntityBankAccount = (req) =>
  hasStaffPermission(req, "staff.finance.manage", ["admin", "ops_manager", "finance"]);
const legacyAdminOnly = h(async (req, res, next) => {
  if (req.staff.permissions.length || req.staff.role === "admin") return next();
  return res.status(403).json({ error: "Forbidden" });
});
const isSuperAdmin = async (staffUserId) => {
  const result = await pool.query(
    "SELECT 1 FROM staff_user_roles WHERE staff_user_id=$1 AND role_key='admin'",
    [staffUserId],
  );
  return Boolean(result.rowCount);
};
staff.use(need());
staff.get("/me", h(async (req, res) => {
  const result = await pool.query(
    "SELECT id,name,email,role FROM staff_users WHERE id=$1 AND active=true",
    [req.staff.sub],
  );
  if (!result.rows[0]) return res.status(401).json({ error: "Not signed in" });
  res.json({ ...result.rows[0], permissions: req.staff.permissions });
}));
staff.post("/change-password", h(async (req, res) => {
  const body = z.object({
    current_password: z.string().min(1).max(128),
    new_password: z.string().min(12).max(128),
  }).parse(req.body);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = (await client.query(
      "SELECT password_hash FROM staff_users WHERE id=$1 AND active=true FOR UPDATE",
      [req.staff.sub],
    )).rows[0];
    if (!user || !(await argon2.verify(user.password_hash, body.current_password))) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    const passwordHash = await argon2.hash(body.new_password);
    await client.query(
      "UPDATE staff_users SET password_hash=$2 WHERE id=$1",
      [req.staff.sub, passwordHash],
    );
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.get("/users", legacyAdminOnly, h(async (_req, res) => {
  res.json((await pool.query(
    `SELECT u.id,u.email,u.name,u.role,u.active,u.created_at,
       coalesce(array_agg(ur.role_key ORDER BY ur.role_key) FILTER (WHERE ur.role_key IS NOT NULL), '{}') AS role_keys,
       coalesce(array_agg(DISTINCT r.name ORDER BY r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS role_names
     FROM staff_users u
     LEFT JOIN staff_user_roles ur ON ur.staff_user_id=u.id
     LEFT JOIN staff_roles r ON r.role_key=ur.role_key
     GROUP BY u.id ORDER BY u.created_at`,
  )).rows);
}));
staff.get("/system-status", need("admin", "ops_manager"), h(async (_req, res) => {
  res.json({ emailVerification: Boolean(mailer), smsVerification: smsReady(), mediaStorage: cloudReady(), secureSiteUrl: SITE_URL.startsWith("https://") });
}));
staff.get("/security-logins", need("admin", "ops_manager"), h(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT id,actor_type,action,target AS account,meta->>'outcome' AS outcome,
       meta->>'location' AS location,meta->>'device_type' AS device_type,
       meta->>'browser' AS browser,meta->>'platform' AS platform,at
     FROM audit_logs
     WHERE action LIKE 'auth.%' AND actor_type IN ('portal','staff')
     ORDER BY at DESC LIMIT 500`,
  );
  res.json({ rows, count: rows.length });
}));
staff.post("/users", legacyAdminOnly, h(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(12).max(128),
    role: z.string().trim().min(1).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/),
    role_keys: z.array(z.string().trim().min(1).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/)).min(1).max(20).optional(),
  }).parse(req.body);
  const roleKeys = [...new Set(b.role_keys || [b.role])];
  if (roleKeys.includes("admin") && !(await isSuperAdmin(req.staff.sub)))
    return res.status(403).json({ error: "Only a Super Admin can assign the Super Admin role." });
  const roleExists = await pool.query(
    "SELECT role_key FROM staff_roles WHERE role_key=ANY($1::text[])",
    [roleKeys],
  );
  if (roleExists.rowCount !== roleKeys.length)
    return res.status(400).json({ error: "Select one or more configured staff roles." });
  const legacyRole = ["admin", "ops_manager", "clerk", "finance"].find((role) => roleKeys.includes(role)) || "clerk";
  const hash = await argon2.hash(b.password);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = await client.query(
      "INSERT INTO staff_users(email,name,password_hash,role) VALUES ($1,$2,$3,$4) RETURNING id",
      [b.email,b.name,hash,legacyRole],
    );
    for (const roleKey of roleKeys)
      await client.query(
        "INSERT INTO staff_user_roles(staff_user_id,role_key) VALUES ($1,$2)",
        [created.rows[0].id, roleKey],
      );
    await client.query("COMMIT");
    await audit("staff", req.staff.sub, "staff_user.create", created.rows[0].id, { role_keys: roleKeys });
    res.status(201).json({ id: created.rows[0].id, message: "Staff account created." });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.put("/users/:id", legacyAdminOnly, h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const b = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()).optional(),
    active: z.boolean().optional(),
    role_keys: z.array(z.string().trim().min(1).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/)).min(1).max(20).optional(),
    password: z.string().min(12).max(128).optional(),
  }).refine((value) => Object.keys(value).length > 0, "Provide at least one account field").parse(req.body);
  if (id === req.staff.sub && b.active === false)
    return res.status(409).json({ error: "You cannot deactivate your own staff account." });
  if (b.role_keys) {
    const found = await pool.query("SELECT role_key FROM staff_roles WHERE role_key=ANY($1::text[])", [b.role_keys]);
    if (found.rowCount !== new Set(b.role_keys).size)
      return res.status(400).json({ error: "Select one or more configured staff roles." });
    if (b.role_keys.includes("admin") && !(await isSuperAdmin(req.staff.sub)))
      return res.status(403).json({ error: "Only a Super Admin can assign the Super Admin role." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(72419032)");
    const current = (await client.query(
      "SELECT id,name,email,active FROM staff_users WHERE id=$1 FOR UPDATE",
      [id],
    )).rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Staff account not found." });
    }
    current.role_keys = (await client.query(
      "SELECT role_key FROM staff_user_roles WHERE staff_user_id=$1",
      [id],
    )).rows.map((row) => row.role_key);
    const nextRoles = b.role_keys || current.role_keys;
    const removingLastAdmin = current.active && current.role_keys.includes("admin") &&
      (!nextRoles.includes("admin") || b.active === false);
    if (removingLastAdmin) {
      const activeAdmins = await client.query(
        `SELECT count(DISTINCT u.id)::int AS count FROM staff_users u
         JOIN staff_user_roles ur ON ur.staff_user_id=u.id
         WHERE u.active AND ur.role_key='admin'`,
      );
      if (activeAdmins.rows[0].count <= 1) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "At least one active Super Admin must remain." });
      }
    }
    const legacyRole = ["admin", "ops_manager", "clerk", "finance"].find((role) => nextRoles.includes(role)) || "clerk";
    const passwordHash = b.password ? await argon2.hash(b.password) : null;
    await client.query(
      `UPDATE staff_users SET name=coalesce($2,name),email=coalesce($3,email),
         active=coalesce($4,active),role=$5,
         password_hash=coalesce($6,password_hash),failed_logins=CASE WHEN $6::text IS NULL THEN failed_logins ELSE 0 END,
         locked_until=CASE WHEN $6::text IS NULL THEN locked_until ELSE NULL END
       WHERE id=$1`,
      [id,b.name || null,b.email || null,b.active ?? null,legacyRole,passwordHash],
    );
    if (b.role_keys) {
      await client.query("DELETE FROM staff_user_roles WHERE staff_user_id=$1", [id]);
      for (const roleKey of [...new Set(b.role_keys)])
        await client.query("INSERT INTO staff_user_roles(staff_user_id,role_key) VALUES ($1,$2)", [id,roleKey]);
    }
    await client.query("COMMIT");
    await audit("staff", req.staff.sub, "staff_user.update", id, {
      changed_fields: Object.keys(b).filter((key) => key !== "password"),
      role_keys: b.role_keys,
    });
    res.json({ ok: true });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.delete("/users/:id", legacyAdminOnly, h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  if (id === req.staff.sub)
    return res.status(409).json({ error: "You cannot deactivate your own staff account." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(72419032)");
    const target = await client.query(
      "SELECT id,active FROM staff_users WHERE id=$1 FOR UPDATE",
      [id],
    );
    if (!target.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Staff account not found." });
    }
    const isAdmin = await client.query(
      "SELECT 1 FROM staff_user_roles WHERE staff_user_id=$1 AND role_key='admin'",
      [id],
    );
    if (target.rows[0].active && isAdmin.rowCount) {
      const count = await client.query(
        `SELECT count(DISTINCT u.id)::int AS count FROM staff_users u
         JOIN staff_user_roles ur ON ur.staff_user_id=u.id
         WHERE u.active AND ur.role_key='admin'`,
      );
      if (count.rows[0].count <= 1) {
        await client.query("ROLLBACK");
        return res.status(409).json({ error: "At least one active Super Admin must remain." });
      }
    }
    await client.query("UPDATE staff_users SET active=false WHERE id=$1", [id]);
    await client.query("COMMIT");
    await audit("staff", req.staff.sub, "staff_user.deactivate", id);
    res.json({ ok: true, active: false });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.get("/permissions", legacyAdminOnly, h(async (_req, res) => {
  res.json((await pool.query("SELECT permission_key,description FROM staff_permissions ORDER BY permission_key")).rows);
}));
staff.get("/roles", legacyAdminOnly, h(async (_req, res) => {
  res.json((await pool.query(
    `SELECT r.role_key,r.name,r.built_in,
       coalesce(array_agg(rp.permission_key) FILTER (WHERE rp.permission_key IS NOT NULL), '{}') AS permissions,
       (SELECT count(*)::int FROM staff_user_roles ur WHERE ur.role_key=r.role_key) AS staff_count
     FROM staff_roles r LEFT JOIN staff_role_permissions rp ON rp.role_key=r.role_key
     GROUP BY r.role_key ORDER BY r.built_in DESC,r.name`,
  )).rows);
}));
staff.post("/roles", legacyAdminOnly, h(async (req, res) => {
  const b = z.object({
    role_key: z.string().trim().min(2).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/),
    name: z.string().trim().min(2).max(80),
    permissions: z.array(z.string().trim().min(1).max(100)).max(100),
  }).parse(req.body);
  const permissions = [...new Set([...b.permissions, "staff.access"])];
  const found = await pool.query("SELECT permission_key FROM staff_permissions WHERE permission_key=ANY($1::text[])", [permissions]);
  if (found.rowCount !== permissions.length)
    return res.status(400).json({ error: "One or more permissions are not available." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO staff_roles(role_key,name) VALUES ($1,$2)", [b.role_key,b.name]);
    for (const permission of permissions)
      await client.query("INSERT INTO staff_role_permissions(role_key,permission_key) VALUES ($1,$2)", [b.role_key,permission]);
    await client.query("COMMIT");
    await audit("staff", req.staff.sub, "staff_role.create", b.role_key, { permissions });
    res.status(201).json({ role_key: b.role_key, name: b.name, permissions });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.put("/roles/:roleKey", legacyAdminOnly, h(async (req, res) => {
  const roleKey = z.string().trim().min(2).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/).parse(req.params.roleKey);
  const b = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    permissions: z.array(z.string().trim().min(1).max(100)).max(100),
  }).parse(req.body);
  const permissions = [...new Set([...b.permissions, "staff.access"])];
  const found = await pool.query("SELECT permission_key FROM staff_permissions WHERE permission_key=ANY($1::text[])", [permissions]);
  if (found.rowCount !== permissions.length)
    return res.status(400).json({ error: "One or more permissions are not available." });
  if (roleKey === "admin" &&
      !["staff.access", "staff.users.manage", "staff.roles.manage"].every((key) => permissions.includes(key)))
    return res.status(400).json({ error: "The Super Admin role must retain access to manage staff users and roles." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const current = (await client.query("SELECT built_in FROM staff_roles WHERE role_key=$1 FOR UPDATE", [roleKey])).rows[0];
    if (!current) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Staff role not found." });
    }
    if (current.built_in && b.name) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Built-in role names cannot be changed." });
    }
    if (b.name) await client.query("UPDATE staff_roles SET name=$2 WHERE role_key=$1", [roleKey,b.name]);
    await client.query("DELETE FROM staff_role_permissions WHERE role_key=$1", [roleKey]);
    for (const permission of permissions)
      await client.query("INSERT INTO staff_role_permissions(role_key,permission_key) VALUES ($1,$2)", [roleKey,permission]);
    await client.query("COMMIT");
    await audit("staff", req.staff.sub, "staff_role.update", roleKey, { permissions });
    res.json({ ok: true, role_key: roleKey, permissions });
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));
staff.delete("/roles/:roleKey", legacyAdminOnly, h(async (req, res) => {
  const roleKey = z.string().trim().min(2).max(60).regex(/^[a-z0-9][a-z0-9_-]*$/).parse(req.params.roleKey);
  const role = (await pool.query("SELECT built_in FROM staff_roles WHERE role_key=$1", [roleKey])).rows[0];
  if (!role) return res.status(404).json({ error: "Staff role not found." });
  if (role.built_in) return res.status(409).json({ error: "Built-in roles cannot be deleted." });
  const assigned = await pool.query("SELECT 1 FROM staff_user_roles WHERE role_key=$1 LIMIT 1", [roleKey]);
  if (assigned.rowCount) return res.status(409).json({ error: "Remove this role from staff accounts before deleting it." });
  await pool.query("DELETE FROM staff_roles WHERE role_key=$1", [roleKey]);
  await audit("staff", req.staff.sub, "staff_role.delete", roleKey);
  res.json({ ok: true });
}));
staff.get("/workflow-settings", legacyAdminOnly, h(async (_req, res) => {
  res.json((await pool.query(
    "SELECT workflow_key,name,step_count,steps,updated_by,updated_at FROM workflow_settings ORDER BY workflow_key",
  )).rows);
}));
staff.put("/workflow-settings", legacyAdminOnly, h(async (req, res) => {
  const b = workflowSettingsSchema.parse(req.body);
  const steps = b.steps.map((label, index) => ({ step: index + 1, label, enabled: true }));
  const result = await pool.query(
    `INSERT INTO workflow_settings(workflow_key,name,step_count,steps,updated_by)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (workflow_key) DO UPDATE SET name=EXCLUDED.name,step_count=EXCLUDED.step_count,
       steps=EXCLUDED.steps,updated_by=EXCLUDED.updated_by,updated_at=now()
     RETURNING workflow_key,name,step_count,steps,updated_at`,
    [b.workflow_key,b.name,steps.length,steps,req.staff.sub],
  );
  await audit("staff", req.staff.sub, "workflow_settings.update", b.workflow_key, {
    step_count: steps.length,
  });
  res.json(result.rows[0]);
}));
staff.get("/audit-logs", legacyAdminOnly, h(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(1000).default(250).parse(req.query.limit);
  const result = await pool.query(
    `SELECT id,actor_type,actor_id,action,target,meta,at
     FROM audit_logs ORDER BY at DESC,id DESC LIMIT $1`,
    [limit],
  );
  res.json({ rows: result.rows, count: result.rowCount });
}));
staff.post("/portal-preview/start", need("admin", "ops_manager"), h(async (req, res) => {
  const { entity_id } = z.object({ entity_id: z.string().uuid() }).parse(req.body);
  const entity = (await pool.query(
    `SELECT e.id,e.code,e.name,e.role
     FROM entities e
     WHERE e.id=$1 AND e.active
       AND (e.role='customer' OR EXISTS(
         SELECT 1 FROM entity_role_assignments era
         WHERE era.entity_id=e.id AND era.role_key='customer'
       ))`,
    [entity_id],
  )).rows[0];
  if (!entity) return res.status(404).json({ error: "Active customer entity not found." });
  const session = (await pool.query(
    "INSERT INTO portal_preview_sessions(staff_user_id,entity_id) VALUES ($1,$2) RETURNING id,started_at",
    [req.staff.sub,entity.id],
  )).rows[0];
  await previewAudit(session.id, req.staff.sub, entity.id, "start");
  res.status(201).json({ ...session, entity });
}));
staff.get("/portal-agreements", need("admin", "ops_manager"), h(async (req,res)=>{
  const entityId = z.string().uuid().optional().parse(req.query.entity_id);
  const status = z.enum(["draft","active","expired","terminated"]).optional().parse(req.query.status);
  const result = await pool.query(
    `SELECT a.id,a.entity_id,e.name AS entity_name,a.agreement_no,a.title,a.category,
        a.currency,a.effective_from,a.effective_to,a.status,a.created_at
     FROM portal_agreements a JOIN entities e ON e.id=a.entity_id
     WHERE ($1::uuid IS NULL OR a.entity_id=$1)
       AND ($2::text IS NULL OR a.status=$2)
     ORDER BY a.effective_from DESC,a.agreement_no`,
    [entityId || null,status || null],
  );
  res.json(result.rows);
}));
staff.post("/portal-agreements", need("admin", "ops_manager"), h(async (req,res)=>{
  const b = portalAgreementCreateSchema.parse(req.body);
  const result = await pool.query(
    `INSERT INTO portal_agreements
      (entity_id,agreement_no,title,category,currency,effective_from,effective_to,status,created_by)
     SELECT e.id,$2,$3,$4,$5,$6,$7,$8,$9
     FROM entities e
     WHERE e.id=$1 AND e.active
       AND (e.role='customer' OR EXISTS (
         SELECT 1 FROM entity_role_assignments era
         WHERE era.entity_id=e.id AND era.role_key='customer'
       ))
     RETURNING *`,
    [b.entity_id,b.agreement_no,b.title,b.category,b.currency,b.effective_from,b.effective_to || null,b.status,req.staff.sub],
  );
  if (!result.rowCount) return res.status(400).json({error:"Agreement must belong to an active customer"});
  await audit("staff",req.staff.sub,"portal.agreement.create",result.rows[0].id,{entity_id:b.entity_id,status:b.status});
  res.status(201).json(result.rows[0]);
}));
staff.patch("/portal-agreements/:id", need("admin", "ops_manager"), h(async (req,res)=>{
  const id = uuid.parse(req.params.id);
  const { status } = portalAgreementStatusSchema.parse(req.body);
  const result = await pool.query(
    `UPDATE portal_agreements SET status=$2,updated_at=now()
     WHERE id=$1 RETURNING id,entity_id,agreement_no,status`,
    [id,status],
  );
  if (!result.rowCount) return res.status(404).json({error:"Agreement not found"});
  await audit("staff",req.staff.sub,"portal.agreement.status",id,{status});
  res.json(result.rows[0]);
}));
staff.get("/portal-preview/:id", need("admin", "ops_manager"), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const session = (await pool.query(
    `SELECT s.id,s.entity_id,s.started_at,s.ended_at,e.code,e.name,e.role
     FROM portal_preview_sessions s JOIN entities e ON e.id=s.entity_id
     WHERE s.id=$1 AND s.staff_user_id=$2 AND s.ended_at IS NULL`,
    [id,req.staff.sub],
  )).rows[0];
  if (!session) return res.status(404).json({ error: "Active preview session not found." });
  const previewData = await asPortal(session.entity_id, async (c) => {
    const files = await c.query(
      `SELECT f.id,f.ref,f.file_type,f.workflow,f.bl_no,f.route,f.carrier,f.vessel,f.commodity,
          f.stage,f.status,f.eta,f.opened_at,st.name AS stage_name
       FROM job_files f JOIN milestone_stages st ON st.code=f.stage
       WHERE f.customer_id=$1 ORDER BY f.opened_at DESC LIMIT 500`,
      [session.entity_id],
    );
    const fileIds = files.rows.map((file) => file.id);
    const [workOrders, events, documents, invoices] = fileIds.length
      ? await Promise.all([
          c.query("SELECT id,file_id,container_no,size_type,stage FROM work_orders WHERE file_id=ANY($1::uuid[]) ORDER BY id", [fileIds]),
          c.query(
            `SELECT te.id,te.file_id,st.name AS stage,te.public_note,te.occurred_at
             FROM tracking_events te
             LEFT JOIN milestone_stages st ON st.code=te.stage
             WHERE te.file_id=ANY($1::uuid[]) AND te.visible_to_client
             ORDER BY te.occurred_at DESC`,
            [fileIds],
          ),
          c.query(
            `SELECT d.id,d.file_id,d.kind,d.filename,d.created_at,
                r.document_type,r.reference_no,
                coalesce(r.issue_date,d.created_at::date) AS issue_date,
                coalesce(r.status,'verified') AS verification
             FROM documents d
             LEFT JOIN LATERAL (
               SELECT document_type,reference_no,issue_date,status
               FROM operations_document_register
               WHERE document_id=d.id
               ORDER BY created_at DESC
               LIMIT 1
             ) r ON true
             WHERE d.file_id=ANY($1::uuid[]) AND d.visible_to_client
             ORDER BY d.created_at DESC`,
            [fileIds],
          ),
          c.query("SELECT id,number,file_id,amount,currency,due_date,status,issued_at FROM invoices WHERE customer_id=$1 AND status IN ('issued','paid','overdue') ORDER BY issued_at DESC", [session.entity_id]),
        ])
      : [{ rows: [] }, { rows: [] }, { rows: [] }, { rows: [] }];
    const agreements = await c.query(
      `SELECT agreement_no,title,category,currency,effective_from,effective_to,status
       FROM portal_agreements WHERE entity_id=$1 AND status<>'draft'
       ORDER BY effective_from DESC`,
      [session.entity_id],
    );
    return { files: files.rows, work_orders: workOrders.rows, events: events.rows, documents: documents.rows, invoices: invoices.rows, agreements: agreements.rows };
  });
  await previewAudit(id, req.staff.sub, session.entity_id, "read", {
    files: previewData.files.length,
    work_orders: previewData.work_orders.length,
    events: previewData.events.length,
    documents: previewData.documents.length,
    invoices: previewData.invoices.length,
    agreements: previewData.agreements.length,
  });
  res.json({
    preview: { id: session.id, started_at: session.started_at, banner: `Read-only portal preview for ${session.name}` },
    entity: { code: session.code, name: session.name, role: session.role },
    ...previewData,
  });
}));
staff.post("/portal-preview/:id/stop", need("admin", "ops_manager"), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const result = await pool.query(
    `UPDATE portal_preview_sessions SET ended_at=now()
     WHERE id=$1 AND staff_user_id=$2 AND ended_at IS NULL
     RETURNING id,entity_id,ended_at`,
    [id,req.staff.sub],
  );
  if (!result.rowCount) return res.status(404).json({ error: "Active preview session not found." });
  await previewAudit(id, req.staff.sub, result.rows[0].entity_id, "stop");
  res.json({ ok: true, ended_at: result.rows[0].ended_at });
}));
staff.post(
  "/portal-users",
  limiter(10, 60),
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const b = z
      .object({
        name: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(200).transform((value) => value.toLowerCase()),
        phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/),
        company: z.string().trim().min(2).max(160),
        client_type: z.string().trim().min(2).max(80),
      })
      .parse(req.body);
    if (!mailer || !smsReady())
      return res.status(503).json({ error: "Client invitation requires working email (SMTP) and SMS (Twilio) delivery." });
    const passwordHash = await argon2.hash(rand());
    const created = await pool.query(
      `INSERT INTO portal_users(email,name,phone,company_requested,client_type_requested,password_hash,password_setup_pending)
       VALUES ($1,$2,$3,$4,$5,$6,true)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [b.email, b.name, b.phone, b.company, b.client_type, passwordHash],
    );
    if (!created.rows[0])
      return res.status(409).json({ error: "A client account already exists for that email address." });
    const userId = created.rows[0].id;
    const deliveries = await Promise.allSettled([
      sendVerificationEmail(userId, b.email, { invitation: true }),
      sendSmsCode(b.phone),
    ]);
    const failed = deliveries
      .map((result, index) => ({ result, channel: index === 0 ? "email" : "SMS" }))
      .filter(({ result }) => result.status === "rejected");
    if (failed.length) {
      console.error(
        "Client invitation delivery failed:",
        failed.map(({ channel, result }) => `${channel}: ${result.reason.message}`).join("; "),
      );
      await audit("staff", req.staff.sub, "portal_user.invitation_delivery_failed", userId, {
        outcome: "delivery_failed",
        channels: failed.map(({ channel }) => channel),
      });
      return res.status(503).json({
        error: "The client account was created, but one or more invitation messages could not be sent. Use Resend missing checks in Portal approvals.",
      });
    }
    await audit("staff", req.staff.sub, "portal_user.invited", userId, {
      email: b.email,
      outcome: "success",
    });
    res.status(201).json({
      ok: true,
      message: "Client invitation sent by email and SMS. The client must set a password, verify their phone, and wait for approval.",
    });
  }),
);
staff.get(
  "/portal-users",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const s = z
      .enum(["pending", "active", "suspended"])
      .default("pending")
      .parse(req.query.status);
    res.json(
      (
        await pool.query(
          "SELECT id,name,email,phone,company_requested,client_type_requested,terms_accepted_at,status,email_verified_at,phone_verified_at,password_setup_pending,created_at FROM portal_users WHERE status=$1 ORDER BY created_at",
          [s],
        )
      ).rows,
    );
  }),
);
staff.post("/portal-users/:id/resend-verification", need("admin", "ops_manager"), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const user = (await pool.query("SELECT id,email,phone,email_verified_at,phone_verified_at,password_setup_pending FROM portal_users WHERE id=$1", [id])).rows[0];
  if (!user) return res.status(404).json({ error: "Portal account not found" });
  const sent = [];
  if (!user.email_verified_at) { await sendVerificationEmail(user.id, user.email, { invitation: user.password_setup_pending }); sent.push("email"); }
  if (!user.phone_verified_at) { await sendSmsCode(user.phone); sent.push("SMS"); }
  await audit("staff", req.staff.sub, "portal_user.verification_resend", id, { sent });
  res.json({ ok: true, message: sent.length ? `Verification resent by ${sent.join(" and ")}.` : "Both verification checks are complete." });
}));
staff.post(
  "/portal-users/:id/approve",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id),
      { entity_id } = z
        .object({ entity_id: z.string().uuid() })
        .parse(req.body);
    const r = await pool.query(
      `UPDATE portal_users SET status='active', entity_id=$2, approved_by=$3 WHERE id=$1 AND email_verified_at IS NOT NULL AND phone_verified_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM entities e WHERE e.id=$2 AND e.role='customer' AND e.active) RETURNING email`,
      [id, entity_id, req.staff.sub],
    );
    if (!r.rows[0])
      return res
        .status(400)
        .json({ error: "Verify the email and phone number before approving this account." });
    await audit("staff", req.staff.sub, "portal_user.approve", id, {
      entity_id,
    });
    mail(
      r.rows[0].email,
      "Your Alkabar Oasis portal is active",
      `You can now sign in: ${SITE_URL}/portal/#login`,
    ).catch(console.error);
    res.json({ ok: true });
  }),
);
staff.post(
  "/portal-users/:id/suspend",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id);
    await pool.query(`UPDATE portal_users SET status='suspended' WHERE id=$1`, [
      id,
    ]);
    await pool.query(
      "UPDATE refresh_tokens SET revoked_at = now() WHERE portal_user_id=$1 AND revoked_at IS NULL",
      [id],
    );
    await audit("staff", req.staff.sub, "portal_user.suspend", id);
    res.json({ ok: true });
  }),
);

staff.post(
  "/files/:id/events",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const b = z
      .object({
        stage: z.number().int().min(0).max(6),
        public_note: z.string().max(500).optional(),
        internal_note: z.string().max(1000).optional(),
        visible_to_client: z.boolean().default(true),
      })
      .parse(req.body);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        "INSERT INTO tracking_events(file_id,stage,public_note,internal_note,visible_to_client,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
        [
          id,
          b.stage,
          b.public_note,
          b.internal_note,
          b.visible_to_client,
          req.staff.sub,
        ],
      );
      const f = await c.query(
        `UPDATE job_files SET stage=$2, status = CASE WHEN $2 = 6 THEN 'completed' ELSE status END WHERE id=$1 RETURNING ref`,
        [id, b.stage],
      );
      if (!f.rows[0]) {
        await c.query("ROLLBACK");
        return res.status(404).json({ error: "File not found" });
      }
      await c.query("COMMIT");
      await audit("staff", req.staff.sub, "file.event", f.rows[0].ref, b);
      // Stage 4 hook: notify the customer by email/WhatsApp when visible_to_client
      res.status(201).json({ ok: true });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }),
);

staff.put(
  "/trips/:id/location",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const b = z
      .object({
        last_location_text: z.string().max(160),
        last_lat: z.number().min(-90).max(90).optional(),
        last_lng: z.number().min(-180).max(180).optional(),
        progress_pct: z.number().int().min(0).max(100),
        status: z.enum([
          "assigned",
          "loaded",
          "on_road",
          "at_border",
          "delivered",
        ]),
      })
      .parse(req.body);
    const r = await pool.query(
      `UPDATE trips SET last_location_text=$2,last_lat=$3,last_lng=$4,progress_pct=$5,status=$6,last_ping_at=now() WHERE id=$1 RETURNING id`,
      [
        uuid.parse(req.params.id),
        b.last_location_text,
        b.last_lat,
        b.last_lng,
        b.progress_pct,
        b.status,
      ],
    );
    r.rows[0]
      ? res.json({ ok: true })
      : res.status(404).json({ error: "Trip not found" });
  }),
);

staff.get(
  "/leads",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const status = crmLeadStatusSchema.optional().parse(req.query.status);
    const source = z.string().trim().max(80).optional().parse(req.query.source);
    const search = `%${z.string().trim().max(100).default("").parse(req.query.search)}%`;
    res.json((await pool.query(
      `SELECT l.*,u.name AS assigned_name FROM leads l LEFT JOIN staff_users u ON u.id=l.assigned_to
       WHERE ($1::text IS NULL OR l.status=$1) AND ($2::text IS NULL OR l.source=$2)
       AND (coalesce(l.company,'') ILIKE $3 OR coalesce(l.contact,'') ILIKE $3 OR coalesce(l.email,'') ILIKE $3)
       ORDER BY l.created_at DESC LIMIT 500`,
      [status || null, source || null, search],
    )).rows);
  }),
);
staff.post("/leads", need("admin", "ops_manager"), h(async (req, res) => {
  const b = crmLeadCreateSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO leads(company,contact,email,phone,message,source,estimated_value,assigned_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [b.company || null, b.contact, b.email || null, b.phone || null, b.message || null, b.source, b.estimated_value, b.assigned_to || null],
  );
  await audit("staff", req.staff.sub, "lead.create", r.rows[0].id, { source: b.source });
  res.status(201).json(r.rows[0]);
}));
staff.patch("/leads/:id", need("admin", "ops_manager"), h(async (req, res) => {
  const b = crmLeadUpdateSchema.parse(req.body);
  const id = uuid.parse(req.params.id);
  const r = await pool.query("UPDATE leads SET status=coalesce($2,status), estimated_value=coalesce($3,estimated_value), assigned_to=CASE WHEN $4 THEN $5 ELSE assigned_to END WHERE id=$1 RETURNING id", [id, b.status || null, b.estimated_value ?? null, Object.hasOwn(b,"assigned_to"), b.assigned_to || null]);
  if (!r.rowCount) return res.status(404).json({ error: "Lead not found" });
  await audit("staff", req.staff.sub, "lead.update", req.params.id, b);
  res.json({ ok: true });
}));
staff.post("/leads/:id/convert", need("admin", "ops_manager"), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const lead = (await c.query("SELECT * FROM leads WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!lead) {
      await c.query("ROLLBACK");
      return res.status(404).json({ error: "Lead not found" });
    }
    if (lead.converted_entity_id) {
      await c.query("ROLLBACK");
      const entity = (await pool.query("SELECT id,code,name FROM entities WHERE id=$1", [lead.converted_entity_id])).rows[0];
      return res.json({ ok: true, entity, already_converted: true });
    }
    const name = (lead.company || lead.contact || "").trim();
    if (name.length < 2) {
      await c.query("ROLLBACK");
      return res.status(422).json({ error: "A company or contact name is required to convert this lead." });
    }
    const entity = (await c.query(
      `INSERT INTO entities(code,name,role,contact_name,email,phone,currency,active)
       VALUES ('ENT-' || lpad(nextval('entity_seq')::text, 4, '0'),$1,'customer',$2,$3,$4,'USD',true)
       RETURNING id,code,name`,
      [name, lead.contact || null, lead.email || null, lead.phone || null],
    )).rows[0];
    await c.query(
      `INSERT INTO entity_role_assignments(entity_id,role_key)
       VALUES ($1,'customer') ON CONFLICT DO NOTHING`,
      [entity.id],
    );
    await c.query(
      `UPDATE leads SET status='Won',converted_entity_id=$2,converted_at=coalesce(converted_at,now())
       WHERE id=$1`,
      [id, entity.id],
    );
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "lead.convert", id, { entity_id: entity.id, entity_code: entity.code });
    res.status(201).json({ ok: true, entity, already_converted: false });
  } catch (error) {
    await c.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    c.release();
  }
}));
staff.get(
  "/quotes",
  need(),
  h(async (req, res) => {
    const status = z
      .enum([
        "requested",
        "sent",
        "accepted",
        "declined",
        "converted",
        "expired",
      ])
      .optional()
      .parse(req.query.status);
    const r = await pool.query(
      `SELECT q.*,e.name AS customer,s.title AS service,
      coalesce(sum(l.rate*l.qty),0)::numeric(14,2) AS total,
      coalesce(jsonb_agg(jsonb_build_object('id',l.id,'description',l.description,'qty',l.qty,'rate',l.rate) ORDER BY l.sort) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines,
      f.id AS file_id,f.ref AS file_ref
    FROM quotes q JOIN entities e ON e.id=q.customer_id LEFT JOIN services s ON s.id=q.service_id LEFT JOIN quote_lines l ON l.quote_id=q.id LEFT JOIN job_files f ON f.quote_id=q.id
    WHERE ($1::quote_status IS NULL OR q.status=$1) GROUP BY q.id,e.name,s.title,f.id,f.ref ORDER BY q.created_at DESC LIMIT 300`,
      [status || null],
    );
    res.json(r.rows);
  }),
);
staff.post(
  "/quotes/:id/offer",
  need("admin", "ops_manager", "finance"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id),
      b = z
        .object({
          currency: z.enum(["KES", "USD"]),
          valid_until: z.string().date().optional(),
          notes: z.string().max(2000).optional(),
          lines: z
            .array(
              z.object({
                description: z.string().min(2).max(160),
                qty: z.number().positive(),
                rate: z.number().min(0),
              }),
            )
            .min(1)
            .max(40),
        })
        .parse(req.body);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const q = (
        await c.query(
          `SELECT status,number FROM quotes WHERE id=$1 FOR UPDATE`,
          [id],
        )
      ).rows[0];
      if (!q || !["requested", "sent"].includes(q.status)) {
        await c.query("ROLLBACK");
        return res
          .status(409)
          .json({ error: "Only open quote requests can be priced" });
      }
      await c.query("DELETE FROM quote_lines WHERE quote_id=$1", [id]);
      for (const [sort, line] of b.lines.entries())
        await c.query(
          "INSERT INTO quote_lines(quote_id,description,qty,rate,sort) VALUES ($1,$2,$3,$4,$5)",
          [id, line.description, line.qty, line.rate, sort],
        );
      await c.query(
        `UPDATE quotes SET status='sent',currency=$2,valid_until=$3,notes=$4,sent_at=now() WHERE id=$1`,
        [id, b.currency, b.valid_until || null, b.notes || null],
      );
      await c.query("COMMIT");
      await audit("staff", req.staff.sub, "quote.send", q.number, {
        currency: b.currency,
        lines: b.lines.length,
      });
      const recipient = (
        await pool.query(
          "SELECT u.email FROM portal_users u JOIN quotes q ON q.requested_by=u.id WHERE q.id=$1",
          [id],
        )
      ).rows[0]?.email;
      if (recipient)
        mail(
          recipient,
          `Your quote ${q.number} is ready`,
          `Sign in to your Alkabar Oasis client portal to review and respond.`,
        ).catch(console.error);
      res.json({ ok: true });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }),
);
staff.post(
  "/quotes/:id/convert",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id),
      c = await pool.connect();
    try {
      await c.query("BEGIN");
      const q = (
        await c.query(`SELECT * FROM quotes WHERE id=$1 FOR UPDATE`, [id])
      ).rows[0];
      if (!q || q.status !== "accepted") {
        await c.query("ROLLBACK");
        return res
          .status(409)
          .json({ error: "Only an accepted quote can become a job" });
      }
      const exists = (
        await c.query("SELECT id,ref FROM job_files WHERE quote_id=$1", [id])
      ).rows[0];
      if (exists) {
        await c.query("ROLLBACK");
        return res
          .status(409)
          .json({ error: `Already converted to ${exists.ref}` });
      }
      const route = `${q.origin} → ${q.destination}`;
      const f = (
        await c.query(
          `INSERT INTO job_files(ref,file_type,customer_id,route,commodity,quote_id,clerk_id)
      VALUES (next_file_ref($1::file_type),$1,$2,$3,$4,$5,$6) RETURNING id,ref`,
          [q.file_type, q.customer_id, route, q.commodity, id, req.staff.sub],
        )
      ).rows[0];
      await c.query(
        `INSERT INTO tracking_events(file_id,stage,public_note,created_by) VALUES ($1,0,$2,$3)`,
        [f.id, `Job opened from accepted quote ${q.number}`, req.staff.sub],
      );
      await c.query(
        `UPDATE quotes SET status='converted',converted_at=now() WHERE id=$1`,
        [id],
      );
      await c.query("COMMIT");
      await audit("staff", req.staff.sub, "quote.convert", q.number, {
        file_ref: f.ref,
      });
      res.status(201).json(f);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }),
);
staff.get(
  "/entities/summary",
  need(),
  h(async (_req, res) => {
    res.json(await getEntityManagementSummary(pool));
  }),
);
staff.get(
  "/entities",
  need(),
  h(async (req, res) => {
    const filters = entityListFilterSchema.parse(req.query);
    const role = filters.role;
    const search = `%${filters.search}%`;
    const active = filters.active;
    const page = z.coerce.number().int().min(1).default(1).parse(req.query.page);
    const limit = z.coerce.number().int().min(1).max(100).default(50).parse(req.query.limit);
    const offset = (page - 1) * limit;
    const r = await pool.query(
      `WITH filtered AS (
         SELECT e.*
         FROM entities e
         WHERE ($1::text IS NULL
                OR ($1='other' AND (e.role::text IN ('other','supplier','intermediary')
                    OR EXISTS(SELECT 1 FROM entity_role_assignments era
                              WHERE era.entity_id=e.id AND era.role_key IN ('other','supplier','intermediary'))))
                OR ($1<>'other' AND (e.role::text=$1
                    OR EXISTS(SELECT 1 FROM entity_role_assignments era
                              WHERE era.entity_id=e.id AND era.role_key=$1::text))))
           AND ($2::boolean IS NULL OR e.active=$2)
           AND ($6::text IS NULL OR e.country=$6)
           AND ($7::text IS NULL OR e.credit_standing=$7)
           AND ($8::text IS NULL OR e.finance_approval_status=$8)
           AND (e.name ILIKE $3 OR e.code ILIKE $3 OR coalesce(e.contact_name,'') ILIKE $3
                OR coalesce(e.email::text,'') ILIKE $3 OR coalesce(e.tin,'') ILIKE $3
                OR coalesce(e.pin,'') ILIKE $3 OR coalesce(e.gl_account,'') ILIKE $3)
       )
       SELECT f.id,f.code,f.name,f.role,f.country,f.tin,f.pin,f.contact_name,e.email,e.phone,
              f.currency,f.credit_limit,f.credit_standing,f.payment_terms,f.gl_account,f.profit_center,
              f.corridors_routes,f.scac,f.line_registration,
              CASE WHEN $9::boolean THEN f.operating_bank_account ELSE NULL END AS operating_bank_account,
              f.finance_approval_status,f.finance_approved_by,f.finance_approved_at,f.active,
              EXISTS(SELECT 1 FROM portal_users u WHERE u.entity_id=f.id AND u.status='active') AS portal_access,
              COALESCE((SELECT jsonb_agg(jsonb_build_object('role_key',er.role_key,'name',er.name,'built_in',er.built_in) ORDER BY er.name)
                         FROM entity_role_assignments era JOIN entity_roles er ON er.role_key=era.role_key
                         WHERE era.entity_id=f.id), '[]'::jsonb) AS roles
       FROM filtered f
       JOIN entities e ON e.id=f.id
       ORDER BY f.name
       LIMIT $4 OFFSET $5`,
      [role || null, active === undefined ? null : active === "true", search, limit, offset,
        filters.country || null,filters.credit_standing || null,filters.finance_approval_status || null,
        canViewEntityBankAccount(req)],
    );
    const count = await pool.query(
      `SELECT count(*)::int AS count
       FROM entities e
       WHERE ($1::text IS NULL
              OR ($1='other' AND (e.role::text IN ('other','supplier','intermediary')
                  OR EXISTS(SELECT 1 FROM entity_role_assignments era
                            WHERE era.entity_id=e.id AND era.role_key IN ('other','supplier','intermediary'))))
              OR ($1<>'other' AND (e.role::text=$1
                  OR EXISTS(SELECT 1 FROM entity_role_assignments era
                            WHERE era.entity_id=e.id AND era.role_key=$1::text))))
         AND ($2::boolean IS NULL OR e.active=$2)
         AND ($4::text IS NULL OR e.country=$4)
         AND ($5::text IS NULL OR e.credit_standing=$5)
         AND ($6::text IS NULL OR e.finance_approval_status=$6)
         AND (e.name ILIKE $3 OR e.code ILIKE $3 OR coalesce(e.contact_name,'') ILIKE $3
              OR coalesce(e.email::text,'') ILIKE $3 OR coalesce(e.tin,'') ILIKE $3
              OR coalesce(e.pin,'') ILIKE $3 OR coalesce(e.gl_account,'') ILIKE $3)`,
      [role || null, active === undefined ? null : active === "true", search,
        filters.country || null,filters.credit_standing || null,filters.finance_approval_status || null],
    );
    res.set("X-Total-Count", String(count.rows[0].count));
    res.json(r.rows);
  }),
);
staff.get("/entities/:id", need(), h(async (req, res) => {
  const r = await pool.query(
    `SELECT e.id,e.code,e.name,e.role,e.country,e.tin,e.pin,e.contact_name,e.email,e.phone,
       e.currency,e.credit_limit,e.credit_standing,e.payment_terms,e.gl_account,e.profit_center,
       e.corridors_routes,e.scac,e.line_registration,
       CASE WHEN $2::boolean THEN e.operating_bank_account ELSE NULL END AS operating_bank_account,
       e.finance_approval_status,e.finance_approved_by,e.finance_approved_at,e.active,
       EXISTS(SELECT 1 FROM portal_users u WHERE u.entity_id=e.id AND u.status='active') AS portal_access,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('role_key',er.role_key,'name',er.name,'built_in',er.built_in) ORDER BY er.name)
                  FROM entity_role_assignments era JOIN entity_roles er ON er.role_key=era.role_key
                  WHERE era.entity_id=e.id), '[]'::jsonb) AS roles
     FROM entities e WHERE e.id=$1`, [uuid.parse(req.params.id), canViewEntityBankAccount(req)]);
  if (!r.rowCount) return res.status(404).json({ error: "Entity not found" });
  res.json(r.rows[0]);
}));

staff.get(
  "/files",
  need(),
  h(async (req, res) => {
    const s = `%${z.string().trim().max(100).default("").parse(req.query.search)}%`;
    const workflow = z.string().trim().max(80).optional().parse(req.query.workflow);
    const fileType = z.enum(["IM", "EX", "TRANSIT", "TRANS", "TRANSPORT"]).optional().parse(req.query.file_type);
    const status = z.enum(["active", "completed", "closed"]).optional().parse(req.query.status);
    const clerkInput = z.string().max(64).optional().parse(req.query.clerk);
    const onlyUnassigned = clerkInput === "unassigned";
    const clerk = clerkInput === "me" ? req.staff.sub : clerkInput && clerkInput !== "unassigned" ? uuid.parse(clerkInput) : undefined;
    res.json(
      (
        await pool.query(
          `SELECT f.id,f.ref,f.file_type,f.bl_no,f.route,f.eta,f.stage,f.status,f.workflow,f.carrier,f.vessel,f.clerk_id,
             st.name AS stage_name,e.name AS customer,u.name AS clerk,
             (SELECT count(*)::int FROM work_orders w WHERE w.file_id=f.id) AS work_orders
           FROM job_files f JOIN entities e ON e.id=f.customer_id JOIN milestone_stages st ON st.code=f.stage
           LEFT JOIN staff_users u ON u.id=f.clerk_id
           WHERE (f.ref ILIKE $1 OR coalesce(f.bl_no,'') ILIKE $1 OR e.name ILIKE $1
             OR coalesce(f.carrier,'') ILIKE $1 OR coalesce(f.vessel,'') ILIKE $1
             OR EXISTS (SELECT 1 FROM work_orders w WHERE w.file_id=f.id AND w.container_no ILIKE $1))
             AND ($2::text IS NULL OR f.workflow=$2) AND ($3::file_type IS NULL OR f.file_type=$3)
             AND ($4::text IS NULL OR f.status=$4) AND ($5::uuid IS NULL OR f.clerk_id=$5)
             AND ($6::boolean IS NOT TRUE OR f.clerk_id IS NULL)
           ORDER BY f.opened_at DESC LIMIT 500`,
          [s, workflow || null, fileType || null, status || null, clerk || null, onlyUnassigned],
        )
      ).rows,
    );
  }),
);
staff.get("/files/options", need(), h(async (req, res) => {
  const [workflows, clerks] = await Promise.all([
    pool.query("SELECT DISTINCT workflow AS value FROM job_files WHERE workflow<>'' ORDER BY workflow"),
    pool.query("SELECT id,name FROM staff_users WHERE active ORDER BY name"),
  ]);
  const known = ["MBA-Uganda", "KLA-MSA", "MBA-Nairobi", "MBA-Kampala", "MBA-DR Congo", "MBA-MBA - UGANDA", "Unassigned"];
  res.json({ workflows: [...new Set([...known,...workflows.rows.map(x=>x.value)])].sort().map(value=>({value})), clerks: clerks.rows });
}));

staff.post(
  "/files",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const b = z
      .object({
        file_type: z.enum(["IM", "EX", "TRANSIT", "TRANS", "TRANSPORT"]),
        customer_id: z.string().uuid(),
        shipper_id: z.string().uuid().nullable().optional(),
        receiver_id: z.string().uuid().nullable().optional(),
        route: z.string().min(3).max(120),
        bl_no: z.string().max(40).optional(),
        commodity: z.string().max(120).optional(),
        eta: z.string().date().optional(),
        workflow: z.string().trim().min(2).max(80).default("MBA-Uganda"),
        carrier: z.string().trim().max(160).optional(),
        vessel: z.string().trim().max(120).optional(),
        work_orders: z.array(z.object({
          container_no: z.string().trim().max(20).optional().or(z.literal("")),
          size_type: z.string().trim().max(20).optional().or(z.literal("")),
        })).max(500).optional().default([]),
      })
      .parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
        `INSERT INTO job_files(ref,file_type,bl_no,customer_id,shipper_id,receiver_id,route,commodity,eta,clerk_id,workflow,carrier,vessel)
         VALUES (next_file_ref($1::file_type),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id, ref`,
        [
          b.file_type,
          b.bl_no || null,
          b.customer_id,
          b.shipper_id || null,
          b.receiver_id || null,
          b.route,
          b.commodity || null,
          b.eta || null,
          req.staff.sub,
          b.workflow,
          b.carrier || null,
          b.vessel || null,
        ],
      );
      const fileId = r.rows[0].id;
      for (const [index, workOrder] of b.work_orders.entries()) {
        const containerNo = workOrder.container_no?.trim();
        if (!containerNo) continue;
        await client.query(
          `INSERT INTO work_orders(file_id,wo_no,container_no,size_type)
           VALUES ($1,$2,$3,$4)`,
          [fileId, `WO-${index + 1}`, containerNo.toUpperCase(), workOrder.size_type || null],
        );
      }
      await client.query(
        `INSERT INTO tracking_events(file_id,stage,public_note,created_by) VALUES ($1,0,'File opened',$2)`,
        [fileId, req.staff.sub],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "file.create", r.rows[0].ref);
      res.status(201).json(r.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

staff.get(
  "/files/:id",
  need(),
  h(async (req, res) => {
    // full staff view: includes internal notes and costing
    const id = uuid.parse(req.params.id);
    const f = (
      await pool.query(
        "SELECT f.*, e.name AS customer FROM job_files f JOIN entities e ON e.id=f.customer_id WHERE f.id=$1",
        [id],
      )
    ).rows[0];
    if (!f) return res.status(404).json({ error: "Not found" });
    const q = (t) =>
      pool.query(`SELECT * FROM ${t} WHERE file_id=$1 ORDER BY 1`, [id]);
    const [containers, events, trips, documents, costs, invoices] =
      await Promise.all([
        q("work_orders"),
        q("tracking_events"),
        pool.query(
          `SELECT t.*,e.name AS transporter_name,e.contact_name AS transporter_contact_name,
                  e.email AS transporter_email,e.phone AS transporter_phone
             FROM trips t LEFT JOIN entities e ON e.id=t.transporter_id
            WHERE t.file_id=$1 ORDER BY t.id`,
          [id],
        ),
        q("documents"),
        q("cost_lines"),
        q("invoices"),
      ]);
    res.json({
      ...f,
      containers: containers.rows,
      events: events.rows,
      trips: trips.rows,
      documents: documents.rows,
      cost_lines: costs.rows,
      invoices: invoices.rows,
    });
  }),
);
staff.put("/files/:id", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const id=uuid.parse(req.params.id);
  const b=z.object({
    workflow:z.string().trim().min(2).max(80),
    route:z.string().trim().min(3).max(120),
    bl_no:z.string().trim().max(40).nullable().optional(),
    commodity:z.string().trim().max(120).nullable().optional(),
    eta:z.string().date().nullable().optional(),
    carrier:z.string().trim().max(160).nullable().optional(),
    vessel:z.string().trim().max(120).nullable().optional(),
    status:z.enum(["active","completed","closed"]),
    clerk_id:z.string().uuid().nullable(),
  }).parse(req.body);
  const r=await pool.query(
    `UPDATE job_files SET workflow=$2,route=$3,bl_no=$4,commodity=$5,eta=$6,carrier=$7,vessel=$8,status=$9,clerk_id=$10 WHERE id=$1 RETURNING ref`,
    [id,b.workflow,b.route,b.bl_no||null,b.commodity||null,b.eta||null,b.carrier||null,b.vessel||null,b.status,b.clerk_id]);
  if(!r.rowCount)return res.status(404).json({error:"Job file not found"});
  await audit("staff",req.staff.sub,"file.update",r.rows[0].ref,{workflow:b.workflow,status:b.status});
  res.json({ok:true});
}));

staff.post(
  "/files/:id/documents/upload-signature",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    if (!cloudReady())
      return res.status(503).json({
        error: "Configure Cloudinary credentials before uploading documents",
      });
    const fileId = uuid.parse(req.params.id);
    const b = z
      .object({
        filename: z.string().trim().min(1).max(180),
        kind: z.string().trim().min(2).max(80),
      })
      .parse(req.body);
    if (!/\.(pdf|png|jpe?g|webp|docx?|xlsx?)$/i.test(b.filename))
      return res.status(400).json({
        error:
          "Allowed file formats: PDF, PNG, JPG, WebP, DOC, DOCX, XLS, XLSX",
      });
    const exists = await pool.query("SELECT 1 FROM job_files WHERE id=$1", [
      fileId,
    ]);
    if (!exists.rowCount)
      return res.status(404).json({ error: "Job file not found" });
    const ext = b.filename
      .split(".")
      .pop()
      .toLowerCase()
      .replace("jpeg", "jpg");
    const public_id = `${CLOUDINARY_FOLDER.replace(/^\/+|\/+$/g, "")}/${fileId}/${crypto.randomUUID()}.${ext}`;
    const params = {
      timestamp: Math.floor(Date.now() / 1000),
      public_id,
      overwrite: "false",
    };
    res.json({
      api_key: CLOUDINARY_API_KEY,
      upload_url: `https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/raw/authenticated/upload`,
      params,
      signature: cloudSignature(params),
      filename: b.filename,
      kind: b.kind,
      file_id: fileId,
    });
  }),
);

staff.post(
  "/files/:id/documents",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    if (!cloudReady())
      return res.status(503).json({ error: "Cloudinary is not configured" });
    const fileId = uuid.parse(req.params.id);
    const b = z
      .object({
        filename: z.string().trim().min(1).max(180),
        kind: z.string().trim().min(2).max(80),
        public_id: z.string().min(1).max(500),
        version: z.number().int().positive(),
        format: z.string().min(1).max(12),
        signature: z.string().regex(/^[a-f0-9]{40}$/i),
      })
      .parse(req.body);
    const prefix = `${CLOUDINARY_FOLDER.replace(/^\/+|\/+$/g, "")}/${fileId}/`;
    const expected = cloudSignature({
      public_id: b.public_id,
      version: b.version,
    });
    if (
      !b.public_id.startsWith(prefix) ||
      !crypto.timingSafeEqual(
        Buffer.from(b.signature.toLowerCase()),
        Buffer.from(expected),
      )
    )
      return res
        .status(400)
        .json({ error: "Cloudinary upload could not be verified" });
    const r = await pool.query(
      `INSERT INTO documents(file_id,kind,filename,storage_key,storage_provider,storage_resource_type,storage_format,storage_version,uploaded_by)
    VALUES($1,$2,$3,$4,'cloudinary','raw',$5,$6,$7) RETURNING *`,
      [
        fileId,
        b.kind,
        b.filename,
        b.public_id,
        b.format,
        b.version,
        req.staff.sub,
      ],
    );
    await audit("staff", req.staff.sub, "document.upload", r.rows[0].id, {
      file_id: fileId,
      kind: b.kind,
    });
    res.status(201).json(r.rows[0]);
  }),
);

staff.post(
  "/files/:id/approve-estimate",
  need("admin", "ops_manager", "finance"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id),
      c = await pool.connect();
    try {
      await c.query("BEGIN");
      if (
        (
          await c.query(
            `SELECT 1 FROM cost_lines WHERE file_id=$1 AND kind='actual' LIMIT 1`,
            [id],
          )
        ).rows[0]
      ) {
        await c.query("ROLLBACK");
        return res.status(409).json({ error: "Actuals already exist" });
      }
      await c.query(
        `UPDATE cost_lines SET approved=true WHERE file_id=$1 AND kind='estimate'`,
        [id],
      );
      const r = await c.query(
        `INSERT INTO cost_lines(file_id,kind,account_type,account_name,rate,qty,approved) SELECT file_id,'actual',account_type,account_name,rate,qty,true FROM cost_lines WHERE file_id=$1 AND kind='estimate'`,
        [id],
      );
      await c.query("COMMIT");
      await audit("staff", req.staff.sub, "estimate.approve", id, {
        lines: r.rowCount,
      });
      res.json({ ok: true, lines: r.rowCount });
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  }),
);

staff.post(
  "/files/:id/invoice",
  need("admin", "ops_manager", "finance"),
  h(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const r = await client.query(
      `INSERT INTO invoices(number,file_id,customer_id,amount,due_date,status,issued_at)
     SELECT 'INV-' || extract(year from now()) || '-' || lpad(nextval('invoice_seq')::text, 4, '0'), f.id, f.customer_id,
            (SELECT coalesce(sum(rate*qty),0) FROM cost_lines WHERE file_id=f.id AND kind='actual' AND account_type='income'), current_date + 30, 'issued', now()
       FROM job_files f WHERE f.id=$1 AND EXISTS (SELECT 1 FROM cost_lines WHERE file_id=f.id AND kind='actual' AND account_type='income')
       RETURNING id,number,amount,customer_id,file_id,currency,due_date`,
        [id],
      );
      if (!r.rows[0]) {
        await client.query("ROLLBACK");
        return res.status(400).json({
          error: "Approve the estimate first (no actual income to invoice)",
        });
      }
      const invoice = r.rows[0];
      await client.query(
        `INSERT INTO finance_receivables(invoice_id,entity_id,file_id,original_amount,open_amount,currency,due_date,status)
         VALUES ($1,$2,$3,$4,$4,$5,$6,'open') ON CONFLICT (invoice_id) DO NOTHING`,
        [invoice.id, invoice.customer_id, invoice.file_id, invoice.amount, invoice.currency, invoice.due_date],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "invoice.create", id, {
        number: invoice.number,
        amount: invoice.amount,
      });
      res.status(201).json({ number: invoice.number, amount: invoice.amount });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }),
);

staff.patch(
  "/documents/:id",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const { visible_to_client } = z
      .object({ visible_to_client: z.boolean() })
      .parse(req.body);
    const r = await pool.query(
      "UPDATE documents SET visible_to_client=$2 WHERE id=$1 RETURNING id",
      [uuid.parse(req.params.id), visible_to_client],
    );
    if (!r.rows[0]) return res.status(404).json({ error: "Not found" });
    await audit("staff", req.staff.sub, "document.share", req.params.id, {
      visible_to_client,
    });
    res.json({ ok: true });
  }),
);

const SITE_KEYS = [
  "brand_name",
  "brand_tagline",
  "logo",
  "color_navy",
  "color_orange",
  "hero_eyebrow",
  "hero_title",
  "hero_text",
  "company_intro",
  "nav_menu_json",
  "nav_portal_label", "nav_quote_label",
  ...Array.from({ length: 5 }, (_, i) => [
    `hero_${i + 1}_eyebrow`, `hero_${i + 1}_title`, `hero_${i + 1}_text`,
    `hero_${i + 1}_cta1_label`, `hero_${i + 1}_cta1_href`,
    `hero_${i + 1}_cta2_label`, `hero_${i + 1}_cta2_href`,
  ]).flat(),
  "home_about_heading", "home_about_text", "home_why_heading", "home_why_text",
  "journey_heading", "journey_text", "facility_heading", "facility_text",
  "partner_heading", "partner_text", "services_heading", "services_intro",
  "options_heading", "options_intro", "regional_heading", "regional_intro",
  "home_quote_heading", "home_quote_text", "contact_heading", "contact_intro",
  "faq_1_question", "faq_1_answer", "faq_2_question", "faq_2_answer",
  "faq_3_question", "faq_3_answer", "faq_4_question", "faq_4_answer",
  "faq_5_question", "faq_5_answer", "faq_6_question", "faq_6_answer",
  "faq_7_question", "faq_7_answer",
  "vision_heading",
  "vision_text",
  "mission_heading",
  "mission_text",
  "contact_phone",
  "contact_email",
  "contact_whatsapp",
  "contact_address",
  "social_facebook",
  "social_instagram",
  "social_linkedin",
  "social_x",
  "social_tiktok",
  "social_youtube",
  "footer_text",
  "portal_eyebrow",
  "portal_headline",
  "portal_intro",
  "portal_badge",
  "portal_login_title",
  "portal_login_subtitle",
  "portal_register_title",
  "portal_register_subtitle",
  "portal_terms_text",
  "portal_client_types",
];
const siteAll = async () => ({
  settings: Object.fromEntries(
    (await pool.query("SELECT key, value FROM site_settings")).rows.map((r) => [
      r.key,
      r.value,
    ]),
  ),
  services: (await pool.query("SELECT * FROM services ORDER BY sort, title"))
    .rows,
  media: await readSiteMedia(),
});
const SOCIAL_HOSTS = {
  social_facebook: ["facebook.com", "fb.com", "fb.me"],
  social_instagram: ["instagram.com"],
  social_linkedin: ["linkedin.com", "lnkd.in"],
  social_x: ["x.com", "twitter.com"],
  social_tiktok: ["tiktok.com"],
  social_youtube: ["youtube.com", "youtu.be"],
};
function validSocialUrl(key, value) {
  if (!value) return true;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      SOCIAL_HOSTS[key].some((domain) => host === domain || host.endsWith(`.${domain}`))
    );
  } catch {
    return false;
  }
}
staff.get(
  "/site",
  need("admin", "ops_manager"),
  h(async (req, res) => res.json(await siteAll())),
);
staff.put(
  "/site",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const b = z.record(z.string(), z.string().max(400000)).parse(req.body);
    const keys = Object.keys(b).filter((k) => SITE_KEYS.includes(k));
    for (const k of keys) {
      if (k === "nav_menu_json" && b[k]) {
        let menu;
        try { menu=JSON.parse(b[k]); } catch { return res.status(400).json({error:"Navigation must be valid JSON."}); }
        const hrefOk=(href)=>typeof href==="string"&&/^(#[a-zA-Z0-9\/_-]+|tel:\+?[0-9 -]{7,25}|mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s"'<>]+)$/.test(href);
        const textOk=(v,max=100)=>typeof v==="string"&&v.trim().length>0&&v.length<=max&&!/[<>]/.test(v);
        const valid=Array.isArray(menu)&&menu.length>=1&&menu.length<=10&&menu.every(g=>Array.isArray(g)&&g.length===7&&textOk(g[0],50)&&/^[a-z0-9_-]+$/.test(g[1])&&Array.isArray(g[2])&&g[2].length<=4&&textOk(g[3],80)&&textOk(g[4],120)&&textOk(g[5],50)&&hrefOk(g[6])&&g[2].every(col=>Array.isArray(col)&&col.length>=2&&col.length<=12&&textOk(col[0],70)&&col.slice(1).every(item=>{if(typeof item!=="string")return false;const p=item.split("|");return p.length===2&&textOk(p[0],100)&&hrefOk(p[1])}))) ;
        if(!valid)return res.status(400).json({error:"Navigation entries need seven group values and safe label|URL links."});
      }
      if (k.startsWith("color_") && !/^#[0-9a-fA-F]{6}$/.test(b[k]))
        return res.status(400).json({ error: `Invalid colour: ${k}` });
      if (SOCIAL_HOSTS[k] && !validSocialUrl(k, b[k]))
        return res.status(400).json({ error: `Invalid social media URL: ${k}` });
      if (/_cta[12]_href$/.test(k) && b[k] && !/^(#[a-zA-Z0-9/_-]+|tel:\+?[0-9 -]{7,25}|mailto:[^\s@]+@[^\s@]+\.[^\s@]+)$/.test(b[k]))
        return res.status(400).json({ error: `Invalid website link: ${k}` });
      if (k === "contact_whatsapp" && b[k] && !/^\+?[1-9]\d{7,14}$/.test(b[k]))
        return res.status(400).json({ error: "WhatsApp must include a country code and contain 8 to 15 digits" });
      if (
        k === "logo"
          ? b[k] &&
            !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b[k])
          : b[k].length > (k === "nav_menu_json" ? 30000 : 2000)
      )
        return res.status(400).json({ error: `Invalid value: ${k}` });
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const k of keys)
        await client.query(
          `INSERT INTO site_settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2, updated_at=now()`,
          [k, b[k]],
        );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    await audit("staff", req.staff.sub, "site.update", null, { keys });
    res.json({ ok: true, saved: keys.length });
  }),
);
const siteMediaFolder = () => `${CLOUDINARY_FOLDER.replace(/\/documents\/?$/, "").replace(/^\/+|\/+$/g, "")}/site-media`;
staff.post("/site-media/upload-signature", limiter(30, 60), need("admin", "ops_manager"), h(async (req, res) => {
  if (!(await requireSiteMedia(res))) return;
  if (!cloudReady()) return res.status(503).json({ error: "Configure Cloudinary before uploading website media." });
  const b = z.object({ filename:z.string().trim().min(1).max(180), asset_type:z.enum(["image","video"]) }).parse(req.body);
  const ext = b.filename.split(".").pop().toLowerCase();
  const allowed = b.asset_type === "image" ? ["png","jpg","jpeg","webp","gif"] : ["mp4","webm","mov"];
  if (!allowed.includes(ext)) return res.status(400).json({ error: `Allowed ${b.asset_type} formats: ${allowed.join(", ")}` });
  const public_id = `${siteMediaFolder()}/${crypto.randomUUID()}`;
  const params = { timestamp:Math.floor(Date.now()/1000), public_id, overwrite:"false", allowed_formats:allowed.join(",") };
  res.json({ api_key:CLOUDINARY_API_KEY, upload_url:`https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/${b.asset_type}/upload`, params, signature:cloudSignature(params), public_id, asset_type:b.asset_type });
}));
staff.post("/site-media", limiter(30, 60), need("admin", "ops_manager"), h(async (req, res) => {
  if (!(await requireSiteMedia(res))) return;
  if (!cloudReady()) return res.status(503).json({ error: "Cloudinary is not configured." });
  const b=z.object({title:z.string().trim().min(1).max(120),alt_text:z.string().trim().max(240).default(""),slot:z.string().trim().max(80).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/).nullable().optional(),asset_type:z.enum(["image","video"]),public_id:z.string().min(1).max(500),secure_url:z.string().url().max(1000),version:z.number().int().positive(),format:z.string().trim().min(1).max(12),signature:z.string().regex(/^[a-f0-9]{40}$/i),sort:z.number().int().min(0).max(10000).default(0)}).parse(req.body);
  const expected=cloudSignature({public_id:b.public_id,version:b.version});
  const prefix=`${siteMediaFolder()}/`;
  const validUrl=new URL(b.secure_url);
  if(!b.public_id.startsWith(prefix)||validUrl.protocol!=="https:"||validUrl.hostname!=="res.cloudinary.com"||!validUrl.pathname.startsWith(`/${CLOUDINARY_CLOUD_NAME}/`)||!crypto.timingSafeEqual(Buffer.from(b.signature.toLowerCase()),Buffer.from(expected))) return res.status(400).json({error:"Uploaded asset could not be verified."});
  const previous=b.slot?(await pool.query("SELECT public_id,asset_type FROM site_media WHERE slot=$1",[b.slot])).rows[0]:null;
  const r=await pool.query(`INSERT INTO site_media(title,alt_text,slot,asset_type,public_id,secure_url,format,version,sort,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(slot) DO UPDATE SET title=EXCLUDED.title,alt_text=EXCLUDED.alt_text,asset_type=EXCLUDED.asset_type,public_id=EXCLUDED.public_id,secure_url=EXCLUDED.secure_url,format=EXCLUDED.format,version=EXCLUDED.version,sort=EXCLUDED.sort,uploaded_by=EXCLUDED.uploaded_by RETURNING id,title,alt_text,slot,asset_type,secure_url,format,version,sort`,[b.title,b.alt_text,b.slot||null,b.asset_type,b.public_id,b.secure_url,b.format,b.version,b.sort,req.staff.sub]);
  if(previous&&previous.public_id!==b.public_id) await destroySiteMedia(previous.public_id,previous.asset_type).catch(e=>console.error("Old website media cleanup failed",e.message));
  await audit("staff",req.staff.sub,"site_media.upload",r.rows[0].id,{asset_type:b.asset_type,slot:b.slot||null});
  res.status(201).json(r.rows[0]);
}));
async function destroySiteMedia(publicId, assetType) {
  const timestamp=Math.floor(Date.now()/1000), params={public_id:publicId,timestamp};
  const body=new URLSearchParams({...params,api_key:CLOUDINARY_API_KEY,signature:cloudSignature(params)});
  const response=await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY_CLOUD_NAME)}/${assetType}/destroy`,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body,signal:AbortSignal.timeout(10000)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||result.result!=="ok"&&result.result!=="not found") throw new Error("Cloudinary media deletion failed");
}
staff.delete("/site-media/:id", need("admin", "ops_manager"), h(async (req,res)=>{
  if (!(await requireSiteMedia(res))) return;
  const id=uuid.parse(req.params.id), asset=(await pool.query("SELECT public_id,asset_type FROM site_media WHERE id=$1",[id])).rows[0];
  if(!asset)return res.status(404).json({error:"Website media not found"});
  await destroySiteMedia(asset.public_id,asset.asset_type);
  await pool.query("DELETE FROM site_media WHERE id=$1",[id]);
  await audit("staff",req.staff.sub,"site_media.delete",id);
  res.json({ok:true});
}));
const svc = z.object({
  title: z.string().min(2).max(80),
  summary: z.string().max(400).default(""),
  details: z.string().max(10000).default(""),
  sort: z.number().int().default(0),
  active: z.boolean().default(true),
});
staff.post(
  "/services",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const b = svc.parse(req.body);
    res
      .status(201)
      .json(
        (
          await pool.query(
            "INSERT INTO services(title,summary,details,sort,active) VALUES ($1,$2,$3,$4,$5) RETURNING *",
            [b.title, b.summary, b.details, b.sort, b.active],
          )
        ).rows[0],
      );
  }),
);
staff.put(
  "/services/:id",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const b = svc.parse(req.body);
    const r = await pool.query(
      "UPDATE services SET title=$2,summary=$3,details=$4,sort=$5,active=$6 WHERE id=$1 RETURNING id",
      [uuid.parse(req.params.id), b.title, b.summary, b.details, b.sort, b.active],
    );
    r.rows[0]
      ? res.json({ ok: true })
      : res.status(404).json({ error: "Not found" });
  }),
);
staff.delete(
  "/services/:id",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    await pool.query("DELETE FROM services WHERE id=$1", [
      uuid.parse(req.params.id),
    ]);
    res.json({ ok: true });
  }),
);

staff.get(
  "/dashboard",
  need(),
  h(async (req, res) => {
    const n = async (sql) => (await pool.query(sql)).rows[0].n;
    const [byType,recent,profitability] = await Promise.all([
      pool.query(`SELECT file_type,count(*)::int AS total,count(*) FILTER (WHERE status='active')::int AS active,
        (SELECT count(*)::int FROM work_orders w JOIN job_files jf ON jf.id=w.file_id WHERE jf.file_type=f.file_type AND jf.status='active') AS units
        FROM job_files f GROUP BY file_type ORDER BY file_type`),
      pool.query(`SELECT f.id,f.ref,f.file_type,f.workflow,f.stage,f.status,f.opened_at,e.name AS customer,st.name AS stage_name
        FROM job_files f JOIN entities e ON e.id=f.customer_id JOIN milestone_stages st ON st.code=f.stage
        WHERE f.status='active' ORDER BY f.opened_at DESC LIMIT 8`),
      pool.query(`SELECT
        coalesce(sum(rate*qty) FILTER (WHERE account_type='income'),0)::float AS revenue,
        coalesce(sum(rate*qty) FILTER (WHERE account_type='expense'),0)::float AS expenses
        FROM cost_lines WHERE kind='actual'`),
    ]);
    const profitabilityRevenue = profitability.rows[0].revenue;
    const profitabilityNet = profitabilityRevenue - profitability.rows[0].expenses;
    res.json({
      total_files: await n("SELECT count(*)::int n FROM job_files"),
      active_files: await n(
        `SELECT count(*)::int n FROM job_files WHERE status='active'`,
      ),
      closed_files: await n("SELECT count(*)::int n FROM job_files WHERE status IN ('completed','closed')"),
      opened_this_month: await n("SELECT count(*)::int n FROM job_files WHERE opened_at >= (date_trunc('month',now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi')"),
      containers: await n("SELECT count(*)::int n FROM work_orders w JOIN job_files f ON f.id=w.file_id WHERE f.status='active'"),
      trucks: await n(
        `SELECT count(*)::int n FROM trips WHERE status<>'delivered'`,
      ),
      pending_users: await n(
        `SELECT count(*)::int n FROM portal_users WHERE status='pending' AND email_verified_at IS NOT NULL`,
      ),
      new_leads: await n(
        `SELECT count(*)::int n FROM leads WHERE status='New'`,
      ),
      unpaid: await n(
        `SELECT coalesce(sum(amount),0)::float n FROM invoices WHERE status IN ('issued','overdue')`,
      ),
      profitability: profitabilityNet,
      profitability_revenue: profitabilityRevenue,
      profitability_net: profitabilityNet,
      profitability_margin: profitabilityRevenue
        ? (profitabilityNet / profitabilityRevenue) * 100
        : 0,
      by_type: byType.rows,
      recent: recent.rows,
    });
  }),
);
staff.get(
  "/dashboard/operations",
  need(),
  h(async (req, res) => {
    res.json(await getDashboardOperations(pool, req.query));
  }),
);
staff.get("/charges/:accountName", need(), h(async (req, res) => {
  const accountName = z.enum([
    "KPA port charges",
    "Clearing agent",
    "KPA storage",
    "Shipping Line demurrage rent",
    "KRA f147",
    "Transport charger-Road/Railway/Air",
  ]).parse(req.params.accountName);
  const r = await pool.query(
    `SELECT cl.id,cl.kind,cl.account_type,cl.account_name,cl.rate,cl.qty,
            cl.approved,(cl.rate*cl.qty)::float AS amount,
            f.id AS file_id,f.ref AS job_ref,f.workflow,f.status,
            e.name AS customer
       FROM cost_lines cl
       JOIN job_files f ON f.id=cl.file_id
       JOIN entities e ON e.id=f.customer_id
      WHERE cl.account_name=$1
      ORDER BY f.ref,cl.kind,cl.account_type`,
    [accountName],
  );
  res.json({ rows: r.rows, count: r.rowCount });
}));
staff.get("/finance/job-costing", need(), h(async (_req, res) => {
  const r = await pool.query(
    `SELECT f.id,f.ref,f.workflow,f.status,f.opened_at,e.name AS customer,
       coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='estimate' AND cl.account_type='income'),0)::float AS estimate_income,
       coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='estimate' AND cl.account_type='expense'),0)::float AS estimate_expense,
       coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='income'),0)::float AS actual_income,
       coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='expense'),0)::float AS actual_expense,
       coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='disbursement'),0)::float AS actual_disbursement
     FROM job_files f
     JOIN entities e ON e.id=f.customer_id
     LEFT JOIN cost_lines cl ON cl.file_id=f.id
     GROUP BY f.id,e.name,f.opened_at
     ORDER BY f.opened_at DESC
     LIMIT 500`,
  );
  res.json({ rows: r.rows, count: r.rowCount });
}));
staff.get("/excel/job-files", need(), h(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT f.id,f.ref,e.name AS customer,f.workflow
       FROM job_files f JOIN entities e ON e.id=f.customer_id
      ORDER BY f.opened_at DESC LIMIT 500`,
  );
  res.json(rows);
}));
staff.get("/excel/workbooks", need(), h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT w.id,w.name,w.created_by,w.created_at,w.updated_at,
            (w.created_by=$1 OR $2::text='admin') AS can_manage,
            u.name AS creator_name
       FROM staff_workbooks w
       JOIN staff_users u ON u.id=w.created_by
      ORDER BY w.updated_at DESC,w.name LIMIT 200`,
    [req.staff.sub, req.staff.role],
  );
  res.json(rows);
}));
staff.post("/excel/workbooks", need(), h(async (req, res) => {
  const { name } = workbookNameSchema.parse(req.body);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const workbook = (await c.query(
      "INSERT INTO staff_workbooks(name,created_by) VALUES ($1,$2) RETURNING id,name,created_by,created_at,updated_at",
      [name, req.staff.sub],
    )).rows[0];
    const columnLabels = Array.from(
      { length: excelWorkbookLimits.columns },
      (_value, position) => excelColumnLabel(position),
    );
    await c.query(
      `INSERT INTO staff_workbook_columns(workbook_id,label,position)
       SELECT $1,label,(position-1)::int
         FROM unnest($2::text[]) WITH ORDINALITY AS defaults(label,position)`,
      [workbook.id, columnLabels],
    );
    await c.query(
      `INSERT INTO staff_workbook_rows(workbook_id,position,created_by,updated_by)
       SELECT $1,position,$2,$2 FROM generate_series(0,$3::int-1) AS positions(position)`,
      [workbook.id, req.staff.sub, excelWorkbookLimits.initialRows],
    );
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "workbook.create", workbook.id, { name });
    res.status(201).json(workbook);
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}));
staff.get("/excel/workbooks/:id", need(), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const workbook = (await pool.query(
    `SELECT w.id,w.name,w.created_by,w.created_at,w.updated_at,u.name AS creator_name,
            (w.created_by=$2 OR $3::text='admin') AS can_manage
       FROM staff_workbooks w JOIN staff_users u ON u.id=w.created_by
    WHERE w.id=$1`,
    [id, req.staff.sub, req.staff.role],
  )).rows[0];
  if (!workbook) return res.status(404).json({ error: "Workbook not found" });
  const [columns, rows] = await Promise.all([
    pool.query(
      "SELECT id,label,position FROM staff_workbook_columns WHERE workbook_id=$1 ORDER BY position",
      [id],
    ),
    pool.query(
      `SELECT r.id,r.position,r.linked_job_file_id,r.updated_at,
              f.ref AS job_ref,e.name AS job_customer,
              coalesce(jsonb_object_agg(c.id,cell.value)
                FILTER (WHERE c.id IS NOT NULL),'{}'::jsonb) AS cells
         FROM staff_workbook_rows r
         LEFT JOIN job_files f ON f.id=r.linked_job_file_id
         LEFT JOIN entities e ON e.id=f.customer_id
         LEFT JOIN staff_workbook_cells cell ON cell.row_id=r.id
         LEFT JOIN staff_workbook_columns c
           ON c.id=cell.column_id AND c.workbook_id=r.workbook_id
        WHERE r.workbook_id=$1
        GROUP BY r.id,f.ref,e.name ORDER BY r.position`,
      [id],
    ),
  ]);
  res.json({ ...workbook, columns: columns.rows, rows: rows.rows });
}));
staff.patch("/excel/workbooks/:id", need(), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { name } = workbookNameSchema.parse(req.body);
  const workbook = (await pool.query(
    "SELECT id,created_by FROM staff_workbooks WHERE id=$1",
    [id],
  )).rows[0];
  if (!workbook) return res.status(404).json({ error: "Workbook not found" });
  if (workbook.created_by !== req.staff.sub && req.staff.role !== "admin")
    return res.status(403).json({ error: "Only the workbook creator or an admin can rename it" });
  await pool.query(
    "UPDATE staff_workbooks SET name=$2,updated_at=now() WHERE id=$1",
    [id, name],
  );
  await audit("staff", req.staff.sub, "workbook.rename", id, { name });
  res.json({ ok: true });
}));
staff.delete("/excel/workbooks/:id", need(), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const workbook = (await pool.query(
    "SELECT id,name,created_by FROM staff_workbooks WHERE id=$1",
    [id],
  )).rows[0];
  if (!workbook) return res.status(404).json({ error: "Workbook not found" });
  if (workbook.created_by !== req.staff.sub && req.staff.role !== "admin")
    return res.status(403).json({ error: "Only the workbook creator or an admin can delete it" });
  await pool.query("DELETE FROM staff_workbooks WHERE id=$1", [id]);
  await audit("staff", req.staff.sub, "workbook.delete", id, { name: workbook.name });
  res.json({ ok: true });
}));
staff.post("/excel/workbooks/:id/columns", need(), h(async (req, res) => {
  const workbookId = uuid.parse(req.params.id);
  const { label } = workbookColumnSchema.parse(req.body);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const workbook = (await c.query(
      "SELECT id FROM staff_workbooks WHERE id=$1 FOR UPDATE",
      [workbookId],
    )).rows[0];
    if (!workbook) {
      await c.query("ROLLBACK");
      return res.status(404).json({ error: "Workbook not found" });
    }
    const columns = (await c.query(
      "SELECT count(*)::int AS count,coalesce(max(position)+1,0)::int AS position FROM staff_workbook_columns WHERE workbook_id=$1",
      [workbookId],
    )).rows[0];
    if (columns.count >= excelWorkbookLimits.columns) {
      await c.query("ROLLBACK");
      return res.status(409).json({ error: `A workbook can have up to ${excelWorkbookLimits.columns} columns` });
    }
    const duplicate = await c.query(
      "SELECT 1 FROM staff_workbook_columns WHERE workbook_id=$1 AND lower(label)=lower($2)",
      [workbookId, label],
    );
    if (duplicate.rowCount) {
      await c.query("ROLLBACK");
      return res.status(409).json({ error: "A column with that name already exists" });
    }
    const column = (await c.query(
      "INSERT INTO staff_workbook_columns(workbook_id,label,position) VALUES ($1,$2,$3) RETURNING id,label,position",
      [workbookId, label, columns.position],
    )).rows[0];
    await c.query("UPDATE staff_workbooks SET updated_at=now() WHERE id=$1", [workbookId]);
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "workbook.column.create", workbookId, { label });
    res.status(201).json(column);
  } catch (error) {
    await c.query("ROLLBACK");
    if (error.code === "23505" && error.constraint === "staff_workbook_columns_label_idx")
      return res.status(409).json({ error: "A column with that name already exists" });
    throw error;
  } finally {
    c.release();
  }
}));
staff.post("/excel/workbooks/:id/rows", need(), h(async (req, res) => {
  const workbookId = uuid.parse(req.params.id);
  const {
    linked_job_file_id: linkedJobFileId,
    count,
  } = workbookRowCreateSchema.parse(req.body);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const workbook = (await c.query(
      "SELECT id FROM staff_workbooks WHERE id=$1 FOR UPDATE",
      [workbookId],
    )).rows[0];
    if (!workbook) {
      await c.query("ROLLBACK");
      return res.status(404).json({ error: "Workbook not found" });
    }
    if (linkedJobFileId) {
      const job = await c.query("SELECT 1 FROM job_files WHERE id=$1", [linkedJobFileId]);
      if (!job.rowCount) {
        await c.query("ROLLBACK");
        return res.status(404).json({ error: "Job file not found" });
      }
    }
    const rows = (await c.query(
      "SELECT count(*)::int AS count,coalesce(max(position)+1,0)::int AS position FROM staff_workbook_rows WHERE workbook_id=$1",
      [workbookId],
    )).rows[0];
    if (rows.count + count > excelWorkbookLimits.rows) {
      await c.query("ROLLBACK");
      return res.status(409).json({ error: `A workbook can have up to ${excelWorkbookLimits.rows.toLocaleString()} rows` });
    }
    const createdRows = (await c.query(
      `INSERT INTO staff_workbook_rows(workbook_id,position,linked_job_file_id,created_by,updated_by)
       SELECT $1,position,$4,$5,$5
         FROM generate_series($2::int,$2::int+$3::int-1) AS positions(position)
       RETURNING id,position,linked_job_file_id,updated_at`,
      [workbookId, rows.position, count, linkedJobFileId || null, req.staff.sub],
    )).rows.sort((left, right) => left.position - right.position);
    await c.query("UPDATE staff_workbooks SET updated_at=now() WHERE id=$1", [workbookId]);
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "workbook.rows.create", workbookId, {
      count: createdRows.length,
    });
    res.status(201).json({ rows: createdRows });
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}));
staff.patch("/excel/workbooks/:workbookId/rows/:rowId", need(), h(async (req, res) => {
  const workbookId = uuid.parse(req.params.workbookId);
  const rowId = uuid.parse(req.params.rowId);
  const { linked_job_file_id: linkedJobFileId } = workbookRowLinkSchema.parse(req.body);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const row = (await c.query(
      "SELECT id FROM staff_workbook_rows WHERE id=$1 AND workbook_id=$2 FOR UPDATE",
      [rowId, workbookId],
    )).rows[0];
    if (!row) {
      await c.query("ROLLBACK");
      return res.status(404).json({ error: "Workbook row not found" });
    }
    if (linkedJobFileId) {
      const job = await c.query("SELECT 1 FROM job_files WHERE id=$1", [linkedJobFileId]);
      if (!job.rowCount) {
        await c.query("ROLLBACK");
        return res.status(404).json({ error: "Job file not found" });
      }
    }
    await c.query(
      `UPDATE staff_workbook_rows SET linked_job_file_id=$3,updated_by=$4,updated_at=now()
        WHERE id=$1 AND workbook_id=$2`,
      [rowId, workbookId, linkedJobFileId, req.staff.sub],
    );
    await c.query("UPDATE staff_workbooks SET updated_at=now() WHERE id=$1", [workbookId]);
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "workbook.row.link", workbookId, {
      row_id: rowId,
      linked_job_file_id: linkedJobFileId,
    });
    res.json({ ok: true });
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}));
staff.delete("/excel/workbooks/:workbookId/rows/:rowId", need(), h(async (req, res) => {
  const workbookId = uuid.parse(req.params.workbookId);
  const rowId = uuid.parse(req.params.rowId);
  const result = await pool.query(
    "DELETE FROM staff_workbook_rows WHERE id=$1 AND workbook_id=$2",
    [rowId, workbookId],
  );
  if (!result.rowCount) return res.status(404).json({ error: "Workbook row not found" });
  await pool.query("UPDATE staff_workbooks SET updated_at=now() WHERE id=$1", [workbookId]);
  await audit("staff", req.staff.sub, "workbook.row.delete", workbookId, { row_id: rowId });
  res.json({ ok: true });
}));
staff.patch("/excel/workbooks/:workbookId/rows/:rowId/cells/:columnId", need(), h(async (req, res) => {
  const workbookId = uuid.parse(req.params.workbookId);
  const rowId = uuid.parse(req.params.rowId);
  const columnId = uuid.parse(req.params.columnId);
  const body = workbookCellSchema.parse(req.body);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const row = (await c.query(
      `SELECT r.id FROM staff_workbook_rows r
        JOIN staff_workbook_columns col ON col.workbook_id=r.workbook_id AND col.id=$3
       WHERE r.id=$1 AND r.workbook_id=$2 FOR UPDATE OF r`,
      [rowId, workbookId, columnId],
    )).rows[0];
    if (!row) {
      await c.query("ROLLBACK");
      return res.status(404).json({ error: "Workbook cell not found" });
    }
    const cell = (await c.query(
      "SELECT value FROM staff_workbook_cells WHERE row_id=$1 AND column_id=$2",
      [rowId, columnId],
    )).rows[0];
    const currentValue = cell?.value || "";
    if (currentValue !== body.expected) {
      await c.query("ROLLBACK");
      return res.status(409).json({
        error: "This cell changed since you opened it. Refresh the workbook before editing again.",
        current_value: currentValue,
      });
    }
    await c.query(
      `INSERT INTO staff_workbook_cells(row_id,column_id,value,updated_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (row_id,column_id) DO UPDATE
         SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=now()`,
      [rowId, columnId, body.value, req.staff.sub],
    );
    await c.query("UPDATE staff_workbook_rows SET updated_by=$2,updated_at=now() WHERE id=$1", [rowId, req.staff.sub]);
    await c.query("UPDATE staff_workbooks SET updated_at=now() WHERE id=$1", [workbookId]);
    await c.query("COMMIT");
    await audit("staff", req.staff.sub, "workbook.cell.update", workbookId, {
      row_id: rowId,
      column_id: columnId,
    });
    res.json({ ok: true, value: body.value });
  } catch (error) {
    await c.query("ROLLBACK");
    throw error;
  } finally {
    c.release();
  }
}));
staff.get("/entity-roles", need(), h(async (req, res) => {
  const r = await pool.query(
    `SELECT role_key,name,built_in,active FROM entity_roles
     WHERE active=true ORDER BY name`,
  );
  res.json(r.rows);
}));
staff.post("/entity-roles", need("admin", "ops_manager"), h(async (req, res) => {
  const b = z.object({
    role_key: entityRoleKeySchema,
    name: z.string().trim().min(2).max(80),
  }).parse(req.body);
  const r = await pool.query(
    `INSERT INTO entity_roles(role_key,name,built_in,active)
     VALUES ($1,$2,false,true)
     ON CONFLICT (role_key) DO UPDATE SET name=EXCLUDED.name,active=true
     RETURNING role_key,name,built_in,active`,
    [b.role_key,b.name],
  );
  await audit("staff", req.staff.sub, "entity-role.create", b.role_key);
  res.status(201).json(r.rows[0]);
}));
staff.put("/entities/:id/roles", need("admin", "ops_manager"), h(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const roles = entityRolesSchema.parse(req.body.roles);
  await pool.query("DELETE FROM entity_role_assignments WHERE entity_id=$1", [id]);
  await pool.query(
    `INSERT INTO entity_role_assignments(entity_id, role_key)
     SELECT $1, unnest($2::text[])
     ON CONFLICT DO NOTHING`,
    [id, roles],
  );
  await audit("staff", req.staff.sub, "entity.roles.update", String(id));
  res.json({ ok: true, roles });
}));
staff.post(
  "/entities",
  need("admin", "ops_manager"),
  h(async (req, res) => {
    const b = z
      .object({
        name: z.string().min(2).max(160),
        role: z.enum([
          "customer",
          "shipper",
          "receiver",
          "carrier",
          "transporter",
          "bond_agent",
          "clearing_agent",
          "bank",
          "authority",
          "supplier",
          "intermediary",
          "other",
        ]),
        country: z.string().max(60).optional(),
        contact_name: z.string().trim().max(120).optional(),
        email: z.string().trim().email().max(200).optional(),
        phone: z.string().trim().max(40).optional(),
        tin: z.string().trim().max(60).optional(),
        pin: z.string().trim().max(60).optional(),
        currency: z.enum(["KES", "USD", "UGX", "TZS"]).default("USD"),
        credit_limit: z.number().min(0).max(999999999999).default(0),
        gl_account: z.string().trim().max(80).optional(),
        profit_center: z.string().trim().max(80).optional(),
        payment_terms: z.string().trim().max(160).optional(),
        credit_standing: z.enum(["good", "watch", "hold", "blocked"]).default("good"),
        finance_approval_status: z.enum(["pending", "approved", "rejected", "suspended"]).default("pending"),
        ...entityRoleDetailsSchema.shape,
        roles: entityRolesSchema.optional(),
      })
      .parse(req.body);
    if (b.operating_bank_account !== undefined && !canManageEntityBankAccount(req))
      return res.status(403).json({ error: "Finance permission is required to manage operating bank accounts." });
    const r = await pool.query(
      `INSERT INTO entities(code,name,role,country,contact_name,email,phone,tin,pin,currency,credit_limit,
                            gl_account,profit_center,payment_terms,credit_standing,finance_approval_status,
                            corridors_routes,scac,line_registration,operating_bank_account,
                            finance_approved_by,finance_approved_at)
       VALUES ('ENT-' || lpad(nextval('entity_seq')::text, 4, '0'),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
               $16,$17,$18,$19,
               CASE WHEN $15='approved' THEN $20::uuid ELSE NULL END,
               CASE WHEN $15='approved' THEN now() ELSE NULL END)
       RETURNING id, code`,
      [b.name,b.role,b.country||null,b.contact_name||null,b.email||null,b.phone||null,b.tin||null,b.pin||null,
       b.currency,b.credit_limit,b.gl_account||null,b.profit_center||null,b.payment_terms||null,b.credit_standing,b.finance_approval_status,
       b.corridors_routes||null,b.scac||null,b.line_registration||null,b.operating_bank_account||null,req.staff.sub],
    );
    if (b.roles?.length) {
      await pool.query(
        `INSERT INTO entity_role_assignments(entity_id, role_key)
         SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
        [r.rows[0].id, b.roles],
      );
    } else {
      await pool.query(
        `INSERT INTO entity_role_assignments(entity_id, role_key) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [r.rows[0].id,b.role],
      );
    }
    await audit("staff", req.staff.sub, "entity.create", r.rows[0].code);
    res.status(201).json(r.rows[0]);
  }),
);
staff.put("/entities/:id", need("admin", "ops_manager"), h(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(2).max(160),
    role: z.enum(["customer", "shipper", "receiver", "carrier", "transporter", "bond_agent", "clearing_agent", "bank", "authority", "supplier", "intermediary", "other"]),
    country: z.string().trim().max(60).optional(),
    contact_name: z.string().trim().max(120).optional(),
    email: z.string().trim().email().max(200).optional().or(z.literal("")),
    phone: z.string().trim().max(40).optional(),
    tin: z.string().trim().max(60).optional(),
    pin: z.string().trim().max(60).optional(),
    currency: z.enum(["KES", "USD", "UGX", "TZS"]),
    credit_limit: z.number().min(0).max(999999999999),
    gl_account: z.string().trim().max(80).optional(),
    profit_center: z.string().trim().max(80).optional(),
    payment_terms: z.string().trim().max(160).optional(),
    credit_standing: z.enum(["good", "watch", "hold", "blocked"]),
    finance_approval_status: z.enum(["pending", "approved", "rejected", "suspended"]),
    ...entityRoleDetailsSchema.shape,
    roles: entityRolesSchema.optional(),
    active: z.boolean(),
  }).parse(req.body);
  if (b.operating_bank_account !== undefined && !canManageEntityBankAccount(req))
    return res.status(403).json({ error: "Finance permission is required to manage operating bank accounts." });
  const id = uuid.parse(req.params.id);
  const linkedActiveUsers = await pool.query(
    `SELECT 1 FROM portal_users u JOIN entities e ON e.id=u.entity_id
     WHERE e.id=$1 AND u.status='active' AND (e.role<>'customer' OR $2::entity_role<>'customer' OR NOT $3::boolean) LIMIT 1`,
    [id,b.role,b.active]);
  if(linkedActiveUsers.rowCount)
    return res.status(409).json({error:"Suspend the linked client portal account before changing this entity's role or status."});
  const r = await pool.query(
    `UPDATE entities SET name=$2,role=$3,country=$4,contact_name=$5,email=$6,phone=$7,tin=$8,pin=$9,
       currency=$10,credit_limit=$11,gl_account=$12,profit_center=$13,payment_terms=$14,
       corridors_routes=$15,scac=$16,line_registration=$17,
       operating_bank_account=CASE WHEN $18::boolean THEN $19 ELSE operating_bank_account END,
       credit_standing=$20,finance_approval_status=$21,
       finance_approved_by=CASE WHEN $21='approved' THEN COALESCE(finance_approved_by,$22::uuid) ELSE finance_approved_by END,
       finance_approved_at=CASE WHEN $21='approved' THEN COALESCE(finance_approved_at,now()) ELSE finance_approved_at END,
       active=$23
     WHERE id=$1 RETURNING code`,
    [id,b.name,b.role,b.country||null,b.contact_name||null,b.email||null,b.phone||null,b.tin||null,b.pin||null,
     b.currency,b.credit_limit,b.gl_account||null,b.profit_center||null,b.payment_terms||null,
     b.corridors_routes||null,b.scac||null,b.line_registration||null,b.operating_bank_account !== undefined,
     b.operating_bank_account||null,b.credit_standing,b.finance_approval_status,req.staff.sub,b.active]);
  if (!r.rowCount) return res.status(404).json({ error: "Entity not found" });
  if (b.roles?.length) {
    await pool.query("DELETE FROM entity_role_assignments WHERE entity_id=$1", [id]);
    await pool.query(
      `INSERT INTO entity_role_assignments(entity_id, role_key)
       SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [id, b.roles],
    );
  }
  await audit("staff", req.staff.sub, "entity.update", r.rows[0].code);
  res.json({ ok: true });
}));
staff.get("/operations/milestones", need(), h(async (req, res) => {
  const workflow = z.string().trim().max(80).optional().parse(req.query.workflow);
  const r = await pool.query(
    `SELECT * FROM operations_milestone_definitions
      WHERE active=true AND ($1::text IS NULL OR workflow=$1)
      AND effective_from<=CURRENT_DATE
      AND (effective_to IS NULL OR effective_to>=CURRENT_DATE)
      ORDER BY workflow,effective_from DESC,stage_order`,
    [workflow || null],
  );
  res.json(r.rows);
}));

staff.get("/operations/activity", need(), h(async (req,res)=>{
  const filters = z.object({
    search: z.string().trim().max(100).default(""),
    event_type: z.string().trim().max(40).optional(),
    from: z.string().date().optional(),
    to: z.string().date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }).superRefine((value, context)=>{
    if (value.from && value.to && value.from > value.to)
      context.addIssue({code:"custom",path:["to"],message:"End date must be on or after start date"});
  }).parse(req.query);
  const search = `%${filters.search}%`;
  const offset = (filters.page - 1) * filters.limit;
  const where = `WHERE ($1='' OR f.ref ILIKE $2 OR coalesce(f.bl_no,'') ILIKE $2
      OR en.name ILIKE $2 OR coalesce(w.container_no,'') ILIKE $2
      OR s.name ILIKE $2 OR coalesce(t.public_note,'') ILIKE $2 OR coalesce(t.internal_note,'') ILIKE $2)
    AND ($3::text IS NULL OR t.event_type=$3)
    AND ($4::date IS NULL OR t.occurred_at >= ($4::date::timestamp AT TIME ZONE 'Africa/Nairobi'))
    AND ($5::date IS NULL OR t.occurred_at < (($5::date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi'))`;
  const [rows,count] = await Promise.all([
    pool.query(
      `SELECT t.id,t.file_id,t.work_order_id,t.event_type,t.severity,t.stage,
          s.name AS stage_name,t.public_note,t.internal_note,t.occurred_at,t.visible_to_client,
          f.ref AS file_ref,f.bl_no,en.name AS customer,w.wo_no,w.container_no
       FROM tracking_events t
       JOIN job_files f ON f.id=t.file_id
       JOIN entities en ON en.id=f.customer_id
       JOIN milestone_stages s ON s.code=t.stage
       LEFT JOIN work_orders w ON w.id=t.work_order_id
       ${where}
       ORDER BY t.occurred_at DESC,t.id DESC LIMIT $6 OFFSET $7`,
      [filters.search,search,filters.event_type||null,filters.from||null,filters.to||null,filters.limit,offset],
    ),
    pool.query(
      `SELECT count(*)::int AS count
       FROM tracking_events t
       JOIN job_files f ON f.id=t.file_id
       JOIN entities en ON en.id=f.customer_id
       JOIN milestone_stages s ON s.code=t.stage
       LEFT JOIN work_orders w ON w.id=t.work_order_id
       ${where}`,
      [filters.search,search,filters.event_type||null,filters.from||null,filters.to||null],
    ),
  ]);
  const total = count.rows[0].count;
  res.json({rows:rows.rows,total,page:filters.page,limit:filters.limit,pages:Math.ceil(total/filters.limit)});
}));

staff.post("/operations/milestones", need("admin", "ops_manager"), h(async (req, res) => {
  const b = milestoneDefinitionSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_milestone_definitions
      (workflow,code,name,stage_order,active,effective_from,effective_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [b.workflow,b.code,b.name,b.stage_order,b.active,b.effective_from,b.effective_to||null],
  );
  await audit("staff",req.staff.sub,"operations.milestone.define",r.rows[0].id,{workflow:b.workflow,name:b.name});
  res.status(201).json(r.rows[0]);
}));

staff.post("/operations/delays", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const b = delayExceptionSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_delay_exceptions
      (file_id,work_order_id,reason,cause_code,severity,status,resolution_note,created_by,resolved_by,resolved_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
       CASE WHEN $6='resolved' THEN $8 ELSE NULL END,
       CASE WHEN $6='resolved' THEN now() ELSE NULL END)
     RETURNING *`,
    [b.file_id,b.work_order_id||null,b.reason,b.cause_code||null,b.severity,b.status,b.resolution_note||null,req.staff.sub],
  );
  await pool.query(
    `INSERT INTO tracking_events
      (file_id,work_order_id,stage,public_note,internal_note,visible_to_client,created_by,event_type,severity,exception_id,source)
     SELECT $1,$2,stage,'Delay exception recorded',$3,false,$4,'exception','warning',$5,'staff'
       FROM job_files WHERE id=$1`,
    [b.file_id,b.work_order_id||null,b.reason,req.staff.sub,r.rows[0].id],
  ).catch(() => undefined);
  await audit("staff",req.staff.sub,"operations.delay.create",r.rows[0].id,{file_id:b.file_id,status:b.status,severity:b.severity});
  res.status(201).json(r.rows[0]);
}));

staff.get("/operations/delays", need(), h(async (req, res) => {
  const filters = z.object({
    status: z.enum(["open","monitoring","resolved","cancelled"]).optional(),
    severity: z.enum(["low","medium","high","critical"]).optional(),
    search: z.string().trim().max(100).default(""),
  }).parse(req.query);
  const search = `%${filters.search}%`;
  const r = await pool.query(
    `SELECT d.*,f.ref AS file_ref,w.wo_no,w.container_no,affected_stage.name AS stage_name,
            coalesce(u.name,'—') AS reporter_name,
            round((extract(epoch FROM (coalesce(d.resolved_at,now())-d.started_at))/3600)::numeric,2)::float AS duration_hours
       FROM operations_delay_exceptions d
       JOIN job_files f ON f.id=d.file_id
       LEFT JOIN LATERAL (
         SELECT ms.name FROM tracking_events te
         JOIN milestone_stages ms ON ms.code=te.stage
         WHERE te.exception_id=d.id
         ORDER BY te.occurred_at DESC,te.id DESC LIMIT 1
       ) affected_stage ON true
       LEFT JOIN work_orders w ON w.id=d.work_order_id
       LEFT JOIN staff_users u ON u.id=d.created_by
      WHERE ($1::text IS NULL OR d.status=$1)
        AND ($2::text IS NULL OR d.severity=$2)
        AND ($3::text='' OR f.ref ILIKE $4 OR coalesce(f.bl_no,'') ILIKE $4
          OR coalesce(w.container_no,'') ILIKE $4 OR coalesce(w.wo_no,'') ILIKE $4
          OR coalesce(affected_stage.name,'') ILIKE $4
          OR d.reason ILIKE $4 OR coalesce(d.cause_code,'') ILIKE $4)
      ORDER BY d.started_at DESC LIMIT 500`,
    [filters.status||null,filters.severity||null,filters.search,search],
  );
  res.json(r.rows);
}));

staff.post("/operations/delays/:id/resolve", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const b = z.object({ resolution_note:z.string().trim().max(1000).optional() }).parse(req.body);
  const r = await pool.query(
    `UPDATE operations_delay_exceptions
      SET status='resolved',resolved_at=now(),resolution_note=$2,resolved_by=$3
      WHERE id=$1 RETURNING *`,
    [uuid.parse(req.params.id),b.resolution_note||null,req.staff.sub],
  );
  if (!r.rowCount) return res.status(404).json({error:"Delay exception not found"});
  await audit("staff",req.staff.sub,"operations.delay.resolve",r.rows[0].id);
  res.json(r.rows[0]);
}));

staff.get("/operations/calendar", need(), h(async (req, res) => {
  const view = z.enum(["month","week","agenda"]).default("agenda").parse(req.query.view);
  const from = z.string().date().optional().parse(req.query.from);
  const to = z.string().date().optional().parse(req.query.to);
  const r = await pool.query(
    `WITH calendar_rows AS (
       SELECT e.id,e.file_id,e.work_order_id,e.title,e.event_type,e.start_at,e.end_at,e.all_day,
              e.status,e.location,e.notes,f.ref AS file_ref,w.wo_no
         FROM operations_calendar_events e
         LEFT JOIN job_files f ON f.id=e.file_id
         LEFT JOIN work_orders w ON w.id=e.work_order_id
       UNION ALL
       SELECT te.id,te.file_id,te.work_order_id,coalesce(nullif(ms.name,''),nullif(te.public_note,''),'Milestone'),
              'milestone',te.occurred_at,NULL::timestamptz,false,
              CASE WHEN f.status='active' THEN 'scheduled' ELSE 'completed' END,
              NULL::text,coalesce(te.public_note,te.internal_note),f.ref,w.wo_no
         FROM tracking_events te
         JOIN job_files f ON f.id=te.file_id
         JOIN milestone_stages ms ON ms.code=te.stage
         LEFT JOIN work_orders w ON w.id=te.work_order_id
        WHERE te.event_type<>'exception'
       UNION ALL
       SELECT d.id,d.file_id,d.work_order_id,d.reason,'delay',d.started_at,NULL::timestamptz,false,
              CASE WHEN d.status IN ('resolved','cancelled') THEN 'completed' ELSE 'scheduled' END,
              NULL::text,d.resolution_note,f.ref,w.wo_no
         FROM operations_delay_exceptions d
         JOIN job_files f ON f.id=d.file_id
         LEFT JOIN work_orders w ON w.id=d.work_order_id
       UNION ALL
       SELECT f.id,f.id,NULL::uuid,
              'Vessel ETA: ' || coalesce(nullif(f.vessel,''),nullif(f.carrier,''),f.ref),
              'vessel_eta',f.eta::timestamp AT TIME ZONE 'Africa/Nairobi',NULL::timestamptz,true,
              CASE WHEN f.status='active' THEN 'scheduled' ELSE 'completed' END,
              NULL::text,NULL::text,f.ref,NULL::text
         FROM job_files f
        WHERE f.eta IS NOT NULL
       UNION ALL
       SELECT d.id,d.file_id,d.work_order_id,'Document expiry: ' || d.title,
              'document_expiry',d.expiry_date::timestamp AT TIME ZONE 'Africa/Nairobi',NULL::timestamptz,true,
              CASE WHEN d.status='expired' THEN 'completed' ELSE 'scheduled' END,
              NULL::text,d.notes,f.ref,w.wo_no
         FROM operations_document_register d
         LEFT JOIN job_files f ON f.id=d.file_id
         LEFT JOIN work_orders w ON w.id=d.work_order_id
        WHERE d.expiry_date IS NOT NULL AND d.status<>'archived'
     )
     SELECT * FROM calendar_rows
      WHERE ($1::date IS NULL OR start_at >= ($1::date::timestamp AT TIME ZONE 'Africa/Nairobi'))
        AND ($2::date IS NULL OR start_at < (($2::date + 1)::timestamp AT TIME ZONE 'Africa/Nairobi'))
      ORDER BY start_at,id LIMIT 1000`,
    [from||null,to||null],
  );
  res.json({view,rows:r.rows});
}));

staff.post("/operations/calendar", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const b = calendarEventSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_calendar_events
      (file_id,work_order_id,title,event_type,start_at,end_at,all_day,status,location,notes,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [b.file_id||null,b.work_order_id||null,b.title,b.event_type,b.start_at,b.end_at||null,b.all_day,b.status,b.location||null,b.notes||null,req.staff.sub],
  );
  await audit("staff",req.staff.sub,"operations.calendar.create",r.rows[0].id,{title:b.title});
  res.status(201).json(r.rows[0]);
}));

staff.get("/operations/documents", need(), h(async (req, res) => {
  const fileId = z.string().uuid().optional().parse(req.query.file_id);
  const r = await pool.query(
    `SELECT d.*,f.ref AS file_ref,w.wo_no
       FROM operations_document_register d
       LEFT JOIN job_files f ON f.id=d.file_id
       LEFT JOIN work_orders w ON w.id=d.work_order_id
      WHERE ($1::uuid IS NULL OR d.file_id=$1)
      ORDER BY d.created_at DESC LIMIT 1000`,
    [fileId||null],
  );
  res.json(r.rows);
}));

staff.post("/operations/documents", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const b = documentRegisterSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_document_register
      (file_id,work_order_id,document_id,register_no,document_type,reference_no,title,status,issue_date,expiry_date,received_at,notes,uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [b.file_id||null,b.work_order_id||null,b.document_id||null,b.register_no||null,b.document_type,b.reference_no||null,b.title,b.status,b.issue_date||null,b.expiry_date||null,b.received_at||null,b.notes||null,req.staff.sub],
  );
  await audit("staff",req.staff.sub,"operations.document.register",r.rows[0].id,{title:b.title,document_type:b.document_type});
  res.status(201).json(r.rows[0]);
}));

staff.patch("/operations/documents/:id", need("admin", "ops_manager", "clerk"), h(async (req,res)=>{
  const id = uuid.parse(req.params.id);
  const { status } = documentRegisterStatusSchema.parse(req.body);
  const result = await pool.query(
    `UPDATE operations_document_register SET status=$2
     WHERE id=$1 RETURNING id,document_id,status`,
    [id,status],
  );
  if (!result.rowCount) return res.status(404).json({error:"Document register entry not found"});
  await audit("staff",req.staff.sub,"operations.document.status",id,{status});
  res.json(result.rows[0]);
}));

staff.post("/files/:id/declarations", need("admin", "ops_manager", "clerk"), h(async (req, res) => {
  const b = declarationSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_declarations
      (file_id,declaration_no,declaration_date,hs_code,origin_country,customs_value,currency,exchange_rate,duty_basis,status,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [uuid.parse(req.params.id),b.declaration_no||null,b.declaration_date||null,b.hs_code||null,b.origin_country||null,b.customs_value||null,b.currency,b.exchange_rate,b.duty_basis||null,b.status,req.staff.sub],
  );
  await audit("staff",req.staff.sub,"operations.declaration.create",r.rows[0].id,{estimate_only:true});
  res.status(201).json(r.rows[0]);
}));

staff.get("/operations/declarations", need(), h(async (req, res) => {
  const r = await pool.query(
    `SELECT d.*,f.ref AS file_ref
       FROM operations_declarations d JOIN job_files f ON f.id=d.file_id
      ORDER BY d.created_at DESC LIMIT 500`,
  );
  res.json(r.rows);
}));

staff.post("/operations/estimate-rules", need("admin", "finance"), h(async (req, res) => {
  const b = estimateRuleSchema.parse(req.body);
  const r = await pool.query(
    `INSERT INTO operations_estimate_rule_versions
      (jurisdiction,rule_type,rule_key,label,rate,fixed_amount,currency,effective_from,effective_to,active,source_note,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [b.jurisdiction,b.rule_type,b.rule_key,b.label,b.rate,b.fixed_amount,b.currency,b.effective_from,b.effective_to||null,b.active,b.source_note||null,req.staff.sub],
  );
  await audit("staff",req.staff.sub,"operations.estimate_rule.create",r.rows[0].id,{effective_from:b.effective_from});
  res.status(201).json(r.rows[0]);
}));

staff.get("/operations/estimate-rules", need("admin","finance","ops_manager","clerk"), h(async (req,res)=>{
  const r=await pool.query(`SELECT * FROM operations_estimate_rule_versions ORDER BY effective_from DESC,rule_type,rule_key`);
  res.json(r.rows);
}));

staff.post("/operations/declarations/:id/kra-cet-estimate", need("admin", "ops_manager", "clerk", "finance"), h(async (req,res)=>{
  const b=estimateWorksheetSchema.parse(req.body);
  const estimate=await calculateEstimateOnly(pool,uuid.parse(req.params.id),b.effective_date);
  const r=await pool.query(
    `INSERT INTO operations_kra_cet_estimates
      (declaration_id,estimate_only,worksheet,currency,estimated_total,effective_date,rule_version_refs,disclaimer,created_by)
     VALUES ($1,true,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.params.id,estimate.worksheet,estimate.currency,estimate.estimated_total,b.effective_date,JSON.stringify(estimate.rule_version_refs),estimateOnlyDisclaimer,req.staff.sub],
  );
  await audit("staff",req.staff.sub,"operations.kra_cet_estimate.create",r.rows[0].id,{estimate_only:true,effective_date:b.effective_date});
  res.status(201).json({...r.rows[0],estimate_only:true,disclaimer:estimateOnlyDisclaimer});
}));

staff.post(
  "/files/:id/work-orders",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const b = z.object({
      container_no: z.string().min(4).max(20).optional(),
      size_type: z.string().max(20).optional(),
      ...workOrderSchema.shape,
    }).parse(req.body);
    const r = await pool.query(
      `INSERT INTO work_orders
        (file_id,wo_no,container_no,size_type,work_order_type,description,priority,assigned_to,due_at,status,tracking_20_fields,tracking_18_fields)
       VALUES ($1,'WO-'||(SELECT count(*)+1 FROM work_orders WHERE file_id=$1),$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [uuid.parse(req.params.id),b.container_no?.toUpperCase()||null,b.size_type||null,b.work_order_type,b.description||null,b.priority,b.assigned_to||null,b.due_at||null,b.status,b.tracking_20_fields||{},b.tracking_18_fields||{}],
    );
    await audit("staff",req.staff.sub,"operations.work_order.create",r.rows[0].id,{file_id:req.params.id});
    res.status(201).json(r.rows[0]);
  }),
);
staff.put(
  "/operations/work-orders/:id",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const b = z.object({
      container_no: z.string().min(4).max(20).optional().nullable(),
      size_type: z.string().max(20).optional().nullable(),
      ...workOrderSchema.shape,
    }).parse(req.body);
    const r = await pool.query(
      `UPDATE work_orders SET
        container_no=COALESCE($2,container_no),
        size_type=COALESCE($3,size_type),
        work_order_type=$4,description=$5,priority=$6,assigned_to=$7,due_at=$8,status=$9,
        tracking_20_fields=$10,tracking_18_fields=$11,updated_at=now()
       WHERE id=$1 RETURNING *`,
      [uuid.parse(req.params.id),b.container_no?.toUpperCase()||null,b.size_type||null,b.work_order_type,b.description||null,b.priority,b.assigned_to||null,b.due_at||null,b.status,b.tracking_20_fields||{},b.tracking_18_fields||{}],
    );
    if (!r.rowCount) return res.status(404).json({error:"Work order not found"});
    await audit("staff",req.staff.sub,"operations.work_order.update",r.rows[0].id,{status:b.status});
    res.json(r.rows[0]);
  }),
);
staff.get("/operations/tracking-fields", need(), h(async (req,res)=>{
  const trackingSet = z.enum(["20_field", "18_field"]).optional().parse(req.query.tracking_set);
  const r=await pool.query(`SELECT tracking_set,field_key,label,position
    FROM operations_tracking_field_definitions
    WHERE active=true AND effective_from<=CURRENT_DATE AND (effective_to IS NULL OR effective_to>=CURRENT_DATE)
      AND ($1::text IS NULL OR tracking_set=$1)
    ORDER BY tracking_set,position`, [trackingSet || null]);
  res.json(r.rows);
}));
staff.get("/operations/tracking", need(), h(async (req,res)=>{
  const filters = shipmentTrackingQuerySchema.parse(req.query);
  const search = `%${filters.search}%`;
  const offset = (filters.page - 1) * filters.limit;
  const where = `WHERE ($1::text IS NULL OR f.status=$1)
      AND (($2='20_field' AND upper(w.work_order_type)='CONTAINER')
        OR ($2='18_field' AND upper(w.work_order_type)<>'CONTAINER'))
      AND ($3='' OR f.ref ILIKE $4 OR coalesce(f.bl_no,'') ILIKE $4
        OR coalesce(w.container_no,'') ILIKE $4 OR e.name ILIKE $4
        OR coalesce(t.truck_plate,'') ILIKE $4 OR coalesce(w.tracking_20_fields::text,'') ILIKE $4
        OR coalesce(w.tracking_18_fields::text,'') ILIKE $4)
      AND ($5::date IS NULL OR f.eta >= $5)
      AND ($6::date IS NULL OR f.eta < ($6::date + 1))`;
  const [rows, count] = await Promise.all([
    pool.query(
      `SELECT w.id,w.file_id,w.wo_no,w.container_no,w.size_type,w.work_order_type,w.status,
          w.tracking_20_fields,w.tracking_18_fields,f.ref AS file_ref,f.bl_no,f.route,
          f.eta,f.status AS file_status,e.name AS customer,t.truck_plate,t.last_location_text
       FROM work_orders w
       JOIN job_files f ON f.id=w.file_id
       JOIN entities e ON e.id=f.customer_id
       LEFT JOIN LATERAL (
         SELECT truck_plate,last_location_text FROM trips
         WHERE file_id=f.id ORDER BY last_ping_at DESC NULLS LAST LIMIT 1
       ) t ON true
       ${where}
       ORDER BY f.eta NULLS LAST,f.opened_at DESC,w.wo_no
       LIMIT $7 OFFSET $8`,
      [filters.status || null,filters.tracking_set,filters.search,search,filters.from || null,filters.to || null,filters.limit,offset],
    ),
    pool.query(
      `SELECT count(*)::int AS count
       FROM work_orders w
       JOIN job_files f ON f.id=w.file_id
       JOIN entities e ON e.id=f.customer_id
       LEFT JOIN LATERAL (
         SELECT truck_plate,last_location_text FROM trips
         WHERE file_id=f.id ORDER BY last_ping_at DESC NULLS LAST LIMIT 1
       ) t ON true
       ${where}`,
      [filters.status || null,filters.tracking_set,filters.search,search,filters.from || null,filters.to || null],
    ),
  ]);
  const total = count.rows[0].count;
  res.json({ rows: rows.rows, total, page: filters.page, limit: filters.limit, pages: Math.ceil(total / filters.limit) });
}));
staff.patch("/operations/work-orders/:id/tracking", need("admin", "ops_manager", "clerk"), h(async (req,res)=>{
  const id = uuid.parse(req.params.id);
  const b = shipmentTrackingUpdateSchema.parse(req.body);
  const field = await pool.query(
    `SELECT 1 FROM operations_tracking_field_definitions
      WHERE tracking_set=$1 AND field_key=$2 AND active=true
        AND effective_from<=CURRENT_DATE AND (effective_to IS NULL OR effective_to>=CURRENT_DATE)`,
    [b.tracking_set,b.field_key],
  );
  if (!field.rowCount) return res.status(400).json({error:"Unknown tracking field"});
  const updated = await pool.query(
    `UPDATE work_orders SET
       tracking_20_fields=CASE WHEN $2='20_field'
         THEN jsonb_set(tracking_20_fields,ARRAY[$3],to_jsonb($4::text),true)
         ELSE tracking_20_fields END,
       tracking_18_fields=CASE WHEN $2='18_field'
         THEN jsonb_set(tracking_18_fields,ARRAY[$3],to_jsonb($4::text),true)
         ELSE tracking_18_fields END,
       updated_at=now()
     WHERE id=$1 AND (($2='20_field' AND upper(work_order_type)='CONTAINER')
       OR ($2='18_field' AND upper(work_order_type)<>'CONTAINER'))
     RETURNING id`,
    [id,b.tracking_set,b.field_key,b.value],
  );
  if (!updated.rowCount) return res.status(404).json({error:"Matching work order not found"});
  await audit("staff",req.staff.sub,"operations.tracking.update",id,{tracking_set:b.tracking_set,field_key:b.field_key});
  res.json({ok:true});
}));
staff.post(
  "/files/:id/trips",
  need("admin", "ops_manager", "clerk"),
  h(async (req, res) => {
    const b = z
      .object({
        truck_plate: z.string().min(3).max(20),
        trailer_plate: z.string().trim().max(20).nullable().optional(),
        transporter_id: z.string().uuid().nullable().optional(),
        driver_name: z.string().max(80).optional(),
        driver_phone: z.string().max(30).optional(),
      })
      .parse(req.body);
    if (b.transporter_id) {
      const transporter = await pool.query(
        `SELECT 1 FROM entities e
         WHERE e.id=$1 AND e.active
           AND (e.role::text='transporter' OR EXISTS (
             SELECT 1 FROM entity_role_assignments era
             WHERE era.entity_id=e.id AND era.role_key='transporter'
           ))`,
        [b.transporter_id],
      );
      if (!transporter.rowCount)
        return res.status(400).json({ error: "Select an active transporter entity." });
    }
    await pool.query(
      `INSERT INTO trips(file_id,transporter_id,truck_plate,trailer_plate,driver_name,driver_phone)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        uuid.parse(req.params.id),
        b.transporter_id || null,
        b.truck_plate.toUpperCase(),
        b.trailer_plate?.toUpperCase() || null,
        b.driver_name,
        b.driver_phone,
      ],
    );
    res.status(201).json({ ok: true });
  }),
);
staff.post(
  "/files/:id/cost-lines",
  need("admin", "ops_manager", "finance"),
  h(async (req, res) => {
    const b = z
      .object({
        kind: z.enum(["estimate", "actual"]),
        account_type: z.enum(["income", "expense", "disbursement"]),
        account_name: z.string().min(2).max(120),
        rate: z.number().min(0),
        qty: z.number().positive().default(1),
      })
      .parse(req.body);
    await pool.query(
      "INSERT INTO cost_lines(file_id,kind,account_type,account_name,rate,qty) VALUES ($1,$2,$3,$4,$5,$6)",
      [
        uuid.parse(req.params.id),
        b.kind,
        b.account_type,
        b.account_name,
        b.rate,
        b.qty,
      ],
    );
    res.status(201).json({ ok: true });
  }),
);
staff.use(
  "/finance",
  createFinanceRouter({ pool, need, audit }),
);
staff.use(
  "/reports",
  createReportsRouter({ pool, need }),
);
staff.use(
  "/hr",
  createHrRouter({ pool, need, audit }),
);
app.use("/api/staff", staff);

// ====================== website + ERP (served by this same server) ======================
const PUBDIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public",
);
app.use("/erp", express.static(path.join(PUBDIR, "erp")));
app.use("/portal", express.static(path.join(PUBDIR, "portal")));
app.use("/", express.static(path.join(PUBDIR, "site")));

// ====================== errors ======================
app.get(
  "/api/health",
  h(async (req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true, database: "connected" });
  }),
);
app.use((err, req, res, next) => {
  if (err instanceof ZodError)
    return res.status(400).json({
      error: "Invalid input",
      details: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    });
  if (Number.isInteger(err.status) && err.status >= 400 && err.status < 600)
    return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: "Server error" });
});
if (!process.env.VERCEL)
  app.listen(PORT, () => console.log(`Alkabar ERP API on :${PORT}`));
export default app;
