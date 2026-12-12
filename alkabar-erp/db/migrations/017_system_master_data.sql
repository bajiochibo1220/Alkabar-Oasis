BEGIN;

ALTER TABLE entities
  ADD COLUMN IF NOT EXISTS pin text,
  ADD COLUMN IF NOT EXISTS gl_account text,
  ADD COLUMN IF NOT EXISTS profit_center text,
  ADD COLUMN IF NOT EXISTS payment_terms text,
  ADD COLUMN IF NOT EXISTS credit_standing text NOT NULL DEFAULT 'good',
  ADD COLUMN IF NOT EXISTS finance_approval_status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS finance_approved_by uuid REFERENCES staff_users(id),
  ADD COLUMN IF NOT EXISTS finance_approved_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='entities_credit_standing_check'
      AND conrelid='entities'::regclass
  ) THEN
    ALTER TABLE entities ADD CONSTRAINT entities_credit_standing_check
      CHECK (credit_standing IN ('good','watch','hold','blocked'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='entities_finance_approval_status_check'
      AND conrelid='entities'::regclass
  ) THEN
    ALTER TABLE entities ADD CONSTRAINT entities_finance_approval_status_check
      CHECK (finance_approval_status IN ('pending','approved','rejected','suspended'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS entity_roles (
  role_key text PRIMARY KEY CHECK (role_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  name text NOT NULL UNIQUE,
  built_in boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS entity_role_assignments (
  entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  role_key text NOT NULL REFERENCES entity_roles(role_key) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_id, role_key)
);
CREATE INDEX IF NOT EXISTS entity_role_assignments_role_idx
  ON entity_role_assignments(role_key);

INSERT INTO entity_roles(role_key, name, built_in) VALUES
  ('customer','Customer',true),
  ('shipper','Shipper',true),
  ('receiver','Receiver',true),
  ('carrier','Carrier',true),
  ('transporter','Transporter',true),
  ('bond_agent','Bond agent',true),
  ('clearing_agent','Clearing agent',true),
  ('bank','Bank',true),
  ('authority','Authority',true),
  ('supplier','Supplier',true),
  ('intermediary','Intermediary',true),
  ('other','Other entity',true)
ON CONFLICT (role_key) DO UPDATE SET
  name=EXCLUDED.name,
  built_in=EXCLUDED.built_in;

INSERT INTO entity_role_assignments(entity_id, role_key)
SELECT e.id, e.role::text
FROM entities e
WHERE e.role IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE INDEX IF NOT EXISTS entities_name_search_idx ON entities(name);
CREATE INDEX IF NOT EXISTS entities_code_search_idx ON entities(code);
CREATE INDEX IF NOT EXISTS entities_active_idx ON entities(active);
CREATE INDEX IF NOT EXISTS entities_finance_approval_idx
  ON entities(finance_approval_status);

COMMIT;
