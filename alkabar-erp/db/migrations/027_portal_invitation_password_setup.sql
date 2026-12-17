ALTER TABLE portal_users
  ADD COLUMN IF NOT EXISTS password_setup_pending boolean NOT NULL DEFAULT false;
