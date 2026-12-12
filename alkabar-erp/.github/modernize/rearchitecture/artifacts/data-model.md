# Existing Data Model

Source of truth inspected: `alkabar-erp/db/schema.sql`; the 11 ordered SQL migrations describe upgrades for existing installations. PostgreSQL 14+ is specified. UUIDs are generally generated with `pgcrypto`; `citext` is used for case-insensitive email.

## Entities and columns

`PK` and `FK` identify primary/foreign keys. Columns below reflect the schema as declared; nullable/required details follow the SQL definitions.

| Table | Columns |
|---|---|
| `milestone_stages` | `code smallint PK`, `name text NOT NULL` |
| `entities` | `id uuid PK`, `code text UNIQUE NOT NULL`, `name text NOT NULL`, `role entity_role NOT NULL`, `country`, `tin`, `contact_name`, `email citext`, `phone`, `currency text NOT NULL`, `credit_limit numeric(14,2) NOT NULL`, `active boolean NOT NULL`, `created_at timestamptz NOT NULL` |
| `staff_users` | `id uuid PK`, `email citext UNIQUE NOT NULL`, `name text NOT NULL`, `password_hash text NOT NULL`, `role staff_role NOT NULL`, `active boolean NOT NULL`, `failed_logins int NOT NULL`, `locked_until timestamptz`, `created_at timestamptz NOT NULL` |
| `portal_users` | `id uuid PK`, `email citext UNIQUE NOT NULL`, `name text NOT NULL`, `phone`, `company_requested`, `client_type_requested`, `terms_accepted_at timestamptz`, `password_hash text NOT NULL`, `entity_id uuid FK entities`, `status portal_status NOT NULL`, `email_verified_at timestamptz`, `phone_verified_at timestamptz`, `failed_logins int NOT NULL`, `locked_until timestamptz`, `approved_by uuid FK staff_users`, `created_at timestamptz NOT NULL` |
| `email_tokens` | `id uuid PK`, `portal_user_id uuid FK portal_users ON DELETE CASCADE`, `purpose text`, `token_hash text UNIQUE NOT NULL`, `expires_at timestamptz NOT NULL`, `used_at timestamptz`; `purpose` is `verify` or `reset` |
| `refresh_tokens` | `id uuid PK`, `portal_user_id uuid FK portal_users ON DELETE CASCADE`, `token_hash text UNIQUE NOT NULL`, `expires_at timestamptz NOT NULL`, `revoked_at timestamptz` |
| `file_counters` | `file_type file_type`, `year int`, `last int NOT NULL`; composite PK `(file_type, year)` |
| `job_files` | `id uuid PK`, `ref text UNIQUE NOT NULL`, `file_type file_type NOT NULL`, `bl_no`, `customer_id uuid FK entities NOT NULL`, `shipper_id uuid FK entities`, `receiver_id uuid FK entities`, `route text NOT NULL`, `carrier`, `vessel`, `commodity`, `workflow text NOT NULL`, `clerk_id uuid FK staff_users`, `stage smallint FK milestone_stages`, `status text`, `eta date`, `opened_at timestamptz NOT NULL`, `quote_id uuid UNIQUE FK quotes` |
| `work_orders` | `id uuid PK`, `file_id uuid FK job_files ON DELETE CASCADE`, `wo_no text NOT NULL`, `container_no`, `size_type`, `stage smallint FK milestone_stages`, `next_action` |
| `tracking_events` | `id uuid PK`, `file_id uuid FK job_files ON DELETE CASCADE`, `stage smallint FK milestone_stages`, `public_note`, `internal_note`, `visible_to_client boolean NOT NULL`, `occurred_at timestamptz NOT NULL`, `created_by uuid FK staff_users` |
| `trips` | `id uuid PK`, `file_id uuid FK job_files ON DELETE CASCADE`, `truck_plate text NOT NULL`, `trailer_plate`, `driver_name`, `driver_phone`, `status text NOT NULL`, `last_location_text`, `last_lat numeric(9,6)`, `last_lng numeric(9,6)`, `progress_pct smallint NOT NULL`, `last_ping_at timestamptz`, `eta date` |
| `documents` | `id uuid PK`, `file_id uuid FK job_files ON DELETE CASCADE`, `kind text NOT NULL`, `filename text NOT NULL`, `storage_key text NOT NULL`, `storage_provider text NOT NULL`, `storage_resource_type text NOT NULL`, `storage_format`, `storage_version bigint`, `visible_to_client boolean NOT NULL`, `uploaded_by uuid FK staff_users`, `created_at timestamptz NOT NULL` |
| `cost_lines` | `id uuid PK`, `file_id uuid FK job_files ON DELETE CASCADE`, `kind text NOT NULL` (`estimate`/`actual`), `account_type text NOT NULL` (`income`/`expense`/`disbursement`), `account_name text NOT NULL`, `rate numeric(14,2) NOT NULL`, `qty numeric(10,2) NOT NULL`, `approved boolean NOT NULL` |
| `invoices` | `id uuid PK`, `number text UNIQUE NOT NULL`, `file_id uuid FK job_files`, `customer_id uuid FK entities NOT NULL`, `amount numeric(14,2) NOT NULL`, `currency text NOT NULL`, `due_date date`, `status text NOT NULL` (`draft`/`issued`/`paid`/`overdue`/`void`), `issued_at timestamptz` |
| `site_settings` | `key text PK`, `value text NOT NULL`, `updated_at timestamptz NOT NULL` |
| `services` | `id uuid PK`, `title text NOT NULL`, `summary text NOT NULL`, `details text NOT NULL`, `sort int NOT NULL`, `active boolean NOT NULL` |
| `site_media` | `id uuid PK`, `title text NOT NULL`, `alt_text text NOT NULL`, `slot text UNIQUE`, `asset_type text NOT NULL` (`image`/`video`), `public_id text UNIQUE NOT NULL`, `secure_url text NOT NULL`, `format text NOT NULL`, `version bigint NOT NULL`, `sort int NOT NULL`, `uploaded_by uuid FK staff_users`, `created_at timestamptz NOT NULL` |
| `quotes` | `id uuid PK`, `number text UNIQUE NOT NULL`, `customer_id uuid FK entities NOT NULL`, `requested_by uuid FK portal_users`, `service_id uuid FK services`, `file_type file_type NOT NULL`, `origin text NOT NULL`, `destination text NOT NULL`, `commodity`, `details`, `status quote_status NOT NULL`, `currency`, `valid_until date`, `notes`, `created_at timestamptz NOT NULL`, `sent_at`, `responded_at`, `converted_at` |
| `quote_lines` | `id uuid PK`, `quote_id uuid FK quotes ON DELETE CASCADE`, `description text NOT NULL`, `qty numeric(10,2) NOT NULL`, `rate numeric(14,2) NOT NULL`, `sort int NOT NULL` |
| `leads` | `id uuid PK`, `public_ref text UNIQUE`, `company`, `contact`, `email`, `phone`, `message`, `estimated_value numeric(14,2) NOT NULL`, `assigned_to uuid FK staff_users`, `source text NOT NULL`, `status text NOT NULL`, `created_at timestamptz NOT NULL` |
| `audit_logs` | `id bigserial PK`, `actor_type text NOT NULL`, `actor_id uuid`, `action text NOT NULL`, `target`, `meta jsonb`, `at timestamptz NOT NULL` |

