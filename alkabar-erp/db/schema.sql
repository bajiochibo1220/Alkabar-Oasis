-- Alkabar Oasis ERP: Stage 2 schema (PostgreSQL 14+)
-- Run as the SAME database user the API connects with.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE staff_role    AS ENUM ('admin','ops_manager','clerk','finance');
CREATE TYPE entity_role   AS ENUM ('customer','shipper','receiver','carrier','transporter','bond_agent','clearing_agent','bank','authority','other');
CREATE TYPE file_type     AS ENUM ('IM','EX','TRANSIT','TRANS','TRANSPORT');
CREATE TYPE portal_status AS ENUM ('pending','active','suspended');
CREATE TYPE quote_status  AS ENUM ('requested','sent','accepted','declined','converted','expired');

-- ---------- Reference ----------
CREATE TABLE milestone_stages (code smallint PRIMARY KEY, name text NOT NULL);
INSERT INTO milestone_stages VALUES
 (0,'File opened'),(1,'Documents received'),(2,'Customs cleared'),(3,'Gate out port'),
 (4,'In transit'),(5,'Border crossing'),(6,'Delivered');

-- ---------- People ----------
CREATE TABLE entities (               -- customers, shippers, carriers, transporters...
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE NOT NULL,
  name text NOT NULL,
  role entity_role NOT NULL DEFAULT 'customer',
  country text, tin text,
  contact_name text, email citext, phone text,
  currency text NOT NULL DEFAULT 'USD',
  credit_limit numeric(14,2) NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext UNIQUE NOT NULL,
  name text NOT NULL,
  password_hash text NOT NULL,
  role staff_role NOT NULL DEFAULT 'clerk',
  active boolean NOT NULL DEFAULT true,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE portal_users (           -- website clients; entity_id is set only on staff approval
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext UNIQUE NOT NULL,
  name text NOT NULL,
  phone text,
  company_requested text,
  client_type_requested text,
  terms_accepted_at timestamptz,
  password_hash text NOT NULL,
  password_setup_pending boolean NOT NULL DEFAULT false,
  entity_id uuid REFERENCES entities(id),
  status portal_status NOT NULL DEFAULT 'pending',
  email_verified_at timestamptz,
  phone_verified_at timestamptz,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  approved_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'active' OR entity_id IS NOT NULL)   -- active users MUST be linked to a customer
);

CREATE TABLE email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal_user_id uuid NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify','reset')),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  portal_user_id uuid NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

-- ---------- Operations ----------
CREATE TABLE file_counters (file_type file_type, year int, last int NOT NULL DEFAULT 0, PRIMARY KEY (file_type, year));
CREATE FUNCTION next_file_ref(t file_type) RETURNS text LANGUAGE plpgsql AS $$
DECLARE y int := extract(year from now()); n int;
BEGIN
  INSERT INTO file_counters AS c (file_type, year, last) VALUES (t, y, 1)
  ON CONFLICT (file_type, year) DO UPDATE SET last = c.last + 1 RETURNING c.last INTO n;
  RETURN 'AO-' || t || '/' || y || '/' || lpad(n::text, 4, '0');
END $$;

CREATE TABLE job_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text UNIQUE NOT NULL,
  file_type file_type NOT NULL,
  bl_no text,
  customer_id uuid NOT NULL REFERENCES entities(id),
  shipper_id uuid REFERENCES entities(id),
  receiver_id uuid REFERENCES entities(id),
  route text NOT NULL,
  carrier text, vessel text, commodity text,
  workflow text NOT NULL DEFAULT 'Unassigned',
  clerk_id uuid REFERENCES staff_users(id),
  stage smallint NOT NULL DEFAULT 0 REFERENCES milestone_stages(code),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','closed')),
  eta date,
  opened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON job_files (customer_id);
CREATE INDEX ON job_files (upper(bl_no));

CREATE TABLE work_orders (            -- one per container
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  wo_no text NOT NULL,
  container_no text,
  size_type text,
  stage smallint NOT NULL DEFAULT 0 REFERENCES milestone_stages(code),
  next_action text
);
CREATE INDEX ON work_orders (file_id);
CREATE INDEX ON work_orders (upper(container_no));

CREATE TABLE tracking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  stage smallint NOT NULL REFERENCES milestone_stages(code),
  public_note text,
  internal_note text,                                   -- never granted to portal role
  visible_to_client boolean NOT NULL DEFAULT true,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff_users(id)
);
CREATE INDEX ON tracking_events (file_id, occurred_at);

