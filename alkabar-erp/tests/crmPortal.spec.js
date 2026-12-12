import { describe, expect, it } from "vitest";
import {
  crmLeadCreateSchema,
  crmLeadStatusSchema,
  crmLeadUpdateSchema,
  previewAuditEventSchema,
} from "../src/crmPortal.js";
import { entityRoleKeySchema, entityRolesSchema } from "../src/masterData.js";

describe("CRM lead and entity validation", () => {
  it("validates commercial lead creation and updates", () => {
    expect(crmLeadCreateSchema.parse({
      contact: "Amina Hassan",
      email: "amina@example.com",
      source: "Referral",
      estimated_value: 2500,
    })).toMatchObject({ contact: "Amina Hassan", source: "Referral", estimated_value: 2500 });
    expect(crmLeadUpdateSchema.safeParse({}).success).toBe(false);
    expect(crmLeadStatusSchema.safeParse("Won").success).toBe(true);
  });

  it("accepts customer and agent master entity roles", () => {
    expect(entityRoleKeySchema.safeParse("clearing_agent").success).toBe(true);
    expect(entityRoleKeySchema.safeParse("supplier").success).toBe(true);
    expect(entityRolesSchema.parse(["customer", "clearing_agent"])).toEqual([
      "customer",
      "clearing_agent",
    ]);
  });

  it("only permits immutable preview start, read, and stop event types", () => {
    expect(previewAuditEventSchema.parse("start")).toBe("start");
    expect(previewAuditEventSchema.parse("read")).toBe("read");
    expect(previewAuditEventSchema.parse("stop")).toBe("stop");
    expect(previewAuditEventSchema.safeParse("delete").success).toBe(false);
  });
});
