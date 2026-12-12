import express from "express";
import { z } from "zod";

const uuid = z.string().uuid();
const date = z.string().date();
const locations = ["port", "cfs"];
const statuses = ["active", "on_leave", "inactive", "terminated"];
const employmentTypes = ["permanent", "contract", "casual", "temporary"];

const nullableText = (max) => z.string().trim().max(max).nullable().optional();

const employeeFields = {
  employee_no: z.string().trim().min(1).max(40),
  staff_user_id: uuid.nullable(),
  full_name: z.string().trim().min(2).max(120),
  job_title: nullableText(120),
  department: nullableText(120),
  employment_type: z.enum(employmentTypes),
  work_location: z.enum(locations),
  hire_date: date.nullable(),
  status: z.enum(statuses),
  phone: nullableText(40),
};

export const employeeCreateSchema = z.object({
  ...employeeFields,
  staff_user_id: employeeFields.staff_user_id.optional(),
  hire_date: employeeFields.hire_date.optional(),
  employment_type: employeeFields.employment_type.default("permanent"),
  status: z.enum(statuses).default("active"),
}).strict();

export const employeeUpdateSchema = z.object(employeeFields).partial().strict()
  .refine((employee) => Object.keys(employee).length > 0, {
    message: "At least one employee field is required",
  });

