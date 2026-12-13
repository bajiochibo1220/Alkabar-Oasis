import express from "express";
import { z } from "zod";

const reportFilterSchema = z.object({
  entity_id: z.string().uuid().optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  status: z.string().trim().max(40).optional(),
  workflow: z.string().trim().max(80).optional(),
}).refine((value) => !value.from || !value.to || value.from <= value.to, {
  path: ["to"],
  message: "Must not precede from",
});

const reportDefinitions = {
  "job-status": {
    title: "Job status",
    category: "Operations",
    access: "operations",
    description: "Current job and work-order status with latest milestone activity.",
    columns: [
      ["job_ref", "Job reference"], ["workflow", "Workflow"], ["customer", "Customer"],
      ["work_orders", "Work orders"], ["stage_name", "Latest milestone"],
      ["last_event_at", "Last event"], ["status", "Job status"],
    ],
    sql: `SELECT f.ref AS job_ref,f.workflow,e.name AS customer,
        count(DISTINCT w.id)::int AS work_orders,
        coalesce(st.name,'Not started') AS stage_name,
        max(ev.occurred_at) AS last_event_at,f.status
      FROM job_files f
      JOIN entities e ON e.id=f.customer_id
      LEFT JOIN work_orders w ON w.file_id=f.id
      LEFT JOIN tracking_events ev ON ev.file_id=f.id
      LEFT JOIN LATERAL (
        SELECT ms.name FROM tracking_events te
        JOIN milestone_stages ms ON ms.code=te.stage
        WHERE te.file_id=f.id ORDER BY te.occurred_at DESC,te.id DESC LIMIT 1
      ) st ON true
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR f.opened_at::date >= $2)
        AND ($3::date IS NULL OR f.opened_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      GROUP BY f.id,e.name,st.name
      ORDER BY f.opened_at DESC,f.ref LIMIT 2000`,
  },
  "milestone-performance": {
    title: "Milestone performance",
    category: "Operations",
    access: "operations",
    description: "Milestone events and elapsed hours since the prior recorded milestone on each job.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["milestone", "Milestone"],
      ["occurred_at", "Occurred at"], ["lead_hours", "Lead time (hours)"], ["severity", "Severity"],
    ],
    sql: `WITH sequenced AS (
        SELECT t.id,t.file_id,t.stage,t.occurred_at,t.severity,
          lag(t.occurred_at) OVER (PARTITION BY t.file_id ORDER BY t.occurred_at,t.id) AS previous_at
        FROM tracking_events t
      )
      SELECT f.ref AS job_ref,e.name AS customer,ms.name AS milestone,s.occurred_at,
        round((extract(epoch FROM (s.occurred_at-s.previous_at))/3600)::numeric,2)::float AS lead_hours,
        s.severity
      FROM sequenced s JOIN job_files f ON f.id=s.file_id
      JOIN entities e ON e.id=f.customer_id JOIN milestone_stages ms ON ms.code=s.stage
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR s.occurred_at::date >= $2)
        AND ($3::date IS NULL OR s.occurred_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY s.occurred_at DESC,s.id LIMIT 2000`,
  },
  "work-order-ageing": {
    title: "Work-order ageing & throughput",
    category: "Operations",
    access: "operations",
    description: "Job age for each work order, due-date exposure and the last-updated throughput indicator.",
    columns: [
      ["wo_no", "Work order"], ["container_no", "Container"], ["job_ref", "Job reference"],
      ["customer", "Customer"], ["status", "Status"], ["age_days", "Job age (days)"],
      ["due_at", "Due at"], ["updated_at", "Last updated"],
    ],
    sql: `SELECT w.wo_no,w.container_no,f.ref AS job_ref,e.name AS customer,w.status,
        greatest(0,(CURRENT_DATE-f.opened_at::date))::int AS age_days,w.due_at,w.updated_at
      FROM work_orders w JOIN job_files f ON f.id=w.file_id JOIN entities e ON e.id=f.customer_id
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR f.opened_at::date >= $2)
        AND ($3::date IS NULL OR f.opened_at::date <= $3)
        AND ($4::text IS NULL OR w.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY CASE WHEN w.status IN ('completed','cancelled') THEN 1 ELSE 0 END,
        f.opened_at,w.wo_no LIMIT 2000`,
  },
  "event-lead-time": {
    title: "Event lead time",
    category: "Operations",
    access: "operations",
    description: "Elapsed time from job opening to each recorded tracking event.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["milestone", "Milestone"],
      ["occurred_at", "Occurred at"], ["lead_hours", "Hours from job opening"],
      ["event_type", "Event type"], ["source", "Source"],
    ],
    sql: `SELECT f.ref AS job_ref,e.name AS customer,ms.name AS milestone,t.occurred_at,
        round((extract(epoch FROM (t.occurred_at-f.opened_at))/3600)::numeric,2)::float AS lead_hours,
        t.event_type,t.source
      FROM tracking_events t JOIN job_files f ON f.id=t.file_id
      JOIN entities e ON e.id=f.customer_id JOIN milestone_stages ms ON ms.code=t.stage
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR t.occurred_at::date >= $2)
        AND ($3::date IS NULL OR t.occurred_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY t.occurred_at DESC,t.id LIMIT 2000`,
  },
  "event-update-delay": {
    title: "Event update delay",
    category: "Operations",
    access: "operations",
    description: "Elapsed time between an operational event occurring and being recorded. Historical events without recording timestamps are excluded.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["milestone", "Milestone"],
      ["occurred_at", "Occurred at"], ["recorded_at", "Recorded at"],
      ["update_delay_hours", "Update delay (hours)"], ["event_type", "Event type"],
    ],
    sql: `SELECT f.ref AS job_ref,e.name AS customer,ms.name AS milestone,
        t.occurred_at,t.recorded_at,
        round((extract(epoch FROM (t.recorded_at-t.occurred_at))/3600)::numeric,2)::float AS update_delay_hours,
        t.event_type
      FROM tracking_events t JOIN job_files f ON f.id=t.file_id
      JOIN entities e ON e.id=f.customer_id JOIN milestone_stages ms ON ms.code=t.stage
      WHERE t.recorded_at IS NOT NULL
        AND ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR t.occurred_at::date >= $2)
        AND ($3::date IS NULL OR t.occurred_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY t.recorded_at DESC,t.id LIMIT 2000`,
  },
  "delay-statistics": {
    title: "Delay statistics",
    category: "Operations",
    access: "operations",
    description: "Recorded delay causes, resolution state and elapsed hours.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["cause_code", "Cause"],
      ["reason", "Reason"], ["status", "Status"], ["started_at", "Started"],
      ["duration_hours", "Duration (hours)"],
    ],
    sql: `SELECT f.ref AS job_ref,e.name AS customer,d.cause_code,d.reason,d.status,d.started_at,
        round((extract(epoch FROM (coalesce(d.resolved_at,now())-d.started_at))/3600)::numeric,2)::float AS duration_hours
      FROM operations_delay_exceptions d JOIN job_files f ON f.id=d.file_id
      JOIN entities e ON e.id=f.customer_id
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR d.started_at::date >= $2)
        AND ($3::date IS NULL OR d.started_at::date <= $3)
        AND ($4::text IS NULL OR d.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY d.started_at DESC,d.id LIMIT 2000`,
  },
  "dwell-guarantees": {
    title: "Dwell & guarantees",
    category: "Operations",
    access: "operations",
    description: "Open-job dwell age and linked guarantee-document expiry indicators. Guarantee amounts are not inferred.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["status", "Job status"],
      ["dwell_days", "Dwell (days)"], ["last_event_at", "Last activity"],
      ["guarantees", "Guarantee documents"], ["nearest_expiry", "Nearest expiry"],
    ],
    sql: `WITH guarantees AS (
        SELECT file_id,count(*)::int AS guarantees,min(expiry_date) AS nearest_expiry
        FROM operations_document_register
        WHERE (document_type ILIKE '%guarantee%' OR title ILIKE '%guarantee%')
          AND status <> 'archived'
        GROUP BY file_id
      ), activity AS (
        SELECT file_id,max(occurred_at) AS last_event_at FROM tracking_events GROUP BY file_id
      )
      SELECT f.ref AS job_ref,e.name AS customer,f.status,
        greatest(0,(CURRENT_DATE-f.opened_at::date))::int AS dwell_days,
        a.last_event_at,coalesce(g.guarantees,0)::int AS guarantees,g.nearest_expiry
      FROM job_files f JOIN entities e ON e.id=f.customer_id
      LEFT JOIN guarantees g ON g.file_id=f.id LEFT JOIN activity a ON a.file_id=f.id
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR f.opened_at::date >= $2)
        AND ($3::date IS NULL OR f.opened_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY f.opened_at LIMIT 2000`,
  },
  "kpi-trends": {
    title: "KPI scorecard & trends",
    category: "Operations & finance",
    access: "mixed",
    filterKeys: ["entity_id", "from", "to"],
    description: "Monthly job, milestone, delay and invoiced-revenue trends; revenue remains separated by currency.",
    columns: [
      ["month", "Month"], ["jobs_opened", "Jobs opened"], ["jobs_closed", "Currently completed / closed jobs"],
      ["work_orders_completed", "Work orders completed this month"], ["milestones", "Milestone events"],
      ["delays", "Delay exceptions"],
      ["revenue_kes", "Invoiced revenue (KES)"], ["revenue_usd", "Invoiced revenue (USD)"],
    ],
    sql: `WITH bounds AS (
        SELECT date_trunc('month',coalesce($2::date,CURRENT_DATE-interval '11 months'))::date AS start_month,
          date_trunc('month',coalesce($3::date,CURRENT_DATE))::date AS end_month
      ), months AS (
        SELECT generate_series(bounds.start_month,bounds.end_month,interval '1 month')::date AS month
        FROM bounds WHERE bounds.end_month>=bounds.start_month
      ), jobs AS (
        SELECT date_trunc('month',f.opened_at)::date AS month,count(*)::int AS jobs_opened,
          count(*) FILTER (WHERE f.status IN ('completed','closed'))::int AS jobs_closed
        FROM job_files f JOIN entities e ON e.id=f.customer_id
        WHERE ($1::uuid IS NULL OR f.customer_id=$1)
          AND ($2::date IS NULL OR f.opened_at::date >= $2)
          AND ($3::date IS NULL OR f.opened_at::date <= $3)
          AND ($4::text IS NULL OR f.status=$4)
          AND ($5::text IS NULL OR f.workflow=$5)
        GROUP BY 1
      ), work_orders AS (
        SELECT date_trunc('month',w.updated_at)::date AS month,
          count(*) FILTER (WHERE w.status='completed')::int AS work_orders_completed
        FROM work_orders w JOIN job_files f ON f.id=w.file_id
        WHERE ($1::uuid IS NULL OR f.customer_id=$1)
          AND ($2::date IS NULL OR w.updated_at::date >= $2)
          AND ($3::date IS NULL OR w.updated_at::date <= $3)
          AND ($5::text IS NULL OR f.workflow=$5)
        GROUP BY 1
      ), events AS (
        SELECT date_trunc('month',t.occurred_at)::date AS month,count(*)::int AS milestones
        FROM tracking_events t JOIN job_files f ON f.id=t.file_id
        WHERE ($1::uuid IS NULL OR f.customer_id=$1)
          AND ($2::date IS NULL OR t.occurred_at::date >= $2)
          AND ($3::date IS NULL OR t.occurred_at::date <= $3)
        GROUP BY 1
      ), delays AS (
        SELECT date_trunc('month',d.started_at)::date AS month,count(*)::int AS delays
        FROM operations_delay_exceptions d JOIN job_files f ON f.id=d.file_id
        WHERE ($1::uuid IS NULL OR f.customer_id=$1)
          AND ($2::date IS NULL OR d.started_at::date >= $2)
          AND ($3::date IS NULL OR d.started_at::date <= $3)
        GROUP BY 1
      ), invoices AS (
        SELECT date_trunc('month',i.issued_at)::date AS month,
          coalesce(sum(i.amount) FILTER (WHERE i.currency='KES'),0)::float AS revenue_kes,
          coalesce(sum(i.amount) FILTER (WHERE i.currency='USD'),0)::float AS revenue_usd
        FROM invoices i JOIN entities e ON e.id=i.customer_id
        WHERE i.issued_at IS NOT NULL AND i.status NOT IN ('draft','void')
          AND ($1::uuid IS NULL OR i.customer_id=$1)
          AND ($2::date IS NULL OR i.issued_at::date >= $2)
          AND ($3::date IS NULL OR i.issued_at::date <= $3)
        GROUP BY 1
      )
      SELECT m.month,coalesce(j.jobs_opened,0)::int AS jobs_opened,
        coalesce(j.jobs_closed,0)::int AS jobs_closed,
        coalesce(w.work_orders_completed,0)::int AS work_orders_completed,
        coalesce(ev.milestones,0)::int AS milestones,
        coalesce(d.delays,0)::int AS delays,coalesce(i.revenue_kes,0)::float AS revenue_kes,
        coalesce(i.revenue_usd,0)::float AS revenue_usd
      FROM months m LEFT JOIN jobs j USING(month) LEFT JOIN work_orders w USING(month)
        LEFT JOIN events ev USING(month) LEFT JOIN delays d USING(month)
        LEFT JOIN invoices i USING(month)
      ORDER BY m.month LIMIT 120`,
  },
  "data-quality": {
    title: "Data quality",
    category: "Operations",
    access: "operations",
    description: "Operational records with missing or inconsistent reference data for staff follow-up.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["issue", "Data issue"],
      ["status", "Job status"], ["opened_at", "Opened"],
    ],
    sql: `SELECT f.ref AS job_ref,e.name AS customer,issues.issue,f.status,f.opened_at
      FROM job_files f JOIN entities e ON e.id=f.customer_id
      CROSS JOIN LATERAL (VALUES
        ('Missing bill of lading',nullif(btrim(coalesce(f.bl_no,'')),'') IS NULL),
        ('Missing route',nullif(btrim(coalesce(f.route,'')),'') IS NULL),
        ('No work orders',NOT EXISTS(SELECT 1 FROM work_orders w WHERE w.file_id=f.id)),
        ('No tracking events',NOT EXISTS(SELECT 1 FROM tracking_events t WHERE t.file_id=f.id))
      ) AS issues(issue,has_issue)
      WHERE issues.has_issue
        AND ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR f.opened_at::date >= $2)
        AND ($3::date IS NULL OR f.opened_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY f.opened_at DESC,f.ref LIMIT 2000`,
  },
  "user-engagement": {
    title: "User engagement",
    category: "Governance",
    access: "audit",
    entityScoped: false,
    filterKeys: ["from", "to"],
    description: "Aggregated staff activity counts from immutable audit records; no audit metadata or credentials are exported.",
    columns: [
      ["activity_date", "Date"], ["staff_name", "Staff member"], ["action_count", "Recorded actions"],
    ],
    sql: `SELECT a.at::date AS activity_date,coalesce(u.name,'Deactivated staff') AS staff_name,
        count(*)::int AS action_count
      FROM audit_logs a LEFT JOIN staff_users u ON u.id=a.actor_id
      WHERE a.actor_type='staff' AND $1::uuid IS NULL
        AND ($2::date IS NULL OR a.at::date >= $2)
        AND ($3::date IS NULL OR a.at::date <= $3)
      GROUP BY a.at::date,u.id,u.name
      ORDER BY activity_date DESC,action_count DESC LIMIT 2000`,
  },
  "job-profitability": {
    title: "Job profitability",
    category: "Finance",
    access: "finance",
    description: "Actual legacy job totals and finance-event margins, kept separate by currency.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["status", "Status"],
      ["currency", "Currency"], ["revenue", "Finance revenue"], ["cost", "Finance cost"],
      ["margin", "Finance margin"], ["legacy_revenue", "Legacy revenue"],
      ["legacy_cost", "Legacy cost"], ["legacy_margin", "Legacy margin"],
    ],
    sql: `WITH legacy AS (
        SELECT f.id,
          coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='income'),0)::float AS revenue,
          coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='expense'),0)::float AS cost
        FROM job_files f LEFT JOIN cost_lines cl ON cl.file_id=f.id GROUP BY f.id
      ), modern AS (
        SELECT file_id,currency,
          coalesce(sum(amount) FILTER (WHERE event_type='revenue'),0)::float AS revenue,
          coalesce(sum(amount) FILTER (WHERE event_type='cost'),0)::float AS cost
        FROM finance_job_events GROUP BY file_id,currency
      )
      SELECT f.ref AS job_ref,e.name AS customer,f.status,coalesce(m.currency,'LEGACY') AS currency,
        coalesce(m.revenue,0)::float AS revenue,coalesce(m.cost,0)::float AS cost,
        (coalesce(m.revenue,0)-coalesce(m.cost,0))::float AS margin,
        l.revenue AS legacy_revenue,l.cost AS legacy_cost,(l.revenue-l.cost)::float AS legacy_margin
      FROM job_files f JOIN entities e ON e.id=f.customer_id JOIN legacy l ON l.id=f.id
      LEFT JOIN modern m ON m.file_id=f.id
      WHERE ($1::uuid IS NULL OR f.customer_id=$1)
        AND ($2::date IS NULL OR f.opened_at::date >= $2)
        AND ($3::date IS NULL OR f.opened_at::date <= $3)
        AND ($4::text IS NULL OR f.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY f.opened_at DESC,f.ref,coalesce(m.currency,'LEGACY') LIMIT 2000`,
  },
  "revenue-trend": {
    title: "Revenue trend",
    category: "Finance",
    access: "finance",
    filterKeys: ["entity_id", "from", "to"],
    description: "Monthly invoiced revenue and finance revenue events, shown separately by currency.",
    columns: [
      ["month", "Month"], ["currency", "Currency"], ["invoiced_revenue", "Invoiced revenue"],
      ["event_revenue", "Finance event revenue"],
    ],
    sql: `WITH revenue AS (
        SELECT date_trunc('month',i.issued_at)::date AS month,i.customer_id,i.currency,
          i.amount AS invoiced_revenue,0::numeric AS event_revenue
        FROM invoices i WHERE i.issued_at IS NOT NULL AND i.status NOT IN ('draft','void')
          AND ($2::date IS NULL OR i.issued_at::date >= $2)
          AND ($3::date IS NULL OR i.issued_at::date <= $3)
        UNION ALL
        SELECT date_trunc('month',ev.occurred_at)::date, f.customer_id,ev.currency,
          0::numeric,ev.amount
        FROM finance_job_events ev JOIN job_files f ON f.id=ev.file_id
        WHERE ev.event_type='revenue'
          AND ($2::date IS NULL OR ev.occurred_at::date >= $2)
          AND ($3::date IS NULL OR ev.occurred_at::date <= $3)
      )
      SELECT r.month,r.currency,sum(r.invoiced_revenue)::float AS invoiced_revenue,
        sum(r.event_revenue)::float AS event_revenue
      FROM revenue r
      WHERE ($1::uuid IS NULL OR r.customer_id=$1)
      GROUP BY r.month,r.currency ORDER BY r.month,r.currency LIMIT 500`,
  },
  "work-not-billed": {
    title: "Work not billed",
    category: "Finance",
    access: "finance",
    description: "Positive finance revenue-event balances not yet covered by a non-void invoice, by currency.",
    columns: [
      ["job_ref", "Job reference"], ["customer", "Customer"], ["currency", "Currency"],
      ["recognized_revenue", "Finance revenue"], ["invoiced", "Invoiced"],
      ["not_billed", "Work not billed"],
    ],
    sql: `WITH revenue AS (
        SELECT file_id,entity_id,currency,sum(amount)::numeric AS total
        FROM finance_job_events WHERE event_type='revenue'
          AND ($2::date IS NULL OR occurred_at::date >= $2)
          AND ($3::date IS NULL OR occurred_at::date <= $3)
        GROUP BY file_id,entity_id,currency
      ), billed AS (
        SELECT file_id,customer_id,currency,sum(amount)::numeric AS total
        FROM invoices WHERE status NOT IN ('draft','void')
          AND ($2::date IS NULL OR issued_at::date >= $2)
          AND ($3::date IS NULL OR issued_at::date <= $3)
        GROUP BY file_id,customer_id,currency
      )
      SELECT f.ref AS job_ref,e.name AS customer,r.currency,r.total::float AS recognized_revenue,
        coalesce(b.total,0)::float AS invoiced,greatest(0,r.total-coalesce(b.total,0))::float AS not_billed
      FROM revenue r JOIN job_files f ON f.id=r.file_id JOIN entities e ON e.id=r.entity_id
      LEFT JOIN billed b ON b.file_id=r.file_id AND b.customer_id=r.entity_id AND b.currency=r.currency
      WHERE r.total>coalesce(b.total,0) AND ($1::uuid IS NULL OR r.entity_id=$1)
        AND ($4::text IS NULL OR f.status=$4) AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY not_billed DESC,f.ref LIMIT 2000`,
  },
  "invoicing-turnaround": {
    title: "Invoicing turnaround",
    category: "Finance",
    access: "finance",
    description: "Elapsed days between job-file opening and invoice issuance.",
    columns: [
      ["invoice_number", "Invoice"], ["job_ref", "Job reference"], ["customer", "Customer"],
      ["currency", "Currency"], ["amount", "Amount"], ["issued_at", "Issued"],
      ["turnaround_days", "Turnaround (days)"],
    ],
    sql: `SELECT i.number AS invoice_number,f.ref AS job_ref,e.name AS customer,i.currency,i.amount::float AS amount,
        i.issued_at,round((extract(epoch FROM (i.issued_at-f.opened_at))/86400)::numeric,2)::float AS turnaround_days
      FROM invoices i JOIN entities e ON e.id=i.customer_id
      LEFT JOIN job_files f ON f.id=i.file_id
      WHERE i.issued_at IS NOT NULL AND i.status NOT IN ('draft','void')
        AND ($1::uuid IS NULL OR i.customer_id=$1)
        AND ($2::date IS NULL OR i.issued_at::date >= $2)
        AND ($3::date IS NULL OR i.issued_at::date <= $3)
        AND ($4::text IS NULL OR i.status=$4)
        AND ($5::text IS NULL OR f.workflow=$5)
      ORDER BY turnaround_days DESC NULLS LAST,i.issued_at DESC LIMIT 2000`,
  },
  dso: {
    title: "Days sales outstanding (DSO)",
    category: "Finance",
    access: "finance",
    filterKeys: ["entity_id", "from", "to"],
    description: "Outstanding receivables divided by invoiced credit sales in the selected period, multiplied by period days; split by entity and currency.",
    columns: [
      ["customer", "Customer"], ["currency", "Currency"], ["open_receivables", "Open receivables"],
      ["period_sales", "Invoiced sales in period"], ["period_days", "Period days"], ["dso_days", "DSO (days)"],
    ],
    sql: `WITH sales AS (
        SELECT i.customer_id,i.currency,sum(i.amount)::numeric AS amount
        FROM invoices i WHERE i.status NOT IN ('draft','void') AND i.issued_at IS NOT NULL
          AND ($2::date IS NULL OR i.issued_at::date >= $2)
          AND ($3::date IS NULL OR i.issued_at::date <= $3)
        GROUP BY i.customer_id,i.currency
      ), ar AS (
        SELECT r.entity_id AS customer_id,r.currency,sum(r.open_amount)::numeric AS amount
        FROM finance_receivables r WHERE r.status IN ('open','partial','overdue')
        GROUP BY r.entity_id,r.currency
      ), balances AS (
        SELECT coalesce(s.customer_id,a.customer_id) AS customer_id,
          coalesce(s.currency,a.currency) AS currency,coalesce(a.amount,0) AS open_amount,
          coalesce(s.amount,0) AS sales_amount
        FROM sales s FULL OUTER JOIN ar a
          ON a.customer_id=s.customer_id AND a.currency=s.currency
      )
      SELECT e.name AS customer,b.currency,b.open_amount::float AS open_receivables,
        b.sales_amount::float AS period_sales,
        greatest(1,(coalesce($3::date,CURRENT_DATE)-coalesce($2::date,CURRENT_DATE-89)+1))::int AS period_days,
        CASE WHEN b.sales_amount>0 THEN round((b.open_amount/b.sales_amount*
          greatest(1,(coalesce($3::date,CURRENT_DATE)-coalesce($2::date,CURRENT_DATE-89)+1)))::numeric,2)::float ELSE 0 END AS dso_days
      FROM balances b JOIN entities e ON e.id=b.customer_id
      WHERE ($1::uuid IS NULL OR b.customer_id=$1)
      ORDER BY e.name,b.currency LIMIT 2000`,
  },
};

