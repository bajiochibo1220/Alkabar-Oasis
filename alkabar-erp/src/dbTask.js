import "dotenv/config";
import pg from "pg";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Keep the CLI task names explicit so production migrations cannot be confused
// with development-only sample data.
const tasks = {
  schema: "db/schema.sql",
  seed: "db/seed.sql",
  "seed-quotes": "db/seed_quotes.sql",
  "seed-site": "db/seed_site.sql",
  test: "db/test_isolation.sql",
  "migrate:portal": "db/migrations/001_portal_registration.sql",
  "migrate:quotes": "db/migrations/002_quotes.sql",
  "migrate:cloudinary": "db/migrations/003_cloudinary_documents.sql",
  "migrate:erp": "db/migrations/004_erp_workflows.sql",
  "migrate:social-services": "db/migrations/005_social_service_details.sql",
  "migrate:homepage": "db/migrations/006_homepage_copy.sql",
  "migrate:depot-site": "db/migrations/007_container_depot_site.sql",
  "migrate:public-bookings": "db/migrations/008_public_booking_requests.sql",
  "migrate:site-media-security": "db/migrations/009_phone_verification_and_site_media.sql",
  "migrate:editable-site": "db/migrations/010_editable_site_defaults.sql",
  "migrate:company-introduction": "db/migrations/011_company_introduction.sql",
  "migrate:excel-workbooks": "db/migrations/012_staff_workbooks.sql",
  "migrate:excel-grid": "db/migrations/013_excel_grid_defaults.sql",
  "migrate:remove-termcotank": "db/migrations/015_remove_termcotank.sql",
  "migrate:transport-file-type": "db/migrations/014_transport_file_type.sql",
  "migrate:admin-security": "db/migrations/016_admin_security.sql",
  "migrate:system-master-data": "db/migrations/017_system_master_data.sql",
  "migrate:operations": "db/migrations/018_operations_management.sql",
  "migrate:crm-portal": "db/migrations/019_crm_portal_preview.sql",
  "migrate:finance": "db/migrations/020_finance_foundations.sql",
  "migrate:hr": "db/migrations/021_hr.sql",
  "migrate:portal-agreements": "db/migrations/022_portal_agreements.sql",
  "migrate:event-recording-time": "db/migrations/023_event_recording_time.sql",
  "migrate:operations-delay-severity": "db/migrations/024_operations_delay_severity.sql",
  "migrate:system-entity-role-details": "db/migrations/025_system_entity_role_details.sql",
  "migrate:staff-mfa-tracking": "db/migrations/026_staff_mfa_tracking_fields.sql",
  "migrate:portal-invitation-password-setup": "db/migrations/027_portal_invitation_password_setup.sql",
  "migrate:portal-preview-job-file-access": "db/migrations/028_portal_preview_job_file_access.sql",
  "migrate:trip-transporter": "db/migrations/029_trip_transporter.sql",
  "migrate:alkabar-website-branding": "db/migrations/030_alkabar_website_branding.sql",
};
const task = process.argv[2];
if (!tasks[task])
  throw new Error(`Unknown database task: ${task || "(missing)"}`);
if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in .env");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  // Each schema, seed, or migration file is a single PostgreSQL task.
  let sql = await readFile(path.join(root, tasks[task]), "utf8");
  if (task === "schema") {
    sql += `\n${await readFile(path.join(root, tasks["migrate:admin-security"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:system-master-data"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:operations"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:crm-portal"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:finance"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:hr"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:portal-agreements"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:event-recording-time"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:operations-delay-severity"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:system-entity-role-details"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:staff-mfa-tracking"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:portal-invitation-password-setup"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:portal-preview-job-file-access"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:trip-transporter"]), "utf8")}`;
    sql += `\n${await readFile(path.join(root, tasks["migrate:alkabar-website-branding"]), "utf8")}`;
  }
  const quoteSeed =
    task === "seed"
      ? await readFile(path.join(root, tasks["seed-quotes"]), "utf8")
      : "";
  await pool.query(`${sql}\n${quoteSeed}`);
  console.log(`Database task completed: ${task}`);
} catch (error) {
  console.error(`Database task failed (${task}): ${error.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
