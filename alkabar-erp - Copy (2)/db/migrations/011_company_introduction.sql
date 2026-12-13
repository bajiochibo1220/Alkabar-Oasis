-- Replace depot-oriented homepage introduction with the AlKabar Oasis company introduction.
INSERT INTO site_settings(key, value) VALUES
  ('hero_eyebrow', 'Connecting Opportunities. Delivering Excellence.'),
  ('hero_title', 'Welcome to AlKabar Oasis Investment & Logistics Company'),
  ('hero_text', 'Welcome to AlKabar Oasis Investment & Logistics Company. Connecting Opportunities. Delivering Excellence. Building Tomorrow. At AlKabar Oasis Investment & Logistics Company, we are committed to creating value through innovative investment solutions and reliable logistics services. We strive to bridge opportunities, connect markets and provide efficient business solutions that support growth, progress and lasting partnerships. With a strong focus on professionalism, integrity and customer satisfaction, we aim to deliver excellence in every endeavour.'),
  ('hero_1_eyebrow', 'WELCOME'),
  ('hero_1_title', 'Welcome to AlKabar Oasis Investment & Logistics Company'),
  ('hero_1_text', 'Connecting Opportunities. Delivering Excellence. Building Tomorrow.'),
  ('hero_1_cta1_label', 'Explore our services'),
  ('hero_1_cta1_href', '#services'),
  ('hero_1_cta2_label', 'Talk to our team'),
  ('hero_1_cta2_href', '#contact')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
