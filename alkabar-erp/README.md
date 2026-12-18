# Alkabar Oasis: ERP + Website + Client Portal (Release 1)

One Node server and one PostgreSQL database power three things:

| URL        | What                                                              | Who              |
| ---------- | ----------------------------------------------------------------- | ---------------- |
| `/`        | Public website + client portal (register, login, track, invoices) | Public / clients |
| `/erp`     | Staff ERP (desktop top menu, mobile drawer and bottom tabs)       | Staff            |
| `/portal/` | Client sign-up, login and shipment workspace                      | Clients          |
| `/api/*`   | The API behind both                                               |                  |

Company name, logo, colours, home text, vision, mission, contact details, social links, footer and service descriptions live in the database and are edited in the ERP under **Admin > Website content**. Service cards open their own detail pages. Configured social and WhatsApp links stay fixed at the bottom of the screen while visitors scroll. Shipment status, trucks and invoices a client sees come from the same database the staff work in.

## Setup (the only things you supply are credentials)

```bash
npm install
Copy-Item .env.example .env  # PowerShell; then enter your credentials in .env
npm run db:schema        # tables, roles, row-level security
npm run db:seed-site     # default website content (editable later in the ERP)
$env:ADMIN_EMAIL='you@company.com'; $env:ADMIN_PASSWORD='a-long-password'; npm run create-admin
Remove-Item Env:ADMIN_EMAIL, Env:ADMIN_PASSWORD
npm start                # website: http://localhost:4000   ERP: http://localhost:4000/erp
```

`npm run db:seed` inserts development sample shipments only. Do not run it against the live company database.

For an existing database, run migrations `portal`, `quotes`, `cloudinary`, `erp`, `social-services`, `homepage`, `depot-site`, `public-bookings`, `site-media-security`, `editable-site`, and `company-introduction` in that order. Excel workbooks require the `excel-workbooks` migration followed by `excel-grid`. Run `npm run db:migrate:admin-security` to add staff roles and permissions, workflow settings, scoped portal preview sessions, and immutable audit-log protections. Run `npm run db:migrate:system-master-data` to add reusable entity roles, TIN/PIN, GL/profit-center, terms, credit standing, and finance approval fields. Run `npm run db:migrate:staff-mfa-tracking` to enable email two-step staff sign-in and named shipment-tracking fields. Staff sign-in codes expire after two minutes; the sign-in screen shows the resend countdown. Run `npm run db:migrate:portal-invitation-password-setup` to enable staff-created client invitations and client password setup. Run `npm run db:migrate:portal-preview-job-file-access` to restore least-privilege portal access to the job-file columns used by staff portal preview. Then run `npm run db:migrate:trip-transporter` followed by `npm run db:migrate:alkabar-website-branding` to enable transporter assignment on shipment trips and update old website branding/copy. These migrations are additive and idempotent; existing customer and agent records and staff accounts remain intact. The final company-introduction migration updates the homepage with the Alkabar Oasis company introduction. Neon must use its **direct** (non-pooler) connection URL for this release because portal row security scopes requests with transaction-local PostgreSQL roles and settings. Website copy, hero slide text and links, navigation JSON, FAQ, contact details, colours, logo, media and service cards are editable under **ERP > Admin > Website content**.

The Alkabar Oasis ERP additions use the ordered additive migrations `admin-security`, `system-master-data`, `operations`, `crm-portal`, `finance`, `hr`, `portal-agreements`, then `event-recording-time`. Run `npm run db:migrate:finance` after `npm run db:migrate:crm-portal` to add estimates, finance events, receivables/payables, chart of accounts, close periods, effective-dated taxes, reconciliation records, and fixed assets. Then run `npm run db:migrate:hr` to add employee master records, port/CFS attendance, and the `staff.hr.read` / `staff.hr.manage` permissions. Run `npm run db:migrate:portal-agreements` to add entity-scoped commercial agreements and client-visible approved-document access. Run `npm run db:migrate:event-recording-time` to record future event entry timestamps for update-delay reporting; historical events are left unmeasured rather than assigned fabricated recording times. HR employee records may be linked to existing staff accounts, but the HR workflow never edits account credentials, roles, or status. These migrations are additive and leave existing staff-account records untouched. Finance actions are staff-RBAC protected; the finance statement, invoice, payment and job-event APIs do not expose internal costing through the client portal. Existing `/files/:id/invoice`, cost-line and job-costing behavior remains available. New finance events are reported separately by currency rather than mixed into legacy totals. Estimate tax snapshots are configurable estimates only and do not provide official KRA/eTIMS filing.

