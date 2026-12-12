BEGIN;

CREATE TABLE IF NOT EXISTS portal_agreements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  agreement_no text NOT NULL,
  title text NOT NULL,
  category text NOT NULL,
  currency text NOT NULL CHECK (currency IN ('KES','USD')),
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','active','expired','terminated')),
  created_by uuid REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_agreements_date_order_check
    CHECK (effective_to IS NULL OR effective_to >= effective_from),
  UNIQUE (entity_id, agreement_no)
);

CREATE INDEX IF NOT EXISTS portal_agreements_entity_status_idx
  ON portal_agreements(entity_id,status,effective_from DESC);

ALTER TABLE portal_agreements ENABLE ROW LEVEL SECURITY;
GRANT SELECT (entity_id,agreement_no,title,category,currency,effective_from,effective_to,status)
  ON portal_agreements TO portal_ro;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='portal_agreements'
      AND policyname='p_portal_agreements'
  ) THEN
    CREATE POLICY p_portal_agreements ON portal_agreements FOR SELECT TO portal_ro
      USING (entity_id = nullif(current_setting('app.customer_id',true),'')::uuid);
  END IF;
END $$;

ALTER TABLE operations_document_register ENABLE ROW LEVEL SECURITY;
GRANT SELECT (id,file_id,document_id,document_type,reference_no,title,status,issue_date,expiry_date,received_at,created_at)
  ON operations_document_register TO portal_ro;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='operations_document_register'
      AND policyname='p_portal_verified_documents'
  ) THEN
    CREATE POLICY p_portal_verified_documents
      ON operations_document_register FOR SELECT TO portal_ro
      USING (
        status='approved'
        AND document_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM documents d
          JOIN job_files f ON f.id=d.file_id
          WHERE d.id=operations_document_register.document_id
            AND d.visible_to_client
            AND f.customer_id=nullif(current_setting('app.customer_id',true),'')::uuid
        )
      );
  END IF;
END $$;

COMMIT;
