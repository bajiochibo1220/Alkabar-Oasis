BEGIN;

ALTER TABLE work_orders
  ADD COLUMN IF NOT EXISTS work_order_type text NOT NULL DEFAULT 'CONTAINER',
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES staff_users(id),
  ADD COLUMN IF NOT EXISTS due_at timestamptz,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open',
  ADD COLUMN IF NOT EXISTS tracking_20_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS tracking_18_fields jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='work_orders_priority_check' AND conrelid='work_orders'::regclass
  ) THEN
    ALTER TABLE work_orders ADD CONSTRAINT work_orders_priority_check
      CHECK (priority IN ('low','normal','high','urgent'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname='work_orders_status_check' AND conrelid='work_orders'::regclass
  ) THEN
    ALTER TABLE work_orders ADD CONSTRAINT work_orders_status_check
      CHECK (status IN ('open','in_progress','blocked','completed','cancelled'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS operations_milestone_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow text NOT NULL,
  code smallint NOT NULL,
  name text NOT NULL,
  stage_order integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow, code, effective_from)
);

INSERT INTO operations_milestone_definitions(workflow,code,name,stage_order,effective_from)
SELECT 'default',code,name,code,CURRENT_DATE FROM milestone_stages
ON CONFLICT DO NOTHING;

ALTER TABLE tracking_events
  ADD COLUMN IF NOT EXISTS work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS event_type text NOT NULL DEFAULT 'milestone',
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'info',
  ADD COLUMN IF NOT EXISTS exception_id uuid,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'staff';

CREATE TABLE IF NOT EXISTS operations_delay_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  reason text NOT NULL,
  cause_code text,
  status text NOT NULL DEFAULT 'open',
  started_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolution_note text,
  created_by uuid REFERENCES staff_users(id),
  resolved_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operations_delay_status_check CHECK (status IN ('open','monitoring','resolved','cancelled'))
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='tracking_events_exception_fk'
      AND conrelid='tracking_events'::regclass
  ) THEN
    ALTER TABLE tracking_events
      ADD CONSTRAINT tracking_events_exception_fk
      FOREIGN KEY (exception_id) REFERENCES operations_delay_exceptions(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS operations_delay_file_status_idx
  ON operations_delay_exceptions(file_id,status,started_at DESC);

CREATE TABLE IF NOT EXISTS operations_calendar_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid REFERENCES job_files(id) ON DELETE CASCADE,
  work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  title text NOT NULL,
  event_type text NOT NULL DEFAULT 'task',
  start_at timestamptz NOT NULL,
  end_at timestamptz,
  all_day boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'scheduled',
  location text,
  notes text,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operations_calendar_status_check CHECK (status IN ('scheduled','completed','cancelled'))
);

CREATE INDEX IF NOT EXISTS operations_calendar_range_idx
  ON operations_calendar_events(start_at,end_at);
CREATE INDEX IF NOT EXISTS operations_calendar_file_idx
  ON operations_calendar_events(file_id,start_at);

CREATE TABLE IF NOT EXISTS operations_document_register (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid REFERENCES job_files(id) ON DELETE CASCADE,
  work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  register_no text,
  document_type text NOT NULL,
  reference_no text,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'received',
  issue_date date,
  expiry_date date,
  received_at timestamptz,
  notes text,
  uploaded_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT operations_document_status_check CHECK (status IN ('planned','received','submitted','approved','rejected','expired','archived'))
);

CREATE UNIQUE INDEX IF NOT EXISTS operations_document_register_no_idx
  ON operations_document_register(register_no) WHERE register_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS operations_document_register_file_idx
  ON operations_document_register(file_id,status,expiry_date);

CREATE TABLE IF NOT EXISTS operations_tracking_field_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_set text NOT NULL CHECK (tracking_set IN ('20_field','18_field')),
  field_key text NOT NULL,
  label text NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  active boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL DEFAULT CURRENT_DATE,
  effective_to date,
  UNIQUE (tracking_set,field_key,effective_from)
);

INSERT INTO operations_tracking_field_definitions(tracking_set,field_key,label,position)
SELECT '20_field', 'field_' || n::text, '20-field tracking ' || n::text, n
FROM generate_series(1,20) n
ON CONFLICT DO NOTHING;
INSERT INTO operations_tracking_field_definitions(tracking_set,field_key,label,position)
SELECT '18_field', 'field_' || n::text, '18-field tracking ' || n::text, n
FROM generate_series(1,18) n
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS operations_declarations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id uuid NOT NULL REFERENCES job_files(id) ON DELETE CASCADE,
  declaration_no text,
  declaration_date date,
  hs_code text,
  origin_country text,
  customs_value numeric(18,4),
  currency text NOT NULL DEFAULT 'KES',
  exchange_rate numeric(18,6) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  duty_basis text,
  status text NOT NULL DEFAULT 'draft',
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id,declaration_no)
);

CREATE TABLE IF NOT EXISTS operations_estimate_rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  jurisdiction text NOT NULL DEFAULT 'KE',
  rule_type text NOT NULL,
  rule_key text NOT NULL,
  label text NOT NULL,
  rate numeric(18,8) NOT NULL DEFAULT 0,
  fixed_amount numeric(18,4) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'KES',
  effective_from date NOT NULL,
  effective_to date,
  active boolean NOT NULL DEFAULT true,
  source_note text,
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);

CREATE INDEX IF NOT EXISTS operations_estimate_rules_effective_idx
  ON operations_estimate_rule_versions(rule_type,rule_key,effective_from,effective_to);

CREATE TABLE IF NOT EXISTS operations_kra_cet_estimates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  declaration_id uuid NOT NULL REFERENCES operations_declarations(id) ON DELETE CASCADE,
  estimate_only boolean NOT NULL DEFAULT true,
  worksheet jsonb NOT NULL DEFAULT '{}'::jsonb,
  currency text NOT NULL DEFAULT 'KES',
  estimated_total numeric(18,4) NOT NULL DEFAULT 0,
  effective_date date NOT NULL,
  rule_version_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  disclaimer text NOT NULL DEFAULT 'ESTIMATE ONLY - not an official KRA/CET assessment or filing value',
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS operations_kra_cet_decl_idx
  ON operations_kra_cet_estimates(declaration_id,effective_date DESC);

COMMIT;