Vercel does not apply SQL migrations when it deploys. For an existing production database that still shows the old depot homepage introduction, run `npm run db:migrate:company-introduction` once with `DATABASE_URL` set to the production Neon direct connection URL; this intentionally replaces the current homepage introduction with the approved AlKabar Oasis copy. If production logs report PostgreSQL error `42P01` for relation `site_media`, run `npm run db:migrate:site-media-security` as well. The site-media migration is idempotent; it creates the media table and adds the portal phone-verification timestamp. The public website can render without the media table, but media uploads stay disabled until that migration has run.

The public Alkabar depot website reads company content and service cards from the same ERP-managed database. Quote and booking requests appear under ERP > CRM > Commercial Leads; booking references are displayed there and can be checked by customers using the matching email or phone. New installations receive website defaults through `npm run db:seed-site`.

Portal registration sends a single-use email confirmation link and a Twilio Verify SMS code. Staff can also invite clients from **ERP > CRM > Portal approvals**; the client sets a password through the email invitation and verifies their phone by SMS. Clients must verify both their email and phone; the admin approval queue shows each status and only enables approval after both pass. Configure working `SMTP_URL`/`MAIL_FROM` and `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`, plus the production `SITE_URL`, before enabling registration or invitations. Production startup fails closed if email or SMS verification is not configured. Media uploads require the Cloudinary credentials below.

Portal and staff sign-in attempts, phone/email verification, and password recovery events are available to admins and operations managers under **ERP > System > Security login activity**. The log shows the detected device class, browser/platform, and approximate city/region/country when Vercel supplies edge location headers; location may be unknown in other environments. Raw IP addresses are not stored. Password recovery keeps the same public response whether or not an account exists to prevent account enumeration; failed email delivery invalidates the reset link and is recorded for staff.

## Vercel deployment

Import this GitHub repository as a Vercel project. Vercel detects the Express app exported from `src/server.js` and serves static files from `public/`; `vercel.json` maps `/`, `/erp`, and `/portal` to their entry pages. The web app and API run in the same deployment.

Add these values in **Vercel → Project Settings → Environment Variables** for Production (and Preview only if you intend to use preview deployments with a separate database): `DATABASE_URL`, `JWT_SECRET`, `STAFF_JWT_SECRET`, `SITE_URL`, `ALLOWED_ORIGINS`, `SMTP_URL`, `MAIL_FROM`, `NOTIFY_EMAIL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_VERIFY_SERVICE_SID`. Use a Neon direct connection URL. `CLOUDINARY_FOLDER` is optional. Do not upload `.env` to GitHub. After changing Vercel environment variables, redeploy.

Before opening the live site, create the schema and initial site settings using the database commands locally against the production Neon URL, then create the first staff admin with `npm run create-admin`. Do not run the development sample-data seed on the live database. Cookies use `secure` when `NODE_ENV=production`.

The `/erp` sign-in page also offers **Create account as Super Admin** while no staff account has the `admin` role. This one-time public setup option disappears after the first Super Admin is created. Keep the deployment protected until that setup is complete, or create the Super Admin with the CLI before making the site public. Super Admins can use **Admin → Staff accounts** and **Roles & permissions** to create accounts and assign least-privilege built-in or custom roles. Set each staff member's initial password and deliver it to them privately; the app does not email passwords.

