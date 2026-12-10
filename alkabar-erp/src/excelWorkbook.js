import { z } from "zod";

export const excelWorkbookLimits = {
  columns: 40,
  rows: 5000,
  cellLength: 5000,
};

export const workbookNameSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const workbookColumnSchema = z.object({
  label: z.string().trim().min(1).max(80),
});

export const workbookRowCreateSchema = z.object({
  linked_job_file_id: z.string().uuid().nullable().optional(),
});

export const workbookRowLinkSchema = z.object({
  linked_job_file_id: z.string().uuid().nullable(),
});

export const workbookCellSchema = z.object({
  value: z.string().max(excelWorkbookLimits.cellLength),
  expected: z.string().max(excelWorkbookLimits.cellLength),
});
