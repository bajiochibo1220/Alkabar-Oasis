# Bilateral Semite ERP Implementation Plan

**Project**: Alkabar ERP

---

## Technical Framework

- **Language**: JavaScript (Node.js ES modules)
- **Framework**: Express 4.21
- **Build Tool**: npm
- **Database**: PostgreSQL with transaction-scoped portal roles and row-level security
- **Key Dependencies**: pg, Zod, JWT, argon2, cookie-parser, Helmet
- **Source input**: `.github/modernize/assessment/reports/report-20261212095011/report.json`
- **Specification input**: `C:\Users\Khalyne\Downloads\Bilateral_Semite_ERP_Specification (1).pdf`

---

## Overview

Implement the eight-module Bilateral Semite ERP specification as additive capabilities in the existing Alkabar ERP, preserving current routes, data, website behavior, staff workflows, and portal behavior. The implementation adds:

- strict staff RBAC and immutable governance records
- reusable entity/master-data roles
- operations control tower and multi-corridor job, work-order, milestone, exception, calendar, and document capabilities
- CRM lead/customer management and audited client-portal impersonation
- configurable estimates and receivable/payable/banking foundations
- operational and finance report exports
- employee and attendance management
- focused integration and security verification

Delivery is phased in recommended dependency order. Existing database objects and application behavior are retained; migrations are idempotent and additive.

---

## Module Traceability

| Module | PDF sections | Implementation task |
|---|---|---|
| 1 - Dashboard | 61.1-61.5 | `004-module-1-dashboard` |
| 2 - CRM | 82.1-82.4 | `006-module-2-crm-portal` |
| 3 - Operations | 103.1-123.7 | `005-module-3-operations` |
| 4 - Finance | 134.1-145.5 | `007-module-4-finance` |
| 5 - Reports | 145.1-145.3 | `008-module-5-reports` |
| 6 - System | 156.1-156.3 | `003-module-6-system-master-data` |
| 7 - Admin | 167.1 | `002-module-7-admin-security` |
| 8 - HR | 168.1 | `009-module-8-hr` |

---

## Non-Functional and Security Constraints

- Preserve existing API responses and data unless a change is additive or explicitly migratory.
- Use idempotent SQL migrations and backfill existing records without destructive resets.
- Apply RBAC on every staff route and enforce entity scope for all client/portal reads.
- Keep existing portal row-level security and transaction-local role/scoping behavior intact.
- Portal staff preview is read-only and audited. Preview entry, target entity, viewing staff, and preview exit must be recorded.
- Client preview must not expose staff-only costs, margins, internal notes, supplier records, or unrelated entities.
- Exported CSV, Excel and PDF output must respect the same RBAC and entity scope as the UI.
- Use EAT (UTC+3) for operational display and preserve explicit UTC timestamps in storage.
- Support USD and KES consistently; customs declarations keep their own exchange rate.
- Add server-side pagination, sorting and indexed search for high-volume job, B/L and container lists.
- KRA/CET duties are estimates until official rates, HS mappings and calculation guidance are verified. No screen or export may present an unverified statutory value as authoritative. Until verified, keep the engine behind a clearly labelled estimate mode and defer automated filing/eTIMS output.

---

## Delivery Phases

1. **Foundation**: snapshot baseline, RBAC, immutable audit, users/roles/workflow settings, entity and role master data.
2. **Core operations**: dashboard, job/work-order, milestone/event stream, documents, work queues and schedule foundation.
3. **Control and commerce**: exceptions, calendar, shipment tracking, safe KRA estimate workspace, CRM and read-only audited portal preview.
4. **Finance**: estimates, job costing, invoicing and payable/receivable foundations, then finance-fed reports.
5. **Insight and HR**: operational/report suite and attendance/employee master.
6. **Verification**: frozen baseline, mock integration tests, security/CVE review, build/unit verification.

---

## Execution Readiness

**Status**: Ready

**Blocking decisions**:
- None. The statutory calculation decision is explicitly approved as a safe deferment: implement a configurable estimate-only KRA/CET calculator, do not claim formula/rates as authoritative, and defer filing/eTIMS integration until official verification.

---

## Open Questions & Questionnaire

- [x] Q: Should the plan include environment/infrastructure provisioning? → A: No; existing code and repository infrastructure are sufficient.
- [x] Q: Should the plan include integration testing? → A: Yes; mock mode with frozen baseline and mocked unsupported external dependencies.
- [x] Q: Should the plan include security/CVE remediation? → A: Yes; scan and remediate affected dependencies after implementation tasks.
- [x] Q: Which Azure deployment target should be used? → A: No deployment target requested; plan only code and verification changes.
- [x] Q: Should statutory KRA/eTIMS outputs be treated as authoritative? → A: No; defer official filing and present KRA/CET calculations only as estimates until official sources and accountant/authority verification are available.
- [ ] Optional: Add Azure Container Apps deployment after the implementation is accepted.
- [ ] Optional: Replace mock integration dependencies with real provisioned services once environment credentials are available.
