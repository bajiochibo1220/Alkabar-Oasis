import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { describe, expect, it, vi } from "vitest";
import { permissionForStaffRoute } from "../src/adminSecurity.js";
import {
  calculateEstimateTotals,
} from "../src/finance.js";
import {
  calculateEstimateOnly,
  estimateOnlyDisclaimer,
} from "../src/operations.js";
import {
  createReportsRouter,
} from "../src/reports.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFile(path.join(root, file), "utf8");

async function withServer(app, run) {
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
  }
}

describe("Alkabar Oasis ERP post-migration integration contract", () => {
  it("uses the frozen baseline and synthetic fixtures without changing them", async () => {
    const spec = await read(".github/modernize/bilateral-semite-erp/test-cases/test-cases.md");
    const fixtures = JSON.parse(await read(
      ".github/modernize/bilateral-semite-erp/test-cases/testdata/baseline-fixtures.json",
    ));
    expect([...spec.matchAll(/^### TC-\d{2} —/gm)]).toHaveLength(20);
    expect(spec).toContain("TC-18 — Schema, migration ordering, and existing data");
    expect(spec).toContain("TC-09 — Portal data is restricted to the linked customer");
    expect(fixtures.description).toContain("Synthetic fixtures");
    expect(fixtures.portalScope.customerA.visible_file_refs)
      .not.toContain(fixtures.portalScope.customerB.visible_file_refs[0]);
  });

  it("keeps all baseline migrations and adds only idempotent, non-destructive migrations", async () => {
    const baselineMigrationNames = [
      "001_portal_registration.sql", "002_quotes.sql", "003_cloudinary_documents.sql",
      "004_erp_workflows.sql", "005_social_service_details.sql", "006_homepage_copy.sql",
      "007_container_depot_site.sql", "008_public_booking_requests.sql",
      "009_phone_verification_and_site_media.sql", "010_editable_site_defaults.sql",
      "011_company_introduction.sql", "012_staff_workbooks.sql",
      "013_excel_grid_defaults.sql", "014_transport_file_type.sql",
      "015_remove_termcotank.sql",
    ];
    const migrationDirectory = path.join(root, "db/migrations");
    const files = await readdir(migrationDirectory);
    for (const name of baselineMigrationNames) expect(files).toContain(name);

    const added = [
      "016_admin_security.sql", "017_system_master_data.sql",
      "018_operations_management.sql", "019_crm_portal_preview.sql",
      "020_finance_foundations.sql", "021_hr.sql",
      "028_portal_preview_job_file_access.sql",
      "029_trip_transporter.sql", "030_alkabar_website_branding.sql",
    ];
    for (const name of added) {
      const sql = await read(`db/migrations/${name}`);
      expect(sql.trimStart()).toMatch(/^BEGIN;/);
      expect(sql).toMatch(/COMMIT;\s*$/);
      expect(sql).not.toMatch(/^\s*(?:DROP\s+TABLE|TRUNCATE(?:\s+TABLE)?\s+[a-z_]|DELETE\s+FROM)\b/im);
      expect(sql).not.toMatch(/ALTER\s+TABLE[\s\S]{0,200}?\bDROP\s+COLUMN\b/i);
    }

    const masterData = await read("db/migrations/017_system_master_data.sql");
    const operations = await read("db/migrations/018_operations_management.sql");
    const finance = await read("db/migrations/020_finance_foundations.sql");
    expect(masterData).toContain("ADD COLUMN IF NOT EXISTS");
    expect(masterData).toContain("ON CONFLICT DO NOTHING");
    expect(operations).toContain("ADD COLUMN IF NOT EXISTS");
    expect(operations).toContain("ON CONFLICT DO NOTHING");
    expect(finance).toContain("INSERT INTO finance_receivables");
    expect(finance).toContain("ON CONFLICT (invoice_id) DO NOTHING");
    expect(finance).not.toMatch(/DROP\s+TABLE|TRUNCATE|DELETE\s+FROM/i);

    const previewAccess = await read("db/migrations/028_portal_preview_job_file_access.sql");
    expect(previewAccess).toContain("GRANT SELECT (");
    expect(previewAccess).toContain("ALTER TABLE job_files ENABLE ROW LEVEL SECURITY");
    expect(previewAccess).toContain("current_setting('app.customer_id', true)");
    expect(previewAccess).not.toMatch(/GRANT\s+SELECT\s+ON\s+job_files/i);

    const transporter = await read("db/migrations/029_trip_transporter.sql");
    const branding = await read("db/migrations/030_alkabar_website_branding.sql");
    const schema = await read("db/schema.sql");
    const dbTask = await read("src/dbTask.js");
    const packageJson = JSON.parse(await read("package.json"));
    expect(transporter).toMatch(/ADD COLUMN IF NOT EXISTS transporter_id uuid REFERENCES entities\(id\)/i);
    expect(transporter).not.toMatch(/GRANT\s+(?:SELECT|INSERT|UPDATE|DELETE)/i);
    expect(schema).toContain("transporter_id uuid REFERENCES entities(id)");
    expect(branding).toContain("Investment & Logistics");
    expect(branding).toContain("regexp_replace");
    expect(dbTask).toContain("migrate:trip-transporter");
    expect(dbTask).toContain("migrate:alkabar-website-branding");
    expect(packageJson.scripts["db:migrate:trip-transporter"]).toBeDefined();
    expect(packageJson.scripts["db:migrate:alkabar-website-branding"]).toBeDefined();
  });

  it("preserves staff RBAC boundaries on API domains and report exports", async () => {
    expect(permissionForStaffRoute("GET", "/finance/job-costing"))
      .toBe("staff.finance.read");
    expect(permissionForStaffRoute("POST", "/finance/bills"))
      .toBe("staff.finance.manage");
    expect(permissionForStaffRoute("GET", "/portal-preview/abc"))
      .toBe("staff.portal.manage");
    expect(permissionForStaffRoute("GET", "/reports/job-status/export"))
      .toBe("staff.reports.read");

    const app = express();
    const pool = {
      query: vi.fn().mockResolvedValue({
        rows: [{ job_ref: "SYN-JOB-1", status: "active" }],
        rowCount: 1,
      }),
    };
    app.use("/reports", createReportsRouter({
      pool,
      need: () => (req, _res, next) => {
        req.staff = {
          role: "clerk",
          permissions: ["staff.reports.read", "staff.operations.read"],
        };
        next();
      },
    }));
    await withServer(app, async (base) => {
      const forbidden = await fetch(`${base}/reports/job-profitability`);
      expect(forbidden.status).toBe(403);
      const exported = await fetch(`${base}/reports/job-status/export?format=csv`);
      expect(exported.status).toBe(200);
      expect(exported.headers.get("content-disposition")).toContain("csv");
      expect(await exported.text()).toContain("SYN-JOB-1");
    });
  });

  it("supports the expanded consignment form, branded header, and grid exports", async () => {
    const server = await read("src/server.js");
    const erp = await read("public/erp/index.html");
    expect(server).toContain("shipper_id: z.string().uuid().nullable().optional()");
    expect(server).toContain("receiver_id: z.string().uuid().nullable().optional()");
    expect(server).toContain("work_orders: z.array");
    expect(server).toContain("INSERT INTO work_orders(file_id,wo_no,container_no,size_type)");
    expect(server).toContain("await client.query(\"BEGIN\")");
    expect(server).toContain("await client.query(\"COMMIT\")");
    expect(erp).toContain("ALKABAR OASIS INVESTMENT LTD");
    expect(erp).toContain("Open New Consignment File");
    expect(erp).toContain("B/L Breakdown &amp; Work Orders");
    expect(erp).toContain("A.exportOperationsFiles('excel')");
    expect(erp).toContain("A.exportOperationsFiles('csv')");
    expect(erp).toContain("A.exportOperationsFiles('pdf')");
    expect(erp).toContain("FreezePanes");
    expect(erp).toContain("ss:StyleID=");
  });

  it("keeps portal reads entity-scoped and staff impersonation read-only and audited", async () => {
    const server = await read("src/server.js");
    const schema = await read("db/schema.sql");
    const previewMigration = await read("db/migrations/019_crm_portal_preview.sql");
    expect(server).toContain('SET LOCAL ROLE portal_ro');
    expect(server).toContain("set_config('app.customer_id', $1, true)");
    expect(server).toMatch(/await c\.query\("BEGIN"\)[\s\S]*?SET LOCAL ROLE portal_ro[\s\S]*?COMMIT/);
    expect(server).toContain('staff.get("/portal-preview/:id"');
    expect(server).toContain('staff.post("/portal-preview/start"');
    expect(server).toContain('staff.post("/portal-preview/:id/stop"');
    expect(server).toContain('previewAudit(session.id, req.staff.sub, entity.id, "start")');
    expect(server).toContain('"read", {');
    expect(server).toContain('"stop")');
    expect(schema).toMatch(/CREATE POLICY[\s\S]*?app\.customer_id/);
    expect(previewMigration).toContain("prevent_portal_preview_audit_mutation");
    expect(previewMigration).toMatch(/BEFORE UPDATE OR DELETE ON portal_preview_audit_events/);
    expect(previewMigration).toContain("event_type IN ('start','read','stop')");
  });

  it("retains milestone and event linkage while calculating estimates with explicit limits", async () => {
    const operations = await read("db/migrations/018_operations_management.sql");
    const source = await read("src/server.js");
    expect(operations).toContain("INSERT INTO operations_milestone_definitions");
    expect(operations).toContain("FROM milestone_stages");
    expect(operations).toContain("ADD COLUMN IF NOT EXISTS event_type");
    expect(operations).toContain("ADD COLUMN IF NOT EXISTS work_order_id");
    expect(source).toContain('staff.post("/operations/milestones"');
    expect(source).toContain("INSERT INTO operations_milestone_definitions");
    expect(source).toContain('staff.post("/operations/delays"');
    expect(source).toContain("INSERT INTO operations_delay_exceptions");
    expect(source).toContain("INSERT INTO tracking_events");
    expect(source).toContain('"operations.milestone.define"');
    expect(source).toContain('"operations.delay.create"');

    const totals = calculateEstimateTotals([
      { description: "Handling", quantity: 2, unit_price: 125, tax_key: "VAT" },
      { description: "Disbursement", quantity: 1, unit_price: 20 },
    ], { VAT: 16 });
    expect(totals).toMatchObject({ subtotal: 270, tax_total: 40, total: 310 });

    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{
          id: "11111111-1111-4111-8111-111111111111",
          file_ref: "SYN-IM-001",
          customs_value: "100",
          exchange_rate: "130",
          currency: "KES",
        }] })
        .mockResolvedValueOnce({ rows: [{
          id: "22222222-2222-4222-8222-222222222222",
          rule_type: "duty",
          rule_key: "synthetic-duty",
          label: "Synthetic rate",
          rate: "10",
          fixed_amount: "25",
          effective_from: "2026-01-01",
          effective_to: null,
        }] }),
    };
    const estimate = await calculateEstimateOnly(
      pool, "11111111-1111-4111-8111-111111111111", "2026-12-12",
    );
    expect(estimate).toMatchObject({
      estimate_only: true,
      estimated_total: 1325,
      disclaimer: estimateOnlyDisclaimer,
    });
    expect(estimate.disclaimer).toContain("not an official");
  });

  it("keeps KRA/CET outputs estimate-only and not an official filing value", async () => {
    const operations = await read("db/migrations/018_operations_management.sql");
    const server = await read("src/server.js");
    expect(operations).toContain("estimate_only boolean NOT NULL DEFAULT true");
    expect(operations).toContain("ESTIMATE ONLY - not an official KRA/CET assessment or filing value");
    expect(server).toContain("estimate_only:true,disclaimer:estimateOnlyDisclaimer");
    expect(server).toContain("estimate_only:true,effective_date:b.effective_date");
    expect(server).not.toMatch(/kra_cet_estimate[^;]{0,160}(?:eTIMS|filing)/i);
  });
});
