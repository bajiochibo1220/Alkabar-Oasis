-- Owner-managed social links and longer descriptions for public service pages.
ALTER TABLE services ADD COLUMN IF NOT EXISTS details text NOT NULL DEFAULT '';

INSERT INTO site_settings(key, value) VALUES
  ('social_facebook', ''),
  ('social_instagram', ''),
  ('social_linkedin', ''),
  ('social_x', ''),
  ('social_tiktok', ''),
  ('social_youtube', '')
ON CONFLICT (key) DO NOTHING;
