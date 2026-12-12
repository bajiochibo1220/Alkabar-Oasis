BEGIN;

INSERT INTO staff_permissions(permission_key, description) VALUES
  ('staff.hr.read', 'View employee master records and attendance reports'),
  ('staff.hr.manage', 'Manage employee records and record attendance')
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO staff_role_permissions(role_key, permission_key)
VALUES
  ('admin', 'staff.hr.read'),
  ('admin', 'staff.hr.manage'),
  ('ops_manager', 'staff.hr.read'),
  ('ops_manager', 'staff.hr.manage')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS hr_employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_no text NOT NULL UNIQUE CHECK (char_length(btrim(employee_no)) BETWEEN 1 AND 40),
  staff_user_id uuid UNIQUE REFERENCES staff_users(id) ON DELETE SET NULL,
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 2 AND 120),
  job_title text CHECK (job_title IS NULL OR char_length(job_title) <= 120),
  department text CHECK (department IS NULL OR char_length(department) <= 120),
  employment_type text NOT NULL DEFAULT 'permanent'
    CHECK (employment_type IN ('permanent','contract','casual','temporary')),
  work_location text NOT NULL CHECK (work_location IN ('port','cfs')),
  hire_date date,
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','on_leave','inactive','terminated')),
  phone text CHECK (phone IS NULL OR char_length(phone) <= 40),
  created_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS hr_employees_name_idx ON hr_employees(full_name);
CREATE INDEX IF NOT EXISTS hr_employees_location_status_idx ON hr_employees(work_location,status);
CREATE INDEX IF NOT EXISTS hr_employees_department_idx ON hr_employees(department);

CREATE TABLE IF NOT EXISTS hr_attendance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES hr_employees(id) ON DELETE RESTRICT,
  attendance_date date NOT NULL,
  location text NOT NULL CHECK (location IN ('port','cfs')),
  clock_in timestamptz NOT NULL DEFAULT now(),
  clock_out timestamptz,
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  recorded_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  updated_by uuid REFERENCES staff_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (clock_out IS NULL OR clock_out >= clock_in),
  UNIQUE (employee_id,attendance_date,location)
);
CREATE INDEX IF NOT EXISTS hr_attendance_date_location_idx
  ON hr_attendance(attendance_date DESC,location);
CREATE INDEX IF NOT EXISTS hr_attendance_employee_date_idx
  ON hr_attendance(employee_id,attendance_date DESC);

COMMIT;
