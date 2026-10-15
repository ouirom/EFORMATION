-- 048_external_entities.sql
-- Partner entities (« Entités partenaires ») of the external participants
-- (role 'externe'): Administration > Intervenants externes > Entités partenaires.
--
--   external_entities                     -- one row per partner entity of an organization
--     name (unique per tenant, case-insensitive, among non-deleted rows), type (free text:
--     cabinet, prestataire, partenaire, organisme de formation...), contact name/email/phone,
--     contract reference, notes, status active/inactive, soft delete (deleted_at).
--     A later phase adds the internal referent (referent_user_id) to this table.
--   users.external_entity_id              -- the entity an external belongs to (NULL = none yet)
--   users.external_entity_proposal        -- name typed in « Mon entité n'est pas dans la liste »
--                                            on /external/register, until an admin links or
--                                            creates the entity (cleared then)
--   users.external_company                -- DEPRECATED, kept in sync with the entity name so
--                                            older readers keep working
--   tenant_settings.external_allow_entity_proposal -- true: the registration form offers
--                                            « Mon entité n'est pas dans la liste »
--
-- Data migration: one entity per distinct non-empty users.external_company of the
-- organization's non-deleted externals (trimmed, case-insensitive), and those externals
-- are linked to it. Pending requests are NOT turned into entities (that would publish an
-- unapproved name in the registration list): their company becomes a proposal instead.
-- Idempotent: safe to re-run.

CREATE TABLE IF NOT EXISTS external_entities (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id),
  name VARCHAR(200) NOT NULL,
  type VARCHAR(100) NULL,
  contact_name VARCHAR(200) NULL,
  contact_email VARCHAR(255) NULL,
  contact_phone VARCHAR(30) NULL,
  contract_reference VARCHAR(100) NULL,
  notes TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  created_by BIGINT NULL REFERENCES users(id),
  created_at TIMESTAMP NOT NULL DEFAULT (now() at time zone 'utc'),
  updated_at TIMESTAMP NOT NULL DEFAULT (now() at time zone 'utc'),
  deleted_at TIMESTAMP NULL,
  CONSTRAINT external_entities_status_check CHECK (status IN ('active', 'inactive'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_external_entities_tenant_name
  ON external_entities (tenant_id, LOWER(name)) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_external_entities_tenant_status ON external_entities (tenant_id, status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'external_entity_id') THEN
    ALTER TABLE users ADD COLUMN external_entity_id BIGINT NULL REFERENCES external_entities(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE tablename = 'users' AND indexname = 'idx_users_external_entity_id') THEN
    CREATE INDEX idx_users_external_entity_id ON users (external_entity_id) WHERE external_entity_id IS NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'external_entity_proposal') THEN
    ALTER TABLE users ADD COLUMN external_entity_proposal VARCHAR(200) NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'tenant_settings' AND column_name = 'external_allow_entity_proposal') THEN
    ALTER TABLE tenant_settings ADD COLUMN external_allow_entity_proposal BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- One entity per distinct company (first spelling met, by user id), non-pending externals only.
INSERT INTO external_entities (tenant_id, name)
SELECT DISTINCT ON (u.tenant_id, LOWER(TRIM(u.external_company))) u.tenant_id, TRIM(u.external_company)
FROM users u
WHERE u.role = 'externe' AND u.deleted_at IS NULL AND u.status <> 'pending'
  AND u.external_company IS NOT NULL AND TRIM(u.external_company) <> ''
  AND NOT EXISTS (
    SELECT 1 FROM external_entities ee
    WHERE ee.tenant_id = u.tenant_id AND LOWER(ee.name) = LOWER(TRIM(u.external_company)) AND ee.deleted_at IS NULL
  )
ORDER BY u.tenant_id, LOWER(TRIM(u.external_company)), u.id;

-- Link every external (pending included) whose company now matches an entity.
UPDATE users u
SET external_entity_id = ee.id, external_company = ee.name, external_entity_proposal = NULL
FROM external_entities ee
WHERE u.role = 'externe' AND u.deleted_at IS NULL AND u.external_entity_id IS NULL
  AND u.external_company IS NOT NULL
  AND ee.tenant_id = u.tenant_id AND ee.deleted_at IS NULL
  AND LOWER(ee.name) = LOWER(TRIM(u.external_company));

-- Pending requests whose company matches no entity: it becomes their proposal.
UPDATE users
SET external_entity_proposal = TRIM(external_company)
WHERE role = 'externe' AND deleted_at IS NULL AND status = 'pending'
  AND external_entity_id IS NULL AND external_entity_proposal IS NULL
  AND external_company IS NOT NULL AND TRIM(external_company) <> '';
