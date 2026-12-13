-- Add private Cloudinary metadata while preserving legacy document records.
ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS storage_provider text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS storage_resource_type text NOT NULL DEFAULT 'raw',
  ADD COLUMN IF NOT EXISTS storage_format text,
  ADD COLUMN IF NOT EXISTS storage_version bigint;

GRANT SELECT (storage_provider, storage_resource_type, storage_format, storage_version) ON documents TO portal_ro;
