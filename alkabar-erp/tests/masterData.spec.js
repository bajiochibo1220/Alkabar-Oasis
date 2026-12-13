import { describe, expect, it } from "vitest";
import {
  entityFinanceSchema,
  entityRoleDetailsSchema,
  entityRoleKeySchema,
  entityRolesSchema,
  entityListFilterSchema,
  getEntityManagementSummary,
} from "../src/masterData.js";

describe("entity master data", () => {
  it("accepts reusable role keys and many-to-many role lists", () => {
    expect(entityRoleKeySchema.parse("clearing_agent")).toBe("clearing_agent");
    expect(entityRolesSchema.parse(["customer", "shipper", "clearing_agent"]))
      .toEqual(["customer", "shipper", "clearing_agent"]);
    expect(entityRoleKeySchema.safeParse("../unsafe").success).toBe(false);
  });

  it("validates finance master-data defaults and enum values", () => {
    expect(entityFinanceSchema.parse({
      pin: "P051234567",
      gl_account: "1200-001",
      profit_center: "NBI-CLEARING",
      payment_terms: "Net 30",
    })).toMatchObject({
      credit_standing: "good",
      finance_approval_status: "pending",
    });
    expect(entityFinanceSchema.safeParse({ credit_standing: "unknown" }).success).toBe(false);
    expect(entityFinanceSchema.safeParse({ finance_approval_status: "unknown" }).success).toBe(false);
  });

  it("validates optional role-specific entity details", () => {
    expect(entityRoleDetailsSchema.parse({
      corridors_routes: "Mombasa - Kampala",
      scac: "ABCD",
      line_registration: "LINE-123",
      operating_bank_account: "Account 123",
    })).toEqual({
      corridors_routes: "Mombasa - Kampala",
      scac: "ABCD",
      line_registration: "LINE-123",
      operating_bank_account: "Account 123",
    });
    expect(entityRoleDetailsSchema.safeParse({ scac: "x".repeat(41) }).success).toBe(false);
    expect(entityRoleDetailsSchema.safeParse({ operating_bank_account: "x".repeat(121) }).success).toBe(false);
  });

  it("validates customer list filters for finance standing and approval", () => {
    expect(entityListFilterSchema.parse({
      role: "customer",
      country: "Kenya",
      credit_standing: "watch",
      finance_approval_status: "pending",
    })).toMatchObject({
      role: "customer",
      country: "Kenya",
      credit_standing: "watch",
      finance_approval_status: "pending",
    });
    expect(entityListFilterSchema.safeParse({ credit_standing: "unknown" }).success).toBe(false);
    expect(entityListFilterSchema.safeParse({ finance_approval_status: "unknown" }).success).toBe(false);
  });

  it("summarizes entity roles, countries, and credit exposure without mixing currencies", async () => {
    const pool = {
      query: async (sql) => {
        expect(sql).toContain("GROUP BY currency");
        expect(sql).toContain("count(DISTINCT entity_id)");
        return {
          rows: [{
            total_registered_entities: 70,
            finance_approved: 12,
            active_credit_facilities: 2,
            total_credit_limit_exposure: { KES: "120000.00", USD: "500.00" },
            role_counts: { customer: 14, shipper: 19, other: 3 },
            countries: ["Kenya", "Uganda"],
          }],
        };
      },
    };

    await expect(getEntityManagementSummary(pool)).resolves.toEqual({
      total_registered_entities: 70,
      finance_approved: 12,
      active_credit_facilities: 2,
      total_credit_limit_exposure: { KES: 120000, USD: 500 },
      role_counts: { customer: 14, shipper: 19, other: 3 },
      countries: ["Kenya", "Uganda"],
    });
  });
});
