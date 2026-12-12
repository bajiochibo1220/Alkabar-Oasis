import { z } from "zod";

const uuid = z.string().uuid();
const currency = z.enum(["KES", "USD"]);
const date = z.string().date();
const amount = z.coerce.number().finite().nonnegative().max(999999999999);

export const financeEstimateSchema = z.object({
  file_id: uuid,
  currency: currency.default("KES"),
  effective_date: date.optional(),
  valid_until: date.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  lines: z.array(z.object({
    description: z.string().trim().min(1).max(240),
    account_type: z.enum(["income", "expense", "disbursement"]),
    quantity: z.coerce.number().finite().positive().max(1000000).default(1),
    unit_price: amount,
    tax_key: z.string().trim().max(60).nullable().optional(),
  })).min(1).max(200),
});

export const financeEventSchema = z.object({
  file_id: uuid,
  event_type: z.enum(["revenue", "cost", "disbursement"]),
  description: z.string().trim().min(1).max(240),
  amount,
  currency: currency.default("KES"),
  occurred_at: z.string().datetime({ offset: true }).optional(),
  entity_id: uuid.nullable().optional(),
  reference: z.string().trim().max(100).nullable().optional(),
});

export const invoiceCreateSchema = z.object({
  file_id: uuid,
  estimate_id: uuid.nullable().optional(),
  amount,
  currency: currency.default("KES"),
  due_date: date.nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

export const billSchema = z.object({
  entity_id: uuid,
  file_id: uuid.nullable().optional(),
  number: z.string().trim().min(1).max(80),
  amount,
  currency: currency.default("KES"),
  due_date: date.nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

export const taxConfigurationSchema = z.object({
  tax_key: z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9_-]+$/),
  label: z.string().trim().min(1).max(120),
  jurisdiction: z.string().trim().min(2).max(20).default("KE"),
  rate: z.coerce.number().finite().min(0).max(100),
  effective_from: date,
  effective_to: date.nullable().optional(),
  active: z.boolean().default(true),
  source_note: z.string().trim().max(1000).nullable().optional(),
}).refine((value) => !value.effective_to || value.effective_to >= value.effective_from, {
  path: ["effective_to"],
  message: "Must not precede effective_from",
});

export const accountSchema = z.object({
  code: z.string().trim().min(1).max(30).regex(/^[A-Za-z0-9._-]+$/),
  name: z.string().trim().min(1).max(120),
  account_type: z.enum(["asset", "liability", "equity", "income", "expense"]),
  parent_code: z.string().trim().max(30).nullable().optional(),
  currency: currency.nullable().optional(),
  active: z.boolean().default(true),
});

export const bankTransactionSchema = z.object({
  bank_account: z.string().trim().min(1).max(120),
  transaction_date: date,
  reference: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().min(1).max(240),
  amount: z.coerce.number().finite().max(999999999999).min(-999999999999),
  currency: currency.default("KES"),
});

export const fixedAssetSchema = z.object({
  asset_code: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(160),
  category: z.string().trim().min(1).max(80),
  acquired_on: date,
  cost: amount,
  residual_value: amount.default(0),
  useful_life_months: z.coerce.number().int().positive().max(1200),
  currency: currency.default("KES"),
  entity_id: uuid.nullable().optional(),
}).refine((value) => value.residual_value <= value.cost, {
  path: ["residual_value"],
  message: "Residual value cannot exceed asset cost",
});

export function calculateEstimateTotals(lines, taxRates = {}) {
  const mapped = lines.map((line) => {
    const net = Number((Number(line.quantity) * Number(line.unit_price)).toFixed(4));
    const rate = line.tax_key ? Number(taxRates[line.tax_key] || 0) : 0;
    const tax = Number((net * rate / 100).toFixed(4));
    return { ...line, net_amount: net, tax_rate: rate, tax_amount: tax, total_amount: Number((net + tax).toFixed(4)) };
  });
  return {
    lines: mapped,
    subtotal: Number(mapped.reduce((sum, line) => sum + line.net_amount, 0).toFixed(4)),
    tax_total: Number(mapped.reduce((sum, line) => sum + line.tax_amount, 0).toFixed(4)),
    total: Number(mapped.reduce((sum, line) => sum + line.total_amount, 0).toFixed(4)),
  };
}

export function calculateStraightLineDepreciation(asset, asOfDate) {
  const start = new Date(`${asset.acquired_on}T00:00:00Z`);
  const end = new Date(`${asOfDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return 0;
  const months = Math.min(
    asset.useful_life_months,
    Math.max(0, (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth()),
  );
  const monthly = (Number(asset.cost) - Number(asset.residual_value)) / asset.useful_life_months;
  return Number((monthly * months).toFixed(4));
}
