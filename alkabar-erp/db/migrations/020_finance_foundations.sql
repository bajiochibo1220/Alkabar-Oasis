BEGIN;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS estimate_id uuid,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS finance_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_no text NOT NULL UNIQUE,
  file_id uuid NOT NULL REFERENCES job_files(id),
  entity_id uuid NOT NULL REFERENCES entities(id),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  tax_effective_date date NOT NULL DEFAULT CURRENT_DATE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','accepted','rejected','expired','cancelled')),
  valid_until date,
  notes text,
  subtotal numeric(18,4) NOT NULL DEFAULT 0,
  tax_total numeric(18,4) NOT NULL DEFAULT 0,
  total numeric(18,4) NOT NULL DEFAULT 0,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE SEQUENCE IF NOT EXISTS finance_estimate_seq;
CREATE INDEX IF NOT EXISTS finance_estimates_file_idx ON finance_estimates(file_id,created_at DESC);
CREATE INDEX IF NOT EXISTS finance_estimates_entity_idx ON finance_estimates(entity_id,status);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname='invoices_estimate_id_fkey'
       AND conrelid='invoices'::regclass
  ) THEN
    ALTER TABLE invoices ADD CONSTRAINT invoices_estimate_id_fkey
      FOREIGN KEY (estimate_id) REFERENCES finance_estimates(id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS finance_estimate_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id uuid NOT NULL REFERENCES finance_estimates(id) ON DELETE CASCADE,
  description text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('income','expense','disbursement')),
  quantity numeric(18,4) NOT NULL CHECK (quantity > 0),
  unit_price numeric(18,4) NOT NULL CHECK (unit_price >= 0),
  tax_key text,
  tax_rate numeric(9,4) NOT NULL DEFAULT 0,
  net_amount numeric(18,4) NOT NULL,
  tax_amount numeric(18,4) NOT NULL DEFAULT 0,
  total_amount numeric(18,4) NOT NULL
);
CREATE INDEX IF NOT EXISTS finance_estimate_lines_estimate_idx ON finance_estimate_lines(estimate_id);

CREATE TABLE IF NOT EXISTS finance_job_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id),
  event_type text NOT NULL CHECK (event_type IN ('revenue','cost','disbursement')),
  description text NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  entity_id uuid REFERENCES entities(id),
  reference text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_job_events_file_date_idx ON finance_job_events(file_id,occurred_at DESC);
CREATE INDEX IF NOT EXISTS finance_job_events_type_date_idx ON finance_job_events(event_type,occurred_at);

CREATE TABLE IF NOT EXISTS finance_receivables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid UNIQUE REFERENCES invoices(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES entities(id),
  file_id uuid REFERENCES job_files(id),
  original_amount numeric(18,4) NOT NULL CHECK (original_amount >= 0),
  open_amount numeric(18,4) NOT NULL CHECK (open_amount >= 0),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','partial','paid','overdue','void')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_receivables_entity_due_idx ON finance_receivables(entity_id,due_date,status);

CREATE TABLE IF NOT EXISTS finance_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id uuid NOT NULL REFERENCES entities(id),
  file_id uuid REFERENCES job_files(id),
  number text NOT NULL,
  description text,
  amount numeric(18,4) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','partial','paid','overdue','void')),
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(entity_id,number)
);
CREATE INDEX IF NOT EXISTS finance_bills_entity_due_idx ON finance_bills(entity_id,due_date,status);
CREATE INDEX IF NOT EXISTS finance_bills_file_idx ON finance_bills(file_id);

