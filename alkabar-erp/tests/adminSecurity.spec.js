import { describe, expect, it } from "vitest";
import {
  permissionForStaffRoute,
  staffRoutePath,
  workflowSettingsSchema,
  workflowStepSchema,
} from "../src/adminSecurity.js";

describe("staff RBAC route permissions", () => {
  it("preserves the mounted staff-router path for permission checks", () => {
    expect(staffRoutePath("/api/staff", "/reports/catalog")).toBe(
      "/reports/catalog",
    );
    expect(staffRoutePath("/api/staff/reports", "/catalog")).toBe(
      "/reports/catalog",
    );
  });

  it("uses separate read and write permissions for staff accounts and reports", () => {
    expect(permissionForStaffRoute("GET", "/users")).toBe("staff.users.read");
    expect(permissionForStaffRoute("POST", "/users")).toBe("staff.users.manage");
    expect(permissionForStaffRoute("DELETE", "/users/abc")).toBe("staff.users.manage");
    expect(permissionForStaffRoute("GET", "/me")).toBe("staff.access");
    expect(permissionForStaffRoute("POST", "/change-password")).toBe("staff.access");
    expect(permissionForStaffRoute("GET", "/roles")).toBe("staff.roles.manage");
    expect(permissionForStaffRoute("POST", "/roles")).toBe("staff.roles.manage");
    expect(permissionForStaffRoute("GET", "/permissions")).toBe("staff.roles.manage");
    expect(permissionForStaffRoute("GET", "/workflow-settings")).toBe("staff.workflow.manage");
    expect(permissionForStaffRoute("PUT", "/workflow-settings")).toBe("staff.workflow.manage");
    expect(permissionForStaffRoute("GET", "/audit-logs")).toBe("staff.audit.read");
    expect(permissionForStaffRoute("GET", "/reports/job-status")).toBe("staff.reports.read");
    expect(permissionForStaffRoute("GET", "/reports/catalog")).toBe("staff.reports.read");
    expect(permissionForStaffRoute("GET", "/reports/dso/export")).toBe("staff.reports.read");
    expect(permissionForStaffRoute("GET", "/hr/employees")).toBe("staff.hr.read");
    expect(permissionForStaffRoute("GET", "/hr/attendance/report")).toBe("staff.hr.read");
    expect(permissionForStaffRoute("POST", "/hr/attendance/clock-in")).toBe("staff.hr.manage");
    expect(permissionForStaffRoute("GET", "/hr/staff-options")).toBe("staff.hr.manage");
  });

  it("scopes finance, portal preview, and quotation conversion routes", () => {
    expect(permissionForStaffRoute("GET", "/finance/job-costing")).toBe("staff.finance.read");
    expect(permissionForStaffRoute("GET", "/finance/statements/abc")).toBe("staff.finance.read");
    expect(permissionForStaffRoute("POST", "/finance/bills")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("PATCH", "/finance/estimates/abc/status")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("POST", "/files/abc/cost-lines")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("POST", "/files/abc/approve-estimate")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("POST", "/files/abc/invoice")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("GET", "/operations/estimate-rules")).toBe("staff.finance.read");
    expect(permissionForStaffRoute("POST", "/operations/estimate-rules")).toBe("staff.finance.manage");
    expect(permissionForStaffRoute("GET", "/operations/declarations")).toBe("staff.operations.read");
    expect(permissionForStaffRoute("POST", "/operations/declarations/abc/kra-cet-estimate")).toBe("staff.operations.manage");
    expect(permissionForStaffRoute("GET", "/portal-preview/abc")).toBe("staff.portal.manage");
    expect(permissionForStaffRoute("POST", "/portal-agreements")).toBe("staff.portal.manage");
    expect(permissionForStaffRoute("PATCH", "/portal-agreements/abc")).toBe("staff.portal.manage");
    expect(permissionForStaffRoute("POST", "/quotes/abc/convert")).toBe("staff.operations.manage");
    expect(permissionForStaffRoute("GET", "/dashboard/operations")).toBe("staff.operations.read");
  });

  it("denies routes that do not have an explicit permission mapping", () => {
    expect(permissionForStaffRoute("GET", "/unmapped-route")).toBeNull();
    expect(permissionForStaffRoute("GET", "/USERS")).toBeNull();
  });
});

describe("configurable workflow settings", () => {
  it.each([44, 51])("accepts exactly %i ordered workflow labels", (count) => {
    const steps = Array.from({ length: count }, (_, index) => `Step ${index + 1}`);
    expect(workflowStepSchema.parse(steps)).toHaveLength(count);
    expect(workflowSettingsSchema.parse({
      workflow_key: "standard-workflow",
      name: "Configured workflow",
      steps,
    }).steps).toHaveLength(count);
  });

  it("rejects unsupported step counts, empty labels, and invalid workflow keys", () => {
    expect(workflowStepSchema.safeParse(Array.from({ length: 43 }, () => "Step")).success).toBe(false);
    expect(workflowStepSchema.safeParse([""]).success).toBe(false);
    expect(workflowSettingsSchema.safeParse({
      workflow_key: "../unsafe",
      name: "Configured workflow",
      steps: Array.from({ length: 44 }, () => "Step"),
    }).success).toBe(false);
  });
});
