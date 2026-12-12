BEGIN;

ALTER TYPE entity_role ADD VALUE IF NOT EXISTS 'supplier';
ALTER TYPE entity_role ADD VALUE IF NOT EXISTS 'intermediary';

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS converted_entity_id uuid REFERENCES entities(id),
  ADD COLUMN IF NOT EXISTS converted_at timestamptz;

CREATE INDEX IF NOT EXISTS leads_converted_entity_idx
  ON leads(converted_entity_id);

CREATE TABLE IF NOT EXISTS portal_preview_audit_events (
  id bigserial PRIMARY KEY,
  preview_session_id uuid NOT NULL REFERENCES portal_preview_sessions(id),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id),
  entity_id uuid NOT NULL REFERENCES entities(id),
  event_type text NOT NULL CHECK (event_type IN ('start','read','stop')),
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS portal_preview_audit_session_idx
  ON portal_preview_audit_events(preview_session_id, at DESC);

CREATE OR REPLACE FUNCTION prevent_portal_preview_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'portal preview audit is append-only';
END
$$;

DROP TRIGGER IF EXISTS portal_preview_audit_no_update ON portal_preview_audit_events;
CREATE TRIGGER portal_preview_audit_no_update
  BEFORE UPDATE OR DELETE ON portal_preview_audit_events
  FOR EACH ROW EXECUTE FUNCTION prevent_portal_preview_audit_mutation();

COMMIT;