CREATE TABLE trips (                  -- trucking
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  transporter_id uuid REFERENCES entities(id),
  truck_plate text NOT NULL, trailer_plate text,
  driver_name text, driver_phone text,
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','loaded','on_road','at_border','delivered')),
  last_location_text text, last_lat numeric(9,6), last_lng numeric(9,6),
  progress_pct smallint NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  last_ping_at timestamptz,
  eta date
);
CREATE INDEX ON trips (file_id);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  kind text NOT NULL,                                   -- BL, Customs Entry, Delivery Note...
  filename text NOT NULL,
  storage_key text NOT NULL,
  storage_provider text NOT NULL DEFAULT 'legacy',
  storage_resource_type text NOT NULL DEFAULT 'raw',
  storage_format text,
  storage_version bigint,
  visible_to_client boolean NOT NULL DEFAULT false,     -- hidden unless staff share it
  uploaded_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Finance (staff only, except invoices) ----------
CREATE TABLE cost_lines (             -- estimates and actuals: margins live here
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('estimate','actual')),
  account_type text NOT NULL CHECK (account_type IN ('income','expense','disbursement')),
  account_name text NOT NULL,
  rate numeric(14,2) NOT NULL, qty numeric(10,2) NOT NULL DEFAULT 1,
  approved boolean NOT NULL DEFAULT false
);
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text UNIQUE NOT NULL,
  file_id uuid REFERENCES job_files(id),
  customer_id uuid NOT NULL REFERENCES entities(id),
  amount numeric(14,2) NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  due_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','paid','overdue','void')),
  issued_at timestamptz
);
CREATE INDEX ON invoices (customer_id);
CREATE SEQUENCE invoice_seq;

CREATE SEQUENCE entity_seq;
-- ---------- Website content (edited in the ERP, served to the site) ----------
CREATE TABLE site_settings (key text PRIMARY KEY, value text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE services (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, summary text NOT NULL DEFAULT '', details text NOT NULL DEFAULT '', sort int NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true);
CREATE TABLE site_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  alt_text text NOT NULL DEFAULT '',
  slot text UNIQUE,
  asset_type text NOT NULL CHECK (asset_type IN ('image','video')),
  public_id text UNIQUE NOT NULL,
  secure_url text NOT NULL,
  format text NOT NULL,
  version bigint NOT NULL,
  sort int NOT NULL DEFAULT 0,
  uploaded_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE quote_seq;
CREATE TABLE quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text UNIQUE NOT NULL DEFAULT ('Q-' || extract(year from now())::text || '-' || lpad(nextval('quote_seq')::text, 6, '0')),
  customer_id uuid NOT NULL REFERENCES entities(id), requested_by uuid REFERENCES portal_users(id), service_id uuid REFERENCES services(id),
  file_type file_type NOT NULL DEFAULT 'IM', origin text NOT NULL, destination text NOT NULL, commodity text, details text,
  status quote_status NOT NULL DEFAULT 'requested', currency text CHECK (currency IN ('KES','USD')), valid_until date, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, responded_at timestamptz, converted_at timestamptz
);
CREATE INDEX ON quotes (customer_id, created_at DESC);
CREATE TABLE quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), quote_id uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  description text NOT NULL, qty numeric(10,2) NOT NULL DEFAULT 1 CHECK (qty > 0), rate numeric(14,2) NOT NULL CHECK (rate >= 0), sort int NOT NULL DEFAULT 0
);
ALTER TABLE job_files ADD COLUMN quote_id uuid UNIQUE REFERENCES quotes(id);
-- ---------- CRM + audit ----------
CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_ref text UNIQUE,
  company text, contact text, email text, phone text, message text,
  estimated_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (estimated_value >= 0),
  assigned_to uuid REFERENCES staff_users(id),
  source text NOT NULL DEFAULT 'Website',
  status text NOT NULL DEFAULT 'New' CHECK (status IN ('New','Contacted','Qualified','Proposal Sent','Won','Lost')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  actor_type text NOT NULL, actor_id uuid,
  action text NOT NULL, target text, meta jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

-- =====================================================================
-- CLIENT ISOLATION: the portal API runs queries as role portal_ro with
-- app.customer_id set from the DATABASE (never from the request).
-- Column-level grants hide internal fields; RLS hides other customers.
-- cost_lines, staff_users, leads, audit_logs: NO grants = invisible.
-- =====================================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='portal_ro') THEN CREATE ROLE portal_ro NOLOGIN; END IF;
END $$;
DO $$ BEGIN EXECUTE format('GRANT portal_ro TO %I', current_user); END $$;
GRANT USAGE ON SCHEMA public TO portal_ro;

