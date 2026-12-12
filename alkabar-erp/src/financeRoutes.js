import express from "express";
import { z } from "zod";
import {
  accountSchema,
  bankTransactionSchema,
  billSchema,
  calculateEstimateTotals,
  calculateStraightLineDepreciation,
  financeEstimateSchema,
  financeEventSchema,
  fixedAssetSchema,
  invoiceCreateSchema,
  taxConfigurationSchema,
} from "./finance.js";

const uuid = z.string().uuid();
const date = z.string().date();
const currency = z.enum(["KES", "USD"]);
const receiptSchema = z.object({
  amount: z.coerce.number().finite().positive().max(999999999999),
  currency,
  received_at: z.string().datetime({ offset: true }).optional(),
  reference: z.string().trim().max(120).nullable().optional(),
});
const paymentSchema = z.object({
  amount: z.coerce.number().finite().positive().max(999999999999),
  currency,
  paid_at: z.string().datetime({ offset: true }).optional(),
  reference: z.string().trim().max(120).nullable().optional(),
});
const periodSchema = z.object({
  period_name: z.string().trim().min(1).max(80),
  starts_on: date,
  ends_on: date,
}).refine((value) => value.ends_on >= value.starts_on, {
  path: ["ends_on"],
  message: "Must not precede starts_on",
});
const bankMatchSchema = z.object({
  matched_record_type: z.enum(["invoice", "bill", "receipt", "payment", "job_event"]),
  matched_record_id: uuid,
});
const estimateStatusSchema = z.object({
  status: z.enum(["draft", "sent", "accepted", "rejected", "expired", "cancelled"]),
});

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

async function assertOpenPeriod(client, value) {
  const result = await client.query(
    `SELECT period_name FROM finance_periods
      WHERE status='closed' AND $1::date BETWEEN starts_on AND ends_on LIMIT 1`,
    [value],
  );
  if (result.rows[0]) {
    const error = new Error(`Finance period ${result.rows[0].period_name} is closed`);
    error.status = 409;
    throw error;
  }
}

async function effectiveTaxRates(client, effectiveDate) {
  const result = await client.query(
    `SELECT DISTINCT ON (tax_key) tax_key,rate
       FROM finance_tax_versions
      WHERE active=true AND jurisdiction='KE'
        AND effective_from <= $1::date
        AND (effective_to IS NULL OR effective_to >= $1::date)
      ORDER BY tax_key,effective_from DESC,created_at DESC`,
    [effectiveDate],
  );
  return Object.fromEntries(result.rows.map((row) => [row.tax_key, Number(row.rate)]));
}

