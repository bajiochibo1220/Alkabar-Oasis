# Alkabar ERP — Frozen Pre-Modernization Behavior Baseline

**Freeze date:** 2026-12-12  
**Scope:** Existing Alkabar ERP / public site / client portal before Bilateral Semite ERP modernization  
**Snapshot source:** Temporary project snapshot created before source review; baseline analysis and existing tests were run from that snapshot.  
**Fixture policy:** All values in `testdata/` are synthetic. Do not use production credentials or connect to a live database for these cases.

This document is the frozen behavior contract for post-migration verification. Existing public website, staff ERP, portal, database and integration behavior must remain compatible unless a future re-freeze explicitly changes this contract. The cases below describe observed or documented baseline behavior; the evidence note distinguishes runtime verification from source/documentation review. No new test code was generated in this phase.

## Application and test boundaries

- Node.js ES modules, Express 4, PostgreSQL; static UI under `public/site/`, `public/portal/`, and `public/erp/`.
- Existing API namespaces are `/api/public`, `/api/portal`, and `/api/staff`.
- Browser smoke scripts mock/intercept API requests. They do not prove behavior against a connected PostgreSQL instance or real email, SMS, or Cloudinary services.
- Portal reads use a transaction-scoped `portal_ro` role and `app.customer_id`; SQL row-level security and column grants scope customer-visible data.
- `db/schema.sql` defines the initial schema. Existing ordered migrations are enumerated in TC-18.
- No production data was seeded, reset, or modified during baseline capture.

## Frozen cases

### TC-01 — Public website renders configured company content

Open `/` at desktop and mobile widths. Render the database-configured hero, company introduction, about/vision/mission, service cards and details, contact information, footer, and social links. Do not replace configured content with hard-coded defaults when settings are present. The theme toggle changes the page theme; the mobile drawer opens and closes and remains usable at narrow widths.

**Evidence:** Browser UI contract in `tests/frontend_smoke.py` and `tests/finance_and_homepage_smoke.py`; baseline runs failed on the existing footer-link assertion and a stale service-navigation assertion (see Runtime observations).

### TC-02 — Public navigation and service detail pages

Public navigation includes the site sections and services. A service card opens its detail content. The mobile navigation is visible and operable without pinning the footer over the drawer. Configured social/WhatsApp links remain in the fixed social dock.

**Evidence:** Existing browser smoke source and README; some assertions are not currently passing.

### TC-03 — Public inquiry and booking entry points

Public contact/partner inquiries and booking/quote submissions are accepted through public API routes and create commercial-lead/booking records for staff follow-up. Booking references support the public booking-track lookup. Invalid or unmatched lookups do not disclose another customer's shipment data.

**Evidence:** API source, public UI, and README reviewed; no live API/database execution in this baseline.

### TC-04 — Public shipment tracking is status-only

Public tracking exposes only the intended shipment status for a valid supported lookup. It must not expose internal notes, cost lines, staff-only document content, or other customers' records.

**Evidence:** README and public route/source review; not runtime-tested against a database.

### TC-05 — Portal registration and verification retry

Registration collects name, company, email, phone, client type, password/confirmation, and terms acceptance. The registration API may report that the account was saved even if a verification message failed; the UI preserves the phone-verification form and exposes resend options. Resending email confirmation must not discard the SMS form.

**Evidence:** Existing mocked browser coverage in `tests/frontend_smoke.py` and `tests/portal_auth_smoke.py`; the latter currently fails later in its forgot-password sequence.

### TC-06 — Portal phone/email verification and approval gate

Phone verification accepts a valid code and keeps the retry form visible after an invalid/expired code. Email verification uses a single-use expiring link. Portal login is denied until required email and phone verification and staff approval have completed; staff approval is enabled only after both verification timestamps exist.

**Evidence:** `tests/portal_auth_smoke.py` (mocked UI assertions), README, and API source; overall portal smoke currently fails before completing all assertions.

### TC-07 — Portal sign-in, lockout, and recovery privacy

Portal login rejects invalid credentials, locked accounts, unverified email/phone, accounts awaiting approval, and suspended accounts with the existing access-control behavior. Repeated failures are rate-limited/locked as implemented. Password recovery returns the same public response whether or not an account exists; reset tokens expire and are single-use, and successful reset revokes active refresh tokens.

**Evidence:** README and API source; recovery flow is partly represented in the existing mocked portal smoke, which currently fails before completion.

### TC-08 — Portal session rotation and sign-out

Portal sessions use the portal JWT/cookie flow. Refresh tokens rotate (each refresh token can be used once); sign-out clears the refresh cookie/revokes the applicable token. Do not accept staff tokens as portal tokens or vice versa.

**Evidence:** API source review; not exercised against a live database.

### TC-09 — Portal data is restricted to the linked customer

For each active portal user, resolve the linked customer from the database on each request. Portal file, milestone, work-order, trip, visible-document, invoice, and quote reads show only that customer's permitted records. Internal notes, cost lines, password hashes, hidden events/documents, and another customer's rows/columns remain inaccessible.

**Evidence:** `asPortal()` transaction logic, `db/schema.sql` grants/policies, and `db/test_isolation.sql`; the SQL isolation test was reviewed but not run.

### TC-10 — Staff first-admin setup and authentication

The staff setup status endpoint supports one-time public Super Admin setup only while no admin exists. Subsequent staff sign-in establishes a staff session; in production, missing required email/SMS verification configuration prevents startup as documented.

**Evidence:** README and server source; no database-backed staff login test was run.

