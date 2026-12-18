BEGIN;

UPDATE site_settings
SET value='Investment & Logistics',updated_at=now()
WHERE key='brand_tagline'
  AND (value ILIKE '%container depot%' OR value ILIKE '%bilateral%');

UPDATE site_settings
SET value=regexp_replace(value,'bilateral([[:space:]]+semite)?','Alkabar','gi'),
    updated_at=now()
WHERE value ILIKE '%bilateral%';

UPDATE services
SET title=regexp_replace(title,'bilateral([[:space:]]+semite)?','Alkabar','gi'),
    summary=regexp_replace(summary,'bilateral([[:space:]]+semite)?','Alkabar','gi'),
    details=regexp_replace(details,'bilateral([[:space:]]+semite)?','Alkabar','gi')
WHERE title ILIKE '%bilateral%'
   OR summary ILIKE '%bilateral%'
   OR details ILIKE '%bilateral%';

DO $$
BEGIN
  IF to_regclass('public.site_media') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE site_media
      SET title=regexp_replace(title,'bilateral([[:space:]]+semite)?','Alkabar','gi'),
          alt_text=regexp_replace(alt_text,'bilateral([[:space:]]+semite)?','Alkabar','gi')
      WHERE title ILIKE '%bilateral%' OR alt_text ILIKE '%bilateral%'
    $sql$;
  END IF;
END
$$;

COMMIT;
