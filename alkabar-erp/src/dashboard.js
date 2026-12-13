import { z } from "zod";

export const dashboardOperationsQuerySchema = z.object({
  view: z.enum(["consignments", "convoys", "delays", "activity"]).default("consignments"),
  search: z.string().trim().max(100).default(""),
  category: z.enum(["im", "exp", "termco", "trans"]).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

const categoryFilter = `(
  $2::text IS NULL
  OR ($2 = 'im' AND f.file_type = 'IM')
  OR ($2 = 'exp' AND f.file_type = 'EX')
  OR ($2 = 'termco' AND f.file_type = 'TRANSPORT')
  OR ($2 = 'trans' AND f.file_type IN ('TRANS', 'TRANSIT'))
)`;

const operationsViews = {
  consignments: {
    count: "count(DISTINCT f.id)::int",
    fromWhere: `FROM job_files f
      JOIN entities e ON e.id=f.customer_id
      JOIN milestone_stages st ON st.code=f.stage
      WHERE f.status='active'
        AND (f.ref ILIKE $1 OR coalesce(f.bl_no,'') ILIKE $1 OR e.name ILIKE $1
          OR coalesce(f.route,'') ILIKE $1
          OR EXISTS (SELECT 1 FROM work_orders sw WHERE sw.file_id=f.id AND coalesce(sw.container_no,'') ILIKE $1))
        AND ${categoryFilter}`,
    select: `SELECT f.id,f.ref,f.bl_no,f.file_type,f.workflow,f.stage,f.status,f.opened_at,f.eta,
        f.commodity,f.carrier,f.vessel,
        e.name AS customer,st.name AS stage_name,
        (SELECT count(*)::int FROM work_orders w WHERE w.file_id=f.id) AS work_orders
      `,
    order: "ORDER BY f.opened_at DESC,f.id",
  },
  convoys: {
    count: "count(*)::int",
    fromWhere: `FROM trips t
      JOIN job_files f ON f.id=t.file_id
      JOIN entities e ON e.id=f.customer_id
      WHERE t.status <> 'delivered' AND f.status='active'
        AND (f.ref ILIKE $1 OR coalesce(t.truck_plate,'') ILIKE $1
          OR coalesce(t.trailer_plate,'') ILIKE $1 OR coalesce(t.driver_name,'') ILIKE $1
          OR coalesce(t.last_location_text,'') ILIKE $1 OR e.name ILIKE $1
          OR EXISTS (SELECT 1 FROM work_orders sw WHERE sw.file_id=f.id AND coalesce(sw.container_no,'') ILIKE $1))
        AND ${categoryFilter}`,
    select: `SELECT t.id,t.file_id,f.ref,f.file_type,f.workflow,e.name AS customer,
        t.truck_plate,t.trailer_plate,t.driver_name,t.status,t.last_location_text,
        t.progress_pct,t.last_ping_at,t.eta
      `,
    order: "ORDER BY t.last_ping_at DESC NULLS LAST,t.eta NULLS LAST,t.id",
  },
  delays: {
    count: "count(*)::int",
    fromWhere: `FROM job_files f
      JOIN entities e ON e.id=f.customer_id
      JOIN milestone_stages st ON st.code=f.stage
      WHERE f.status='active' AND f.eta < (now() AT TIME ZONE 'Africa/Nairobi')::date AND f.stage < 6
        AND (f.ref ILIKE $1 OR coalesce(f.bl_no,'') ILIKE $1 OR e.name ILIKE $1
          OR coalesce(f.route,'') ILIKE $1
          OR EXISTS (SELECT 1 FROM work_orders sw WHERE sw.file_id=f.id AND coalesce(sw.container_no,'') ILIKE $1))
        AND ${categoryFilter}`,
    select: `SELECT f.id,f.ref,f.file_type,f.workflow,f.stage,f.status,f.opened_at,f.eta,
        e.name AS customer,st.name AS stage_name,
        ((now() AT TIME ZONE 'Africa/Nairobi')::date - f.eta)::int AS days_overdue
      `,
    order: "ORDER BY f.eta,f.opened_at DESC,f.id",
  },
  activity: {
    count: "count(*)::int",
    fromWhere: `FROM tracking_events te
      JOIN job_files f ON f.id=te.file_id
      JOIN entities e ON e.id=f.customer_id
      JOIN milestone_stages st ON st.code=te.stage
      WHERE (f.ref ILIKE $1 OR e.name ILIKE $1 OR st.name ILIKE $1
        OR coalesce(te.public_note,'') ILIKE $1)
        AND ${categoryFilter}`,
    select: `SELECT te.id,te.file_id,f.ref,f.file_type,f.workflow,e.name AS customer,
        st.name AS stage_name,te.public_note,te.occurred_at
      `,
    order: "ORDER BY te.occurred_at DESC,te.id",
  },
};

export async function getDashboardOperations(pool, query) {
  const { view, search, category, page, limit } = dashboardOperationsQuerySchema.parse(query);
  const definition = operationsViews[view];
  const values = [`%${search}%`, category || null, limit, (page - 1) * limit];
  const [rows, count] = await Promise.all([
    pool.query(
      `${definition.select} ${definition.fromWhere} ${definition.order} LIMIT $3 OFFSET $4`,
      values,
    ),
    pool.query(
      `SELECT ${definition.count} AS count ${definition.fromWhere}`,
      values.slice(0, 2),
    ),
  ]);
  const total = count.rows[0].count;
  return {
    view,
    category: category || null,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit),
    rows: rows.rows,
  };
}
