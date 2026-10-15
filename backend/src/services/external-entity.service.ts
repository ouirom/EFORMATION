import { DatabaseService } from './database.service';
import { db, IS_PG } from '../database/db-helpers';
import { SessionService } from './session.service';
import { BadRequestError, ConflictError, NotFoundError } from '../middleware/error.middleware';
import { accessExpiredSql } from '../utils/accessExpiry';
import type { ExternalScope } from './external-participant.service';
import { ExternalReferentService, auditExternal, requireAdminScope, type Recipient } from './external-referent.service';

/**
 * Administration > Intervenants externes > Entités partenaires (migration 048):
 * the partner entities the external participants belong to (a firm, a
 * contractor, a training body...). Who may manage them is decided by
 * externalScopeFor, like the externals themselves: every query goes through
 * `scope.entityWhereSql` (on the `ee` alias).
 *
 * users.external_company is deprecated: it is kept equal to the entity's name
 * (written here on every link and rename) so older readers keep working, but
 * every read goes through `externalEntityNameSql`.
 *
 * Internal referent (migration 050, external_entities.referent_user_id): the staff
 * member who manages the entity's externals (see ExternalReferentService). Only
 * admins create, edit (referent included) and (de)activate entities; a referent
 * only reads the entities they are referent of.
 */

export type ExternalEntityStatus = 'active' | 'inactive';

/** Statuses of the externals an entity deactivation turns off. */
export const DEACTIVATABLE_STATUSES = ['active', 'invited', 'pending'];

/** The name to show for an external: their entity's, else the legacy free-text company. */
export function externalEntityNameSql(userAlias: string): string {
  return `COALESCE((SELECT xen.name FROM external_entities xen WHERE xen.id = ${userAlias}.external_entity_id), ${userAlias}.external_company)`;
}

/** Trimmed name with inner whitespace collapsed (the comparison key is its lowercase). */
export function normalizeEntityName(name: string): string {
  return String(name ?? '').trim().replace(/\s+/g, ' ');
}

export interface EntityInput {
  name?: string;
  type?: string | null;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  contractReference?: string | null;
  notes?: string | null;
  /** Internal referent (users.id of an eligible staff member), null = none. */
  referentUserId?: number | null;
}

interface EntityRow {
  id: number;
  tenant_id: number;
  name: string;
  type: string | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  contract_reference: string | null;
  notes: string | null;
  status: ExternalEntityStatus;
  referent_user_id: number | null;
  referent_name: string | null;
  referent_email: string | null;
  referent_role: string | null;
  created_at: Date;
  updated_at: Date;
}

const ENTITY_COLUMNS = `ee.id, ee.tenant_id, ee.name, ee.type, ee.contact_name, ee.contact_email, ee.contact_phone,
  ee.contract_reference, ee.notes, ee.status, ee.created_at, ee.updated_at, ee.referent_user_id,
  (SELECT xru.display_name FROM users xru WHERE xru.id = ee.referent_user_id) AS referent_name,
  (SELECT xru.email FROM users xru WHERE xru.id = ee.referent_user_id) AS referent_email,
  (SELECT xru.role FROM users xru WHERE xru.id = ee.referent_user_id) AS referent_role`;

/** Externals of each entity, by state (the counts of the list and of the deactivation prompt). */
const COUNTS_SQL = `SELECT u.external_entity_id AS entity_id,
    SUM(CASE WHEN u.status = 'active' AND NOT (${accessExpiredSql('u')} = 1) THEN 1 ELSE 0 END) AS active_count,
    SUM(CASE WHEN u.status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
    SUM(CASE WHEN u.status = 'invited' THEN 1 ELSE 0 END) AS invited_count,
    SUM(CASE WHEN u.status = 'expired' OR (u.status = 'active' AND ${accessExpiredSql('u')} = 1) THEN 1 ELSE 0 END) AS expired_count,
    SUM(CASE WHEN u.status IN ('deactivated', 'suspended') THEN 1 ELSE 0 END) AS deactivated_count,
    COUNT(*) AS total_count
  FROM users u
  WHERE u.tenant_id = @tenantId AND u.role = 'externe' AND u.deleted_at IS NULL AND u.external_entity_id IS NOT NULL
  GROUP BY u.external_entity_id`;

