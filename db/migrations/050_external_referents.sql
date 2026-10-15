-- 050_external_referents.sql
-- Internal referent per partner entity (Administration > Intervenants externes > Entités partenaires).
--
--   external_entities.referent_user_id  -- the staff member (admin, director, manager or supervisor;
--                                          never an external, an intern or an agent) who manages the
--                                          externals of this entity: approves/rejects their requests,
--                                          invites them, extends their access (capped), deactivates or
--                                          reactivates them, and receives their notifications (new
--                                          requests, expiry reminders, overdue assignments).
--                                          NULL = no referent (admins handle the entity).
--                                          ON DELETE SET NULL: a hard-deleted user frees the entity.
-- Idempotent: safe to re-run.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'external_entities' AND column_name = 'referent_user_id') THEN
    ALTER TABLE external_entities ADD COLUMN referent_user_id BIGINT NULL REFERENCES users(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'external_entities' AND indexname = 'ix_external_entities_referent') THEN
    CREATE INDEX ix_external_entities_referent ON external_entities (referent_user_id) WHERE referent_user_id IS NOT NULL;
  END IF;
END $$;
