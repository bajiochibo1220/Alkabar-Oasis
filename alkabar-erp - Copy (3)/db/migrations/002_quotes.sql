-- Quotation requests, priced offers and conversion into operational job files.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname='quote_status') THEN
    CREATE TYPE quote_status AS ENUM ('requested','sent','accepted','declined','converted','expired');
  END IF;
END $$;
CREATE SEQUENCE IF NOT EXISTS quote_seq;
CREATE TABLE IF NOT EXISTS quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number text UNIQUE NOT NULL DEFAULT ('Q-' || extract(year from now())::text || '-' || lpad(nextval('quote_seq')::text, 6, '0')),
  customer_id uuid NOT NULL REFERENCES entities(id), requested_by uuid REFERENCES portal_users(id), service_id uuid REFERENCES services(id),
  file_type file_type NOT NULL DEFAULT 'IM', origin text NOT NULL, destination text NOT NULL, commodity text, details text,
  status quote_status NOT NULL DEFAULT 'requested', currency text CHECK (currency IN ('KES','USD')), valid_until date, notes text,
  created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz, responded_at timestamptz, converted_at timestamptz
);
CREATE INDEX IF NOT EXISTS quotes_customer_created_idx ON quotes(customer_id, created_at DESC);
CREATE TABLE IF NOT EXISTS quote_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), quote_id uuid NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  description text NOT NULL, qty numeric(10,2) NOT NULL DEFAULT 1 CHECK (qty > 0), rate numeric(14,2) NOT NULL CHECK (rate >= 0), sort int NOT NULL DEFAULT 0
);
ALTER TABLE job_files ADD COLUMN IF NOT EXISTS quote_id uuid UNIQUE REFERENCES quotes(id);
GRANT SELECT (id, number, customer_id, service_id, file_type, origin, destination, commodity, details, status, currency, valid_until, notes, created_at, sent_at, responded_at, converted_at) ON quotes TO portal_ro;
GRANT SELECT (id, quote_id, description, qty, rate, sort) ON quote_lines TO portal_ro;
GRANT SELECT (id,title) ON services TO portal_ro;
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE quote_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY p_quotes ON quotes FOR SELECT TO portal_ro
  USING (customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
CREATE POLICY p_quote_lines ON quote_lines FOR SELECT TO portal_ro
  USING (EXISTS (SELECT 1 FROM quotes q WHERE q.id = quote_id));
