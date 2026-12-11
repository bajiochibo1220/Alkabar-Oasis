# Project Structure

## Classification

Full-stack web application, with one deployable application and three browser experiences: public depot website, client portal, and staff ERP. The application is under `alkabar-erp/` in the repository; this is not a multi-package monorepo.

## Module and layer breakdown

| Area | Contents | Responsibility |
|---|---|---|
| `src/` | 3 JavaScript modules; `server.js` is the runtime entry point | Express middleware, public/portal/staff API handlers, validation, business rules, SQL access, external integrations, static serving |
| `public/site/` | Public landing site, styles and inline JavaScript | Hash-based public navigation, depot/service content, booking and tracking, embedded client sign-in |
| `public/portal/` | Client portal, styles and inline JavaScript | Registration, verification, sign-in, shipments, quote requests, invoices and document downloads |
| `public/erp/` | Staff ERP, styles and inline JavaScript | Staff sign-in, dashboard, operations, CRM, finance, customer/agent management and site administration |
| `db/` | Schema, migrations, seeds and isolation SQL test | PostgreSQL schema lifecycle, sample data, initial website content, portal row-level security |
| `tests/` | One Python Playwright smoke test | Browser-level checks using mocked API responses |

The presentation layer is plain HTML/CSS and inline JavaScript; there is no frontend framework or client build pipeline. The backend is a single Express module: route groups are separated as routers in `server.js`, but validation, business logic and SQL are colocated rather than split into service/repository packages. Public settings, service records and media are loaded dynamically, while many page sections and fallback copy remain hard-coded in the site HTML.

## Measured file inventory

Counts are from the application directory, excluding `node_modules`, generated logs and the sibling untracked `alkabar-erp - Copy/` directory.

| Area | Count | Evidence |
|---|---:|---|
| `src/` source files | 3 | `server.js`, `dbTask.js`, `createAdmin.js` |
| Browser pages | 3 | Site 1, ERP 1, portal 1 |
| Public non-HTML assets | 10 | 9 image assets plus `IMAGE_SOURCES.md` |
| SQL files | 15 | 1 schema, 11 migrations, 2 seeds, 1 isolation test |
| Browser smoke tests | 1 | `tests/frontend_smoke.py` |

## Runtime entry points and routes

- `src/server.js` constructs and exports the Express app. Local runs call `app.listen`; on Vercel the app is exported for the platform handler.
- Static page entry points: `/` → `public/site/`, `/erp` → `public/erp/`, `/portal` → `public/portal/`. Vercel rewrites these to the corresponding `index.html`.
- API mounts: `/api/public/*`, `/api/portal/*`, and `/api/staff/*`; `/api/health` probes PostgreSQL.
- The public site and ERP use hash routes within their HTML page. The client portal uses `#register`, `#login`, `#verify=...`, `#reset=...`, and `#portal`.
- Database task entry point: `src/dbTask.js <task>`; task names are explicitly mapped to SQL files. Admin CLI entry point: `src/createAdmin.js`.

## Functional areas

1. Public depot website and database-backed website content.
2. Public contact leads, depot booking requests, booking lookup/history, and status-only shipment lookup.
3. Client onboarding, email/SMS verification, staff approval, authentication and recovery.
4. Client shipment visibility, milestones, containers, truck position, shared documents, invoices and quotes.
5. Staff identity/roles, portal-account approvals, dashboard and system readiness.
6. Operations: job files, assignment/workflow, milestone events, work orders/containers, trucks and documents.
7. CRM leads and commercial pipeline.
8. Quotes: request, price/offer, accept/decline and conversion into a job.
9. Finance: estimated and actual cost lines, estimate approval and invoice creation.
10. Entity directory and editable website services/content/media.

## Configuration and operational files

- `package.json` / `package-lock.json`: scripts and dependency manifest/lock.
- `vercel.json`: URL rewrites for the three browser entry points and `/assets/*`.
- `.env.example`: variable names and placeholder values; the local `.env` is intentionally not read or included in this analysis.
- `db/schema.sql`, `db/migrations/`, `db/seed.sql`, `db/seed_site.sql`: database setup and evolution.
- `README.md`: local setup, migration order, Vercel/Neon deployment prerequisites, implemented scope and known test limits.
- No Dockerfile, Compose file, CI workflow, frontend bundler configuration or runtime version pin was found in the application directory.

## Source navigation

- Server and API routers: `alkabar-erp/src/server.js`
- Browser experiences: `alkabar-erp/public/site/index.html`, `alkabar-erp/public/portal/index.html`, `alkabar-erp/public/erp/index.html`
- Persistence model: `alkabar-erp/db/schema.sql`
- Browser smoke coverage: `alkabar-erp/tests/frontend_smoke.py`
- Deployment/runtime notes: `alkabar-erp/README.md`, `alkabar-erp/vercel.json`
