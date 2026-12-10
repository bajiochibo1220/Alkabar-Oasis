CREATE TABLE IF NOT EXISTS staff_workbooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  created_by uuid NOT NULL REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_workbooks_updated_at_idx ON staff_workbooks (updated_at DESC);

CREATE TABLE IF NOT EXISTS staff_workbook_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workbook_id uuid NOT NULL REFERENCES staff_workbooks(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  position int NOT NULL CHECK (position >= 0),
  UNIQUE (workbook_id, position)
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_workbook_columns_label_idx
  ON staff_workbook_columns (workbook_id, lower(label));

CREATE TABLE IF NOT EXISTS staff_workbook_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workbook_id uuid NOT NULL REFERENCES staff_workbooks(id) ON DELETE CASCADE,
  position int NOT NULL CHECK (position >= 0),
  linked_job_file_id uuid REFERENCES job_files(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES staff_users(id),
  updated_by uuid NOT NULL REFERENCES staff_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workbook_id, position)
);
CREATE INDEX IF NOT EXISTS staff_workbook_rows_position_idx
  ON staff_workbook_rows (workbook_id, position);
CREATE INDEX IF NOT EXISTS staff_workbook_rows_job_idx
  ON staff_workbook_rows (linked_job_file_id) WHERE linked_job_file_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS staff_workbook_cells (
  row_id uuid NOT NULL REFERENCES staff_workbook_rows(id) ON DELETE CASCADE,
  column_id uuid NOT NULL REFERENCES staff_workbook_columns(id) ON DELETE CASCADE,
  value text NOT NULL DEFAULT '',
  updated_by uuid NOT NULL REFERENCES staff_users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (row_id, column_id)
);
