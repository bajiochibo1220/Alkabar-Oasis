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

For an existing database, run `npm run db:migrate:portal`, `npm run db:migrate:quotes`, `npm run db:migrate:cloudinary`, `npm run db:migrate:erp`, `npm run db:migrate:social-services`, `npm run db:migrate:homepage`, `npm run db:migrate:depot-site`, and `npm run db:migrate:public-bookings` before using the portal, quotation workflow, Cloudinary documents, expanded operations and CRM screens, social links, service detail text, and the updated depot website content and booking-reference tracking. Neon must use its **direct** (non-pooler) connection URL for this release because portal row security scopes requests with transaction-local PostgreSQL roles and settings. Portal welcome copy, terms text, client types, social links, WhatsApp number, each service’s detail text, and homepage copy are editable under **ERP > Admin > Website content**.

The public Alkabar depot website reads company content and service cards from the same ERP-managed database. Quote and booking requests appear under ERP > CRM > Commercial Leads; booking references are displayed there and can be checked by customers using the matching email or phone. New installations receive website defaults through `npm run db:seed-site`.

Portal registration sends a single-use email confirmation link. The client must open the link and click **Confirm email**; loading the link alone does not consume it. Configure `SMTP_URL`, `MAIL_FROM`, and the production `SITE_URL` to deliver links to clients. The ERP still requires a staff member to approve and link a verified account before the client can sign in.

## Vercel deployment

Import this GitHub repository as a Vercel project. Vercel detects the Express app exported from `src/server.js` and serves static files from `public/`; `vercel.json` maps `/`, `/erp`, and `/portal` to their entry pages. The web app and API run in the same deployment.

Add these values in **Vercel → Project Settings → Environment Variables** for Production (and Preview only if you intend to use preview deployments with a separate database): `DATABASE_URL`, `JWT_SECRET`, `STAFF_JWT_SECRET`, `SITE_URL`, `ALLOWED_ORIGINS`, `SMTP_URL`, `MAIL_FROM`, `NOTIFY_EMAIL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`. Use a Neon direct connection URL. `CLOUDINARY_FOLDER` is optional. Do not upload `.env` to GitHub. After changing Vercel environment variables, redeploy.

Before opening the live site, create the schema and initial site settings using the database commands locally against the production Neon URL, then create the first staff admin with `npm run create-admin`. Do not run the development sample-data seed on the live database. Cookies use `secure` when `NODE_ENV=production`.

The `/erp` sign-in page also offers **Create account as Super Admin** while no staff account has the `admin` role. This one-time public setup option disappears after the first Super Admin is created. Keep the deployment protected until that setup is complete, or create the Super Admin with the CLI before making the site public. The Super Admin can then use **Admin → Staff accounts** to create operations manager, clerk, and finance users. Set each staff member's initial password and deliver it to them privately; the app does not email passwords.

| .env key                                                               | Needed for                                                                   |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `DATABASE_URL`                                                         | PostgreSQL 14+                                                               |
| `JWT_SECRET`, `STAFF_JWT_SECRET`                                       | Two different long random strings                                            |
| `SMTP_URL`                                                             | Verification, approval emails (prints to console if empty)                   |
| `MAIL_FROM`                                                            | Verified sender address for outbound mail                                    |
| `NOTIFY_EMAIL`                                                         | Where new website leads are emailed                                          |
| `SITE_URL`                                                             | Public address used in email links                                           |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Private document storage and expiring download links                         |
| `CLOUDINARY_FOLDER`                                                    | Cloudinary folder prefix for job documents                                   |
| `DEEPSEEK_BASE_URL`, `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL`              | Reserved configuration; AI stays disabled until an operational use is agreed |

## What works in Release 1

- **Website:** Home, About (vision and mission), Services (dropdown and cards), Track Shipment (status only), Partner With Us and Contact (create CRM leads), light/dark toggle, WhatsApp button, mobile drawer. All content from the database.
- **Client portal:** register, email verify, staff approval, login with rotating sessions, own shipments with milestone timeline, containers, truck position and progress, shared document downloads, invoices.
- **Staff ERP:** dashboard; operations file search and filters by workflow, file type, status and clerk; job file editing, milestones, containers, trucks, costing and invoices; customer and agent profiles with contacts and credit terms; commercial leads with sources, pipeline values, assignment and status updates; portal approvals; job status reports with CSV export; website content editor.
- **Security:** a client sees only their own customer's data (database row-level security plus column grants). Costs, margins, internal notes and other clients are unreachable from the portal.

## Tested vs not tested

- The original website and ERP screens had a headless-browser smoke pass against a mocked API (`tests/frontend_smoke.py`).
- The standalone portal and quotation workflow added after that pass have **not yet been exercised against PostgreSQL or in the browser**. A real database URL is still required before operational verification.

## Not built yet (next releases)

Rate cards and full multi-line quote composition, payments/receipts and statements, supplier bills, M-Pesa and KRA eTIMS (need your credentials and an accountant), financial ageing and turnaround analytics, staff user management, notifications by WhatsApp on milestones, and HR attendance.
