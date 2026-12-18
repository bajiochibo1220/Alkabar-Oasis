BEGIN;

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS transporter_id uuid REFERENCES entities(id);

COMMIT;
