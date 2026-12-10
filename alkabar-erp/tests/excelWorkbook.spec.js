// Runtime validation coverage for shared Excel workbook request rules.
import { describe, expect, it } from "vitest";
import {
  excelWorkbookLimits,
  excelColumnLabel,
  workbookCellSchema,
  workbookColumnSchema,
  workbookNameSchema,
  workbookRowCreateSchema,
  workbookRowLinkSchema,
} from "../src/excelWorkbook.js";

describe("Excel workbook input rules", () => {
  it("trims workbook names and column labels while enforcing their required lengths", () => {
    expect(workbookNameSchema.parse({ name: "  Daily cashbook  " }).name).toBe("Daily cashbook");
    expect(workbookColumnSchema.parse({ label: "  Supplier  " }).label).toBe("Supplier");
    expect(workbookNameSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(workbookColumnSchema.safeParse({ label: "x".repeat(81) }).success).toBe(false);
  });

  it("accepts a row without an ERP job link and validates a supplied link", () => {
    expect(workbookRowCreateSchema.parse({})).toEqual({ count: 1 });
    expect(workbookRowCreateSchema.parse({ linked_job_file_id: null })).toEqual({
      linked_job_file_id: null,
      count: 1,
    });
    expect(workbookRowLinkSchema.safeParse({ linked_job_file_id: "not-a-uuid" }).success).toBe(false);
    expect(workbookRowCreateSchema.parse({ count: 100 }).count).toBe(100);
    expect(workbookRowCreateSchema.safeParse({ count: 101 }).success).toBe(false);
  });

  it("uses normal spreadsheet column labels beyond Z", () => {
    expect([0, 25, 26, 39].map(excelColumnLabel)).toEqual(["A", "Z", "AA", "AN"]);
  });

  it("bounds cell values and their expected prior value for conflict-safe saves", () => {
    const value = "x".repeat(excelWorkbookLimits.cellLength);
    expect(workbookCellSchema.parse({ value, expected: "" }).value).toHaveLength(5000);
    expect(workbookCellSchema.safeParse({ value: `${value}x`, expected: "" }).success).toBe(false);
    expect(workbookCellSchema.safeParse({ value: "edited", expected: undefined }).success).toBe(false);
  });
});
