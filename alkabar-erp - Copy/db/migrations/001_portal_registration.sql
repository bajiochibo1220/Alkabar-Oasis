-- Upgrade an existing database for the standalone, ERP-configurable portal.
ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS client_type_requested text;
ALTER TABLE portal_users ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz;

INSERT INTO site_settings(key, value) VALUES
  ('portal_eyebrow','Alkabar Oasis client portal'),
  ('portal_headline','Your cargo. In clear view.'),
  ('portal_intro','Keep shipments, paperwork and updates connected in one secure workspace.'),
  ('portal_badge','Connecting markets. Creating opportunities.'),
  ('portal_login_title','Welcome back'),
  ('portal_login_subtitle','Sign in to your client workspace.'),
  ('portal_register_title','Create your account'),
  ('portal_register_subtitle','Set up your secure client workspace.'),
  ('portal_terms_text','I accept the Terms and Privacy Policy.'),
  ('portal_client_types','Importer,Exporter,Freight forwarder,Transporter,Clearing agent,Other')
ON CONFLICT (key) DO NOTHING;