Enums: `staff_role` (`admin`, `ops_manager`, `clerk`, `finance`); `entity_role` (customer, shipper, receiver, carrier, transporter, bond/clearing agent, bank, authority, other); `file_type` (`IM`, `EX`, `TRANSIT`, `TRANS`, `TRANSPORT`); `portal_status` (`pending`, `active`, `suspended`); `quote_status` (`requested`, `sent`, `accepted`, `declined`, `converted`, `expired`).

## Relationships and operational rules

- One customer entity can own many job files, invoices and quotes. A portal user is attached to one entity after approval; an active portal account must have an `entity_id`.
- A job file has many work orders, tracking events, trips, documents and cost lines. A quote may convert into at most one job file through unique `job_files.quote_id`.
- A quote has many quote lines. An entity's `role` distinguishes customers, carriers, transporters and other business parties.
- File milestone stages are codes 0–6, from `File opened` to `Delivered`. `next_file_ref(file_type)` increments the year/type counter and produces the `AO-<type>/<year>/<sequence>` reference.
- A `cost_line` amount is derived in application queries as `rate * qty`; estimates and actuals are separate rows. Invoices are customer-linked and may optionally reference a job.
- `site_settings` stores keyed content; `services` stores editable service cards; `site_media.slot` is unique for named placements and nullable for gallery items.
- Public bookings and general inquiries are rows in `leads`; booking references are public references on those rows. `lead_ref_seq` is introduced by migration 008.
- Other sequences: `entity_seq`, `invoice_seq`, `quote_seq`.

## Portal visibility boundary

The schema grants `portal_ro` read access only to selected columns and enables row-level security on job files, work orders, tracking events, trips, documents, invoices, quotes and quote lines. The API sets a transaction-local database role and `app.customer_id` derived from the authenticated portal user's database record. Policies scope child rows through visible job files; hidden tracking events/documents are excluded; invoices expose only `issued`, `paid` and `overdue` statuses. `cost_lines`, staff credentials, leads and audit logs are not granted to the portal role. `internal_note` is not granted.

Transactions are explicit in portal-scoped reads, password reset, email-token issuance, milestone updates, quote offer/conversion, estimate approval and website settings updates. The database test SQL documents expected cross-customer isolation and prohibited reads.
