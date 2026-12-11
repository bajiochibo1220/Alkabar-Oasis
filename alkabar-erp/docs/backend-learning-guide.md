# Backend learning guide

This repository uses one Node.js/Express API and one PostgreSQL database for
the public website, client portal, and staff ERP. The API implementation is
mainly in one large file, so study it by section rather than trying to read it
all at once.

## Recommended learning order

### 1. Understand the app and how it runs

1. [README.md](../README.md) — product overview, local setup, database commands,
   deployment, and important production cautions.
2. [package.json](../package.json) — Node module type, dependencies, and the
   commands used to start the API and manage the database.
3. [.env.example](../.env.example) — configuration names and which external
   services the app expects. Never share or commit your real `.env`.
4. [vercel.json](../vercel.json) — how website, ERP, and portal URLs are served
   in deployment.

### 2. Learn the data model before the endpoints

5. [db/schema.sql](../db/schema.sql) — start here for PostgreSQL. Read the
   tables and relationships first (users, customers, job files, invoices,
   leads, website content), then the portal role grants and row-level security
   policies at the end. Those policies are a core part of how client data is
   isolated.
6. [db/seed_site.sql](../db/seed_site.sql) — default website settings for a
   fresh database.
7. [db/seed.sql](../db/seed.sql) — fake development data used to understand
   sample operations records. Do not run this against a live database.
8. [db/test_isolation.sql](../db/test_isolation.sql) — a database-level
   exercise of portal row-level security and column permissions.

### 3. Learn how database tasks are executed

9. [src/dbTask.js](../src/dbTask.js) — maps `npm run db:*` commands to SQL
   files, reads the selected file, and runs it against PostgreSQL.
10. Read [db/migrations/001_portal_registration.sql](../db/migrations/001_portal_registration.sql)
    through [db/migrations/011_company_introduction.sql](../db/migrations/011_company_introduction.sql)
    in numeric order. A migration changes an existing database; it is different
    from creating a fresh database with `schema.sql`.

### 4. Study the API in request-flow order

11. [src/server.js](../src/server.js) lines 1–304 — configuration checks,
    database pool, email/SMS helpers, request validation/error wrapper,
    security audit helpers, and `asPortal()`. Focus on how a portal query gets
    a transaction-local database role and customer scope.
12. `server.js` lines 305–421 — public API routes, such as public site content,
    inquiries/bookings, and booking lookup. These routes are mounted at
    `/api/public`.
13. `server.js` lines 422–820 — portal registration and authentication flows:
    email and phone verification, login/session handling, logout, and
    password recovery. Routes are mounted at `/api/portal`.
14. `server.js` lines 821–1043 — portal data routes. Follow how an authenticated
    client reads its own shipments, tracking, documents, invoices, and quotes;
    compare the queries with the grants and policies in `schema.sql`.
15. `server.js` lines 1044–2361 — staff ERP routes. This is the largest
    section; study it by feature: staff setup/auth and permissions, portal
    approvals, leads/quotes, job files and operations, website content/media,
    then finance and reports. Routes are mounted at `/api/staff`.
16. `server.js` lines 2363–2391 — static website/ERP/portal hosting, the
    not-found route, and centralized error handling.
17. [src/createAdmin.js](../src/createAdmin.js) — one-off command for creating
    or resetting a staff admin account. Read it after staff authentication and
    the `staff_users` table make sense.

### 5. Use tests to follow observable behavior

18. [tests/portal_auth_smoke.py](../tests/portal_auth_smoke.py) — a useful first
    flow to trace: registration retry, SMS verification/resend, password
    recovery, client login, and staff security-login activity.
19. [tests/finance_and_homepage_smoke.py](../tests/finance_and_homepage_smoke.py)
    — browser coverage for finance/job costing and homepage behavior.
20. [tests/frontend_smoke.py](../tests/frontend_smoke.py) — broader browser
    smoke coverage across the website, portal, and ERP.

The Python smoke tests use Playwright to provide **mock API responses**. They
are useful for seeing what the browser expects, but they do not prove that the
Express handlers or a real PostgreSQL database work. For a full request trace,
pair a browser test with the matching route in `server.js` and its tables in
`schema.sql`.