GRANT SELECT ON milestone_stages TO portal_ro;
GRANT SELECT (id,title) ON services TO portal_ro;
GRANT SELECT (id, ref, file_type, workflow, bl_no, customer_id, route, carrier, vessel, commodity, stage, status, eta, opened_at) ON job_files TO portal_ro;
GRANT SELECT (id, file_id, container_no, size_type, stage) ON work_orders TO portal_ro;
GRANT SELECT (id, file_id, stage, public_note, occurred_at, visible_to_client) ON tracking_events TO portal_ro;
GRANT SELECT (id, file_id, truck_plate, driver_name, driver_phone, status, last_location_text, last_lat, last_lng, progress_pct, last_ping_at, eta) ON trips TO portal_ro;
GRANT SELECT (id, file_id, kind, filename, storage_key, storage_provider, storage_resource_type, storage_format, storage_version, visible_to_client, created_at) ON documents TO portal_ro;
GRANT SELECT (id, number, file_id, customer_id, amount, currency, due_date, status, issued_at) ON invoices TO portal_ro;
GRANT SELECT (id, number, customer_id, service_id, file_type, origin, destination, commodity, details, status, currency, valid_until, notes, created_at, sent_at, responded_at, converted_at) ON quotes TO portal_ro;
GRANT SELECT (id, quote_id, description, qty, rate, sort) ON quote_lines TO portal_ro;

ALTER TABLE job_files       ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_orders     ENABLE ROW LEVEL SECURITY;
ALTER TABLE tracking_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE trips           ENABLE ROW LEVEL SECURITY;
ALTER TABLE documents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices        ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotes          ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_lines     ENABLE ROW LEVEL SECURITY;

CREATE POLICY p_files ON job_files FOR SELECT TO portal_ro
  USING (customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
-- children inherit scope: the subquery on job_files is itself filtered by RLS
CREATE POLICY p_wo     ON work_orders     FOR SELECT TO portal_ro USING (EXISTS (SELECT 1 FROM job_files f WHERE f.id = file_id));
CREATE POLICY p_events ON tracking_events FOR SELECT TO portal_ro USING (visible_to_client AND EXISTS (SELECT 1 FROM job_files f WHERE f.id = file_id));
CREATE POLICY p_trips  ON trips           FOR SELECT TO portal_ro USING (EXISTS (SELECT 1 FROM job_files f WHERE f.id = file_id));
CREATE POLICY p_docs   ON documents       FOR SELECT TO portal_ro USING (visible_to_client AND EXISTS (SELECT 1 FROM job_files f WHERE f.id = file_id));
CREATE POLICY p_inv    ON invoices        FOR SELECT TO portal_ro
  USING (status IN ('issued','paid','overdue') AND customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
CREATE POLICY p_quotes ON quotes FOR SELECT TO portal_ro
  USING (customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
CREATE POLICY p_quote_lines ON quote_lines FOR SELECT TO portal_ro
  USING (EXISTS (SELECT 1 FROM quotes q WHERE q.id = quote_id));

-- ---------- Staff-owned, shared spreadsheet workbooks ----------
CREATE TABLE staff_workbooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  created_by uuid NOT NULL REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_workbooks_updated_at_idx ON staff_workbooks (updated_at DESC);

CREATE TABLE staff_workbook_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workbook_id uuid NOT NULL REFERENCES staff_workbooks(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  position int NOT NULL CHECK (position >= 0),
  UNIQUE (workbook_id, position)
);
CREATE UNIQUE INDEX staff_workbook_columns_label_idx
  ON staff_workbook_columns (workbook_id, lower(label));

CREATE TABLE staff_workbook_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workbook_id uuid NOT NULL REFERENCES staff_workbooks(id) ON DELETE CASCADE,
  position int NOT NULL CHECK (position >= 0),
  linked_job_file_id uuid REFERENCES job_files(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES staff_users(id),
  updated_by uuid NOT NULL REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workbook_id, position)
);
CREATE INDEX staff_workbook_rows_position_idx
  ON staff_workbook_rows (workbook_id, position);
CREATE INDEX staff_workbook_rows_job_idx
  ON staff_workbook_rows (linked_job_file_id) WHERE linked_job_file_id IS NOT NULL;

CREATE TABLE staff_workbook_cells (
  row_id uuid NOT NULL REFERENCES staff_workbook_rows(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES staff_workbook_columns(id) ON DELETE CASCADE,
  value text NOT NULL DEFAULT '',
  updated_by uuid NOT NULL REFERENCES staff_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (row_id, column_id)
);
