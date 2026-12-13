import { z } from "zod";

export const entityRoleKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);

export const entityFinanceSchema = z.object({
  pin: z.string().trim().max(60).optional(),
  gl_account: z.string().trim().max(80).optional(),
  profit_center: z.string().trim().max(80).optional(),
  payment_terms: z.string().trim().max(160).optional(),
  credit_standing: z.enum(["good", "watch", "hold", "blocked"]).default("good"),
  finance_approval_status: z.enum(["pending", "approved", "rejected", "suspended"]).default("pending"),
});

export const entityRoleDetailsSchema = z.object({
  corridors_routes: z.string().trim().max(240).optional(),
  scac: z.string().trim().max(40).optional(),
  line_registration: z.string().trim().max(80).optional(),
  operating_bank_account: z.string().trim().max(120).optional(),
});

export const entityListFilterSchema = z.object({
  role: entityRoleKeySchema.optional(),
  search: z.string().trim().max(100).default(""),
  active: z.enum(["true", "false"]).optional(),
  country: z.string().trim().max(80).optional(),
  credit_standing: z.enum(["good", "watch", "hold", "blocked"]).optional(),
  finance_approval_status: z.enum(["pending", "approved", "rejected", "suspended"]).optional(),
});

export async function getEntityManagementSummary(pool) {
  const { rows } = await pool.query(
    `WITH entity_roles AS (
       SELECT id AS entity_id,
              CASE WHEN role::text IN ('supplier','intermediary','other') THEN 'other' ELSE role::text END AS category
       FROM entities
       UNION
       SELECT era.entity_id,
              CASE WHEN era.role_key IN ('supplier','intermediary','other') THEN 'other' ELSE era.role_key END AS category
       FROM entity_role_assignments era
     ),
     role_counts AS (
       SELECT category, count(DISTINCT entity_id)::int AS count
       FROM entity_roles
       GROUP BY category
     ),
     countries AS (
       SELECT DISTINCT country
       FROM entities
       WHERE country IS NOT NULL AND btrim(country) <> ''
     ),
     credit_exposure AS (
       SELECT currency, sum(credit_limit) AS amount
       FROM entities
       WHERE active AND credit_limit > 0
       GROUP BY currency
     )
     SELECT
       (SELECT count(*)::int FROM entities) AS total_registered_entities,
       (SELECT count(*)::int FROM entities WHERE finance_approval_status='approved') AS finance_approved,
       (SELECT count(*)::int FROM entities WHERE active AND credit_limit > 0) AS active_credit_facilities,
       COALESCE((SELECT jsonb_object_agg(currency, amount) FROM credit_exposure), '{}'::jsonb) AS total_credit_limit_exposure,
       COALESCE((SELECT jsonb_object_agg(category, count) FROM role_counts), '{}'::jsonb) AS role_counts,
       COALESCE((SELECT jsonb_agg(country ORDER BY country) FROM countries), '[]'::jsonb) AS countries`,
  );
  const summary = rows[0];
  return {
    total_registered_entities: Number(summary.total_registered_entities),
    finance_approved: Number(summary.finance_approved),
    active_credit_facilities: Number(summary.active_credit_facilities),
    total_credit_limit_exposure: Object.fromEntries(
      Object.entries(summary.total_credit_limit_exposure).map(([currency, amount]) => [currency, Number(amount)]),
    ),
    role_counts: summary.role_counts,
    countries: summary.countries,
  };
}

export const entityRolesSchema = z
  .array(entityRoleKeySchema)
  .min(1)
  .max(20);
