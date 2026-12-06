ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS phone_verified_at timestamptz;

CREATE TABLE IF NOT EXISTS site_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  alt_text text NOT NULL DEFAULT '',
  slot text UNIQUE,
  asset_type text NOT NULL CHECK (asset_type IN ('image','video')),
  public_id text UNIQUE NOT NULL,
  secure_url text NOT NULL,
  format text NOT NULL,
  version bigint NOT NULL,
  sort int NOT NULL DEFAULT 0,
  uploaded_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_media_order_idx ON site_media(sort, created_at DESC);