const reportColumns = (definition) =>
  definition.columns.map(([key, label]) => ({ key, label }));

const jobStatusWorkOrderFilterSchema = z.object({
  workflow: z.string().trim().max(80).optional(),
  customer: z.string().uuid().optional(),
  entity_id: z.string().uuid().optional(),
  status: z.enum(["active", "completed", "closed"]).optional(),
  from: z.string().date().optional(),
  to: z.string().date().optional(),
}).strict().refine((filters) => !filters.from || !filters.to || filters.from <= filters.to, {
  path: ["to"],
  message: "Must not precede from",
});
const parseJobStatusWorkOrderFilters = (query) => {
  const { format: _format, ...filters } = query;
  return jobStatusWorkOrderFilterSchema.parse(filters);
};

const jobStatusWorkOrderSql = `SELECT w.id AS work_order_id,f.id AS file_id,ev.id AS event_id,
    w.wo_no,w.container_no,f.ref AS job_ref,f.workflow,e.name AS customer,
    coalesce(nullif(ev.public_note,''),ev.name,'No event recorded') AS last_event,
    coalesce(w.next_action,'') AS next_action,ev.occurred_at AS event_at,f.status
  FROM job_files f JOIN entities e ON e.id=f.customer_id
  JOIN work_orders w ON w.file_id=f.id
  LEFT JOIN LATERAL (
    SELECT t.id,st.name,t.public_note,t.occurred_at FROM tracking_events t
    JOIN milestone_stages st ON st.code=t.stage
    WHERE t.file_id=f.id ORDER BY t.occurred_at DESC,t.id DESC LIMIT 1
  ) ev ON true
  WHERE ($1::text IS NULL OR f.workflow=$1) AND ($2::uuid IS NULL OR f.customer_id=$2)
    AND ($3::text IS NULL OR f.status=$3) AND ($4::date IS NULL OR coalesce(ev.occurred_at,f.opened_at)::date >= $4)
    AND ($5::date IS NULL OR coalesce(ev.occurred_at,f.opened_at)::date <= $5)
  ORDER BY f.workflow,e.name,f.ref,w.wo_no LIMIT 2000`;