## Backend file inventory

### Application and configuration

| File | What it does |
| --- | --- |
| [src/server.js](../src/server.js) | Express application, middleware, external service helpers, all API routes, static file hosting, and error handling. |
| [src/dbTask.js](../src/dbTask.js) | Runs a named schema, seed, test, or migration SQL task. |
| [src/createAdmin.js](../src/createAdmin.js) | Creates or updates a staff admin using environment-provided credentials. |
| [package.json](../package.json) | Runtime dependencies and npm scripts. |
| [.env.example](../.env.example) | Names and example shape of runtime configuration; real credentials belong in an untracked `.env`. |
| [vercel.json](../vercel.json) | Deployment URL rewrites for the public site, ERP, and portal. |

### Database

| File | What it does |
| --- | --- |
| [db/schema.sql](../db/schema.sql) | Fresh-install schema: tables, types, indexes, portal role grants, and row-level security. |
| [db/seed.sql](../db/seed.sql) | Fake sample customers, shipments, and related development records. |
| [db/seed_site.sql](../db/seed_site.sql) | Initial editable website content for a new installation. |
| [db/test_isolation.sql](../db/test_isolation.sql) | SQL checks for portal customer isolation and restricted columns. |
| [db/migrations/001_portal_registration.sql](../db/migrations/001_portal_registration.sql) | Portal registration fields and portal-related website settings. |
| [db/migrations/002_quotes.sql](../db/migrations/002_quotes.sql) | Quotes, quote lines, and conversion support for job files. |
| [db/migrations/003_cloudinary_documents.sql](../db/migrations/003_cloudinary_documents.sql) | Cloudinary storage metadata for existing documents. |
| [db/migrations/004_erp_workflows.sql](../db/migrations/004_erp_workflows.sql) | Job workflow, entity contact details, lead values/assignment, and indexes. |
| [db/migrations/005_social_service_details.sql](../db/migrations/005_social_service_details.sql) | Detailed service descriptions and social-link settings. |
| [db/migrations/006_homepage_copy.sql](../db/migrations/006_homepage_copy.sql) | Updates selected default homepage copy without overwriting customized copy. |
| [db/migrations/007_container_depot_site.sql](../db/migrations/007_container_depot_site.sql) | Updates older branding and depot website defaults. |
| [db/migrations/008_public_booking_requests.sql](../db/migrations/008_public_booking_requests.sql) | Public booking references and their sequence. |
| [db/migrations/009_phone_verification_and_site_media.sql](../db/migrations/009_phone_verification_and_site_media.sql) | Portal phone-verification timestamp and website media table. |
| [db/migrations/010_editable_site_defaults.sql](../db/migrations/010_editable_site_defaults.sql) | Default editable homepage, hero, FAQ, and navigation settings. |
| [db/migrations/011_company_introduction.sql](../db/migrations/011_company_introduction.sql) | Replaces older homepage introduction defaults with company introduction content. |

### Tests and documentation

| File | What it does |
| --- | --- |
| [tests/portal_auth_smoke.py](../tests/portal_auth_smoke.py) | Mocked-browser smoke test of portal authentication and staff security activity. |
| [tests/finance_and_homepage_smoke.py](../tests/finance_and_homepage_smoke.py) | Mocked-browser smoke test for finance and homepage flows. |
| [tests/frontend_smoke.py](../tests/frontend_smoke.py) | Mocked-browser smoke test spanning the site, portal, and ERP. |
| [README.md](../README.md) | Main project documentation, local setup, production configuration, and current feature/testing status. |

## A good first feature to trace

Use the portal registration flow as a guided exercise:

1. Start with the registration and verification UI in `public/portal/index.html`
   to see the request paths and payloads.
2. Follow the relevant mocked requests and assertions in
   [tests/portal_auth_smoke.py](../tests/portal_auth_smoke.py).
3. Find the matching `/api/portal` handlers in `src/server.js`.
4. Look up `portal_users`, `email_tokens`, and `refresh_tokens` in
   `db/schema.sql`.
5. Follow the client-side response/error handling back in the portal page.

This connects the browser request, API handler, and persistent data without
starting with the entire ERP API.
