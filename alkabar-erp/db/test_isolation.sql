-- Proves client isolation. Run after schema + seed:  npm run db:test
BEGIN;
SET LOCAL ROLE portal_ro;

SELECT set_config('app.customer_id', (SELECT id::text FROM entities WHERE code='CUS-001'), true);
SELECT 'A sees files (expect 2)'          AS test, count(*) AS got FROM job_files;
SELECT 'A sees events (expect 2, not the hidden one)' AS test, count(*) AS got FROM tracking_events;
SELECT 'A sees docs (expect 1, not internal sheet)'   AS test, count(*) AS got FROM documents;
SELECT 'A sees invoices (expect 1, no draft, not B)'  AS test, count(*) AS got FROM invoices;

SELECT set_config('app.customer_id', (SELECT id::text FROM entities WHERE code='CUS-002'), true);
SELECT 'B sees files (expect 1)'          AS test, count(*) AS got FROM job_files;
SELECT 'B sees A''s trips (expect 0)'     AS test, count(*) AS got FROM trips;

SELECT set_config('app.customer_id', '', true);
SELECT 'No customer set sees files (expect 0)' AS test, count(*) AS got FROM job_files;

-- Each of these MUST fail with "permission denied":
-- SELECT * FROM cost_lines;
-- SELECT internal_note FROM tracking_events;
-- SELECT password_hash FROM staff_users;
ROLLBACK;
