import { describe, expect, it, vi } from "vitest";
import {
  dashboardOperationsQuerySchema,
  getDashboardOperations,
} from "../src/dashboard.js";

describe("operations dashboard queries", () => {
  it("validates and bounds the selected view and pagination", () => {
    expect(dashboardOperationsQuerySchema.parse({
      view: "convoys",
      search: "  MBA  ",
      category: "termco",
      page: "3",
      limit: "25",
    })).toEqual({
      view: "convoys",
      search: "MBA",
      category: "termco",
      page: 3,
      limit: 25,
    });
    expect(dashboardOperationsQuerySchema.safeParse({ view: "unknown" }).success).toBe(false);
    expect(dashboardOperationsQuerySchema.safeParse({ limit: "51" }).success).toBe(false);
  });

  it("returns filtered, paginated results with a separate total count", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ id: "job-11" }] })
        .mockResolvedValueOnce({ rows: [{ count: 21 }] }),
    };

    await expect(getDashboardOperations(pool, {
      view: "consignments",
      search: "MBA",
      category: "im",
      page: "2",
      limit: "10",
    })).resolves.toEqual({
      view: "consignments",
      category: "im",
      page: 2,
      limit: 10,
      total: 21,
      pages: 3,
      rows: [{ id: "job-11" }],
    });
    expect(pool.query).toHaveBeenCalledTimes(2);
    expect(pool.query.mock.calls[0][1]).toEqual(["%MBA%", "im", 10, 10]);
    expect(pool.query.mock.calls[1][1]).toEqual(["%MBA%", "im"]);
    expect(pool.query.mock.calls[0][0]).toContain(
      "(SELECT count(*)::int FROM work_orders w WHERE w.file_id=f.id) AS work_orders",
    );
    expect(pool.query.mock.calls[0][0]).toContain("f.commodity,f.carrier,f.vessel");
    expect(pool.query.mock.calls[0][0]).not.toContain("LEFT JOIN work_orders w");
    expect(pool.query.mock.calls[1][0]).toContain("count(DISTINCT f.id)::int");
  });
});
