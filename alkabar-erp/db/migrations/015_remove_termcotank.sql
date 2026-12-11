-- Remove TERMCO and remap existing records to TRANSPORT.
BEGIN;
ALTER TABLE job_files ALTER COLUMN file_type TYPE text USING file_type::text;
ALTER TABLE IF EXISTS quotes ALTER COLUMN file_type DROP DEFAULT;
ALTER TABLE IF EXISTS quotes ALTER COLUMN file_type TYPE text USING file_type::text;
ALTER TABLE file_counters ALTER COLUMN file_type TYPE text USING file_type::text;

UPDATE job_files SET file_type='TRANSPORT' WHERE file_type='TERMCO';
UPDATE quotes SET file_type='TRANSPORT' WHERE file_type='TERMCO';

INSERT INTO file_counters(file_type,year,last)
SELECT 'TRANSPORT',year,
       GREATEST(
         COALESCE(MAX(last) FILTER (WHERE file_type='TRANSPORT'),0),
         COALESCE(MAX(last) FILTER (WHERE file_type='TERMCO'),0)
       )
FROM file_counters
WHERE file_type IN ('TRANSPORT','TERMCO')
GROUP BY year
ON CONFLICT (file_type,year) DO UPDATE
SET last=GREATEST(file_counters.last,EXCLUDED.last);

DELETE FROM file_counters WHERE file_type='TERMCO';
DROP FUNCTION IF EXISTS next_file_ref(file_type) CASCADE;
DROP TYPE IF EXISTS file_type;
CREATE TYPE file_type AS ENUM ('IM','EX','TRANSIT','TRANS','TRANSPORT');

ALTER TABLE job_files ALTER COLUMN file_type TYPE file_type USING file_type::file_type;
ALTER TABLE IF EXISTS quotes ALTER COLUMN file_type TYPE file_type USING file_type::file_type;
ALTER TABLE IF EXISTS quotes ALTER COLUMN file_type SET DEFAULT 'IM';
ALTER TABLE file_counters ALTER COLUMN file_type TYPE file_type USING file_type::file_type;

CREATE FUNCTION next_file_ref(t file_type) RETURNS text LANGUAGE plpgsql AS $$
DECLARE y int := extract(year from now()); n int;
BEGIN
  INSERT INTO file_counters AS c (file_type, year, last) VALUES (t, y, 1)
  ON CONFLICT (file_type, year) DO UPDATE SET last = c.last + 1 RETURNING c.last INTO n;
  RETURN 'AO-' || t || '/' || y || '/' || lpad(n::text, 4, '0');
END $$;
COMMIT;