function toDto(row: EntityRow & Record<string, any>) {
  const n = (v: unknown) => Number(v) || 0;
  return {
    id: Number(row.id),
    name: row.name,
    type: row.type,
    contactName: row.contact_name,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    contractReference: row.contract_reference,
    notes: row.notes,
    status: row.status,
    referent: row.referent_user_id
      ? { id: Number(row.referent_user_id), displayName: row.referent_name ?? null, email: row.referent_email ?? null, role: row.referent_role ?? null }
      : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    counts:
      row.total_count === undefined
        ? undefined
        : {
            active: n(row.active_count),
            pending: n(row.pending_count),
            invited: n(row.invited_count),
            expired: n(row.expired_count),
            deactivated: n(row.deactivated_count),
            total: n(row.total_count),
          },
  };
}

const clean = (v: string | null | undefined) => {
  const t = typeof v === 'string' ? v.trim() : '';
  return t ? t : null;
};

const FIELD_COLUMNS: Record<Exclude<keyof EntityInput, 'name' | 'referentUserId'>, string> = {
  type: 'type',
  contactName: 'contact_name',
  contactEmail: 'contact_email',
  contactPhone: 'contact_phone',
  contractReference: 'contract_reference',
  notes: 'notes',
};

export class ExternalEntityService {
  /** One entity of the scope (not deleted), or 404. */
  static async load(scope: ExternalScope, id: number): Promise<EntityRow> {
    const rows = await DatabaseService.query<EntityRow>(
      `SELECT ${ENTITY_COLUMNS} FROM external_entities ee
       WHERE ee.id = @id AND ee.tenant_id = @tenantId AND ee.deleted_at IS NULL ${scope.entityWhereSql}`,
      { ...scope.params, id, tenantId: scope.tenantId }
    );
    if (!rows[0]) throw NotFoundError('Partner entity');
    return rows[0];
  }

  /** An entity externals can be linked to (active), or 400 ENTITY_INACTIVE / 404. */
  static async loadActive(scope: ExternalScope, id: number): Promise<EntityRow> {
    const row = await this.load(scope, id);
    if (row.status !== 'active') {
      throw BadRequestError('This partner entity is deactivated', 'ENTITY_INACTIVE');
    }
    return row;
  }

  static async list(scope: ExternalScope, query: { search?: string; status?: ExternalEntityStatus | 'all' } = {}) {
    const params: Record<string, unknown> = { ...scope.params, tenantId: scope.tenantId };
    let where = `WHERE ee.tenant_id = @tenantId AND ee.deleted_at IS NULL ${scope.entityWhereSql}`;
    if (query.status && query.status !== 'all') {
      where += ' AND ee.status = @status';
      params.status = query.status;
    }
    if (query.search?.trim()) {
      where += ' AND (LOWER(ee.name) LIKE @search OR LOWER(COALESCE(ee.type, \'\')) LIKE @search OR LOWER(COALESCE(ee.contact_name, \'\')) LIKE @search)';
      params.search = `%${query.search.trim().toLowerCase()}%`;
    }
    const rows = await DatabaseService.query<any>(
      `SELECT ${ENTITY_COLUMNS},
              COALESCE(c.active_count, 0) AS active_count, COALESCE(c.pending_count, 0) AS pending_count,
              COALESCE(c.invited_count, 0) AS invited_count, COALESCE(c.expired_count, 0) AS expired_count,
              COALESCE(c.deactivated_count, 0) AS deactivated_count, COALESCE(c.total_count, 0) AS total_count
       FROM external_entities ee
       LEFT JOIN (${COUNTS_SQL}) c ON c.entity_id = ee.id
       ${where}
       ORDER BY CASE WHEN ee.status = 'active' THEN 0 ELSE 1 END, LOWER(ee.name)`,
      params
    );
    return rows.map(toDto);
  }

