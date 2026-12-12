BEGIN;

CREATE TABLE IF NOT EXISTS staff_roles (
  role_key text PRIMARY KEY CHECK (role_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  name text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 2 AND 80),
  built_in boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS staff_permissions (
  permission_key text PRIMARY KEY,
  description text NOT NULL
);

CREATE TABLE IF NOT EXISTS staff_role_permissions (
  role_key text NOT NULL REFERENCES staff_roles(role_key) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES staff_permissions(permission_key) ON DELETE CASCADE,
  PRIMARY KEY (role_key, permission_key)
);

CREATE TABLE IF NOT EXISTS staff_user_roles (
  staff_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  role_key text NOT NULL REFERENCES staff_roles(role_key),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_user_id, role_key)
);
CREATE INDEX IF NOT EXISTS staff_user_roles_role_idx ON staff_user_roles(role_key);

INSERT INTO staff_roles(role_key, name, built_in) VALUES
  ('admin', 'Super Admin', true),
  ('ops_manager', 'Operations manager', true),
  ('clerk', 'Clerk', true),
  ('finance', 'Finance', true)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO staff_permissions(permission_key, description) VALUES
  ('staff.access', 'Sign in to and access the staff ERP'),
  ('staff.users.read', 'View staff accounts'),
  ('staff.users.manage', 'Create, update, and deactivate staff accounts'),
  ('staff.roles.manage', 'Manage staff roles and permission assignments'),
  ('staff.workflow.manage', 'Configure milestone workflow definitions'),
  ('staff.audit.read', 'View immutable audit and security activity'),
  ('staff.security.read', 'View system security and integration status'),
  ('staff.portal.manage', 'Review portal accounts and run read-only previews'),
  ('staff.crm.read', 'View CRM leads and quotations'),
  ('staff.crm.manage', 'Manage CRM leads and quotations'),
  ('staff.quotes.read', 'View quotations'),
  ('staff.quotes.manage', 'Manage and send quotations'),
  ('staff.entities.read', 'View entity directory records'),
  ('staff.entities.manage', 'Create and update entity directory records'),
  ('staff.operations.read', 'View operational files and transport data'),
  ('staff.operations.manage', 'Manage operational files and transport data'),
  ('staff.finance.read', 'View costing and finance records'),
  ('staff.finance.manage', 'Manage costing and finance records'),
  ('staff.reports.read', 'View operational reports'),
  ('staff.website.manage', 'Manage public website content and services'),
  ('staff.workbooks.read', 'View shared workbooks'),
  ('staff.workbooks.manage', 'Create and edit shared workbooks')
ON CONFLICT (permission_key) DO NOTHING;

WITH defaults AS (
  SELECT 'admin'::text AS role_key, permission_key
  FROM staff_permissions
  UNION ALL
  SELECT role_key, permission_key
  FROM (VALUES
    ('ops_manager','staff.access'),
    ('ops_manager','staff.security.read'),
    ('ops_manager','staff.audit.read'),
    ('ops_manager','staff.portal.manage'),
    ('ops_manager','staff.crm.read'),
    ('ops_manager','staff.crm.manage'),
    ('ops_manager','staff.quotes.read'),
    ('ops_manager','staff.quotes.manage'),
    ('ops_manager','staff.entities.read'),
    ('ops_manager','staff.entities.manage'),
    ('ops_manager','staff.operations.read'),
    ('ops_manager','staff.operations.manage'),
    ('ops_manager','staff.finance.read'),
    ('ops_manager','staff.finance.manage'),
    ('ops_manager','staff.reports.read'),
    ('ops_manager','staff.website.manage'),
    ('ops_manager','staff.workbooks.read'),
    ('ops_manager','staff.workbooks.manage'),
    ('clerk','staff.access'),
    ('clerk','staff.entities.read'),
    ('clerk','staff.operations.read'),
    ('clerk','staff.operations.manage'),
    ('clerk','staff.quotes.read'),
    ('clerk','staff.finance.read'),
    ('clerk','staff.reports.read'),
    ('clerk','staff.workbooks.read'),
    ('clerk','staff.workbooks.manage'),
    ('finance','staff.access'),
    ('finance','staff.entities.read'),
    ('finance','staff.operations.read'),
    ('finance','staff.quotes.read'),
    ('finance','staff.quotes.manage'),
    ('finance','staff.finance.read'),
    ('finance','staff.finance.manage'),
    ('finance','staff.reports.read'),
    ('finance','staff.workbooks.read'),
    ('finance','staff.workbooks.manage')
  ) AS role_defaults(role_key, permission_key)
)
INSERT INTO staff_role_permissions(role_key, permission_key)
SELECT d.role_key, d.permission_key
FROM defaults d
WHERE NOT EXISTS (
  SELECT 1 FROM staff_role_permissions existing
  WHERE existing.role_key=d.role_key
)
ON CONFLICT DO NOTHING;

INSERT INTO staff_user_roles(staff_user_id, role_key)
SELECT u.id, u.role::text FROM staff_users u
WHERE NOT EXISTS (
  SELECT 1 FROM staff_user_roles assigned WHERE assigned.staff_user_id=u.id
)
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS workflow_settings (
  workflow_key text PRIMARY KEY CHECK (workflow_key ~ '^[a-z0-9][a-z0-9_-]*$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  step_count smallint NOT NULL CHECK (step_count IN (44,51)),
  steps jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array'),
  updated_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_array_length(steps) = step_count)
);

INSERT INTO workflow_settings(workflow_key, name, step_count, steps)
SELECT 'standard-44', 'Standard 44-step workflow', 44,
       jsonb_agg(jsonb_build_object('step', n, 'label', 'Step ' || lpad(n::text, 2, '0'), 'enabled', true) ORDER BY n)
FROM generate_series(1,44) AS steps(n)
ON CONFLICT (workflow_key) DO NOTHING;

INSERT INTO workflow_settings(workflow_key, name, step_count, steps)
SELECT 'extended-51', 'Extended 51-step workflow', 51,
       jsonb_agg(jsonb_build_object('step', n, 'label', 'Step ' || lpad(n::text, 2, '0'), 'enabled', true) ORDER BY n)
FROM generate_series(1,51) AS steps(n)
ON CONFLICT (workflow_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS portal_preview_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id),
  entity_id uuid NOT NULL REFERENCES entities(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS portal_preview_sessions_actor_idx
  ON portal_preview_sessions(staff_user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  actor_type text NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  target text,
  meta jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_at_idx ON audit_logs(at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; % is not permitted', TG_OP
    USING ERRCODE = '55000';
END
$$;

DROP TRIGGER IF EXISTS audit_logs_no_row_mutation ON audit_logs;
CREATE TRIGGER audit_logs_no_row_mutation
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();
DROP TRIGGER IF EXISTS audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_log_mutation();

COMMIT;