function httpError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function createFinanceRouter({ pool, need, audit }) {
  const router = express.Router();
  for (const method of ["get", "post", "patch"]) {
    const register = router[method].bind(router);
    router[method] = (...args) => register(...args.map((handler) =>
      typeof handler === "function" && handler.constructor?.name === "AsyncFunction"
        ? (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
        : handler,
    ));
  }
  const read = need("admin", "ops_manager", "finance");
  const write = need("admin", "ops_manager", "finance");

  router.get("/estimates", read, async (req, res) => {
    const fileId = req.query.file_id ? uuid.parse(req.query.file_id) : null;
    const result = await pool.query(
      `SELECT e.*,f.ref AS file_ref,en.name AS entity_name,
        coalesce(jsonb_agg(to_jsonb(l) ORDER BY l.id) FILTER (WHERE l.id IS NOT NULL),'[]'::jsonb) AS lines
       FROM finance_estimates e
       JOIN job_files f ON f.id=e.file_id
       JOIN entities en ON en.id=e.entity_id
       LEFT JOIN finance_estimate_lines l ON l.estimate_id=e.id
       WHERE ($1::uuid IS NULL OR e.file_id=$1)
       GROUP BY e.id,f.ref,en.name ORDER BY e.created_at DESC LIMIT 500`,
      [fileId],
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/estimates", write, async (req, res) => {
    const body = financeEstimateSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const file = (await client.query(
        "SELECT id,customer_id FROM job_files WHERE id=$1 FOR SHARE",
        [body.file_id],
      )).rows[0];
      if (!file) throw httpError("Job file not found", 404);
      const effectiveDate = body.effective_date || todayUtc();
      await assertOpenPeriod(client, todayUtc());
      const taxRates = await effectiveTaxRates(client, effectiveDate);
      const missingTax = body.lines.find((line) => line.tax_key && taxRates[line.tax_key] === undefined);
      if (missingTax) throw httpError(`No effective tax version is configured for ${missingTax.tax_key}`);
      const totals = calculateEstimateTotals(body.lines, taxRates);
      const estimate = (await client.query(
        `INSERT INTO finance_estimates(estimate_no,file_id,entity_id,currency,tax_effective_date,valid_until,notes,subtotal,tax_total,total,created_by)
         VALUES ('EST-' || extract(year from now())::text || '-' || lpad(nextval('finance_estimate_seq')::text,6,'0'),
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [body.file_id, file.customer_id, body.currency, effectiveDate, body.valid_until || null, body.notes || null,
          totals.subtotal, totals.tax_total, totals.total, req.staff.sub],
      )).rows[0];
      for (const line of totals.lines) {
        await client.query(
          `INSERT INTO finance_estimate_lines(estimate_id,description,account_type,quantity,unit_price,tax_key,tax_rate,net_amount,tax_amount,total_amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [estimate.id, line.description, line.account_type, line.quantity, line.unit_price, line.tax_key || null,
            line.tax_rate, line.net_amount, line.tax_amount, line.total_amount],
        );
      }
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.estimate.create", estimate.id, { file_id: body.file_id });
      res.status(201).json({ ...estimate, lines: totals.lines, effective_tax_date: effectiveDate });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.patch("/estimates/:id/status", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const { status } = estimateStatusSchema.parse(req.body);
    const result = await pool.query(
      `UPDATE finance_estimates SET status=$2,updated_at=now()
        WHERE id=$1 AND (
          (status='draft' AND $2 IN ('sent','cancelled')) OR
          (status='sent' AND $2 IN ('accepted','rejected','expired','cancelled'))
        )
        RETURNING id,status`,
      [id, status],
    );
    if (!result.rows[0]) throw httpError("Estimate not found or status transition is not allowed", 409);
    await audit("staff", req.staff.sub, "finance.estimate.status", id, { status });
    res.json(result.rows[0]);
  });

  router.get("/job-events", read, async (req, res) => {
    const fileId = req.query.file_id ? uuid.parse(req.query.file_id) : null;
    const result = await pool.query(
      `SELECT ev.*,f.ref AS file_ref,e.name AS entity_name
         FROM finance_job_events ev JOIN job_files f ON f.id=ev.file_id
         LEFT JOIN entities e ON e.id=ev.entity_id
        WHERE ($1::uuid IS NULL OR ev.file_id=$1)
        ORDER BY ev.occurred_at DESC LIMIT 1000`,
      [fileId],
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/job-events", write, async (req, res) => {
    const body = financeEventSchema.parse(req.body);
    const eventDate = body.occurred_at || new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const file = await client.query("SELECT id FROM job_files WHERE id=$1", [body.file_id]);
      if (!file.rowCount) throw httpError("Job file not found", 404);
      if (body.entity_id && !(await client.query("SELECT 1 FROM entities WHERE id=$1", [body.entity_id])).rowCount)
        throw httpError("Entity not found", 404);
      await assertOpenPeriod(client, eventDate.slice(0, 10));
      const result = await client.query(
        `INSERT INTO finance_job_events(file_id,event_type,description,amount,currency,entity_id,reference,occurred_at,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [body.file_id, body.event_type, body.description, body.amount, body.currency, body.entity_id || null,
          body.reference || null, eventDate, req.staff.sub],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.job_event.create", result.rows[0].id, { file_id: body.file_id });
      res.status(201).json(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/invoices", read, async (req, res) => {
    const entityId = req.query.entity_id ? uuid.parse(req.query.entity_id) : null;
    const result = await pool.query(
      `SELECT i.*,e.name AS entity_name,f.ref AS file_ref
         FROM invoices i JOIN entities e ON e.id=i.customer_id
         LEFT JOIN job_files f ON f.id=i.file_id
        WHERE ($1::uuid IS NULL OR i.customer_id=$1)
        ORDER BY i.issued_at DESC NULLS LAST LIMIT 500`,
      [entityId],
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/invoices", write, async (req, res) => {
    const body = invoiceCreateSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const file = (await client.query(
        "SELECT id,customer_id FROM job_files WHERE id=$1 FOR SHARE",
        [body.file_id],
      )).rows[0];
      if (!file) throw httpError("Job file not found", 404);
      if (body.estimate_id) {
        const estimate = (await client.query(
          "SELECT id,status,total,currency FROM finance_estimates WHERE id=$1 AND file_id=$2 FOR SHARE",
          [body.estimate_id, body.file_id],
        )).rows[0];
        if (!estimate) throw httpError("Estimate not found for this job file", 404);
        if (estimate.status !== "accepted") throw httpError("Only an accepted estimate can be invoiced", 409);
        if (estimate.currency !== body.currency || Math.abs(Number(estimate.total) - body.amount) > 0.0001)
          throw httpError("Invoice amount and currency must match the accepted estimate");
      }
      await assertOpenPeriod(client, todayUtc());
      const invoice = (await client.query(
        `INSERT INTO invoices(number,file_id,customer_id,amount,currency,due_date,status,issued_at,description,estimate_id)
         VALUES ('INV-' || extract(year from now())::text || '-' || lpad(nextval('invoice_seq')::text,4,'0'),
           $1,$2,$3,$4,$5,'issued',now(),$6,$7) RETURNING *`,
        [body.file_id, file.customer_id, body.amount, body.currency, body.due_date || null,
          body.description || null, body.estimate_id || null],
      )).rows[0];
      await client.query(
        `INSERT INTO finance_receivables(invoice_id,entity_id,file_id,original_amount,open_amount,currency,due_date,status)
         VALUES ($1,$2,$3,$4,$4,$5,$6,'open')`,
        [invoice.id, file.customer_id, body.file_id, body.amount, body.currency, body.due_date || null],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.invoice.issue", invoice.id, { file_id: body.file_id, amount: body.amount });
      res.status(201).json(invoice);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/receivables", read, async (_req, res) => {
    const result = await pool.query(
      `SELECT r.*,i.number,e.name AS entity_name,f.ref AS file_ref
         FROM finance_receivables r LEFT JOIN invoices i ON i.id=r.invoice_id
         JOIN entities e ON e.id=r.entity_id LEFT JOIN job_files f ON f.id=r.file_id
        ORDER BY r.due_date NULLS LAST,r.created_at DESC LIMIT 1000`,
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/receivables/:id/receipts", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const body = receiptSchema.parse(req.body);
    const at = body.received_at || new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await assertOpenPeriod(client, at.slice(0, 10));
      const receivable = (await client.query(
        "SELECT * FROM finance_receivables WHERE id=$1 FOR UPDATE",
        [id],
      )).rows[0];
      if (!receivable) throw httpError("Receivable not found", 404);
      if (receivable.currency !== body.currency) throw httpError("Receipt currency must match the receivable");
      if (Number(body.amount) > Number(receivable.open_amount) + 0.0001) throw httpError("Receipt exceeds the open receivable");
      const remaining = Number((Number(receivable.open_amount) - Number(body.amount)).toFixed(4));
      const status = remaining === 0 ? "paid" : "partial";
      const receipt = (await client.query(
        `INSERT INTO finance_receipts(receivable_id,amount,currency,received_at,reference,created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, body.amount, body.currency, at, body.reference || null, req.staff.sub],
      )).rows[0];
      await client.query(
        "UPDATE finance_receivables SET open_amount=$2,status=$3,updated_at=now() WHERE id=$1",
        [id, remaining, status],
      );
      if (receivable.invoice_id)
        await client.query("UPDATE invoices SET status=$2,updated_at=now() WHERE id=$1", [
          receivable.invoice_id, status === "paid" ? "paid" : "issued",
        ]);
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.receipt.create", receipt.id, { receivable_id: id, amount: body.amount });
      res.status(201).json(receipt);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.post("/bills", write, async (req, res) => {
    const body = billSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await assertOpenPeriod(client, todayUtc());
      const entity = await client.query("SELECT id FROM entities WHERE id=$1", [body.entity_id]);
      if (!entity.rowCount) throw httpError("Supplier entity not found", 404);
      if (body.file_id && !(await client.query("SELECT 1 FROM job_files WHERE id=$1", [body.file_id])).rowCount)
        throw httpError("Job file not found", 404);
      const bill = (await client.query(
        `INSERT INTO finance_bills(entity_id,file_id,number,description,amount,currency,due_date,created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [body.entity_id, body.file_id || null, body.number, body.description || null, body.amount,
          body.currency, body.due_date || null, req.staff.sub],
      )).rows[0];
      await client.query(
        `INSERT INTO finance_payables(bill_id,entity_id,file_id,original_amount,open_amount,currency,due_date,status)
         VALUES ($1,$2,$3,$4,$4,$5,$6,'open')`,
        [bill.id, body.entity_id, body.file_id || null, body.amount, body.currency, body.due_date || null],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.bill.create", bill.id, { amount: body.amount });
      res.status(201).json(bill);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/bills", read, async (_req, res) => {
    const result = await pool.query(
      `SELECT b.*,e.name AS entity_name,f.ref AS file_ref
         FROM finance_bills b JOIN entities e ON e.id=b.entity_id
         LEFT JOIN job_files f ON f.id=b.file_id
        ORDER BY b.due_date NULLS LAST,b.created_at DESC LIMIT 1000`,
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.get("/payables", read, async (_req, res) => {
    const result = await pool.query(
      `SELECT p.*,b.number,e.name AS entity_name,f.ref AS file_ref
         FROM finance_payables p LEFT JOIN finance_bills b ON b.id=p.bill_id
         JOIN entities e ON e.id=p.entity_id LEFT JOIN job_files f ON f.id=p.file_id
        ORDER BY p.due_date NULLS LAST,p.created_at DESC LIMIT 1000`,
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/payables/:id/payments", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const body = paymentSchema.parse(req.body);
    const at = body.paid_at || new Date().toISOString();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await assertOpenPeriod(client, at.slice(0, 10));
      const payable = (await client.query(
        "SELECT * FROM finance_payables WHERE id=$1 FOR UPDATE",
        [id],
      )).rows[0];
      if (!payable) throw httpError("Payable not found", 404);
      if (payable.currency !== body.currency) throw httpError("Payment currency must match the payable");
      if (Number(body.amount) > Number(payable.open_amount) + 0.0001) throw httpError("Payment exceeds the open payable");
      const remaining = Number((Number(payable.open_amount) - Number(body.amount)).toFixed(4));
      const status = remaining === 0 ? "paid" : "partial";
      const payment = (await client.query(
        `INSERT INTO finance_payments(payable_id,amount,currency,paid_at,reference,created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [id, body.amount, body.currency, at, body.reference || null, req.staff.sub],
      )).rows[0];
      await client.query("UPDATE finance_payables SET open_amount=$2,status=$3,updated_at=now() WHERE id=$1", [id, remaining, status]);
      if (payable.bill_id) await client.query("UPDATE finance_bills SET status=$2,updated_at=now() WHERE id=$1", [payable.bill_id, status]);
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.payment.create", payment.id, { payable_id: id, amount: body.amount });
      res.status(201).json(payment);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/statements/:entityId", read, async (req, res) => {
    const entityId = uuid.parse(req.params.entityId);
    const from = req.query.from ? date.parse(req.query.from) : "0001-01-01";
    const to = req.query.to ? date.parse(req.query.to) : "9999-12-31";
    const entity = await pool.query("SELECT id,name,currency FROM entities WHERE id=$1", [entityId]);
    if (!entity.rows[0]) throw httpError("Entity not found", 404);
    const result = await pool.query(
      `SELECT posted_at,reference,description,kind,amount,currency FROM (
         SELECT coalesce(i.issued_at,i.due_date::timestamptz) AS posted_at,i.number AS reference,
                coalesce(i.description,'Invoice') AS description,'debit'::text AS kind,i.amount,i.currency
           FROM invoices i WHERE i.customer_id=$1 AND i.status IN ('issued','paid','overdue')
         UNION ALL
         SELECT rc.received_at,'RCPT-'||rc.id::text,'Payment received','credit',rc.amount,rc.currency
           FROM finance_receipts rc JOIN finance_receivables ar ON ar.id=rc.receivable_id WHERE ar.entity_id=$1
         UNION ALL
         SELECT b.created_at,b.number,coalesce(b.description,'Supplier bill'),'payable',b.amount,b.currency
           FROM finance_bills b WHERE b.entity_id=$1 AND b.status<>'void'
         UNION ALL
         SELECT p.paid_at,'PAY-'||p.id::text,'Payment made','payment',p.amount,p.currency
           FROM finance_payments p JOIN finance_payables ap ON ap.id=p.payable_id WHERE ap.entity_id=$1
       ) s WHERE posted_at::date BETWEEN $2::date AND $3::date ORDER BY posted_at,reference`,
      [entityId, from, to],
    );
    const balancesResult = await pool.query(
      `SELECT currency,'receivable'::text AS balance_type,coalesce(sum(open_amount),0)::numeric(18,4) AS amount
         FROM finance_receivables WHERE entity_id=$1 AND status NOT IN ('paid','void') GROUP BY currency
       UNION ALL
       SELECT currency,'payable'::text AS balance_type,coalesce(sum(open_amount),0)::numeric(18,4) AS amount
         FROM finance_payables WHERE entity_id=$1 AND status NOT IN ('paid','void') GROUP BY currency`,
      [entityId],
    );
    const openBalances = {};
    for (const row of balancesResult.rows) {
      openBalances[row.currency] ||= { receivable: 0, payable: 0 };
      openBalances[row.currency][row.balance_type] = Number(row.amount);
    }
    res.json({ entity: entity.rows[0], from, to, rows: result.rows, open_balances: openBalances });
  });

  router.get("/chart-of-accounts", read, async (_req, res) => {
    const result = await pool.query(
      "SELECT * FROM finance_chart_accounts ORDER BY code",
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/chart-of-accounts", write, async (req, res) => {
    const body = accountSchema.parse(req.body);
    if (body.parent_code && !(await pool.query("SELECT 1 FROM finance_chart_accounts WHERE code=$1", [body.parent_code])).rowCount)
      throw httpError("Parent account not found", 404);
    const result = await pool.query(
      `INSERT INTO finance_chart_accounts(code,name,account_type,parent_code,currency,active)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [body.code, body.name, body.account_type, body.parent_code || null, body.currency || null, body.active],
    );
    await audit("staff", req.staff.sub, "finance.account.create", result.rows[0].id, { code: body.code });
    res.status(201).json(result.rows[0]);
  });

  router.get("/periods", read, async (_req, res) => {
    const result = await pool.query("SELECT * FROM finance_periods ORDER BY starts_on DESC LIMIT 500");
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/periods", write, async (req, res) => {
    const body = periodSchema.parse(req.body);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext('finance-periods'))");
      const overlap = await client.query(
        `SELECT period_name FROM finance_periods
          WHERE period_name=$1
             OR daterange(starts_on,ends_on,'[]') && daterange($2::date,$3::date,'[]')
          LIMIT 1`,
        [body.period_name, body.starts_on, body.ends_on],
      );
      if (overlap.rows[0]) throw httpError(`Finance period overlaps existing period ${overlap.rows[0].period_name}`, 409);
      const result = await client.query(
        `INSERT INTO finance_periods(period_name,starts_on,ends_on,created_by)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [body.period_name, body.starts_on, body.ends_on, req.staff.sub],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.period.create", result.rows[0].id, body);
      res.status(201).json(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.post("/periods/:id/close", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const result = await pool.query(
      `UPDATE finance_periods SET status='closed',closed_by=$2,closed_at=now()
        WHERE id=$1 AND status='open' RETURNING *`,
      [id, req.staff.sub],
    );
    if (!result.rows[0]) throw httpError("Open finance period not found", 404);
    await audit("staff", req.staff.sub, "finance.period.close", id, { period_name: result.rows[0].period_name });
    res.json(result.rows[0]);
  });

  router.get("/tax-config", read, async (_req, res) => {
    const result = await pool.query(
      "SELECT * FROM finance_tax_versions ORDER BY jurisdiction,tax_key,effective_from DESC",
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/tax-config", write, async (req, res) => {
    const body = taxConfigurationSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO finance_tax_versions(tax_key,label,jurisdiction,rate,effective_from,effective_to,active,source_note,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [body.tax_key, body.label, body.jurisdiction.toUpperCase(), body.rate, body.effective_from, body.effective_to || null,
        body.active, body.source_note || null, req.staff.sub],
    );
    await audit("staff", req.staff.sub, "finance.tax_version.create", result.rows[0].id, {
      tax_key: body.tax_key, effective_from: body.effective_from,
    });
    res.status(201).json(result.rows[0]);
  });

  router.get("/bank-transactions", read, async (req, res) => {
    const status = req.query.status ? z.enum(["unmatched", "matched", "ignored"]).parse(req.query.status) : null;
    const result = await pool.query(
      `SELECT * FROM finance_bank_transactions
        WHERE ($1::text IS NULL OR reconciliation_status=$1)
        ORDER BY transaction_date DESC,created_at DESC LIMIT 1000`,
      [status],
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/bank-transactions", write, async (req, res) => {
    const body = bankTransactionSchema.parse(req.body);
    const result = await pool.query(
      `INSERT INTO finance_bank_transactions(bank_account,transaction_date,reference,description,amount,currency,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [body.bank_account, body.transaction_date, body.reference || null, body.description, body.amount, body.currency, req.staff.sub],
    );
    await audit("staff", req.staff.sub, "finance.bank_transaction.create", result.rows[0].id, {});
    res.status(201).json(result.rows[0]);
  });

  router.post("/bank-transactions/:id/match", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const body = bankMatchSchema.parse(req.body);
    const sourceTables = {
      invoice: ["invoices", "id"],
      bill: ["finance_bills", "id"],
      receipt: ["finance_receipts", "id"],
      payment: ["finance_payments", "id"],
      job_event: ["finance_job_events", "id"],
    };
    const [table, key] = sourceTables[body.matched_record_type];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const bank = (await client.query(
        "SELECT * FROM finance_bank_transactions WHERE id=$1 AND reconciliation_status='unmatched' FOR UPDATE",
        [id],
      )).rows[0];
      if (!bank) throw httpError("Unmatched bank transaction not found", 404);
      const target = (await client.query(
        `SELECT amount,currency FROM ${table} WHERE ${key}=$1`,
        [body.matched_record_id],
      )).rows[0];
      if (!target) throw httpError("Reconciliation target not found", 404);
      if (target.currency !== bank.currency || Math.abs(Math.abs(Number(target.amount)) - Math.abs(Number(bank.amount))) > 0.01)
        throw httpError("Bank transaction amount and currency do not match the selected record");
      const result = await client.query(
        `UPDATE finance_bank_transactions
            SET reconciliation_status='matched',matched_record_type=$2,matched_record_id=$3,matched_by=$4,matched_at=now()
          WHERE id=$1 RETURNING *`,
        [id, body.matched_record_type, body.matched_record_id, req.staff.sub],
      );
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.bank_transaction.match", id, body);
      res.json(result.rows[0]);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.post("/bank-transactions/:id/ignore", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const result = await pool.query(
      `UPDATE finance_bank_transactions SET reconciliation_status='ignored',matched_by=$2,matched_at=now()
        WHERE id=$1 AND reconciliation_status='unmatched' RETURNING *`,
      [id, req.staff.sub],
    );
    if (!result.rows[0]) throw httpError("Unmatched bank transaction not found", 404);
    await audit("staff", req.staff.sub, "finance.bank_transaction.ignore", id, {});
    res.json(result.rows[0]);
  });

  router.get("/fixed-assets", read, async (_req, res) => {
    const result = await pool.query(
      `SELECT a.*,coalesce(sum(d.amount),0)::numeric(18,4) AS accumulated_depreciation
         FROM finance_fixed_assets a LEFT JOIN finance_asset_depreciation d ON d.asset_id=a.id
        GROUP BY a.id ORDER BY a.acquired_on DESC`,
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  router.post("/fixed-assets", write, async (req, res) => {
    const body = fixedAssetSchema.parse(req.body);
    await assertOpenPeriod(pool, body.acquired_on);
    if (body.entity_id && !(await pool.query("SELECT 1 FROM entities WHERE id=$1", [body.entity_id])).rowCount)
      throw httpError("Entity not found", 404);
    const result = await pool.query(
      `INSERT INTO finance_fixed_assets(asset_code,name,category,entity_id,acquired_on,cost,residual_value,useful_life_months,currency,created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [body.asset_code, body.name, body.category, body.entity_id || null, body.acquired_on,
        body.cost, body.residual_value, body.useful_life_months, body.currency, req.staff.sub],
    );
    await audit("staff", req.staff.sub, "finance.asset.create", result.rows[0].id, { asset_code: body.asset_code });
    res.status(201).json(result.rows[0]);
  });

  router.post("/fixed-assets/:id/depreciation", write, async (req, res) => {
    const id = uuid.parse(req.params.id);
    const periodEnd = date.parse(req.body.period_end);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await assertOpenPeriod(client, periodEnd);
      const asset = (await client.query(
        "SELECT * FROM finance_fixed_assets WHERE id=$1 AND status='active' FOR UPDATE",
        [id],
      )).rows[0];
      if (!asset) throw httpError("Active asset not found", 404);
      if ((await client.query(
        "SELECT 1 FROM finance_asset_depreciation WHERE asset_id=$1 AND period_end=$2::date",
        [id, periodEnd],
      )).rowCount) throw httpError("Depreciation is already posted for this period", 409);
      const previous = await client.query(
        "SELECT coalesce(max(accumulated),0)::numeric AS accumulated FROM finance_asset_depreciation WHERE asset_id=$1 AND period_end<$2::date",
        [id, periodEnd],
      );
      const expected = calculateStraightLineDepreciation(asset, periodEnd);
      const accumulated = Math.max(Number(previous.rows[0].accumulated), expected);
      const amount = Number((accumulated - Number(previous.rows[0].accumulated)).toFixed(4));
      const entry = (await client.query(
        `INSERT INTO finance_asset_depreciation(asset_id,period_end,amount,accumulated,created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [id, periodEnd, amount, accumulated, req.staff.sub],
      )).rows[0];
      await client.query("COMMIT");
      await audit("staff", req.staff.sub, "finance.asset.depreciation", entry.id, { asset_id: id });
      res.status(201).json(entry);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });

  router.get("/profitability", read, async (req, res) => {
    const fileId = req.query.file_id ? uuid.parse(req.query.file_id) : null;
    const result = await pool.query(
      `WITH legacy AS (
         SELECT f.id,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='estimate' AND cl.account_type='income'),0) AS estimate_revenue,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='estimate' AND cl.account_type='expense'),0) AS estimate_cost,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='estimate' AND cl.account_type='disbursement'),0) AS estimate_disbursement,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='income'),0) AS legacy_revenue,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='expense'),0) AS legacy_cost,
           coalesce(sum(cl.rate*cl.qty) FILTER (WHERE cl.kind='actual' AND cl.account_type='disbursement'),0) AS legacy_disbursement
          FROM job_files f LEFT JOIN cost_lines cl ON cl.file_id=f.id GROUP BY f.id
       ), modern AS (
         SELECT file_id,currency,
           coalesce(sum(amount) FILTER (WHERE event_type='revenue'),0) AS revenue,
           coalesce(sum(amount) FILTER (WHERE event_type='cost'),0) AS cost,
           coalesce(sum(amount) FILTER (WHERE event_type='disbursement'),0) AS disbursement
          FROM finance_job_events GROUP BY file_id,currency
       )
       SELECT f.id,f.ref,f.status,f.workflow,e.name AS customer,
         l.estimate_revenue::float,l.estimate_cost::float,l.estimate_disbursement::float,
         l.legacy_revenue::float AS actual_revenue,l.legacy_cost::float AS actual_cost,
         l.legacy_disbursement::float AS actual_disbursement,
         coalesce(jsonb_agg(jsonb_build_object('currency',m.currency,'revenue',m.revenue,'cost',m.cost,
           'disbursement',m.disbursement,'margin',m.revenue-m.cost) ORDER BY m.currency)
           FILTER (WHERE m.currency IS NOT NULL),'[]'::jsonb) AS finance_totals_by_currency
        FROM job_files f JOIN entities e ON e.id=f.customer_id JOIN legacy l ON l.id=f.id
        LEFT JOIN modern m ON m.file_id=f.id
       WHERE ($1::uuid IS NULL OR f.id=$1)
       GROUP BY f.id,e.name,l.estimate_revenue,l.estimate_cost,l.estimate_disbursement,
         l.legacy_revenue,l.legacy_cost,l.legacy_disbursement
       ORDER BY f.opened_at DESC LIMIT 500`,
      [fileId],
    );
    res.json({ rows: result.rows, count: result.rowCount });
  });

  return router;
}