export const employeeFilterSchema = z.object({
  search: z.string().trim().max(100).default(""),
  department: z.string().trim().max(120).optional(),
  location: z.enum(locations).optional(),
  status: z.enum(statuses).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export const attendanceFilterSchema = z.object({
  employee_id: uuid.optional(),
  location: z.enum(locations).optional(),
  from: date.optional(),
  to: date.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
}).refine((filters) => !filters.from || !filters.to || filters.from <= filters.to, {
  path: ["to"],
  message: "Must not precede from",
});

export const clockInSchema = z.object({
  employee_id: uuid,
  location: z.enum(locations),
  notes: z.string().trim().max(500).optional(),
}).strict();

const asyncRoute = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

export function createHrRouter({ pool, need, audit }) {
  const router = express.Router();

  router.get("/staff-options", need(), asyncRoute(async (_req, res) => {
    const result = await pool.query(
      `SELECT u.id,u.name,u.email,u.role
       FROM staff_users u
       WHERE u.active AND NOT EXISTS (
         SELECT 1 FROM hr_employees e WHERE e.staff_user_id=u.id
       )
       ORDER BY u.name,u.email LIMIT 1000`,
    );
    res.json(result.rows);
  }));

  router.get("/employees", need(), asyncRoute(async (req, res) => {
    const filters = employeeFilterSchema.parse(req.query);
    const search = filters.search ? `%${filters.search.replace(/[\\%_]/g, "\\$&")}%` : null;
    const filterValues = [
      search,
      filters.department || null,
      filters.location || null,
      filters.status || null,
    ];
    const where = `WHERE ($1::text IS NULL OR e.employee_no ILIKE $1 ESCAPE '\\'
      OR e.full_name ILIKE $1 ESCAPE '\\' OR coalesce(e.job_title,'') ILIKE $1 ESCAPE '\\'
      OR coalesce(e.department,'') ILIKE $1 ESCAPE '\\')
      AND ($2::text IS NULL OR e.department=$2)
      AND ($3::text IS NULL OR e.work_location=$3)
      AND ($4::text IS NULL OR e.status=$4)`;
    const [result, count] = await Promise.all([
      pool.query(
        `SELECT e.id,e.employee_no,e.staff_user_id,e.full_name,e.job_title,e.department,
          e.employment_type,e.work_location,e.hire_date,e.status,e.phone,e.created_at,e.updated_at,
          u.name AS staff_user_name,u.email AS staff_user_email,u.role AS staff_user_role
         FROM hr_employees e
         LEFT JOIN staff_users u ON u.id=e.staff_user_id
         ${where}
         ORDER BY e.full_name,e.employee_no
         LIMIT $5 OFFSET $6`,
        [...filterValues, filters.pageSize, (filters.page - 1) * filters.pageSize],
      ),
      pool.query(`SELECT count(*)::int AS total FROM hr_employees e ${where}`, filterValues),
    ]);
    res.json({
      rows: result.rows,
      total: count.rows[0].total,
      page: filters.page,
      pageSize: filters.pageSize,
    });
  }));

  router.post("/employees", need(), asyncRoute(async (req, res) => {
    const employee = employeeCreateSchema.parse(req.body);
    let result;
    try {
      result = await pool.query(
        `INSERT INTO hr_employees(
           employee_no,staff_user_id,full_name,job_title,department,employment_type,
           work_location,hire_date,status,phone,created_by,updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
         RETURNING id,employee_no,staff_user_id,full_name,job_title,department,
           employment_type,work_location,hire_date,status,phone,created_at,updated_at`,
        [
          employee.employee_no,
          employee.staff_user_id || null,
          employee.full_name,
          employee.job_title ?? null,
          employee.department ?? null,
          employee.employment_type,
          employee.work_location,
          employee.hire_date || null,
          employee.status,
          employee.phone ?? null,
          req.staff.sub,
        ],
      );
    } catch (error) {
      if (error.code === "23505")
        return res.status(409).json({ error: "Employee number or linked staff account is already assigned." });
      if (error.code === "23503")
        return res.status(422).json({ error: "The linked staff account does not exist." });
      throw error;
    }
    await audit("staff", req.staff.sub, "hr.employee.create", result.rows[0].id, {
      employee_no: employee.employee_no,
    });
    res.status(201).json(result.rows[0]);
  }));

  router.patch("/employees/:id", need(), asyncRoute(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const employee = employeeUpdateSchema.parse(req.body);
    const columns = {
      employee_no: "employee_no",
      staff_user_id: "staff_user_id",
      full_name: "full_name",
      job_title: "job_title",
      department: "department",
      employment_type: "employment_type",
      work_location: "work_location",
      hire_date: "hire_date",
      status: "status",
      phone: "phone",
    };
    const values = [id];
    const assignments = Object.entries(employee).map(([field, value]) => {
      values.push(value ?? null);
      return `${columns[field]}=$${values.length}${field === "hire_date" ? "::date" : ""}`;
    });
    values.push(req.staff.sub);
    assignments.push(`updated_by=$${values.length}`);
    assignments.push("updated_at=now()");
    let result;
    try {
      result = await pool.query(
        `UPDATE hr_employees SET ${assignments.join(",")}
         WHERE id=$1
         RETURNING id,employee_no,staff_user_id,full_name,job_title,department,
           employment_type,work_location,hire_date,status,phone,updated_at`,
        values,
      );
    } catch (error) {
      if (error.code === "23505")
        return res.status(409).json({ error: "Employee number or linked staff account is already assigned." });
      if (error.code === "23503")
        return res.status(422).json({ error: "The linked staff account does not exist." });
      throw error;
    }
    if (!result.rowCount) return res.status(404).json({ error: "Employee not found." });
    await audit("staff", req.staff.sub, "hr.employee.update", id, {
      fields: Object.keys(employee),
    });
    res.json(result.rows[0]);
  }));

  router.get("/attendance/report", need(), asyncRoute(async (req, res) => {
    const filters = attendanceFilterSchema.parse(req.query);
    const values = [
      filters.employee_id || null,
      filters.location || null,
      filters.from || null,
      filters.to || null,
    ];
    const where = `WHERE ($1::uuid IS NULL OR a.employee_id=$1)
      AND ($2::text IS NULL OR a.location=$2)
      AND ($3::date IS NULL OR a.attendance_date >= $3)
      AND ($4::date IS NULL OR a.attendance_date <= $4)`;
    const [records, summary] = await Promise.all([
      pool.query(
        `SELECT a.id,a.employee_id,e.employee_no,e.full_name,e.department,e.job_title,
          a.location,a.attendance_date,a.clock_in,a.clock_out,a.notes,
          round((extract(epoch FROM (coalesce(a.clock_out,now())-a.clock_in))/3600)::numeric,2)::float AS hours,
          (a.clock_out IS NULL) AS open,
          count(*) OVER()::int AS total_rows
         FROM hr_attendance a JOIN hr_employees e ON e.id=a.employee_id
         ${where}
         ORDER BY a.attendance_date DESC,a.clock_in DESC,a.id
         LIMIT $5 OFFSET $6`,
        [...values, filters.pageSize, (filters.page - 1) * filters.pageSize],
      ),
      pool.query(
        `SELECT count(*)::int AS total,
          count(*) FILTER (WHERE a.clock_out IS NOT NULL)::int AS completed,
          count(*) FILTER (WHERE a.clock_out IS NULL)::int AS open,
          coalesce(round(sum(extract(epoch FROM
            (coalesce(a.clock_out,now())-a.clock_in))/3600)::numeric,2),0)::float AS hours
         FROM hr_attendance a ${where}`,
        values,
      ),
    ]);
    res.json({
      rows: records.rows.map(({ total_rows, ...row }) => row),
      total: summary.rows[0].total,
      page: filters.page,
      pageSize: filters.pageSize,
      summary: summary.rows[0],
    });
  }));

  router.post("/attendance/clock-in", need(), asyncRoute(async (req, res) => {
    const input = clockInSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO hr_attendance(employee_id,attendance_date,location,clock_in,notes,recorded_by)
       SELECT e.id,(now() AT TIME ZONE 'Africa/Nairobi')::date,$2,now(),$3,$4
       FROM hr_employees e WHERE e.id=$1 AND e.status='active'
       ON CONFLICT (employee_id,attendance_date,location) DO NOTHING
       RETURNING id,employee_id,attendance_date,location,clock_in,clock_out,notes`,
      [input.employee_id, input.location, input.notes || null, req.staff.sub],
    );
    if (!result.rowCount) {
      const employee = await pool.query(
        "SELECT status FROM hr_employees WHERE id=$1",
        [input.employee_id],
      );
      if (!employee.rowCount) return res.status(404).json({ error: "Employee not found." });
      if (employee.rows[0].status !== "active")
        return res.status(409).json({ error: "Attendance can only be recorded for active employees." });
      return res.status(409).json({ error: "Attendance is already recorded for this employee, location and EAT date." });
    }
    await audit("staff", req.staff.sub, "hr.attendance.clock_in", result.rows[0].id, {
      employee_id: input.employee_id,
      location: input.location,
    });
    res.status(201).json(result.rows[0]);
  }));

  router.post("/attendance/:id/clock-out", need(), asyncRoute(async (req, res) => {
    const id = uuid.parse(req.params.id);
    const result = await pool.query(
      `UPDATE hr_attendance SET clock_out=now(),updated_at=now(),updated_by=$2
       WHERE id=$1 AND clock_out IS NULL AND clock_in<=now()
       RETURNING id,employee_id,attendance_date,location,clock_in,clock_out,notes`,
      [id, req.staff.sub],
    );
    if (!result.rowCount) {
      const record = await pool.query("SELECT clock_out FROM hr_attendance WHERE id=$1", [id]);
      if (!record.rowCount) return res.status(404).json({ error: "Attendance record not found." });
      return res.status(409).json({ error: "Attendance has already been clocked out." });
    }
    await audit("staff", req.staff.sub, "hr.attendance.clock_out", id, {
      employee_id: result.rows[0].employee_id,
    });
    res.json(result.rows[0]);
  }));

  return router;
}