  /** The entity, its externals (with progress) and the certificates they earned. */
  static async get(scope: ExternalScope, id: number) {
    const row = await this.load(scope, id);
    const params = { id, tenantId: scope.tenantId };
    const [counts, externals, certificates] = await Promise.all([
      DatabaseService.query<any>(`SELECT * FROM (${COUNTS_SQL}) c WHERE c.entity_id = @id`, params),
      DatabaseService.query<any>(
        `SELECT u.id, u.display_name, u.email, u.status, u.access_expires_at, u.last_login_at,
                ${accessExpiredSql('u')} AS access_expired,
                COALESCE(ep.courses_enrolled, 0) AS courses_enrolled,
                COALESCE(ep.courses_completed, 0) AS courses_completed,
                COALESCE(ep.average_progress, 0) AS average_progress,
                COALESCE(cc.certificates, 0) AS certificates
         FROM users u
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS courses_enrolled,
                  SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS courses_completed,
                  AVG(COALESCE(progress_percent, 0)) AS average_progress
           FROM enrollments WHERE tenant_id = @tenantId GROUP BY user_id
         ) ep ON ep.user_id = u.id
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS certificates FROM certificates
           WHERE tenant_id = @tenantId AND revoked_at IS NULL GROUP BY user_id
         ) cc ON cc.user_id = u.id
         WHERE u.tenant_id = @tenantId AND u.role = 'externe' AND u.deleted_at IS NULL AND u.external_entity_id = @id
         ORDER BY u.display_name`,
        params
      ),
      DatabaseService.query<any>(
        `SELECT ce.id, ce.serial, ce.issued_at, ce.expires_at, u.id AS user_id, u.display_name, co.title AS course_title
         FROM certificates ce
         JOIN users u ON u.id = ce.user_id
         LEFT JOIN courses co ON co.id = ce.course_id
         WHERE ce.tenant_id = @tenantId AND ce.revoked_at IS NULL AND u.external_entity_id = @id AND u.role = 'externe'
         ORDER BY ce.issued_at DESC`,
        params
      ),
    ]);
    return {
      ...toDto({ ...row, ...(counts[0] ?? { total_count: 0 }) }),
      externals: externals.map((u) => ({
        id: Number(u.id),
        displayName: u.display_name,
        email: u.email,
        status: u.status,
        accessExpiresAt: u.access_expires_at,
        accessExpired: Number(u.access_expired) === 1,
        lastLoginAt: u.last_login_at,
        certificates: Number(u.certificates) || 0,
        progress: {
          enrolled: Number(u.courses_enrolled) || 0,
          completed: Number(u.courses_completed) || 0,
          averagePercent: Math.round(Number(u.average_progress) || 0),
        },
      })),
      certificates: certificates.map((c) => ({
        id: Number(c.id),
        serial: c.serial,
        issuedAt: c.issued_at,
        expiresAt: c.expires_at,
        userId: Number(c.user_id),
        displayName: c.display_name,
        courseTitle: c.course_title,
      })),
    };
  }

  /** 409 ENTITY_NAME_TAKEN when another (non-deleted) entity of the organization has this name. */
  private static async assertNameFree(tenantId: number, name: string, exceptId?: number) {
    const rows = await DatabaseService.query<{ id: number }>(
      `SELECT id FROM external_entities
       WHERE tenant_id = @tenantId AND LOWER(name) = @name AND deleted_at IS NULL ${exceptId ? 'AND id <> @exceptId' : ''}`,
      { tenantId, name: name.toLowerCase(), ...(exceptId ? { exceptId } : {}) }
    );
    if (rows.length > 0) throw ConflictError('A partner entity already has this name', 'ENTITY_NAME_TAKEN');
  }

