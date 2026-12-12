import { z } from "zod";

export const crmLeadStatusSchema = z.enum([
  "New",
  "Contacted",
  "Qualified",
  "Proposal Sent",
  "Won",
  "Lost",
]);

export const crmLeadSourceSchema = z.enum([
  "Website",
  "Referral",
  "Cold Call",
  "Exhibition",
  "Existing Customer",
  "Other",
]);

export const crmLeadCreateSchema = z.object({
  company: z.string().trim().max(160).optional(),
  contact: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  message: z.string().trim().max(2000).optional(),
  source: crmLeadSourceSchema.default("Other"),
  estimated_value: z.number().min(0).max(999999999999).default(0),
  assigned_to: z.string().uuid().optional(),
});

export const crmLeadUpdateSchema = z
  .object({
    status: crmLeadStatusSchema.optional(),
    estimated_value: z.number().min(0).max(999999999999).optional(),
    assigned_to: z.string().uuid().nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);

export const previewAuditEventSchema = z.enum(["start", "read", "stop"]);