const jobStatusWorkOrderColumns = [
  { key: "wo_no", label: "WO #" },
  { key: "container_no", label: "Container no." },
  { key: "job_ref", label: "Job / T/D number" },
  { key: "customer", label: "Customer" },
  { key: "last_event", label: "Last event recorded" },
  { key: "next_action", label: "Next action" },
  { key: "event_at", label: "Event timestamp" },
  { key: "status", label: "Status" },
];

async function getJobStatusWorkOrderRows(pool, filters) {
  const result = await pool.query(jobStatusWorkOrderSql, [
    filters.workflow || null,
    filters.customer || filters.entity_id || null,
    filters.status || null,
    filters.from || null,
    filters.to || null,
  ]);
  return result.rows;
}

export function parseReportFilters(input) {
  return reportFilterSchema.parse(input);
}

export function getReportCatalog({ permissions = [], role } = {}) {
  return Object.entries(reportDefinitions)
    .filter(([, definition]) => hasReportAccess(definition.access, { permissions, role }))
    .map(([id, definition]) => ({
      id,
      title: definition.title,
      category: definition.category,
      description: definition.description,
      columns: reportColumns(definition),
      filters: definition.filterKeys || ["entity_id", "from", "to", "status", "workflow"],
      entityScoped: definition.entityScoped !== false,
    }));
}

