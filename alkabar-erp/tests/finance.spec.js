import { describe, expect, it } from "vitest";
import {
  calculateEstimateTotals,
  calculateStraightLineDepreciation,
  financeEstimateSchema,
  fixedAssetSchema,
  taxConfigurationSchema,
} from "../src/finance.js";

describe("finance foundations", () => {
  it("calculates estimates with the effective tax rate snapshot", () => {
    const totals = calculateEstimateTotals([
      { description: "Handling", quantity: 2, unit_price: 125, tax_key: "VAT" },
      { description: "Disbursement", quantity: 1, unit_price: 20 },
    ], { VAT: 16 });
    expect(totals).toMatchObject({ subtotal: 270, tax_total: 40, total: 310 });
    expect(totals.lines[0]).toMatchObject({ tax_rate: 16, tax_amount: 40 });
  });

  it("validates effective tax dates and estimate lines", () => {
    expect(taxConfigurationSchema.safeParse({
      tax_key: "VAT",
      label: "VAT estimate",
      rate: 16,
      effective_from: "2026-01-01",
      effective_to: "2025-12-31",
    }).success).toBe(false);
    expect(financeEstimateSchema.safeParse({
      file_id: "11111111-1111-4111-8111-111111111111",
      lines: [{ description: "Service", account_type: "income", unit_price: 50 }],
    }).success).toBe(true);
  });

  it("calculates straight-line depreciation without exceeding depreciable value", () => {
    const asset = fixedAssetSchema.parse({
      asset_code: "LAP-01",
      name: "Laptop",
      category: "IT",
      acquired_on: "2026-01-15",
      cost: 1200,
      residual_value: 200,
      useful_life_months: 10,
    });
    expect(calculateStraightLineDepreciation(asset, "2026-06-15")).toBe(500);
    expect(calculateStraightLineDepreciation(asset, "2029-01-01")).toBe(1000);
    expect(calculateStraightLineDepreciation(asset, "2025-12-01")).toBe(0);
  });
});
