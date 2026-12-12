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

export const entityListFilterSchema = z.object({
  role: entityRoleKeySchema.optional(),
  search: z.string().trim().max(100).default(""),
  active: z.enum(["true", "false"]).optional(),
  country: z.string().trim().max(80).optional(),
  credit_standing: z.enum(["good", "watch", "hold", "blocked"]).optional(),
  finance_approval_status: z.enum(["pending", "approved", "rejected", "suspended"]).optional(),
});

export const entityRolesSchema = z
  .array(entityRoleKeySchema)
  .min(1)
  .max(20);
