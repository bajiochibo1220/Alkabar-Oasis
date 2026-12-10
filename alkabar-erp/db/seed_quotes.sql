-- DEMO QUOTATIONS ONLY. Apply to a development database, never production.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM entities WHERE code='CUS-001')
     OR NOT EXISTS (SELECT 1 FROM entities WHERE code='CUS-002') THEN
    RAISE EXCEPTION 'Demo customers CUS-001 and CUS-002 are required; run the demo seed first';
  END IF;
END $$;

INSERT INTO quotes (number,customer_id,file_type,origin,destination,commodity,details,status)
SELECT 'Q-DEMO-2026-0001',id,'IM','Mombasa','Nairobi','Electrical equipment',
       'Import clearance and inland delivery','requested'
FROM entities
WHERE code='CUS-001'
ON CONFLICT (number) DO NOTHING;

INSERT INTO quotes (number,customer_id,file_type,origin,destination,commodity,details,status,currency,valid_until,notes,sent_at)
SELECT 'Q-DEMO-2026-0002',id,'EX','Kampala','Mombasa','Coffee',
       'Export handling and ocean freight','sent','USD','2026-12-31',
       'Demo offer, subject to final cargo details',now()
FROM entities
WHERE code='CUS-002'
ON CONFLICT (number) DO NOTHING;

INSERT INTO quote_lines (quote_id,description,qty,rate,sort)
SELECT q.id,'Export handling and freight',1,1450,0
FROM quotes q
WHERE q.number='Q-DEMO-2026-0002'
  AND NOT EXISTS (
    SELECT 1 FROM quote_lines l
    WHERE l.quote_id=q.id AND l.description='Export handling and freight'
  );