| .env key                                                               | Needed for                                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `DATABASE_URL`                                                         | PostgreSQL 14+                                                               |
| `JWT_SECRET`, `STAFF_JWT_SECRET`                                       | Two different long random strings                                            |
| `SMTP_URL`                                                             | Email verification, account approval, and password recovery                  |
| `MAIL_FROM`                                                            | Verified sender address for outbound mail                                    |
| `NOTIFY_EMAIL`                                                         | Where new website leads are emailed                                          |
| `SITE_URL`                                                             | Public address used in email links                                           |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Private document storage and expiring download links                         |
| `CLOUDINARY_FOLDER`                                                    | Cloudinary folder prefix for job documents                                   |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | SMS verification codes for portal registration                               |
| `DEEPSEEK_BASE_URL`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`              | Reserved configuration; AI stays disabled until an operational use is agreed |

## What works in Release 1

- **Website:** Home, About (vision and mission), Services (dropdown and cards), Track Shipment (status only), Partner With Us and Contact (create CRM leads), light/dark toggle, WhatsApp button, mobile drawer. All content from the database.
- **Client portal:** register, email verify, staff approval, login with rotating sessions, own shipments with milestone timeline, containers, truck position and progress, shared document downloads, invoices.
- **Staff ERP:** dashboard; operations file search and filters by workflow, file type, status and clerk; job file editing, milestones, containers, trucks, costing and invoices; finance estimates, job revenue/cost/disbursement events, receivables, supplier bills/payables, entity statements, chart of accounts, close periods, effective-dated tax configuration, bank reconciliation and fixed assets; customer and agent profiles with contacts and credit terms; commercial leads with sources, pipeline values, assignment and status updates; portal approvals; separate read-only Job Status and shared, editable Excel workbooks; website content editor.

The staff dashboard is the operations control tower: its clock and operational date use East Africa Time (UTC+3), with IM/Exp/Termco/Trans category cards, shortcuts, collapsible file statistics, and paginated server-filtered consignment, convoy, delay, and activity views. These views read existing job, work-order, trip, and milestone records; they do not create or alter operational data.
- **Security:** a client sees only their own customer's data (database row-level security plus column grants). Costs, margins, internal notes and other clients are unreachable from the portal.

**Reports > Operations & finance** provides read-only job status, milestone performance, work-order ageing/throughput, event lead time and update delay, delays, dwell/guarantee expiry, KPI trends, data-quality, profitability, revenue trend, unbilled work, invoice turnaround, and DSO views. Reports use the report permission plus their operations, finance, or audit-read permission; entity and date filters are applied to both the results and exports. CSV, Excel-compatible XLS, PDF, and print exports are generated server-side from the filtered result. CSV and Excel exports neutralize formula-like text; amounts remain separated by currency, user engagement exposes aggregate counts only, and guarantee analytics do not infer guarantee amounts. **Reports > Job Status** remains available with its existing read-only filters and CSV workflow, now with Excel and PDF downloads. **Reports > Excel** is a separate shared workspace: click **New workbook** to open a ready-to-use worksheet with lettered columns and numbered rows. Click a cell and type; changes save automatically, and more blank rows appear as needed. Each row may optionally link to an ERP job file for reference; changing workbook data never changes operational job, shipment, or finance records. Other staff see saved changes automatically (the open workbook refreshes every five seconds when it is not being edited). Any signed-in staff member can create and edit workbooks; only the creator or an administrator can rename or delete one. Excel and CSV downloads are snapshots and do not sync edits back.

**HR > Employees & attendance** maintains additive employee master records linked optionally to an existing staff user. Employee records are separate from staff-account credentials, role assignments, and active status. HR users can record one port/CFS shift per employee, location and East Africa business date; attendance filters and summaries include open shifts and worked hours. Timestamps are stored in UTC and displayed in EAT. Access is protected by `staff.hr.read` and `staff.hr.manage`; the admin and operations-manager roles receive both permissions by default.

The staff **Operations** menu includes milestone activity, delay exceptions, calendar scheduling, the operations document register, estimate-only customs worksheets, and a shipment-tracking report with separate 20-field containerized and 18-field non-containerized sets. Use **Operations > Documents** to upload a private file and register it against a shipment; shipment-specific documents can also be added from that job's **Documents** tab. The **Transport** workspace filters transport jobs, and a job's **Transport** tab records its transporter, truck, trailer, driver, and contact details. Standard document categories cover transport contracts, customs entries, delivery orders for Alkabar and transporters, commercial invoices, packing lists, vehicle insurance and logbooks, and driver identification/licences. Global file search covers job references, bills of lading, containers, and customers; the header quick action opens the new-job form. Field labels remain placeholders where the specification does not define the complete set; do not treat the estimate worksheet as an official KRA/CET calculation. The client portal now has dashboard, consignments, documents, billing, agreements, and quote-request views. Agreement records are scoped to the linked customer; the portal Documents list includes only uploads that are approved in the register and explicitly shared. Existing shipment-detail visibility continues to use its original share toggle. **CRM > Commercial agreements** is restricted to administrators and operations managers. Entity lists can be filtered by country, credit standing, and finance approval status.

Fresh installations receive the workbook tables through `npm run db:schema`. For an existing database, run both migrations in order; if the workbook-table migration was already applied, only run the grid migration:

```powershell
npm run db:migrate:excel-workbooks
npm run db:migrate:excel-grid
```

## Tested vs not tested

- The original website and ERP screens had a headless-browser smoke pass against a mocked API (`tests/frontend_smoke.py`).
- The standalone Excel workbook has a focused mocked-API browser test (`tests/live_excel_workbooks_smoke.py`) covering direct blank-grid entry, automatic row growth, cell autosave, optional job references, refresh and Excel/CSV snapshots.
- The standalone portal and quotation workflow added after that pass have **not yet been exercised against PostgreSQL or in the browser**. A real database URL is still required before operational verification.
- Workbook API writes have not yet been verified against a connected PostgreSQL database; the focused browser test validates the user flow and API payloads only.

## Not built yet (next releases)

Rate cards and full multi-line quote composition, payments/receipts and statements, supplier bills, M-Pesa and KRA eTIMS (need your credentials and an accountant), notifications by WhatsApp on milestones.
