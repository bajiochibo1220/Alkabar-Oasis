BEGIN;

ALTER TABLE operations_delay_exceptions
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'medium';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='operations_delay_severity_check'
      AND conrelid='operations_delay_exceptions'::regclass
  ) THEN
    ALTER TABLE operations_delay_exceptions
      ADD CONSTRAINT operations_delay_severity_check
      CHECK (severity IN ('low','medium','high','critical'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS operations_delay_severity_idx
  ON operations_delay_exceptions(severity,started_at DESC);

COMMIT;
