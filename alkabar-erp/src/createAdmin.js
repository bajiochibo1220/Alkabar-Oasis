// Usage: ADMIN_EMAIL=you@example.com ADMIN_NAME="Your Name" ADMIN_PASSWORD='long-password' npm run create-admin
import "dotenv/config";
import argon2 from "argon2";
import pg from "pg";

const {
  ADMIN_EMAIL,
  ADMIN_NAME = "Admin",
  ADMIN_PASSWORD,
  DATABASE_URL,
} = process.env;

async function createAdmin() {
  if (!DATABASE_URL) {
    throw new Error("Set DATABASE_URL in .env");
  }

  if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ characters)");
  }

  const pool = new pg.Pool({ connectionString: DATABASE_URL });

  try {
    const passwordHash = await argon2.hash(ADMIN_PASSWORD);

    // Re-running this command intentionally restores the selected account's
    // admin role and updates its password.
    const result = await pool.query(
      `
        INSERT INTO staff_users (email, name, password_hash, role)
        VALUES ($1, $2, $3, 'admin')
        ON CONFLICT (email) DO UPDATE
        SET name = EXCLUDED.name,
            password_hash = EXCLUDED.password_hash,
            role = 'admin',
            active = TRUE
        RETURNING id
      `,
      [ADMIN_EMAIL, ADMIN_NAME, passwordHash],
    );
    const rbac = await pool.query("SELECT to_regclass('staff_user_roles') AS table_name");
    if (rbac.rows[0].table_name) {
      await pool.query(
        `INSERT INTO staff_user_roles(staff_user_id,role_key)
         VALUES ($1,'admin') ON CONFLICT DO NOTHING`,
        [result.rows[0].id],
      );
    }
    await pool.query(
      `INSERT INTO audit_logs(actor_type,action,target,meta)
       VALUES ('system','staff_user.bootstrap',$1,'{"source":"create-admin CLI"}'::jsonb)`,
      [result.rows[0].id],
    );

    console.log("Admin ready:", ADMIN_EMAIL);
  } finally {
    await pool.end();
  }
}

await createAdmin();
