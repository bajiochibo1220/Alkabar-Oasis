-- Align the factory website copy with Alkabar's container depot service.
-- Keep the existing vision and mission fields untouched.
UPDATE site_settings SET value = '#12102e', updated_at = now() WHERE key='color_navy' AND value='#0a1048';
UPDATE site_settings SET value = '#f36b21', updated_at = now() WHERE key='color_orange' AND value='#f26a1b';
UPDATE site_settings SET value = 'Alkabar', updated_at = now() WHERE key='brand_name' AND value='Alkabar Oasis';
UPDATE site_settings SET value = 'Container Depot', updated_at = now() WHERE key='brand_tagline' AND value='Investment Ltd';
UPDATE site_settings SET value = 'Safe | Reliable | Efficient | Connected', updated_at = now() WHERE key='hero_eyebrow' AND value IN ('Port to doorstep','Mombasa · Malaba · Kampala');
UPDATE site_settings SET value = 'Container handling built around confidence.', updated_at = now() WHERE key='hero_title' AND value IN ('Cargo cleared at the port, delivered on time.','Building trusted global connections');
UPDATE site_settings SET value = 'Secure container storage, dependable handling and clear inventory visibility at our Changamwe depot in Mombasa.', updated_at = now() WHERE key='hero_text' AND value IN ('We prepare the documents, coordinate release and book the transport. You get a clear update at every stage.','Customs clearance, freight forwarding and transport brokerage across the East African corridor, with live tracking in your own client portal.');
UPDATE site_settings SET value = 'Alkabar client portal', updated_at = now() WHERE key='portal_eyebrow' AND value='Alkabar Oasis client portal';
UPDATE site_settings SET value = '+254 786 330 334', updated_at = now() WHERE key='contact_phone' AND value='';
UPDATE site_settings SET value = 'info@bilateralcontainerdepot.com', updated_at = now() WHERE key='contact_email' AND value='';
UPDATE site_settings SET value = 'Changamwe Industrial Area, Mombasa, Kenya', updated_at = now() WHERE key='contact_address' AND value='';
UPDATE site_settings SET value = '+254 712 309 148', updated_at = now() WHERE key='contact_whatsapp' AND value='';
UPDATE site_settings SET value = '© Alkabar Container Depot', updated_at = now() WHERE key='footer_text' AND value='© Alkabar Oasis Investment Ltd';
UPDATE services SET title='Container Storage', summary='Flexible storage for laden and empty containers, with dedicated client blocks.', details='Flexible storage for laden and empty containers with professional depot management.', sort=1 WHERE title='Customs Clearance' AND summary='Declarations, duty computation, release and documentation.';
UPDATE services SET title='Empty Container Storage', summary='Reach-stacker handling and efficient stacking for shipping lines and operators.', details='Reach-stacker handling supports efficient stacking and repositioning of empty containers.', sort=2 WHERE title='Freight Forwarding' AND summary='Import, export and transit file management.';
UPDATE services SET title='Equipment Storage', summary='Coordinated storage for specialised equipment and project cargo.', details='Specialised equipment and project cargo storage, subject to suitability review.', sort=3 WHERE title='Transport Brokerage' AND summary='Trucking with trip and border tracking.';
UPDATE services SET title='Digital Visibility', summary='Container inventory and movement visibility as systems are commissioned.', details='Digital tracking, inventory and reporting capabilities are being introduced as systems are commissioned.', sort=4 WHERE title='Port Agency' AND summary='Vessel, port and CFS coordination.';
UPDATE services SET title='Clearing & Forwarding', summary='Integrated customs and forwarding support.', details='Integrated logistics support for clearing and forwarding requests.', sort=5 WHERE title='General Trade' AND summary='Trade and investment support.';
INSERT INTO services(title,summary,details,sort) SELECT 'Transport & Returns','Container transportation and empty returns beyond the depot gate.','Container transportation and empty container return coordination.',6 WHERE NOT EXISTS (SELECT 1 FROM services WHERE title='Transport & Returns');


UPDATE site_settings SET value = 'Your containers. In clear view.', updated_at = now() WHERE key='portal_headline' AND value='Your cargo. In clear view.';
UPDATE site_settings SET value = 'Keep container movements, depot updates and documents connected in one secure workspace.', updated_at = now() WHERE key='portal_intro' AND value='Keep shipments, paperwork and updates connected in one secure workspace.';
UPDATE site_settings SET value = 'Shipping line,Container owner,Freight forwarder,Haulier,Logistics partner,Other', updated_at = now() WHERE key='portal_client_types' AND value='Importer,Exporter,Freight forwarder,Transporter,Clearing agent,Other';
