import { describe, expect, it } from "vitest";
import {
  portalAgreementCreateSchema,
  portalAgreementStatusSchema,
} from "../src/portalAgreements.js";

describe("client portal agreements", () => {
  it("validates entity-scoped agreement metadata and date range", () => {
    const agreement = {
      entity_id: "11111111-1111-4111-8111-111111111111",
      agreement_no: "AGR-2026-001",
      title: "Freight forwarding",
      category: "Logistics",
      currency: "KES",
      effective_from: "2026-01-01",
      effective_to: "2026-12-31",
    };

    expect(portalAgreementCreateSchema.parse(agreement)).toMatchObject({
      status: "draft",
      agreement_no: "AGR-2026-001",
    });
    expect(portalAgreementCreateSchema.safeParse({
      ...agreement,
      effective_to: "2025-12-31",
    }).success).toBe(false);
    expect(portalAgreementCreateSchema.safeParse({
      ...agreement,
      currency: "EUR",
    }).success).toBe(false);
  });

  it("accepts only supported lifecycle states", () => {
    expect(portalAgreementStatusSchema.parse({ status: "active" }).status).toBe("active");
    expect(portalAgreementStatusSchema.safeParse({ status: "signed" }).success).toBe(false);
  });
});
