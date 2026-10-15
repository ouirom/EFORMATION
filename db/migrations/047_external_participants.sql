-- 047_external_participants.sql
-- Dedicated management of external participants (role 'externe'):
-- Administration > Intervenants externes, time-limited access, invitations and
-- the organization's own rules for externals.
--
--   users.access_expires_at        -- end of the account's access; NULL = no limit.
--                                     Existing accounts are left NULL (no surprise lockout).
--   users.access_reminder_sent_at  -- "your access ends soon" email already sent for the
--                                     current end date (cleared whenever the date changes)
--   users.invited_at               -- when an admin invited the account by email
--   users.status                   -- two new values: 'invited' (no password chosen yet)
--                                     and 'expired' (access end date passed)
--   tenant_settings.external_*     -- Administration > Organisation > Intervenants externes
--     external_self_registration   -- starts as allow_self_registration, so nothing changes
--     external_allowed_email_domains / external_blocked_email_domains
--     external_default_access_days (90, 0 = unlimited), external_expiry_reminder_days (7, 0 = off)
--     external_require_approval    -- true: self-registered externals wait for an admin
-- Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'access_expires_at') THEN
    ALTER TABLE users ADD COLUMN access_expires_at TIMESTAMP NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'access_reminder_sent_at') THEN
    ALTER TABLE users ADD COLUMN access_reminder_sent_at TIMESTAMP NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'invited_at') THEN
    ALTER TABLE users ADD COLUMN invited_at TIMESTAMP NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'users' AND indexname = 'idx_users_access_expires_at') THEN
    CREATE INDEX idx_users_access_expires_at ON users (access_expires_at) WHERE access_expires_at IS NOT NULL;
  END IF;

  -- Status values: the original four plus 'invited' and 'expired'.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_status_check' AND pg_get_constraintdef(oid) LIKE '%expired%'
  ) THEN
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
    ALTER TABLE users ADD CONSTRAINT users_status_check
      CHECK (status IN ('pending', 'active', 'suspended', 'deactivated', 'invited', 'expired'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_self_registration') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_self_registration BOOLEAN NOT NULL DEFAULT TRUE;
    -- Same behaviour as before: the external portal used to follow allow_self_registration.
    UPDATE tenant_settings SET external_self_registration = allow_self_registration;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_allowed_email_domains') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_allowed_email_domains TEXT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_blocked_email_domains') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_blocked_email_domains TEXT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_default_access_days') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_default_access_days INT NOT NULL DEFAULT 90;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_expiry_reminder_days') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_expiry_reminder_days INT NOT NULL DEFAULT 7;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_require_approval') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_require_approval BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;