function hasReportAccess(access, staff = {}) {
  const permissions = new Set(staff.permissions || []);
  const role = staff.role;
  if (role === "admin" || permissions.has("staff.roles.manage")) return true;
  const roleFallback = {
    operations: ["ops_manager", "clerk"],
    finance: ["ops_manager", "finance"],
    mixed: ["ops_manager"],
    audit: [],
  }[access] || [];
  if (!permissions.size) return roleFallback.includes(role);
  if (access === "audit") return permissions.has("staff.audit.read");
  if (access === "finance") return permissions.has("staff.finance.read");
  if (access === "operations") return permissions.has("staff.operations.read");
  return permissions.has("staff.operations.read") && permissions.has("staff.finance.read");
}

export async function getReportData(pool, reportId, input = {}) {
  const definition = reportDefinitions[reportId];
  if (!definition) {
    const error = new Error("Report not found");
    error.status = 404;
    throw error;
  }
  const filters = parseReportFilters(input);
  const supportedFilters = definition.filterKeys || ["entity_id", "from", "to", "status", "workflow"];
  const unsupported = Object.keys(filters).find((key) => filters[key] && !supportedFilters.includes(key));
  if (unsupported) {
    const error = new Error(`Filter ${unsupported} is not available for this report`);
    error.status = 400;
    throw error;
  }
  if (definition.entityScoped === false && filters.entity_id) {
    const error = new Error("This report is not entity-scoped");
    error.status = 400;
    throw error;
  }
  const parameterCount = Math.max(...[...definition.sql.matchAll(/\$(\d+)/g)].map((match) => Number(match[1])));
  const result = await pool.query(definition.sql, [
    filters.entity_id || null,
    filters.from || null,
    filters.to || null,
    filters.status || null,
    filters.workflow || null,
  ].slice(0, parameterCount));
  return {
    id: reportId,
    title: definition.title,
    category: definition.category,
    description: definition.description,
    columns: reportColumns(definition),
    entityScoped: definition.entityScoped !== false,
    filters,
    rows: result.rows,
    count: result.rowCount,
  };
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function safeCsvValue(value) {
  let text = String(value ?? "");
  if (typeof value !== "number" && /^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function reportCsv(report) {
  const headers = report.columns.map((column) => column.label);
  const rows = report.rows.map((row) =>
    report.columns.map((column) => safeCsvValue(row[column.key])).join(","),
  );
  return `\ufeff${[headers.map(safeCsvValue).join(","), ...rows].join("\r\n")}`;
}

export function reportExcelHtml(report) {
  const heading = report.columns.map((column) => `<th>${escapeHtml(column.label)}</th>`).join("");
  const rows = report.rows.map((row) =>
    `<tr>${report.columns.map((column) => {
      const value = row[column.key];
      const text = typeof value === "number"
        ? value
        : safeCsvValue(value).slice(1, -1).replaceAll('""', '"');
      return `<td>${escapeHtml(text)}</td>`;
    }).join("")}</tr>`,
  ).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title>
    <style>table{border-collapse:collapse}th,td{border:1px solid #888;padding:5px}th{background:#e8eef5}</style>
    </head><body><h1>${escapeHtml(report.title)}</h1><p>${escapeHtml(report.description)}</p>
    <table><thead><tr>${heading}</tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

export function reportPrintHtml(report) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title>
    <style>body{font:12px Arial,sans-serif;color:#222}table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #bbb;padding:5px;text-align:left}th{background:#eee}
    @media print{button{display:none}body{margin:12mm}}</style></head><body>
    <button onclick="window.print()">Print</button><h1>${escapeHtml(report.title)}</h1>
    <p>${escapeHtml(report.description)} · ${report.count} rows</p>
    <table><thead><tr>${report.columns.map((column) => `<th>${escapeHtml(column.label)}</th>`).join("")}</tr></thead>
    <tbody>${report.rows.map((row) => `<tr>${report.columns.map((column) =>
      `<td>${escapeHtml(row[column.key])}</td>`).join("")}</tr>`).join("")}</tbody></table>
    </body></html>`;
}

function pdfEscape(value) {
  return String(value ?? "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/([\\()])/g, "\\$1");
}

export function reportPdf(report) {
  const lines = [
    report.title,
    report.description,
    `${report.count} rows`,
    report.columns.map((column) => column.label).join(" | "),
    ...report.rows.map((row) => report.columns.map((column) => row[column.key] ?? "").join(" | ")),
  ].map((line) => pdfEscape(line).slice(0, 150));
  const pages = [];
  for (let index = 0; index < lines.length; index += 48) pages.push(lines.slice(index, index + 48));
  if (!pages.length) pages.push([]);
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", ""];
  const pageRefs = [];
  for (const pageLines of pages) {
    const pageObject = objects.length + 1;
    const streamObject = pageObject + 1;
    pageRefs.push(`${pageObject} 0 R`);
    const stream = ["BT", "/F1 8 Tf", "36 756 Td", "10 TL",
      ...pageLines.flatMap((line, index) => index ? ["T*", `(${line}) Tj`] : [`(${line}) Tj`]),
      "ET"].join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${objects.length + 3} 0 R >> >> /Contents ${streamObject} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    );
  }
  objects[1] = `<< /Type /Pages /Kids [${pageRefs.join(" ")}] /Count ${pages.length} >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "ascii");
}

export function createReportsRouter({ pool, need }) {
  const router = express.Router();
  for (const method of ["get"]) {
    const register = router[method].bind(router);
    router[method] = (...args) => register(...args.map((handler) =>
      typeof handler === "function" && handler.constructor?.name === "AsyncFunction"
        ? (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
        : handler,
    ));
  }
  const authorizeReport = (req, definition) => {
    if (!hasReportAccess(definition.access, req.staff)) {
      const error = new Error("Forbidden");
      error.status = 403;
      throw error;
    }
  };
  router.get("/catalog", need(), async (req, res) => {
    res.json(getReportCatalog(req.staff));
  });
  router.get("/job-status/export", need(), async (req, res) => {
    const filters = parseJobStatusWorkOrderFilters(req.query);
    const format = z.enum(["csv", "excel", "pdf", "print"]).parse(req.query.format);
    const rows = await getJobStatusWorkOrderRows(pool, filters);
    const report = {
      title: "Job Status Report",
      description: "Work orders grouped by workflow and their current (last) milestone event.",
      count: rows.length,
      columns: jobStatusWorkOrderColumns,
      rows,
    };
    if (format === "csv") {
      res.type("text/csv").attachment("alkabar-job-status.csv").send(reportCsv(report));
    } else if (format === "excel") {
      res.type("application/vnd.ms-excel").attachment("alkabar-job-status.xls").send(reportExcelHtml(report));
    } else if (format === "pdf") {
      res.type("application/pdf").attachment("alkabar-job-status.pdf").send(reportPdf(report));
    } else {
      res.type("html").send(reportPrintHtml(report));
    }
  });
  router.get("/job-status", need(), async (req, res) => {
    const filters = parseJobStatusWorkOrderFilters(req.query);
    const rows = await getJobStatusWorkOrderRows(pool, filters);
    res.json({ rows, count: rows.length });
  });
  router.get("/:reportId/export", need(), async (req, res) => {
    const reportId = z.string().regex(/^[a-z0-9-]+$/).parse(req.params.reportId);
    const definition = reportDefinitions[reportId];
    if (!definition) return res.status(404).json({ error: "Report not found" });
    authorizeReport(req, definition);
    const report = await getReportData(pool, reportId, req.query);
    const format = z.enum(["csv", "excel", "pdf", "print"]).parse(req.query.format);
    const fileBase = `alkabar-${reportId}`;
    if (format === "csv") {
      res.type("text/csv").attachment(`${fileBase}.csv`).send(reportCsv(report));
    } else if (format === "excel") {
      res.type("application/vnd.ms-excel").attachment(`${fileBase}.xls`).send(reportExcelHtml(report));
    } else if (format === "pdf") {
      res.type("application/pdf").attachment(`${fileBase}.pdf`).send(reportPdf(report));
    } else {
      res.type("html").send(reportPrintHtml(report));
    }
  });
  router.get("/:reportId", need(), async (req, res) => {
    const reportId = z.string().regex(/^[a-z0-9-]+$/).parse(req.params.reportId);
    const definition = reportDefinitions[reportId];
    if (!definition) return res.status(404).json({ error: "Report not found" });
    authorizeReport(req, definition);
    res.json(await getReportData(pool, reportId, req.query));
  });
  return router;
}
