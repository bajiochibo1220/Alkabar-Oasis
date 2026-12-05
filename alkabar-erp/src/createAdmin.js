// Usage: ADMIN_EMAIL=you@x.com ADMIN_NAME="Your Name" ADMIN_PASSWORD='long-password' npm run create-admin
import 'dotenv/config';
import pg from 'pg';
import argon2 from 'argon2';
const { ADMIN_EMAIL, ADMIN_NAME = 'Admin', ADMIN_PASSWORD } = process.env;
if (!ADMIN_EMAIL || !ADMIN_PASSWORD || ADMIN_PASSWORD.length < 12) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (12+ chars)');
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await pool.query(
  `INSERT INTO staff_users(email,name,password_hash,role) VALUES ($1,$2,$3,'admin')
   ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, role = 'admin', active = true`,
  [ADMIN_EMAIL, ADMIN_NAME, await argon2.hash(ADMIN_PASSWORD)]);
console.log('Admin ready:', ADMIN_EMAIL);
await pool.end();
