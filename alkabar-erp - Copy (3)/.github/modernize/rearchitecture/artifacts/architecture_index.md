# Alkabar Oasis Architecture Index

## Implementation Guide

This index is not the full contract. Do not implement from this file alone; follow the artifact paths below.

### Global artifacts

- `unit_graph.yaml` — all four runtime units, source anchors and page-to-API dependencies. Find the assigned unit and follow its entry point.
- `wire_contracts.yaml` — current externally visible HTTP method/path, request/response, auth and error behavior. Filter `contracts` by `unit`.
- `shared_modules.yaml` — shared source modules. It is empty because no standalone module is consumed by multiple units; do not treat the database schema as a code module.
- `cross_unit_state.yaml` — portal refresh cookies and bearer-token flows. Filter where `writer.unit` or `reader.unit` matches the assigned unit.
- `project-structure.md`, `tech-stack.md`, `data-model.md` — global application topology, actual stack and existing persistence model.
- `migration_boundary.yaml` and `seams.yaml` are intentionally absent: this request is an analysis of the current application, not a rewrite/migration or a declared partial-migration cut.

### Unit: `public-site`

- External trigger: `GET /` and hash-routed public website views.
- Must read:
  - `units/public-site/behavior.yaml` — content rendering, public inquiries, depot booking references and public tracking behavior.
  - `units/public-site/bindings.yaml` — hash navigation, delegated actions and browser-persisted preferences/references.
  - `units/public-site/unit_decomposition.yaml` — advisory split candidates only (`commit: false`).
- Relevant global rows: `wire_contracts.yaml` contracts for `/api/public/*` and portal routes used by embedded login; `cross_unit_state.yaml` flows where `public-site` participates.
- Completion evidence: paths read; preserved public route/form/content behavior; unresolved API contracts; browser evidence if the page is changed.

### Unit: `client-portal`

- External trigger: `GET /portal/`.
- Must read:
  - `units/client-portal/behavior.yaml` — verification/approval gating, customer-scoped reads, quote decisions and document access.
  - `units/client-portal/bindings.yaml` — hash states, bearer token and refresh-cookie behavior.
  - `units/client-portal/unit_decomposition.yaml` — advisory onboarding/workspace candidates only (`commit: false`).
- Relevant global rows: `wire_contracts.yaml` portal contracts; `cross_unit_state.yaml` where `client-portal` is writer or reader; `data-model.md` portal user, customer, RLS and invoice/document rules.
- Completion evidence: paths read; preserved verification and account lifecycle; preserved client isolation; unresolved contracts; browser and database evidence.

### Unit: `staff-erp`

- External trigger: `GET /erp`.
- Must read:
  - `units/staff-erp/behavior.yaml` — role-protected staff workflows and financial/operations side effects.
  - `units/staff-erp/bindings.yaml` — page navigation, JWT session, theme and responsive shell.
  - `units/staff-erp/unit_decomposition.yaml` — advisory feature-area candidates only (`commit: false`).
- Relevant global rows: `wire_contracts.yaml` staff contracts; `cross_unit_state.yaml` staff bearer-token flow; `data-model.md` role, job, CRM, quote and finance records.
- Completion evidence: paths read; implemented preserved role checks/state transitions; unresolved contracts; browser/build/runtime evidence.

### Unit: `express-application`

- External trigger: Express app routes `/api/public/*`, `/api/portal/*`, `/api/staff/*`, `/api/health`; app also serves static pages.
- Must read:
  - `units/express-application/behavior.yaml` — API side effects, role/verification branches, DB scoping and error contracts.
  - `units/express-application/bindings.yaml` — middleware, routers, validation and environment configuration.
  - `units/express-application/unit_decomposition.yaml` — advisory route-group candidates only (`commit: false`).
- Relevant global rows: all `wire_contracts.yaml` rows for `express-application`; `cross_unit_state.yaml` rows where it writes/reads auth state; `data-model.md` for table, transaction and RLS semantics; `tech-stack.md` for providers/runtime.
- Completion evidence: paths read; each touched contract/side effect preserved; unresolved or deferred provider/schema assumptions; database, API and runtime verification.

## Analysis boundaries

The four units represent the three separately served browser applications and the single exported Express application. The API is one unit because its route handlers are colocated in `src/server.js`; endpoint families and their distinct routes are recorded in `wire_contracts.yaml`. This is a current-system map, not a decision to reorganize or migrate the code.
