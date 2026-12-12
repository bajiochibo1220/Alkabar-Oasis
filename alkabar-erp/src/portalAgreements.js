import { z } from "zod";

const agreementStatus = z.enum(["draft", "active", "expired", "terminated"]);

export const portalAgreementCreateSchema = z.object({
  entity_id: z.string().uuid(),
  agreement_no: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(80),
  currency: z.enum(["KES", "USD"]),
  effective_from: z.string().date(),
  effective_to: z.string().date().nullable().optional(),
  status: agreementStatus.default("draft"),
}).superRefine((value, context) => {
  if (value.effective_to && value.effective_to < value.effective_from) {
    context.addIssue({
      code: "custom",
      path: ["effective_to"],
      message: "End date must be on or after start date",
    });
  }
});

export const portalAgreementStatusSchema = z.object({
  status: agreementStatus,
});
