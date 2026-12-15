CREATE TABLE IF NOT EXISTS staff_mfa_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_user_id uuid NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_mfa_challenges_active_idx
  ON staff_mfa_challenges(staff_user_id,expires_at)
  WHERE consumed_at IS NULL;

UPDATE operations_tracking_field_definitions
SET label = CASE position
  WHEN 1 THEN 'Shipment date'
  WHEN 2 THEN 'Bill of lading'
  WHEN 3 THEN 'Customs entry number'
  WHEN 4 THEN 'Origin'
  WHEN 5 THEN 'Destination'
  WHEN 6 THEN 'Carrier'
  WHEN 7 THEN 'Vessel or flight'
  WHEN 8 THEN 'Cargo description'
  WHEN 9 THEN 'Container number'
  WHEN 10 THEN 'Container size and type'
  WHEN 11 THEN 'Seal number'
  WHEN 12 THEN 'Port discharge status'
  WHEN 13 THEN 'CFS or yard position'
  WHEN 14 THEN 'Gate-in time'
  WHEN 15 THEN 'Customs release'
  WHEN 16 THEN 'Transport dispatch'
  WHEN 17 THEN 'Border crossing status'
  WHEN 18 THEN 'Delivery ETA'
  WHEN 19 THEN 'Proof of delivery'
  WHEN 20 THEN 'Shipment status'
END
WHERE tracking_set='20_field';

UPDATE operations_tracking_field_definitions
SET label = CASE position
  WHEN 1 THEN 'Shipment date'
  WHEN 2 THEN 'Bill of lading'
  WHEN 3 THEN 'Customs entry number'
  WHEN 4 THEN 'Origin'
  WHEN 5 THEN 'Destination'
  WHEN 6 THEN 'Cargo type'
  WHEN 7 THEN 'Pieces'
  WHEN 8 THEN 'Gross weight'
  WHEN 9 THEN 'Transport mode'
  WHEN 10 THEN 'Carrier or transporter'
  WHEN 11 THEN 'Vehicle and trailer'
  WHEN 12 THEN 'Dispatch time'
  WHEN 13 THEN 'Clearing status'
  WHEN 14 THEN 'CFS or yard position'
  WHEN 15 THEN 'Border crossing status'
  WHEN 16 THEN 'Delivery ETA'
  WHEN 17 THEN 'Proof of delivery'
  WHEN 18 THEN 'Shipment status'
END
WHERE tracking_set='18_field';
