import { describe, expect, it, vi } from "vitest";
import {
  calculateEstimateOnly,
  estimateOnlyDisclaimer,
  calendarEventSchema,
  workOrderSchema,
  estimateRuleSchema,
  shipmentTrackingQuerySchema,
  shipmentTrackingUpdateSchema,
  documentRegisterStatusSchema,
  delayExceptionSchema,
} from "../src/operations.js";

describe("operations management foundations", () => {
  it("validates configurable work orders and calendar events", () => {
    expect(workOrderSchema.parse({
      priority: "high",
      tracking_20_fields: { field_1: "ETA" },
      tracking_18_fields: { field_1: "Clearance" },
    }).status).toBe("open");
    expect(calendarEventSchema.safeParse({
      title: "Border appointment",
      start_at: "2026-12-12T08:00:00+03:00",
      event_type: "return_deadline",
      view: "month",
    }).data.event_type).toBe("return_deadline");
  });

  it("validates shipment tracking filters and field updates", () => {
    expect(shipmentTrackingQuerySchema.parse({
      tracking_set: "18_field",
      from: "2026-01-01",
      to: "2026-01-31",
    })).toMatchObject({ tracking_set: "18_field", page: 1, limit: 50 });
    expect(shipmentTrackingQuerySchema.safeParse({
      from: "2026-02-01",
      to: "2026-01-31",
    }).success).toBe(false);
    expect(shipmentTrackingUpdateSchema.safeParse({
      tracking_set: "20_field",
      field_key: "field_1",
      value: "BL-123",
    }).success).toBe(true);
    expect(shipmentTrackingUpdateSchema.safeParse({
      tracking_set: "20_field",
      field_key: "field_1",
      value: "x".repeat(501),
    }).success).toBe(false);
  });

  it("accepts only defined document register statuses", () => {
    expect(documentRegisterStatusSchema.parse({ status: "approved" }).status).toBe("approved");
    expect(documentRegisterStatusSchema.safeParse({ status: "shared" }).success).toBe(false);
  });

  it("validates delay severity and defaults existing callers to medium", () => {
    const delay = {
      file_id: "11111111-1111-4111-8111-111111111111",
      reason: "Border inspection exceeded planned duration",
    };
    expect(delayExceptionSchema.parse(delay).severity).toBe("medium");
    expect(delayExceptionSchema.parse({ ...delay, severity: "critical" }).severity).toBe("critical");
    expect(delayExceptionSchema.safeParse({ ...delay, severity: "urgent" }).success).toBe(false);
  });

  it("keeps estimate rules effective-dated and estimates estimate-only", () => {
    expect(estimateRuleSchema.parse({
      rule_key: "demo_duty",
      label: "Demo estimate",
      effective_from: "2026-01-01",
      rate: "12",
    })).toMatchObject({ rule_key: "demo_duty", rate: 12 });

    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{
          id: "11111111-1111-1111-1111-111111111111",
          file_ref: "AO-IM/2026/0001",
          customs_value: "100",
          exchange_rate: "130",
          currency: "KES",
        }] })
        .mockResolvedValueOnce({ rows: [{
          id: "22222222-2222-2222-2222-222222222222",
          rule_type: "duty",
          rule_key: "demo",
          label: "Demo",
          rate: "10",
          fixed_amount: "25",
          effective_from: "2026-01-01",
          effective_to: null,
        }] }),
    };
    return calculateEstimateOnly(pool,
      "11111111-1111-1111-1111-111111111111",
      "2026-12-12",
    ).then((estimate) => {
      expect(estimate.estimate_only).toBe(true);
      expect(estimate.estimated_total).toBe(1325);
      expect(estimate.disclaimer).toBe(estimateOnlyDisclaimer);
    });
  });
});