CREATE TABLE IF NOT EXISTS finance_payables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid UNIQUE REFERENCES finance_bills(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES entities(id),
  file_id uuid REFERENCES job_files(id),
  original_amount numeric(18,4) NOT NULL CHECK (original_amount >= 0),
  open_amount numeric(18,4) NOT NULL CHECK (open_amount >= 0),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','partial','paid','overdue','void')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_payables_entity_due_idx ON finance_payables(entity_id,due_date,status);

CREATE TABLE IF NOT EXISTS finance_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receivable_id uuid NOT NULL REFERENCES finance_receivables(id),
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency IN ('KES','USD')),
  received_at timestamptz NOT NULL DEFAULT now(),
  reference text,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS finance_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payable_id uuid NOT NULL REFERENCES finance_payables(id),
  amount numeric(18,4) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency IN ('KES','USD')),
  paid_at timestamptz NOT NULL DEFAULT now(),
  reference text,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_receipts_ar_idx ON finance_receipts(receivable_id,received_at);
CREATE INDEX IF NOT EXISTS finance_payments_ap_idx ON finance_payments(payable_id,paid_at);

INSERT INTO finance_receivables(invoice_id,entity_id,file_id,original_amount,open_amount,currency,due_date,status)
SELECT i.id,i.customer_id,i.file_id,i.amount,
  CASE WHEN i.status='paid' OR i.status='void' THEN 0 ELSE i.amount END,
  CASE WHEN i.currency IN ('KES','USD') THEN i.currency ELSE 'USD' END,
  i.due_date,
  CASE WHEN i.status IN ('paid','void') THEN i.status
       WHEN i.status='overdue' THEN 'overdue' ELSE 'open' END
FROM invoices i
WHERE i.status <> 'draft'
ON CONFLICT (invoice_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS finance_chart_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('asset','liability','equity','income','expense')),
  parent_code text REFERENCES finance_chart_accounts(code),
  currency text CHECK (currency IS NULL OR currency IN ('KES','USD')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS finance_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_name text NOT NULL UNIQUE,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by uuid REFERENCES staff_users(id),
  closed_at timestamptz,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS finance_periods_range_idx ON finance_periods(starts_on,ends_on,status);

CREATE TABLE IF NOT EXISTS finance_tax_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tax_key text NOT NULL,
  label text NOT NULL,
  jurisdiction text NOT NULL DEFAULT 'KE',
  rate numeric(9,4) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  effective_from date NOT NULL,
  effective_to date,
  active boolean NOT NULL DEFAULT true,
  source_note text,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE(tax_key,jurisdiction,effective_from)
);
CREATE INDEX IF NOT EXISTS finance_tax_effective_idx ON finance_tax_versions(tax_key,jurisdiction,effective_from DESC,effective_to);

CREATE TABLE IF NOT EXISTS finance_bank_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_account text NOT NULL,
  transaction_date date NOT NULL,
  reference text,
  description text NOT NULL,
  amount numeric(18,4) NOT NULL,
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  reconciliation_status text NOT NULL DEFAULT 'unmatched' CHECK (reconciliation_status IN ('unmatched','matched','ignored')),
  matched_record_type text CHECK (matched_record_type IN ('invoice','bill','receipt','payment','job_event')),
  matched_record_id uuid,
  matched_by uuid REFERENCES staff_users(id),
  matched_at timestamptz,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS finance_bank_transactions_recon_idx ON finance_bank_transactions(reconciliation_status,transaction_date);

CREATE TABLE IF NOT EXISTS finance_fixed_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_code text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL,
  entity_id uuid REFERENCES entities(id),
  acquired_on date NOT NULL,
  cost numeric(18,4) NOT NULL CHECK (cost >= 0),
  residual_value numeric(18,4) NOT NULL DEFAULT 0 CHECK (residual_value >= 0 AND residual_value <= cost),
  useful_life_months integer NOT NULL CHECK (useful_life_months > 0),
  currency text NOT NULL DEFAULT 'KES' CHECK (currency IN ('KES','USD')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disposed')),
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS finance_asset_depreciation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id uuid NOT NULL REFERENCES finance_fixed_assets(id),
  period_end date NOT NULL,
  amount numeric(18,4) NOT NULL CHECK (amount >= 0),
  accumulated numeric(18,4) NOT NULL CHECK (accumulated >= 0),
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(asset_id,period_end)
);

COMMIT;
