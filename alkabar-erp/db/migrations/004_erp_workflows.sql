-- Add the workflow and contact fields used by the operational ERP screens.
ALTER TABLE job_files
  ADD COLUMN IF NOT EXISTS workflow text NOT NULL DEFAULT 'Unassigned';

ALTER TABLE entities
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS email citext,
  ADD COLUMN IF NOT EXISTS phone text;

CREATE INDEX IF NOT EXISTS job_files_workflow_status_idx ON job_files (workflow, status);
CREATE INDEX IF NOT EXISTS entities_active_role_name_idx ON entities (active, role, name);
CREATE INDEX IF NOT EXISTS leads_status_source_created_idx ON leads (status, source, created_at DESC);

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS estimated_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (estimated_value >= 0),
  ADD COLUMN IF NOT EXISTS assigned_to uuid REFERENCES staff_users(id);