### TC-11 — Staff authorization and administration

Staff APIs require a valid staff session. Admin-only operations (including staff-user administration and privileged website/security functions) remain restricted; operations-manager, clerk, and finance roles retain their existing route permissions. Unauthorized requests must not disclose privileged records or perform writes.

**Evidence:** Route-level `need(...)` checks and README role descriptions reviewed; no live authorization integration run.

### TC-12 — Portal approval and security activity in the ERP

Authorized staff can review pending portal users, resend verification, approve fully verified users linked to an entity, or suspend users (revoking active portal refresh tokens). Authorized admin/operations-manager staff can view login activity, including actor type, outcome, approximate location/device/browser when available; raw IP addresses are not stored.

**Evidence:** `tests/portal_auth_smoke.py` mocks the login-activity display; README and source reviewed. Portal smoke currently fails before reaching these assertions.

### TC-13 — Existing operations files and transport workflows

Staff can search/filter job files by the supported workflow, file type, status, and clerk; view/edit authorized job details; and use existing milestones, containers, truck/trip, cost, invoice, and document workflows. Preserve existing job identifiers, status values, and data relationships.

**Evidence:** README, API/UI source, and schema review; no database-backed operation was run.

### TC-14 — CRM leads and entity profiles

Staff can view/manage commercial leads, their source, pipeline values, assignment, and status; customer/agent profiles retain contacts and credit terms. Public quote/booking leads remain visible to staff with their references.

**Evidence:** README and source review; no live API/database execution.

### TC-15 — Finance job costing and invoices

Existing job-costing and invoice behavior is preserved, including the read-only finance/job-costing summary and existing charge/account lookup behavior. Portal-visible invoice fields remain scoped and do not expose internal costing/margins.

**Evidence:** `tests/finance_and_homepage_smoke.py` includes UI expectations for job costing but fails on a navigation assertion; README/source/schema reviewed.

### TC-16 — Job Status report and export

Reports > Job Status remains a read-only operational report with filters and CSV export. Exported values reflect the current filtered report and do not mutate operational records.

**Evidence:** README and source review; no database-backed report execution.

### TC-17 — Shared Excel workbook behavior

Any signed-in staff member can create/edit workbooks; only the creator or an administrator can rename/delete a workbook. The blank grid supports columns through `AN`, rows expand as needed, edits autosave with expected-prior-value conflict checking, and a row may optionally link to a job file. Other staff see saved changes on refresh. Excel and CSV downloads are snapshots and do not update ERP records; CSV formula-like values are escaped.

**Evidence:** `tests/live_excel_workbooks_smoke.py` passed in the snapshot; `tests/excelWorkbook.spec.js` covers validation rules (4 assertions/tests passed).

### TC-18 — Schema, migration ordering, and existing data

Do not reset or replace existing database data. The initial schema defines the existing portal RLS/column-grant boundary and workbook tables. For existing databases, documented migrations run in order; workbook support requires `012_staff_workbooks.sql` then `013_excel_grid_defaults.sql`.

Observed migration inventory:

1. `001_portal_registration.sql`
2. `002_quotes.sql`
3. `003_cloudinary_documents.sql`
4. `004_erp_workflows.sql`
5. `005_social_service_details.sql`
6. `006_homepage_copy.sql`
7. `007_container_depot_site.sql`
8. `008_public_booking_requests.sql`
9. `009_phone_verification_and_site_media.sql`
10. `010_editable_site_defaults.sql`
11. `011_company_introduction.sql`
12. `012_staff_workbooks.sql`
13. `013_excel_grid_defaults.sql`
14. `014_transport_file_type.sql`
15. `015_remove_termcotank.sql`

**Evidence:** Snapshot inventory and README. No migrations were applied.

### TC-19 — External services and mock strategy

Email (SMTP), SMS verification (Twilio), private document storage (Cloudinary), and PostgreSQL are configured via environment variables. Production portal registration fails closed when required verification services are absent. Browser baseline tests intercept/mock API calls; they must not require real credentials or cause external side effects. Keep credentials out of test fixtures and source.

**Evidence:** README, server configuration, and existing Playwright mocks reviewed; no real service was contacted.

### TC-20 — Error handling and non-destructive behavior

Invalid inputs, authorization failures, missing records, expired tokens, and unavailable external services produce the existing error/status behavior without leaking secrets or unrelated customer data. Failed user-facing email delivery invalidates the affected recovery link where documented. No baseline run may seed, migrate, or reset a live database.

**Evidence:** README and source review; covered only where noted in the existing mocked smoke suite.

## Runtime observations at freeze

Executed against the temporary snapshot only:

| Check | Result |
|---|---|
| `node --check src/server.js` | Passed |
| `npm test` / Vitest | 1 file passed; 4 tests passed |
| `tests/live_excel_workbooks_smoke.py` | Passed |
| `tests/frontend_smoke.py` | Failed: expected 7 footer links; observed count differed |
| `tests/portal_auth_smoke.py` | Failed: forgot-password request was not recorded before assertion |
| `tests/finance_and_homepage_smoke.py` | Failed: timed out locating “KPA port charges” link |
| PostgreSQL / migrations / RLS SQL | Not run; no live database was used |

The three existing browser-smoke failures are preserved as pre-modernization observations, not silently repaired or treated as a reason to change this frozen contract. Browser smoke scripts are mock-based and the failures may indicate stale expectations; investigate them in a separate approved task. The package defines no build script; syntax check succeeded. The existing suite results do not imply that every TC-01–TC-20 scenario was runtime-exercised.
