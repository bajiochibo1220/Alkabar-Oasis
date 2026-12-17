BEGIN;

GRANT USAGE ON SCHEMA public TO portal_ro;
GRANT SELECT (
  id,ref,file_type,workflow,bl_no,customer_id,route,carrier,vessel,commodity,
  stage,status,eta,opened_at
) ON job_files TO portal_ro;

ALTER TABLE job_files ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='job_files' AND policyname='p_files'
  ) THEN
    CREATE POLICY p_files ON job_files FOR SELECT TO portal_ro
      USING (customer_id = nullif(current_setting('app.customer_id', true), '')::uuid);
  END IF;
END
$$;

COMMIT;
