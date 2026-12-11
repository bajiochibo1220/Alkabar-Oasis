# Existing Technology Stack

## Runtime and language

- JavaScript ES modules (`package.json` sets `"type": "module"`).
- Node.js server runtime; the package does not declare an `engines.node` range or a runtime-version pin.
- PostgreSQL 14 or newer is documented as the database.
- Browser code is vanilla JavaScript, HTML and CSS embedded in three static HTML pages. There is no TypeScript compiler, framework bundler, or frontend build step.

## Frameworks and direct dependencies

Versions below distinguish the declared semver range from the exact version in the current lockfile.

| Dependency | Declared | Locked | Use evidenced in source |
|---|---:|---:|---|
| `argon2` | `^0.41.1` | `0.41.1` | Password hashing and verification |
| `cookie-parser` | `^1.4.7` | `1.4.7` | Portal refresh-cookie parsing |
| `cors` | `^2.8.5` | `2.8.6` | Credentialed, allow-listed CORS |
| `dotenv` | `^16.4.5` | `16.6.1` | Load local environment configuration |
| `express` | `^4.21.2` | `4.22.3` | HTTP server, API routers and static files |
| `express-rate-limit` | `^7.5.0` | `7.5.1` | Rate limits on public/authentication endpoints |
| `helmet` | `^8.0.0` | `8.3.0` | HTTP security headers and Content Security Policy |
| `jsonwebtoken` | `^9.0.2` | `9.0.3` | Separate client and staff JWTs |
| `nodemailer` | `^10.6.3` | `10.6.3` | SMTP mail delivery |
| `pg` | `^8.13.1` | `8.23.1` | PostgreSQL pool and transactions |
| `zod` | `^4.6.7` | `4.6.7` | Request payload and query validation |

The lockfile is npm lockfile version 3. Python is used only for the Playwright smoke-test script; no Python application runtime is declared.

## Integrations and configuration

- PostgreSQL through `DATABASE_URL`; README requires a Neon direct (non-pooler) URL for the documented portal transaction-local role/RLS setup.
- SMTP through `SMTP_URL` and `MAIL_FROM`.
- Twilio Verify through the account/service environment variables for required client phone verification.
- Cloudinary for private job documents and editable public-site media.
- `NOTIFY_EMAIL` receives lead/booking/quote notifications.
- `SITE_URL`, `ALLOWED_ORIGINS`, `PORT`, `NODE_ENV`, `JWT_SECRET`, and `STAFF_JWT_SECRET` configure URLs, HTTP/CORS and authentication.
- `DEEPSEEK_*` variables appear in `.env.example`/README as reserved; they are not read by `server.js` and AI behavior is not implemented.

Production startup checks require database/JWT secrets, SMTP, Twilio Verify credentials and a public HTTPS `SITE_URL`. Cloudinary is checked when media/document operations are requested. The server normalizes PostgreSQL SSL mode aliases to explicit hostname verification.

## Commands and checks

- `npm start`: `node src/server.js`
- `npm run dev`: Node watch mode for `src/server.js`
- `npm run db:schema`, `db:seed`, `db:seed-site`, `db:test`, and named `db:migrate:*` scripts call `src/dbTask.js`.
- `npm run create-admin`: `src/createAdmin.js`
- `tests/frontend_smoke.py`: Playwright browser smoke flow with a mocked API at desktop/mobile sizes. README says the original website and ERP screens passed this type of smoke test; portal and quotation flows have not been verified against a real PostgreSQL database or browser/API deployment.
- `db/test_isolation.sql`: SQL assertions/comments for portal RLS visibility and denied column/table access; the script is invoked with `npm run db:test`.

No separate lint, compile, frontend build or CI test script is defined in `package.json`.

## Deployment facts present in the repository

The documented target is Vercel, with the Express app and static pages deployed together, plus PostgreSQL on Neon. `vercel.json` rewrites `/`, `/erp`, `/portal` and `/assets/*`; `server.js` exports the Express app and skips `app.listen` when `VERCEL` is set. Vercel deployment does not execute SQL migrations; README requires schema/content setup and initial staff-admin creation before opening the site. No deployment was performed as part of this analysis.
