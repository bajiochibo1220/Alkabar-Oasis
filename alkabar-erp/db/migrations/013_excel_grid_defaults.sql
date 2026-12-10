UPDATE staff_workbook_columns
   SET label='__excel_grid_migration_' || id::text;

UPDATE staff_workbook_columns
   SET label=CASE
     WHEN position < 26 THEN chr(65 + position)
     ELSE chr(65 + ((position - 26) / 26)) || chr(65 + ((position - 26) % 26))
   END;

INSERT INTO staff_workbook_columns(workbook_id,label,position)
SELECT w.id,
       CASE
         WHEN positions.position < 26 THEN chr(65 + positions.position)
         ELSE chr(65 + ((positions.position - 26) / 26)) || chr(65 + ((positions.position - 26) % 26))
       END,
       positions.position
  FROM staff_workbooks w
 CROSS JOIN generate_series(0,39) AS positions(position)
ON CONFLICT (workbook_id,position) DO NOTHING;

UPDATE staff_workbook_rows
   SET position=position + 10000;

WITH numbered_rows AS (
  SELECT id,row_number() OVER (PARTITION BY workbook_id ORDER BY position,id)::int - 1 AS position
    FROM staff_workbook_rows
)
UPDATE staff_workbook_rows row
   SET position=numbered_rows.position
  FROM numbered_rows
 WHERE row.id=numbered_rows.id;

INSERT INTO staff_workbook_rows(workbook_id,position,created_by,updated_by)
SELECT w.id,positions.position,w.created_by,w.created_by
  FROM staff_workbooks w
 CROSS JOIN generate_series(0,99) AS positions(position)
ON CONFLICT (workbook_id,position) DO NOTHING;