  static async create(scope: ExternalScope, actorId: number, input: EntityInput) {
    requireAdminScope(scope, 'the creation of a partner entity');
    const name = normalizeEntityName(input.name ?? '');
    if (!name) throw BadRequestError('The name is required', 'VALIDATION_ERROR');
    await this.assertNameFree(scope.tenantId, name);
    const referent = input.referentUserId ? await ExternalReferentService.assertEligible(scope.tenantId, Number(input.referentUserId)) : null;
    const columns = 'tenant_id, name, type, contact_name, contact_email, contact_phone, contract_reference, notes, status, created_by, referent_user_id';
    const values = "@tenantId, @name, @type, @contactName, @contactEmail, @contactPhone, @contractReference, @notes, 'active', @actorId, @referentUserId";
    let inserted: { id: number }[];
    try {
      inserted = await DatabaseService.query<{ id: number }>(
        IS_PG
          ? `INSERT INTO external_entities (${columns}) VALUES (${values}) RETURNING id`
          : `INSERT INTO external_entities (${columns}) OUTPUT INSERTED.id VALUES (${values})`,
        {
          tenantId: scope.tenantId,
          name,
          type: clean(input.type),
          contactName: clean(input.contactName),
          contactEmail: clean(input.contactEmail)?.toLowerCase() ?? null,
          contactPhone: clean(input.contactPhone),
          contractReference: clean(input.contractReference),
          notes: clean(input.notes),
          actorId,
          referentUserId: referent ? referent.id : null,
        }
      );
    } catch (error: any) {
      if (error?.code === '23505' || error?.number === 2627 || error?.number === 2601) {
        throw ConflictError('A partner entity already has this name', 'ENTITY_NAME_TAKEN');
      }
      throw error;
    }
    const id = Number(inserted[0].id);
    await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_CREATED', 'external_entities', id, { name });
    if (referent) {
      await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_REFERENT_CHANGED', 'external_entities', id, {
        from: null,
        to: referent.id,
        referentName: referent.display_name,
      });
      await ExternalReferentService.notifyReferentChange(scope.tenantId, name, null, referent);
    }
    return toDto(await this.load(scope, id));
  }

  /** Finds the active entity of that name, or creates it (approval of a proposed entity). */
  static async findOrCreate(scope: ExternalScope, actorId: number, rawName: string): Promise<{ id: number; name: string; created: boolean }> {
    const name = normalizeEntityName(rawName);
    if (!name) throw BadRequestError('The entity name is required', 'ENTITY_REQUIRED');
    const existing = await DatabaseService.query<EntityRow>(
      `SELECT ${ENTITY_COLUMNS} FROM external_entities ee
       WHERE ee.tenant_id = @tenantId AND LOWER(ee.name) = @name AND ee.deleted_at IS NULL ${scope.entityWhereSql}`,
      { ...scope.params, tenantId: scope.tenantId, name: name.toLowerCase() }
    );
    if (existing[0]) {
      if (existing[0].status !== 'active') throw BadRequestError('This partner entity is deactivated', 'ENTITY_INACTIVE');
      return { id: Number(existing[0].id), name: existing[0].name, created: false };
    }
    const created = await this.create(scope, actorId, { name });
    return { id: created.id, name: created.name, created: true };
  }

  static async update(scope: ExternalScope, actorId: number, id: number, input: EntityInput) {
    requireAdminScope(scope, 'changes to a partner entity');
    const row = await this.load(scope, id);
    const sets: string[] = [];
    const params: Record<string, unknown> = { id, tenantId: scope.tenantId };
    const changes: Record<string, unknown> = {};
    let renamed: string | null = null;
    if (input.name !== undefined) {
      const name = normalizeEntityName(input.name);
      if (!name) throw BadRequestError('The name is required', 'VALIDATION_ERROR');
      if (name !== row.name) {
        await this.assertNameFree(scope.tenantId, name, id);
        sets.push('name = @name');
        params.name = name;
        changes.name = { from: row.name, to: name };
        renamed = name;
      }
    }
    for (const [key, column] of Object.entries(FIELD_COLUMNS) as [Exclude<keyof EntityInput, 'name' | 'referentUserId'>, string][]) {
      if (input[key] === undefined) continue;
      let value = clean(input[key]);
      if (key === 'contactEmail' && value) value = value.toLowerCase();
      sets.push(`${column} = @${key}`);
      params[key] = value;
      changes[key] = value;
    }
    let referentChange: { from: number | null; to: number | null; name: string | null; referent: Recipient | null } | null = null;
    if (input.referentUserId !== undefined) {
      const to = input.referentUserId ? Number(input.referentUserId) : null;
      const from = row.referent_user_id ? Number(row.referent_user_id) : null;
      if (to !== from) {
        const referent = to ? await ExternalReferentService.assertEligible(scope.tenantId, to) : null;
        sets.push('referent_user_id = @referentUserId');
        params.referentUserId = to;
        changes.referentUserId = to;
        referentChange = { from, to, name: referent?.display_name ?? null, referent };
      }
    }
    if (sets.length === 0) return toDto(row);
    try {
      await DatabaseService.execute(
        `UPDATE external_entities SET ${sets.join(', ')}, updated_at = ${db.now()} WHERE id = @id AND tenant_id = @tenantId`,
        params
      );
    } catch (error: any) {
      if (error?.code === '23505' || error?.number === 2627 || error?.number === 2601) {
        throw ConflictError('A partner entity already has this name', 'ENTITY_NAME_TAKEN');
      }
      throw error;
    }
    if (renamed) {
      // Deprecated column kept in sync with the entity name.
      await DatabaseService.execute(
        `UPDATE users SET external_company = @name WHERE tenant_id = @tenantId AND external_entity_id = @id`,
        { id, tenantId: scope.tenantId, name: renamed }
      );
    }
    await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_UPDATED', 'external_entities', id, changes);
    if (referentChange) {
      await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_REFERENT_CHANGED', 'external_entities', id, {
        from: referentChange.from,
        to: referentChange.to,
        referentName: referentChange.name,
      });
      await ExternalReferentService.notifyReferentChange(scope.tenantId, renamed ?? row.name, referentChange.from, referentChange.referent);
    }
    return toDto(await this.load(scope, id));
  }

  /**
   * Deactivates the entity and every external of it that could still sign in or
   * be let in (active, invited, pending): accounts turned off, sessions closed at
   * once, invitation links invalidated. Reactivating the entity later does NOT
   * reactivate them: each one is reactivated individually.
   */
  static async deactivate(scope: ExternalScope, actorId: number, id: number) {
    requireAdminScope(scope, 'the deactivation of a partner entity');
    const row = await this.load(scope, id);
    if (row.status === 'inactive') throw BadRequestError('This partner entity is already deactivated', 'ENTITY_INACTIVE');
    await DatabaseService.execute(
      `UPDATE external_entities SET status = 'inactive', updated_at = ${db.now()} WHERE id = @id AND tenant_id = @tenantId`,
      { id, tenantId: scope.tenantId }
    );
    const statusList = DEACTIVATABLE_STATUSES.map((_, i) => `@st${i}`).join(', ');
    const statusParams = Object.fromEntries(DEACTIVATABLE_STATUSES.map((s, i) => [`st${i}`, s]));
    const people = await DatabaseService.query<{ id: number; email: string; status: string }>(
      `SELECT id, email, status FROM users
       WHERE tenant_id = @tenantId AND role = 'externe' AND deleted_at IS NULL AND external_entity_id = @id
         AND status IN (${statusList})`,
      { id, tenantId: scope.tenantId, ...statusParams }
    );
    let closedSessions = 0;
    const deactivated: number[] = [];
    for (const person of people) {
      const result = await DatabaseService.execute(
        `UPDATE users SET status = 'deactivated', is_active = ${db.bool(false)}, token_version = token_version + 1,
                updated_at = ${db.now()}
         WHERE id = @userId AND status = @from`,
        { userId: person.id, from: person.status }
      );
      if (Number(result?.rowsAffected) !== 1) continue;
      deactivated.push(Number(person.id));
      const closed = await SessionService.revokeAllForUser(Number(person.id), 'admin_force_logout');
      closedSessions += Number(closed) || 0;
      await auditExternal(scope, actorId, 'EXTERNAL_DEACTIVATED', 'users', Number(person.id), {
        from: person.status,
        closedSessions: closed,
        reason: 'entity_deactivated',
        entityId: id,
      });
    }
    await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_DEACTIVATED', 'external_entities', id, {
      name: row.name,
      deactivatedExternals: deactivated.length,
      closedSessions,
    });
    return { deactivatedExternals: deactivated.length, closedSessions };
  }

  /** Reactivates the entity only: its externals stay deactivated until reactivated one by one. */
  static async reactivate(scope: ExternalScope, actorId: number, id: number) {
    requireAdminScope(scope, 'the reactivation of a partner entity');
    const row = await this.load(scope, id);
    if (row.status === 'active') throw BadRequestError('This partner entity is already active', 'ENTITY_ACTIVE');
    await DatabaseService.execute(
      `UPDATE external_entities SET status = 'active', updated_at = ${db.now()} WHERE id = @id AND tenant_id = @tenantId`,
      { id, tenantId: scope.tenantId }
    );
    await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_REACTIVATED', 'external_entities', id, { name: row.name });
    return toDto(await this.load(scope, id));
  }

  /**
   * Public (registration form): ids and names of the organization's ACTIVE
   * entities, nothing else (no contacts, no counts).
   */
  static async publicList(tenantId: number): Promise<{ id: number; name: string }[]> {
    const rows = await DatabaseService.query<{ id: number; name: string }>(
      `SELECT id, name FROM external_entities
       WHERE tenant_id = @tenantId AND status = 'active' AND deleted_at IS NULL
       ORDER BY LOWER(name)`,
      { tenantId }
    );
    return rows.map((r) => ({ id: Number(r.id), name: r.name }));
  }

  /** Registration: the active entity with this id in this organization, or null. */
  static async findActiveForRegistration(tenantId: number, id: number): Promise<{ id: number; name: string } | null> {
    const rows = await DatabaseService.query<{ id: number; name: string }>(
      `SELECT id, name FROM external_entities WHERE id = @id AND tenant_id = @tenantId AND status = 'active' AND deleted_at IS NULL`,
      { id, tenantId }
    );
    return rows[0] ? { id: Number(rows[0].id), name: rows[0].name } : null;
  }

  /** Registration: the active entity with this name (case-insensitive), or null. */
  static async findActiveByName(tenantId: number, rawName: string): Promise<{ id: number; name: string } | null> {
    const name = normalizeEntityName(rawName);
    if (!name) return null;
    const rows = await DatabaseService.query<{ id: number; name: string }>(
      `SELECT id, name FROM external_entities
       WHERE tenant_id = @tenantId AND LOWER(name) = @name AND status = 'active' AND deleted_at IS NULL`,
      { tenantId, name: name.toLowerCase() }
    );
    return rows[0] ? { id: Number(rows[0].id), name: rows[0].name } : null;
  }
}
