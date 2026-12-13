BEGIN;

ALTER TABLE entities
  ADD COLUMN IF NOT EXISTS corridors_routes text,
  ADD COLUMN IF NOT EXISTS scac text,
  ADD COLUMN IF NOT EXISTS line_registration text,
  ADD COLUMN IF NOT EXISTS operating_bank_account text;

COMMIT;
