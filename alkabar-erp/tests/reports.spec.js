import { describe, expect, it, vi } from "vitest";
import express from "express";
import {
  createReportsRouter,
  getReportCatalog,
  getReportData,
  parseReportFilters,
  reportCsv,
  reportExcelHtml,
  reportPdf,
  reportPrintHtml,
} from "../src/reports.js";

describe("operations and finance reports", () => {
  it("validates entity/date filters and rejects reversed ranges", () => {
    expect(parseReportFilters({
      entity_id: "11111111-1111-4111-8111-111111111111",
      from: "2026-01-01",
      to: "2026-01-31",
    })).toMatchObject({ from: "2026-01-01", to: "2026-01-31" });
    expect(() => parseReportFilters({ from: "2026-02-01", to: "2026-01-01" })).toThrow();
    expect(() => parseReportFilters({ entity_id: "not-an-id" })).toThrow();
  });

  it("shows only reports allowed by the user's domain permissions", () => {
    const clerkReports = getReportCatalog({
      role: "clerk",
      permissions: ["staff.reports.read", "staff.operations.read"],
    });
    expect(clerkReports.map((report) => report.id)).toContain("delay-statistics");
    expect(clerkReports.map((report) => report.id)).toContain("event-update-delay");
    expect(clerkReports.map((report) => report.id)).toContain("data-quality");
    expect(clerkReports.map((report) => report.id)).not.toContain("job-profitability");
    expect(clerkReports.map((report) => report.id)).not.toContain("user-engagement");

    const financeReports = getReportCatalog({
      role: "finance",
      permissions: ["staff.reports.read", "staff.finance.read"],
    });
    expect(financeReports.map((report) => report.id)).toContain("dso");
    expect(financeReports.map((report) => report.id)).not.toContain("data-quality");
    expect(getReportCatalog({ role: "admin" }).length).toBeGreaterThan(financeReports.length);
  });

  it("uses the same parameterized entity/date filters for report data", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [{ job_ref: "JOB-1" }], rowCount: 1 }) };
    const report = await getReportData(pool, "job-status", {
      entity_id: "11111111-1111-4111-8111-111111111111",
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(report).toMatchObject({ id: "job-status", count: 1, rows: [{ job_ref: "JOB-1" }] });
    expect(pool.query.mock.calls[0][1]).toEqual([
      "11111111-1111-4111-8111-111111111111", "2026-01-01", "2026-01-31", null, null,
    ]);
    await expect(getReportData(pool, "user-engagement", {
      entity_id: "11111111-1111-4111-8111-111111111111",
    })).rejects.toMatchObject({ status: 400 });
    await expect(getReportData(pool, "revenue-trend", { status: "issued" }))
      .rejects.toMatchObject({ status: 400 });
    await getReportData(pool, "event-update-delay", {
      from: "2026-01-01",
      to: "2026-01-31",
    });
    expect(pool.query.mock.calls.at(-1)[0]).toContain("t.recorded_at IS NOT NULL");
    expect(pool.query.mock.calls.at(-1)[1]).toEqual([null, "2026-01-01", "2026-01-31", null, null]);
  });

  it("binds every placeholder used by all report queries", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) };
    const reports = getReportCatalog({ role: "admin" });
    for (const report of reports) {
      await getReportData(pool, report.id);
      const [sql, values] = pool.query.mock.calls.at(-1);
      const placeholders = [...sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
      expect(values).toHaveLength(Math.max(...placeholders));
      expect(new Set(placeholders)).toEqual(new Set(
        Array.from({ length: Math.max(...placeholders) }, (_, index) => index + 1),
      ));
    }
  });

  it("exports filtered report rows safely as CSV, Excel HTML, PDF, and print HTML", () => {
    const report = {
      title: "Test report",
      description: "Description",
      count: 1,
      columns: [{ key: "value", label: "Value" }, { key: "amount", label: "Amount" }],
      rows: [{ value: '=HYPERLINK("https://example.invalid")', amount: -42 }],
    };
    expect(reportCsv(report)).toContain(`"'=HYPERLINK(""https://example.invalid"")"`);
    expect(reportCsv(report)).toContain('"-42"');
    expect(reportExcelHtml(report)).toContain("&#39;=HYPERLINK");
    expect(reportExcelHtml(report)).not.toContain("<script>");
    expect(reportPdf(report).toString("ascii", 0, 8)).toContain("%PDF-1.");
    expect(reportPrintHtml(report)).toContain("window.print()");
    expect(reportPrintHtml(report)).toContain("Test report");
  });

  it("enforces report-domain access and returns authorized server-side export formats", async () => {
    let staff = {
      role: "clerk",
      permissions: ["staff.reports.read", "staff.operations.read"],
    };
    const app = express();
    const pool = { query: vi.fn().mockResolvedValue({
      rows: [{ job_ref: "JOB-1", customer: "Example", status: "active" }],
      rowCount: 1,
    }) };
    app.use("/reports", createReportsRouter({
      pool,
      need: () => (req, res, next) => {
        req.staff = staff;
        next();
      },
    }));
    app.use((error, req, res, next) => res.status(error.status || 500).json({ error: error.message }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const base = `http://127.0.0.1:${server.address().port}/reports`;
      const forbidden = await fetch(`${base}/dso`);
      expect(forbidden.status).toBe(403);

      const exportQuery = new URLSearchParams({
        format: "csv",
        entity_id: "11111111-1111-4111-8111-111111111111",
      });
      const csvResponse = await fetch(`${base}/job-status/export?${exportQuery}`);
      expect(csvResponse.status).toBe(200);
      expect(csvResponse.headers.get("content-disposition")).toContain("alkabar-job-status.csv");
      expect(await csvResponse.text()).toContain("JOB-1");

      staff = {
        role: "finance",
        permissions: ["staff.reports.read", "staff.finance.read"],
      };
      const pdfResponse = await fetch(`${base}/dso/export?format=pdf`);
      expect(pdfResponse.status).toBe(200);
      expect(pdfResponse.headers.get("content-type")).toContain("application/pdf");
      expect((await pdfResponse.arrayBuffer()).byteLength).toBeGreaterThan(100);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it("uses the same filtered work-order rows for the Job Status view and exports", async () => {
    const row = {
      work_order_id: "22222222-2222-4222-8222-222222222222",
      file_id: "33333333-3333-4333-8333-333333333333",
      wo_no: "WO-01",
      container_no: "CONT-01",
      job_ref: "JOB-01",
      workflow: "MBA-Nairobi",
      customer: "Example Customer",
      last_event: '=HYPERLINK("https://example.invalid")',
      next_action: "Await release",
      event_at: "2026-12-12T08:30:00.000Z",
      status: "active",
    };
    const pool = { query: vi.fn().mockResolvedValue({ rows: [row], rowCount: 1 }) };
    const app = express();
    app.use("/reports", createReportsRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = { role: "ops_manager", permissions: ["staff.reports.read"] };
        next();
      },
    }));
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((resolve) => server.once("listening", resolve));
      const base = `http://127.0.0.1:${server.address().port}/reports/job-status`;
      const filters = new URLSearchParams({
        workflow: "MBA-Nairobi",
        customer: "11111111-1111-4111-8111-111111111111",
        status: "active",
        from: "2026-12-01",
        to: "2026-12-31",
      });
      const viewResponse = await fetch(`${base}?${filters}`);
      expect(viewResponse.status).toBe(200);
      expect(await viewResponse.json()).toMatchObject({ count: 1, rows: [row] });
      expect(pool.query.mock.calls[0][0]).toContain("JOIN work_orders w ON w.file_id=f.id");
      expect(pool.query.mock.calls[0][1]).toEqual([
        "MBA-Nairobi",
        "11111111-1111-4111-8111-111111111111",
        "active",
        "2026-12-01",
        "2026-12-31",
      ]);

      const csvResponse = await fetch(`${base}/export?${filters}&format=csv`);
      expect(csvResponse.status).toBe(200);
      expect(csvResponse.headers.get("content-disposition")).toContain("alkabar-job-status.csv");
      expect(await csvResponse.text()).toContain(`"'=HYPERLINK(""https://example.invalid"")"`);
      expect(pool.query).toHaveBeenCalledTimes(2);
      expect(pool.query.mock.calls[0][1]).toEqual(pool.query.mock.calls[1][1]);
    } finally {
      await new Promise((resolve, reject) =>
        server.close((error) => error ? reject(error) : resolve()),
      );
    }
  });
});
