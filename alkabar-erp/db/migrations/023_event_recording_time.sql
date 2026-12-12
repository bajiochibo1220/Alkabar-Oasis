BEGIN;

ALTER TABLE tracking_events
  ADD COLUMN IF NOT EXISTS recorded_at timestamptz;

ALTER TABLE tracking_events
  ALTER COLUMN recorded_at SET DEFAULT now();

CREATE INDEX IF NOT EXISTS tracking_events_recorded_at_idx
  ON tracking_events(recorded_at DESC)
  WHERE recorded_at IS NOT NULL;

COMMIT;
