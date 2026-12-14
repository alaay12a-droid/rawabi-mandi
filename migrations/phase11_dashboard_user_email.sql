-- Phase 11: optional e-mail per dashboard user, used ONLY for account recovery (verification code by e-mail).
-- Additive and idempotent. Run it manually, once, BEFORE deploying the code that reads the column, after a backup:
--   pg_dump "$DATABASE_URL" -Fc > backup-before-phase11.dump
-- It does not touch any other table and does not change existing rows (the new column is NULL for everybody until an admin sets it).

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.dashboard_users') IS NULL THEN
    RAISE EXCEPTION 'dashboard_users is missing: this is not the Rawabi database';
  END IF;
END $$;

ALTER TABLE dashboard_users ADD COLUMN IF NOT EXISTS email TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS dashboard_users_email_uq ON dashboard_users (lower(email)) WHERE email IS NOT NULL;

COMMIT;

-- ROLLBACK (only if explicitly approved; the code must be rolled back first):
-- DROP INDEX IF EXISTS dashboard_users_email_uq;
-- ALTER TABLE dashboard_users DROP COLUMN IF EXISTS email;
