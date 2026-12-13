import { z } from "zod";

export const workOrderSchema = z.object({
  work_order_type: z.string().trim().min(1).max(40).default("CONTAINER"),
  description: z.string().trim().max(1000).optional(),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  assigned_to: z.string().uuid().nullable().optional(),
  due_at: z.string().datetime({ offset: true }).nullable().optional(),
  status: z.enum(["open", "in_progress", "blocked", "completed", "cancelled"]).default("open"),
  tracking_20_fields: z.record(z.string(), z.unknown()).optional(),
  tracking_18_fields: z.record(z.string(), z.unknown()).optional(),
});

export const shipmentTrackingQuerySchema = z.object({
  tracking_set: z.enum(["20_field", "18_field"]).default("20_field"),
  search: z.string().trim().max(100).default(""),
  status: z.enum(["active", "completed", "closed"]).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).superRefine((value, context) => {
  if (value.from && value.to && value.from > value.to) {
    context.addIssue({
      code: "custom",
      path: ["to"],
      message: "End date must be on or after start date",
    });
  }
});

export const shipmentTrackingUpdateSchema = z.object({
  tracking_set: z.enum(["20_field", "18_field"]),
  field_key: z.string().trim().min(1).max(40),
  value: z.string().trim().max(500),
});

export const milestoneDefinitionSchema = z.object({
  workflow: z.string().trim().min(1).max(80),
  code: z.number().int().min(0).max(1000),
  name: z.string().trim().min(1).max(120),
  stage_order: z.number().int().min(0).max(1000),
  active: z.boolean().default(true),
  effective_from: z.string().date(),
  effective_to: z.string().date().nullable().optional(),
});

export const delayExceptionSchema = z.object({
  file_id: z.string().uuid(),
  work_order_id: z.string().uuid().nullable().optional(),
  reason: z.string().trim().min(3).max(1000),
  cause_code: z.string().trim().max(80).nullable().optional(),
  severity: z.enum(["low", "medium", "high", "critical"]).default("medium"),
  status: z.enum(["open", "monitoring", "resolved", "cancelled"]).default("open"),
  resolution_note: z.string().trim().max(1000).nullable().optional(),
});

export const calendarEventSchema = z.object({
  file_id: z.string().uuid().nullable().optional(),
  work_order_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  event_type: z.string().trim().min(1).max(40).default("task"),
  start_at: z.string().datetime({ offset: true }),
  end_at: z.string().datetime({ offset: true }).nullable().optional(),
  all_day: z.boolean().default(false),
  status: z.enum(["scheduled", "completed", "cancelled"]).default("scheduled"),
  location: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const documentRegisterSchema = z.object({
  file_id: z.string().uuid().nullable().optional(),
  work_order_id: z.string().uuid().nullable().optional(),
  document_id: z.string().uuid().nullable().optional(),
  register_no: z.string().trim().max(80).nullable().optional(),
  document_type: z.string().trim().min(1).max(80),
  reference_no: z.string().trim().max(100).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  status: z.enum(["planned", "received", "submitted", "approved", "rejected", "expired", "archived"]).default("received"),
  issue_date: z.string().date().nullable().optional(),
  expiry_date: z.string().date().nullable().optional(),
  received_at: z.string().datetime({ offset: true }).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const documentRegisterStatusSchema = z.object({
  status: z.enum(["planned", "received", "submitted", "approved", "rejected", "expired", "archived"]),
});

export const declarationSchema = z.object({
  declaration_no: z.string().trim().max(100).nullable().optional(),
  declaration_date: z.string().date().nullable().optional(),
  hs_code: z.string().trim().max(30).nullable().optional(),
  origin_country: z.string().trim().max(80).nullable().optional(),
  customs_value: z.coerce.number().nonnegative().optional(),
  currency: z.enum(["KES", "USD"]).default("KES"),
  exchange_rate: z.coerce.number().positive().default(1),
  duty_basis: z.string().trim().max(500).nullable().optional(),
  status: z.enum(["draft", "prepared", "verified", "superseded"]).default("draft"),
});

export const estimateRuleSchema = z.object({
  jurisdiction: z.string().trim().min(1).max(20).default("KE"),
  rule_type: z.enum(["duty", "levy", "fee", "vat", "cet", "other"]).default("other"),
  rule_key: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
  rate: z.coerce.number().nonnegative().default(0),
  fixed_amount: z.coerce.number().nonnegative().default(0),
  currency: z.enum(["KES", "USD"]).default("KES"),
  effective_from: z.string().date(),
  effective_to: z.string().date().nullable().optional(),
  active: z.boolean().default(true),
  source_note: z.string().trim().max(1000).nullable().optional(),
});

export const estimateWorksheetSchema = z.object({
  effective_date: z.string().date(),
  worksheet: z.record(z.string(), z.unknown()).default({}),
});

export const estimateOnlyDisclaimer =
  "ESTIMATE ONLY - not an official KRA/CET assessment or filing value";

export async function calculateEstimateOnly(pool, declarationId, effectiveDate) {
  const declaration = await pool.query(
    `SELECT d.*, f.ref AS file_ref
       FROM operations_declarations d
       JOIN job_files f ON f.id=d.file_id
      WHERE d.id=$1`,
    [declarationId],
  );
  if (!declaration.rows[0]) {
    const error = new Error("Declaration not found");
    error.status = 404;
    throw error;
  }

  const rules = await pool.query(
    `SELECT id,rule_type,rule_key,label,rate,fixed_amount,currency,effective_from,effective_to
       FROM operations_estimate_rule_versions
      WHERE active=true
        AND effective_from <= $2::date
        AND (effective_to IS NULL OR effective_to >= $2::date)
      ORDER BY rule_type,rule_key,effective_from DESC`,
    [null, effectiveDate],
  );

  const d = declaration.rows[0];
  const customsValueKsh =
    Number(d.customs_value || 0) * Number(d.exchange_rate || 1);
  const lines = rules.rows.map((rule) => {
    const amount =
      customsValueKsh * (Number(rule.rate) / 100) +
      Number(rule.fixed_amount);
    return {
      rule_id: rule.id,
      rule_key: rule.rule_key,
      rule_type: rule.rule_type,
      label: rule.label,
      effective_from: rule.effective_from,
      effective_to: rule.effective_to,
      estimated_amount: Number(amount.toFixed(4)),
      currency: rule.currency,
    };
  });
  const estimatedTotal = Number(
    lines
      .reduce((sum, line) => sum + Number(line.estimated_amount), 0)
      .toFixed(4),
  );

  return {
    declaration_id: declarationId,
    file_ref: d.file_ref,
    estimate_only: true,
    effective_date: effectiveDate,
    currency: d.currency,
    worksheet: {
      customs_value: Number(d.customs_value || 0),
      exchange_rate: Number(d.exchange_rate || 1),
      customs_value_ksh: Number(customsValueKsh.toFixed(4)),
      lines,
      total: estimatedTotal,
    },
    estimated_total: estimatedTotal,
    rule_version_refs: lines.map((line) => line.rule_id),
    disclaimer: estimateOnlyDisclaimer,
  };
}
