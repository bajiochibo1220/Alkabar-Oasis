-- Set the screenshot-approved homepage copy for existing installs while
-- preserving any copy that a site owner has already customized in the ERP.
UPDATE site_settings
SET value = 'Port to doorstep', updated_at = now()
WHERE key = 'hero_eyebrow'
  AND value = 'Mombasa · Malaba · Kampala';

UPDATE site_settings
SET value = 'Cargo cleared at the port, delivered on time.', updated_at = now()
WHERE key = 'hero_title'
  AND value = 'Building trusted global connections';

UPDATE site_settings
SET value = 'We prepare the documents, coordinate release and book the transport. You get a clear update at every stage.', updated_at = now()
WHERE key = 'hero_text'
  AND value = 'Customs clearance, freight forwarding and transport brokerage across the East African corridor, with live tracking in your own client portal.';

INSERT INTO site_settings(key, value) VALUES
  ('hero_eyebrow', 'Port to doorstep'),
  ('hero_title', 'Cargo cleared at the port, delivered on time.'),
  ('hero_text', 'We prepare the documents, coordinate release and book the transport. You get a clear update at every stage.')
ON CONFLICT (key) DO NOTHING;
