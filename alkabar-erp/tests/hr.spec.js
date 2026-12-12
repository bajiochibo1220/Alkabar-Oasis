import { describe, expect, it, vi } from "vitest";
import express from "express";
import {
  attendanceFilterSchema,
  createHrRouter,
  employeeCreateSchema,
} from "../src/hr.js";

describe("HR master data and attendance", () => {
  it("validates employee links and restricts attendance to port or CFS", () => {
    const employee = employeeCreateSchema.parse({
      employee_no: "EMP-01",
      staff_user_id: "11111111-1111-4111-8111-111111111111",
      full_name: "Port Worker",
      work_location: "port",
    });
    expect(employee.employment_type).toBe("permanent");
    expect(employee.status).toBe("active");
    expect(employeeCreateSchema.safeParse({
      employee_no: "EMP-02",
      full_name: "Other Worker",
      work_location: "warehouse",
    }).success).toBe(false);
    expect(employeeCreateSchema.safeParse({
      employee_no: "EMP-03",
      staff_user_id: "not-a-user",
      full_name: "Other Worker",
      work_location: "cfs",
    }).success).toBe(false);
  });

  it("validates attendance date ranges and safe pagination bounds", () => {
    expect(attendanceFilterSchema.parse({
      from: "2026-01-01",
      to: "2026-01-31",
      page: "2",
    })).toMatchObject({ page: 2, pageSize: 50 });
    expect(attendanceFilterSchema.safeParse({
      from: "2026-02-01",
      to: "2026-01-31",
    }).success).toBe(false);
    expect(attendanceFilterSchema.safeParse({ pageSize: "10000" }).success).toBe(false);
  });

  it("lists filtered employee records with server-side pagination", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{
          id: "22222222-2222-4222-8222-222222222222",
          employee_no: "EMP-01",
          full_name: "Port Worker",
          work_location: "port",
        }] })
        .mockResolvedValueOnce({ rows: [{ total: 3 }] }),
    };
    const app = express();
    app.use("/hr", createHrRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { sub: "11111111-1111-4111-8111-111111111111" };
        next();
      },
      audit: vi.fn(),
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/hr/employees?search=Port&location=port&page=2&pageSize=1`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ total: 3, page: 2, pageSize: 1 });
      expect(pool.query.mock.calls[0][1]).toEqual(["%Port%", null, "port", null, 1, 1]);
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });

  it("creates an additive employee record without writing staff-account rows", async () => {
    const employee = {
      id: "22222222-2222-4222-8222-222222222222",
      employee_no: "EMP-01",
      staff_user_id: "33333333-3333-4333-8333-333333333333",
      full_name: "Port Worker",
      work_location: "port",
    };
    const pool = { query: vi.fn().mockResolvedValue({ rows: [employee] }) };
    const audit = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(express.json());
    app.use("/hr", createHrRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { sub: "11111111-1111-4111-8111-111111111111" };
        next();
      },
      audit,
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const response = await fetch(`http://127.0.0.1:${server.address().port}/hr/employees`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          employee_no: "EMP-01",
          staff_user_id: employee.staff_user_id,
          full_name: "Port Worker",
          work_location: "port",
        }),
      });
      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject(employee);
      expect(pool.query.mock.calls[0][0]).toContain("INSERT INTO hr_employees");
      expect(pool.query.mock.calls[0][0]).not.toMatch(/(?:UPDATE|DELETE FROM)\s+staff_users/i);
      expect(audit).toHaveBeenCalledWith(
        "staff",
        "11111111-1111-4111-8111-111111111111",
        "hr.employee.create",
        employee.id,
        { employee_no: "EMP-01" },
      );
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });

  it("records unique EAT-date clock-ins and closes an open attendance record", async () => {
    const record = {
      id: "22222222-2222-4222-8222-222222222222",
      employee_id: "33333333-3333-4333-8333-333333333333",
      attendance_date: "2026-01-01",
      location: "port",
      clock_out: null,
    };
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [record], rowCount: 1 })
        .mockResolvedValueOnce({ rows: [{ ...record, clock_out: "2026-01-01T10:00:00Z" }], rowCount: 1 }),
    };
    const audit = vi.fn().mockResolvedValue(undefined);
    const app = express();
    app.use(express.json());
    app.use("/hr", createHrRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { sub: "11111111-1111-4111-8111-111111111111" };
        next();
      },
      audit,
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const base = `http://127.0.0.1:${server.address().port}/hr/attendance`;
      const clockIn = await fetch(`${base}/clock-in`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ employee_id: record.employee_id, location: "port" }),
      });
      expect(clockIn.status).toBe(201);
      expect(pool.query.mock.calls[0][0]).toContain("Africa/Nairobi");
      expect(pool.query.mock.calls[0][0]).toContain("ON CONFLICT (employee_id,attendance_date,location)");

      const clockOut = await fetch(`${base}/${record.id}/clock-out`, { method: "POST" });
      expect(clockOut.status).toBe(200);
      expect((await clockOut.json()).clock_out).toBe("2026-01-01T10:00:00Z");
      expect(pool.query.mock.calls[1][0]).toContain("clock_out IS NULL");
      expect(audit).toHaveBeenCalledTimes(2);
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });

  it("updates employee fields through the master record only", async () => {
    const employeeId = "22222222-2222-4222-8222-222222222222";
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [{ id: employeeId, job_title: "Supervisor", status: "on_leave" }],
        rowCount: 1,
      }),
    };
    const app = express();
    app.use(express.json());
    app.use("/hr", createHrRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { sub: "11111111-1111-4111-8111-111111111111" };
        next();
      },
      audit: vi.fn().mockResolvedValue(undefined),
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const response = await fetch(`http://127.0.0.1:${server.address().port}/hr/employees/${employeeId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ job_title: "Supervisor", status: "on_leave" }),
      });
      expect(response.status).toBe(200);
      expect(pool.query.mock.calls[0][0]).toContain("UPDATE hr_employees SET");
      expect(pool.query.mock.calls[0][0]).not.toMatch(/UPDATE\s+staff_users/i);
      expect(pool.query.mock.calls[0][1]).toEqual([employeeId, "Supervisor", "on_leave", "11111111-1111-4111-8111-111111111111"]);
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });

  it("returns filtered attendance summaries and marks active shifts for clock-out", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{
          id: "22222222-2222-4222-8222-222222222222",
          employee_no: "EMP-01",
          location: "cfs",
          open: true,
          total_rows: 1,
        }] })
        .mockResolvedValueOnce({ rows: [{ total: 1, completed: 0, open: 1, hours: 2.5 }] }),
    };
    const app = express();
    app.use("/hr", createHrRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { sub: "11111111-1111-4111-8111-111111111111" };
        next();
      },
      audit: vi.fn(),
    }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const response = await fetch(
        `http://127.0.0.1:${server.address().port}/hr/attendance/report?location=cfs&from=2026-01-01&to=2026-01-31`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        total: 1,
        summary: { total: 1, completed: 0, open: 1, hours: 2.5 },
        rows: [{ location: "cfs", open: true }],
      });
      expect(pool.query.mock.calls[0][1]).toEqual([
        null, "cfs", "2026-01-01", "2026-01-31", 50, 0,
      ]);
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });
});
