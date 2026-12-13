import { z } from "zod";

export const excelWorkbookLimits = {
  columns: 40,
  rows: 5000,
  cellLength: 5000,
  initialRows: 100,
  rowsPerExtension: 100,
};

export const workbookNameSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

export const workbookColumnSchema = z.object({
  label: z.string().trim().min(1).max(80),
});

export const workbookRowCreateSchema = z.object({
  linked_job_file_id: z.string().uuid().nullable().optional(),
  count: z.number().int().min(1).max(excelWorkbookLimits.rowsPerExtension).default(1),
});

export function excelColumnLabel(position) {
  let value = position + 1;
  let label = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    label = String.fromCharCode(65 + remainder) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

export const workbookRowLinkSchema = z.object({
  linked_job_file_id: z.string().uuid().nullable(),
});

export const workbookCellSchema = z.object({
  value: z.string().max(excelWorkbookLimits.cellLength),
  expected: z.string().max(excelWorkbookLimits.cellLength),
});
