import { describe, expect, it } from "vitest";
import {
  entityFinanceSchema,
  entityRoleKeySchema,
  entityRolesSchema,
  entityListFilterSchema,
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
});
