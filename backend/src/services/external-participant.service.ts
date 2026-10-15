import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { DatabaseService } from './database.service';
import { db, IS_PG } from '../database/db-helpers';
import { AuditService } from './audit.service';
import { NotificationService } from './notification.service';
import { TenantSettingsService } from './tenant-settings.service';
import { SessionService } from './session.service';
import { AuthService } from './auth.service';
import { logger } from '../utils/logger';
import { accessExpiredSql, formatAccessDate } from '../utils/accessExpiry';
import { ExternalEntityService, externalEntityNameSql } from './external-entity.service';
import {
  ExternalReferentService,
  Recipient,
  auditExternal,
  requireAdminScope,
  dayFromToday,
  externalsPageUrl,
  isReferentRole,
  referentMaxDays,
} from './external-referent.service';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../middleware/error.middleware';
import type { UserPayload } from '../middleware/auth.middleware';

/**
 * Administration > Intervenants externes: the external participants (role
 * 'externe') of an organization -- access requests, invitations, time-limited
 * access and its daily expiry job.
 *
 * Statuses used for externals (users.status, migration 047 adds the last two):
 *   pending     -- access request waiting for an admin
 *   invited     -- invited by an admin, no password chosen yet
 *   active      -- can sign in until access_expires_at (NULL = no limit)
 *   expired     -- access_expires_at passed (set by the daily job)
 *   deactivated / suspended -- turned off by an admin
 * A rejected request or a cancelled invitation is soft-deleted (deleted_at),
 * and its email freed so the person can apply or be invited again later.
 */

export type ExternalTab = 'pending' | 'invited' | 'active' | 'inactive';

export const EXTERNAL_TABS: Record<ExternalTab, string[]> = {
  pending: ['pending'],
  invited: ['invited'],
  active: ['active'],
  inactive: ['expired', 'deactivated', 'suspended'],
};

/** Signed single-use invitation link lifetime. */
export const INVITATION_TTL = '7d';
const INVITATION_TTL_DAYS = 7;

/**
 * Which externals (and partner entities) a staff member manages:
 *   admin    -- admins (and super admins acting in the organization): all of them;
 *   referent -- a director/manager/supervisor named internal referent of partner
 *               entities (migration 050): only those entities and their externals.
 *               They can't create, edit or deactivate entities, approve a request
 *               proposing a new entity, change settings, or give an access longer
 *               than the organization's default duration (see referentEndCap).
 * Every query of this service goes through `whereSql` (on the `u` alias), every
 * query of ExternalEntityService through `entityWhereSql` (on the `ee` alias),
 * both with `params`.
 */
export interface ExternalScope {
  tenantId: number;
  kind: 'admin' | 'referent';
  whereSql: string;
  entityWhereSql: string;
  params: Record<string, unknown>;
}

export function adminExternalScope(tenantId: number): ExternalScope {
  return { tenantId, kind: 'admin', whereSql: '', entityWhereSql: '', params: {} };
}

/** A referent's scope: the entities whose referent_user_id is them, and the externals linked to those. */
export function referentExternalScope(tenantId: number, referentId: number): ExternalScope {
  return {
    tenantId,
    kind: 'referent',
    whereSql: `AND u.external_entity_id IN (SELECT xrs.id FROM external_entities xrs
                 WHERE xrs.referent_user_id = @scopeReferentId AND xrs.deleted_at IS NULL)`,
    entityWhereSql: 'AND ee.referent_user_id = @scopeReferentId',
    params: { scopeReferentId: referentId },
  };
}

export async function externalScopeFor(user: UserPayload | undefined): Promise<ExternalScope> {
  if (!user) throw ForbiddenError('Authentication required');
  if (user.role === 'admin' || user.role === 'super_admin') return adminExternalScope(user.tenantId);
  if (isReferentRole(user.role) && (await ExternalReferentService.isReferent(user.id, user.tenantId))) {
    return referentExternalScope(user.tenantId, user.id);
  }
  throw ForbiddenError('Insufficient permissions to manage external participants');
}

export { requireAdminScope, auditExternal };

/**
 * Latest end date ('YYYY-MM-DD') this scope may give, or null (admins: no cap).
 * A referent may not go beyond the organization's default access duration from
 * today (REFERENT_FALLBACK_MAX_DAYS when that default is « unlimited »).
 */
export async function referentEndCap(scope: ExternalScope): Promise<string | null> {
  if (scope.kind === 'admin') return null;
  const { externalDefaultAccessDays } = await TenantSettingsService.get(scope.tenantId);
  return dayFromToday(referentMaxDays(externalDefaultAccessDays));
}

function assertWithinCap(date: string, cap: string | null) {
  if (cap && date > cap) {
    throw BadRequestError(
      `As a referent you can give an access until ${cap} at the latest; ask an administrator for longer`,
      'REFERENT_END_DATE_CAP',
      { maxDate: cap }
    );
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 'YYYY-MM-DD' (an end date picked in the admin page) -> the stored timestamp:
 * the end of that day (UTC). Throws on anything else.
 */
export function endOfDay(date: string): string {
  if (!DATE_ONLY.test(date) || Number.isNaN(new Date(`${date}T00:00:00Z`).getTime())) {
    throw BadRequestError('Invalid date (expected YYYY-MM-DD)', 'INVALID_DATE');
  }
  return `${date} 23:59:59`;
}

/** Whether 'YYYY-MM-DD' is today or later (UTC). */
export function isTodayOrLater(date: string): boolean {
  return date >= new Date().toISOString().slice(0, 10);
}

/**
 * 'YYYY-MM-DD' (UTC) reached by adding `days` to the current end while it is
 * still ahead, else to now -- the date « Prolonger de N jours » gives.
 */
export function extendedEndDay(currentEnd: Date | string | null | undefined, days: number, now = new Date()): string {
  const current = currentEnd ? new Date(currentEnd) : null;
  const from = current && !Number.isNaN(current.getTime()) && current.getTime() > now.getTime() ? current : now;
  return new Date(from.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** SQL expression of "now + days" (NULL when days is 0 = unlimited). Days are validated integers. */
function plusDaysSql(days: number, from: string = db.now()): string {
  const n = Math.trunc(Number(days) || 0);
  return n > 0 ? db.dateAdd('day', String(n), from) : 'NULL';
}

/** The account's email once it no longer holds the address (rejected / cancelled): frees it for a new request. */
function releasedEmail(userId: number): string {
  return `released-${userId}-${Date.now().toString(36)}@removed.invalid`;
}

interface ExternalRow {
  id: number;
  tenant_id: number;
  email: string;
  display_name: string;
  external_company: string | null;
  external_entity_id: number | null;
  external_entity_proposal: string | null;
  entity_name: string | null;
  entity_status: string | null;
  job_title: string | null;
  phone: string | null;
  status: string;
  is_active: boolean;
  last_login_at: Date | null;
  created_at: Date;
  invited_at: Date | null;
  access_expires_at: Date | null;
  access_expired: number;
  token_version: number;
}

const EXTERNAL_COLUMNS = `u.id, u.tenant_id, u.email, u.display_name, u.external_company, u.job_title, u.phone,
  u.external_entity_id, u.external_entity_proposal, ${externalEntityNameSql('u')} AS entity_name,
  (SELECT xes.status FROM external_entities xes WHERE xes.id = u.external_entity_id) AS entity_status,
  u.status, u.is_active, u.last_login_at, u.created_at, u.invited_at, u.access_expires_at, u.token_version,
  ${accessExpiredSql('u')} AS access_expired`;

/** Public shape of an external participant (no token_version). */
function toDto(row: ExternalRow & Record<string, any>) {
  return {
    id: Number(row.id),
    email: row.email,
    displayName: row.display_name,
    // The partner entity's name (users.external_company is deprecated).
    company: row.entity_name ?? row.external_company,
    entityId: row.external_entity_id ? Number(row.external_entity_id) : null,
    entityName: row.external_entity_id ? row.entity_name : null,
    entityStatus: row.entity_status ?? null,
    /** Name typed at registration (« Mon entité n'est pas dans la liste »), until an admin links an entity. */
    entityProposal: row.external_entity_id ? null : row.external_entity_proposal ?? null,
    // 'Défaut' is the column default, not a real job title.
    jobTitle: row.job_title && row.job_title !== 'Défaut' ? row.job_title : null,
    phone: row.phone,
    status: row.status,
    isActive: !!row.is_active,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
    invitedAt: row.invited_at,
    accessExpiresAt: row.access_expires_at,
    accessExpired: Number(row.access_expired) === 1,
    progress:
      row.courses_enrolled === undefined
        ? undefined
        : {
            enrolled: Number(row.courses_enrolled) || 0,
            completed: Number(row.courses_completed) || 0,
            averagePercent: Math.round(Number(row.average_progress) || 0),
          },
  };
}

export interface ExternalListQuery {
  tab: ExternalTab;
  search?: string;
  /** A partner entity id, or 'none' for the externals linked to none. */
  entityId?: number | 'none';
  page: number;
  limit: number;
}

export interface InviteInput {
  firstName: string;
  lastName: string;
  email: string;
  /** The partner entity (required, active). */
  entityId: number;
  jobTitle?: string | null;
  phone?: string | null;
  /** 'YYYY-MM-DD'; omitted = the organization's default duration. */
  accessEndDate?: string | null;
}

export interface UpdateInput {
  displayName?: string;
  /** Links the external to another (active) partner entity. */
  entityId?: number;
  jobTitle?: string | null;
  phone?: string | null;
  /** 'YYYY-MM-DD', or null for no limit. */
  accessEndDate?: string | null;
}

/** New end date: an explicit day, or N days added to the current end (or today if it already passed). */
export interface EndDateChoice {
  date?: string | null;
  days?: number | null;
}

export class ExternalParticipantService {
  /** One external of the scope, or 404. */
  private static async load(scope: ExternalScope, id: number): Promise<ExternalRow> {
    const rows = await DatabaseService.query<ExternalRow>(
      `SELECT ${EXTERNAL_COLUMNS} FROM users u
       WHERE u.id = @id AND u.tenant_id = @tenantId AND u.role = 'externe' AND u.deleted_at IS NULL ${scope.whereSql}`,
      { ...scope.params, id, tenantId: scope.tenantId }
    );
    if (!rows[0]) throw NotFoundError('External participant');
    return rows[0];
  }

  /**
   * What the page needs to adapt to its viewer: admin or referent, the default
   * duration and reminder delay, and the referent's latest end date.
   */
  static async access(scope: ExternalScope) {
    const { externalDefaultAccessDays, externalExpiryReminderDays } = await TenantSettingsService.get(scope.tenantId);
    return {
      kind: scope.kind,
      defaultDays: externalDefaultAccessDays,
      reminderDays: externalExpiryReminderDays,
      maxEndDate: await referentEndCap(scope),
    };
  }

  /**
   * Header of the page, within the scope: externals by tab, accesses ending
   * within the reminder delay, partner entities (active), and the courses
   * completed / certificates earned by these externals since the 1st of the
   * month (UTC).
   */
  static async stats(scope: ExternalScope) {
    const { externalExpiryReminderDays } = await TenantSettingsService.get(scope.tenantId);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const params: Record<string, unknown> = { ...scope.params, tenantId: scope.tenantId, monthStart };
    const people = `FROM users u WHERE u.tenant_id = @tenantId AND u.role = 'externe' AND u.deleted_at IS NULL ${scope.whereSql}`;
    const soonDays = Math.max(0, Math.trunc(Number(externalExpiryReminderDays) || 0));
    const [byStatus, entities, completions, certificates] = await Promise.all([
      DatabaseService.query<{ status: string; n: number; ending_soon: number }>(
        `SELECT u.status, COUNT(*) AS n,
                SUM(CASE WHEN u.status = 'active' AND u.access_expires_at IS NOT NULL AND u.access_expires_at > ${db.now()}
                          AND u.access_expires_at <= ${plusDaysSql(soonDays)} THEN 1 ELSE 0 END) AS ending_soon
         ${people} GROUP BY u.status`,
        params
      ),
      DatabaseService.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM external_entities ee
         WHERE ee.tenant_id = @tenantId AND ee.deleted_at IS NULL AND ee.status = 'active' ${scope.entityWhereSql}`,
        params
      ),
      DatabaseService.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM enrollments en
         WHERE en.tenant_id = @tenantId AND en.completed_at IS NOT NULL AND en.completed_at >= @monthStart
           AND en.user_id IN (SELECT u.id ${people})`,
        params
      ),
      DatabaseService.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM certificates ce
         WHERE ce.tenant_id = @tenantId AND ce.revoked_at IS NULL AND ce.issued_at >= @monthStart
           AND ce.user_id IN (SELECT u.id ${people})`,
        params
      ),
    ]);
    const counts: Record<ExternalTab, number> = { pending: 0, invited: 0, active: 0, inactive: 0 };
    let endingSoon = 0;
    for (const row of byStatus) {
      const tab = (Object.keys(EXTERNAL_TABS) as ExternalTab[]).find((t) => EXTERNAL_TABS[t].includes(row.status));
      if (tab) counts[tab] += Number(row.n) || 0;
      endingSoon += Number(row.ending_soon) || 0;
    }
    return {
      ...counts,
      endingSoon,
      entities: Number(entities[0]?.n) || 0,
      completionsThisMonth: Number(completions[0]?.n) || 0,
      certificatesThisMonth: Number(certificates[0]?.n) || 0,
    };
  }

  static async list(scope: ExternalScope, query: ExternalListQuery) {
    const statuses = EXTERNAL_TABS[query.tab];
    const params: Record<string, unknown> = { ...scope.params, tenantId: scope.tenantId, limit: query.limit, offset: (query.page - 1) * query.limit };
    let where = `WHERE u.tenant_id = @tenantId AND u.role = 'externe' AND u.deleted_at IS NULL ${scope.whereSql}`;
    const base = where;
    where += ` AND u.status IN (${statuses.map((_, i) => `@status${i}`).join(', ')})`;
    statuses.forEach((s, i) => (params[`status${i}`] = s));
    if (query.search?.trim()) {
      where += ' AND (LOWER(u.display_name) LIKE @search OR LOWER(u.email) LIKE @search)';
      params.search = `%${query.search.trim().toLowerCase()}%`;
    }
    if (query.entityId === 'none') {
      where += ' AND u.external_entity_id IS NULL';
    } else if (query.entityId) {
      where += ' AND u.external_entity_id = @entityId';
      params.entityId = query.entityId;
    }

    // Soonest end date first for the active ones; newest first elsewhere.
    const orderBy =
      query.tab === 'active'
        ? 'CASE WHEN u.access_expires_at IS NULL THEN 1 ELSE 0 END, u.access_expires_at, u.display_name'
        : 'u.created_at DESC';

    const [count, rows, byStatus, entities] = await Promise.all([
      DatabaseService.query<{ total: number }>(`SELECT COUNT(*) AS total FROM users u ${where}`, params),
      DatabaseService.query<any>(
        `SELECT ${EXTERNAL_COLUMNS},
                COALESCE(ep.courses_enrolled, 0) AS courses_enrolled,
                COALESCE(ep.courses_completed, 0) AS courses_completed,
                COALESCE(ep.average_progress, 0) AS average_progress
         FROM users u
         LEFT JOIN (
           SELECT user_id, COUNT(*) AS courses_enrolled,
                  SUM(CASE WHEN completed_at IS NOT NULL THEN 1 ELSE 0 END) AS courses_completed,
                  AVG(COALESCE(progress_percent, 0)) AS average_progress
           FROM enrollments WHERE tenant_id = @tenantId GROUP BY user_id
         ) ep ON ep.user_id = u.id
         ${where}
         ORDER BY ${orderBy}
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        params
      ),
      DatabaseService.query<{ status: string; n: number }>(
        `SELECT u.status, COUNT(*) AS n FROM users u ${base} GROUP BY u.status`,
        params
      ),
      // Filter options: every entity of the scope (deactivated ones too, to find their people).
      ExternalEntityService.list(scope, { status: 'all' }),
    ]);

    const counts: Record<ExternalTab, number> = { pending: 0, invited: 0, active: 0, inactive: 0 };
    for (const row of byStatus) {
      const tab = (Object.keys(EXTERNAL_TABS) as ExternalTab[]).find((t) => EXTERNAL_TABS[t].includes(row.status));
      if (tab) counts[tab] += Number(row.n) || 0;
    }

    return {
      data: rows.map(toDto),
      total: Number(count[0]?.total) || 0,
      counts,
      entities: entities.map((e) => ({ id: e.id, name: e.name, status: e.status })),
    };
  }

  /** Details: the profile plus each course followed. */
  static async get(scope: ExternalScope, id: number) {
    const row = await this.load(scope, id);
    const courses = await DatabaseService.query<any>(
      `SELECT e.course_id, c.title, e.progress_percent, e.enrolled_at, e.completed_at
       FROM enrollments e JOIN courses c ON c.id = e.course_id
       WHERE e.user_id = @id AND e.tenant_id = @tenantId
       ORDER BY e.enrolled_at DESC`,
      { id, tenantId: scope.tenantId }
    );
    return {
      ...toDto(row),
      courses: courses.map((c) => ({
        courseId: Number(c.course_id),
        title: c.title,
        progressPercent: Number(c.progress_percent) || 0,
        enrolledAt: c.enrolled_at,
        completedAt: c.completed_at,
      })),
    };
  }

  /**
   * The end date given to a newly approved/invited external: the chosen day,
   * else the organization's default. A referent's choice is capped
   * (referentEndCap), and « no default » gives them the cap instead of no limit.
   */
  private static async endDateSql(scope: ExternalScope, chosen?: string | null): Promise<{ sql: string; params: Record<string, unknown> }> {
    const cap = await referentEndCap(scope);
    if (chosen) {
      const end = endOfDay(chosen);
      assertWithinCap(chosen, cap);
      return { sql: '@accessEnd', params: { accessEnd: end } };
    }
    const { externalDefaultAccessDays } = await TenantSettingsService.get(scope.tenantId);
    const days = scope.kind === 'referent' ? referentMaxDays(externalDefaultAccessDays) : externalDefaultAccessDays;
    return { sql: plusDaysSql(days), params: {} };
  }

  /**
   * Approves pending requests (bulk). Every approved external ends up in a
   * partner entity: `entity.entityId` links them all to that (active) entity;
   * otherwise each keeps the entity they picked at registration, or -- with
   * `entity.createProposed` -- gets the entity they proposed (created when it
   * doesn't exist yet, reused when it does). A request left without an entity
   * is skipped (`needsEntity`). Requests no longer pending are skipped too.
   */
  static async approve(
    scope: ExternalScope,
    actorId: number,
    ids: number[],
    accessEndDate?: string | null,
    entity: { entityId?: number | null; createProposed?: boolean } = {}
  ) {
    if (accessEndDate && !isTodayOrLater(accessEndDate)) {
      throw BadRequestError('The end date must be today or later', 'INVALID_DATE');
    }
    // Creating the entity a requester proposed is entity management: admins only.
    if (entity.createProposed) requireAdminScope(scope, 'the creation of a proposed partner entity');
    const chosen = entity.entityId ? await ExternalEntityService.loadActive(scope, entity.entityId) : null;
    const end = await this.endDateSql(scope, accessEndDate);
    const approved: number[] = [];
    const needsEntity: number[] = [];
    for (const id of ids) {
      // Read through the scope first: only externals the requester manages.
      const pending = await this.load(scope, id).catch(() => null);
      if (!pending || pending.status !== 'pending') continue;

      let link: { id: number; name: string; created?: boolean } | null = null;
      if (chosen) {
        link = { id: Number(chosen.id), name: chosen.name };
      } else if (pending.external_entity_id) {
        if (pending.entity_status !== 'active') {
          needsEntity.push(id);
          continue;
        }
      } else if (pending.external_entity_proposal && entity.createProposed) {
        link = await ExternalEntityService.findOrCreate(scope, actorId, pending.external_entity_proposal);
      } else {
        needsEntity.push(id);
        continue;
      }

      const linkSql = link ? ', external_entity_id = @entityId, external_company = @entityName, external_entity_proposal = NULL' : '';
      const result = await DatabaseService.execute(
        `UPDATE users SET status = 'active', is_active = ${db.bool(true)}, access_expires_at = ${end.sql},
                access_reminder_sent_at = NULL${linkSql}, updated_at = ${db.now()}
         WHERE id = @id AND tenant_id = @tenantId AND role = 'externe' AND status = 'pending' AND deleted_at IS NULL`,
        { ...end.params, id, tenantId: scope.tenantId, ...(link ? { entityId: link.id, entityName: link.name } : {}) }
      );
      if (Number(result?.rowsAffected) !== 1) continue;
      approved.push(id);
      const row = await this.load(scope, id);
      if (link) {
        await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_LINKED', 'users', id, {
          entityId: link.id,
          entityName: link.name,
          from: pending.external_entity_id ? Number(pending.external_entity_id) : null,
          proposal: pending.external_entity_proposal,
          entityCreated: !!link.created,
        });
      }
      await auditExternal(scope, actorId, 'EXTERNAL_APPROVED', 'users', id, {
        email: row.email,
        accessExpiresAt: row.access_expires_at,
        entityId: row.external_entity_id ? Number(row.external_entity_id) : null,
      });
      const until = formatAccessDate(row.access_expires_at);
      NotificationService.send({
        tenantId: scope.tenantId,
        userId: id,
        channel: 'email',
        essential: true,
        subject: "Votre accès E-Formation est validé",
        body: `Bonjour ${row.display_name},\n\nVotre demande d'accès a été validée : vous pouvez vous connecter à l'espace intervenants externes${until ? ` jusqu'au ${until}` : ''}.`,
        actionUrl: `${config.frontendUrl}/external/login`,
      }).catch((error) => logger.error('Failed to send external approval email', { error, userId: id }));
    }
    return { approved, skipped: ids.filter((id) => !approved.includes(id)), needsEntity };
  }

  /**
   * Rejects pending requests (bulk): emails the reason to the requester, then
   * soft-deletes the account and frees its email (a later request is possible).
   */
  static async reject(scope: ExternalScope, actorId: number, ids: number[], reason: string) {
    const rejected: number[] = [];
    for (const id of ids) {
      let row: ExternalRow;
      try {
        row = await this.load(scope, id);
      } catch {
        continue;
      }
      if (row.status !== 'pending') continue;

      // Sent before the email address is released below (it is looked up by user id).
      await NotificationService.send({
        tenantId: scope.tenantId,
        userId: id,
        channel: 'email',
        essential: true,
        subject: "Votre demande d'accès E-Formation",
        body: `Bonjour ${row.display_name},\n\nVotre demande d'accès à l'espace intervenants externes n'a pas été acceptée.\n\nMotif : ${reason}\n\nPour toute question, contactez votre interlocuteur dans l'organisation.`,
      }).catch((error) => logger.error('Failed to send external rejection email', { error, userId: id }));

      const result = await DatabaseService.execute(
        `UPDATE users SET status = 'deactivated', is_active = ${db.bool(false)}, deleted_at = ${db.now()},
                email = @releasedEmail, updated_at = ${db.now()}
         WHERE id = @id AND tenant_id = @tenantId AND status = 'pending' AND deleted_at IS NULL`,
        { id, tenantId: scope.tenantId, releasedEmail: releasedEmail(id) }
      );
      if (Number(result?.rowsAffected) !== 1) continue;
      rejected.push(id);
      await auditExternal(scope, actorId, 'EXTERNAL_REJECTED', 'users', id, {
        email: row.email,
        company: row.entity_name ?? row.external_entity_proposal,
        reason,
      });
    }
    return { rejected, skipped: ids.filter((id) => !rejected.includes(id)) };
  }

  private static signInvitation(userId: number, tokenVersion: number): string {
    return jwt.sign({ userId, type: 'external_invite', tokenVersion }, config.jwt.secret, { expiresIn: INVITATION_TTL });
  }

  /** Emails the activation link (a signed single-use token: never stored in the notifications table). */
  private static sendInvitation(tenantId: number, user: { id: number; email: string; display_name: string; token_version: number }) {
    const token = this.signInvitation(user.id, Number(user.token_version) || 0);
    const url = `${config.frontendUrl}/external/activate?token=${token}`;
    // Local development usually has no SMTP: the link goes to the server log so
    // the flow stays testable. Strictly NODE_ENV=development (never tests,
    // staging or production): it is a live credential.
    if (config.nodeEnv === 'development') {
      logger.warn(`[DEV ONLY] Lien d'invitation intervenant externe pour l'utilisateur ${user.id} : ${url}`);
    }
    NotificationService.sendSecurityEmail(
      tenantId,
      user.email,
      'Invitation à l’espace intervenants externes E-Formation',
      `Bonjour ${user.display_name},\n\nVous êtes invité(e) à rejoindre l'espace intervenants externes E-Formation. Choisissez votre mot de passe avec le lien ci-dessous (valable ${INVITATION_TTL_DAYS} jours, utilisable une seule fois) :\n\n${url}\n\nVous vous connecterez ensuite depuis l'espace intervenants externes.`,
      url
    ).catch((error) => logger.error('Failed to send external invitation email', { error: (error as Error)?.message, userId: user.id }));
  }

  /** Creates an 'invited' account (no usable password) and emails its activation link. */
  static async invite(scope: ExternalScope, actorId: number, input: InviteInput) {
    if (input.accessEndDate && !isTodayOrLater(input.accessEndDate)) {
      throw BadRequestError('The end date must be today or later', 'INVALID_DATE');
    }
    const entity = await ExternalEntityService.loadActive(scope, Number(input.entityId));
    const email = input.email.trim().toLowerCase();
    // users.email is unique across organizations and soft-deleted rows alike.
    const existing = await DatabaseService.query<{ id: number }>('SELECT id FROM users WHERE LOWER(email) = @email', { email });
    if (existing.length > 0) throw ConflictError('Email already registered', 'EMAIL_TAKEN');

    const displayName = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
    const username = `${email.split('@')[0]}_${Date.now().toString(36)}`;
    // Nobody knows this password: the account gets a real one on activation.
    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), config.bcryptRounds);
    const end = await this.endDateSql(scope, input.accessEndDate);

    const columns = `tenant_id, email, username, password_hash, display_name, role, is_active, status,
              external_company, external_entity_id, job_title, phone, invited_at, access_expires_at`;
    const values = `@tenantId, @email, @username, @passwordHash, @displayName, 'externe', @isActive, 'invited',
              @company, @entityId, COALESCE(@jobTitle, 'Défaut'), @phone, ${db.now()}, ${end.sql}`;
    let inserted: { id: number }[];
    try {
      inserted = await DatabaseService.query<{ id: number }>(
        IS_PG
          ? `INSERT INTO users (${columns}) VALUES (${values}) RETURNING id`
          : `INSERT INTO users (${columns}) OUTPUT INSERTED.id VALUES (${values})`,
        {
          ...end.params,
          tenantId: scope.tenantId,
          email,
          username,
          passwordHash,
          displayName,
          isActive: false,
          company: entity.name,
          entityId: Number(entity.id),
          jobTitle: input.jobTitle?.trim() || null,
          phone: input.phone?.trim() || null,
        }
      );
    } catch (error: any) {
      if (error?.code === '23505' || error?.number === 2627 || error?.number === 2601) {
        throw ConflictError('Email already registered', 'EMAIL_TAKEN');
      }
      throw error;
    }
    const id = Number(inserted[0].id);

    await DatabaseService.execute(
      'INSERT INTO notification_preferences (tenant_id, user_id) VALUES (@tenantId, @userId)',
      { tenantId: scope.tenantId, userId: id }
    );
    const row = await this.load(scope, id);
    await auditExternal(scope, actorId, 'EXTERNAL_INVITED', 'users', id, {
      email,
      entityId: Number(entity.id),
      company: entity.name,
      accessExpiresAt: row.access_expires_at,
    });
    this.sendInvitation(scope.tenantId, row);
    return toDto(row);
  }

  /** A new link (the previous one stops working). */
  static async resendInvitation(scope: ExternalScope, actorId: number, id: number) {
    const row = await this.load(scope, id);
    if (row.status !== 'invited') throw BadRequestError('This account is not waiting for an invitation', 'NOT_INVITED');
    await DatabaseService.execute(
      `UPDATE users SET token_version = token_version + 1, invited_at = ${db.now()}, updated_at = ${db.now()} WHERE id = @id`,
      { id }
    );
    await auditExternal(scope, actorId, 'EXTERNAL_INVITATION_RESENT', 'users', id, { email: row.email });
    this.sendInvitation(scope.tenantId, { ...row, token_version: Number(row.token_version) + 1 });
  }

  /** Withdraws an invitation: the link stops working, the account is removed and the email freed. */
  static async cancelInvitation(scope: ExternalScope, actorId: number, id: number) {
    const row = await this.load(scope, id);
    if (row.status !== 'invited') throw BadRequestError('This account is not waiting for an invitation', 'NOT_INVITED');
    await DatabaseService.execute(
      `UPDATE users SET deleted_at = ${db.now()}, is_active = ${db.bool(false)}, status = 'deactivated',
              email = @releasedEmail, token_version = token_version + 1, updated_at = ${db.now()}
       WHERE id = @id AND status = 'invited'`,
      { id, releasedEmail: releasedEmail(id) }
    );
    await auditExternal(scope, actorId, 'EXTERNAL_INVITATION_CANCELLED', 'users', id, { email: row.email });
  }

  /** The account an invitation link opens, or 400 INVITATION_INVALID (expired, already used, replaced, cancelled). */
  static async readInvitation(token: string) {
    let payload: any;
    try {
      payload = jwt.verify(token, config.jwt.secret);
    } catch {
      throw invitationInvalid();
    }
    if (payload?.type !== 'external_invite' || !payload.userId) throw invitationInvalid();
    const rows = await DatabaseService.query<{
      id: number;
      tenant_id: number;
      email: string;
      display_name: string;
      external_company: string | null;
      token_version: number;
      status: string;
    }>(
      `SELECT id, tenant_id, email, display_name, external_company, token_version, status
       FROM users WHERE id = @id AND role = 'externe' AND deleted_at IS NULL`,
      { id: payload.userId }
    );
    const user = rows[0];
    if (!user || user.status !== 'invited' || Number(payload.tokenVersion ?? -1) !== Number(user.token_version)) {
      throw invitationInvalid();
    }
    return user;
  }

  /** Activation: the invited person chooses a password (organization policy); the link is used up. */
  static async acceptInvitation(token: string, password: string) {
    const user = await this.readInvitation(token);
    const tenantId = Number(user.tenant_id);
    await AuthService.assertPasswordAllowed(tenantId, password);
    const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
    // Conditional on the version read above: the same link can't be used twice.
    const result = await DatabaseService.execute(
      `UPDATE users SET password_hash = @passwordHash, password_changed_at = ${db.now()}, status = 'active',
              is_active = ${db.bool(true)}, token_version = token_version + 1, updated_at = ${db.now()}
       WHERE id = @id AND status = 'invited' AND token_version = @tokenVersion`,
      { passwordHash, id: user.id, tokenVersion: user.token_version }
    );
    if (Number(result?.rowsAffected) !== 1) throw invitationInvalid();
    await AuditService.log(tenantId, Number(user.id), 'EXTERNAL_INVITATION_ACCEPTED', 'users', Number(user.id));
    return { email: user.email };
  }

  /** Edits the profile and/or end date. A past end date cuts the access at once. */
  static async update(scope: ExternalScope, actorId: number, id: number, input: UpdateInput) {
    const row = await this.load(scope, id);
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    const changes: Record<string, unknown> = {};
    if (input.displayName !== undefined) {
      sets.push('display_name = @displayName');
      params.displayName = input.displayName.trim();
      changes.displayName = params.displayName;
    }
    let entityChange: { from: number | null; to: number; name: string } | null = null;
    if (input.entityId !== undefined && Number(input.entityId) !== Number(row.external_entity_id)) {
      const entity = await ExternalEntityService.loadActive(scope, Number(input.entityId));
      sets.push('external_entity_id = @entityId', 'external_company = @company', 'external_entity_proposal = NULL');
      params.entityId = Number(entity.id);
      params.company = entity.name;
      changes.entityId = Number(entity.id);
      entityChange = { from: row.external_entity_id ? Number(row.external_entity_id) : null, to: Number(entity.id), name: entity.name };
    }
    if (input.jobTitle !== undefined) {
      sets.push(`job_title = COALESCE(@jobTitle, 'Défaut')`);
      params.jobTitle = input.jobTitle?.trim() || null;
      changes.jobTitle = params.jobTitle;
    }
    if (input.phone !== undefined) {
      sets.push('phone = @phone');
      params.phone = input.phone?.trim() || null;
      changes.phone = params.phone;
    }
    if (input.accessEndDate !== undefined) {
      const cap = await referentEndCap(scope);
      if (cap && !input.accessEndDate) {
        throw BadRequestError('As a referent you can not remove the end of an access', 'REFERENT_END_DATE_CAP', { maxDate: cap });
      }
      if (cap && input.accessEndDate) assertWithinCap(input.accessEndDate, cap);
      sets.push('access_expires_at = @accessEnd', 'access_reminder_sent_at = NULL');
      params.accessEnd = input.accessEndDate ? endOfDay(input.accessEndDate) : null;
      changes.accessExpiresAt = params.accessEnd;
    }
    if (sets.length === 0) return toDto(row);
    await DatabaseService.execute(
      `UPDATE users SET ${sets.join(', ')}, updated_at = ${db.now()} WHERE id = @id`,
      params
    );
    await auditExternal(scope, actorId, 'EXTERNAL_UPDATED', 'users', id, changes);
    if (entityChange) {
      await auditExternal(scope, actorId, 'EXTERNAL_ENTITY_LINKED', 'users', id, {
        entityId: entityChange.to,
        entityName: entityChange.name,
        from: entityChange.from,
      });
    }
    if (input.accessEndDate !== undefined) {
      await auditExternal(scope, actorId, 'EXTERNAL_ACCESS_CHANGED', 'users', id, {
        from: row.access_expires_at,
        to: params.accessEnd,
      });
    }
    return toDto(await this.load(scope, id));
  }

  /**
   * SQL + params of a new end date chosen with « Prolonger » / « Réactiver ».
   * `fromCurrent` is the current end (N days are added to it while it is still
   * ahead); a referent's resulting date is checked against their cap.
   */
  private static async newEndSql(
    scope: ExternalScope,
    choice: EndDateChoice,
    fromCurrent: Date | string | null
  ): Promise<{ sql: string; params: Record<string, unknown> }> {
    const cap = await referentEndCap(scope);
    if (choice.date) {
      if (!isTodayOrLater(choice.date)) throw BadRequestError('The end date must be today or later', 'INVALID_DATE');
      const end = endOfDay(choice.date);
      assertWithinCap(choice.date, cap);
      return { sql: '@accessEnd', params: { accessEnd: end } };
    }
    const days = Math.trunc(Number(choice.days));
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw BadRequestError('Choose an end date or a number of days (1-3650)', 'INVALID_DATE');
    }
    if (cap) assertWithinCap(extendedEndDay(fromCurrent, days), cap);
    // From the current end date while it is still ahead, otherwise from now.
    const from = `CASE WHEN access_expires_at IS NOT NULL AND access_expires_at > ${db.now()} THEN access_expires_at ELSE ${db.now()} END`;
    return { sql: plusDaysSql(days, from), params: {} };
  }

  /** « Prolonger »: a later end date for an active external. */
  static async extend(scope: ExternalScope, actorId: number, id: number, choice: EndDateChoice) {
    const row = await this.load(scope, id);
    if (row.status !== 'active') throw BadRequestError('Only an active account can be extended; reactivate it instead', 'NOT_ACTIVE');
    const end = await this.newEndSql(scope, choice, row.access_expires_at);
    await DatabaseService.execute(
      `UPDATE users SET access_expires_at = ${end.sql}, access_reminder_sent_at = NULL, updated_at = ${db.now()} WHERE id = @id`,
      { ...end.params, id }
    );
    const updated = await this.load(scope, id);
    await auditExternal(scope, actorId, 'EXTERNAL_ACCESS_EXTENDED', 'users', id, {
      from: row.access_expires_at,
      to: updated.access_expires_at,
    });
    return toDto(updated);
  }

  /** Reactivates an expired/deactivated/suspended external, with a new end date. */
  static async reactivate(scope: ExternalScope, actorId: number, id: number, choice: EndDateChoice) {
    const row = await this.load(scope, id);
    if (!EXTERNAL_TABS.inactive.includes(row.status)) {
      throw BadRequestError('This account is not deactivated or expired', 'NOT_INACTIVE');
    }
    // Reactivating a partner entity doesn't reactivate its people, and nobody is
    // reactivated inside a deactivated entity: reactivate the entity first.
    if (row.external_entity_id && row.entity_status !== 'active') {
      throw BadRequestError('The partner entity of this person is deactivated: reactivate it first', 'ENTITY_INACTIVE');
    }
    // Reactivation counts from today (the old end date has passed or was cut).
    const end = await this.newEndSql(scope, choice, null);
    await DatabaseService.execute(
      `UPDATE users SET status = 'active', is_active = ${db.bool(true)}, access_expires_at = ${end.sql},
              access_reminder_sent_at = NULL, failed_login_attempts = 0, locked_until = NULL, updated_at = ${db.now()}
       WHERE id = @id`,
      { ...end.params, id }
    );
    const updated = await this.load(scope, id);
    await auditExternal(scope, actorId, 'EXTERNAL_REACTIVATED', 'users', id, {
      from: row.status,
      accessExpiresAt: updated.access_expires_at,
    });
    await auditExternal(scope, actorId, 'EXTERNAL_ACCESS_EXTENDED', 'users', id, {
      from: row.access_expires_at,
      to: updated.access_expires_at,
    });
    const until = formatAccessDate(updated.access_expires_at);
    NotificationService.send({
      tenantId: scope.tenantId,
      userId: id,
      channel: 'email',
      essential: true,
      subject: 'Votre accès E-Formation est réactivé',
      body: `Bonjour ${row.display_name},\n\nVotre accès à l'espace intervenants externes est de nouveau actif${until ? ` jusqu'au ${until}` : ''}.`,
      actionUrl: `${config.frontendUrl}/external/login`,
    }).catch((error) => logger.error('Failed to send external reactivation email', { error, userId: id }));
    return toDto(updated);
  }

  /** Turns the account off and closes its sessions at once. */
  static async deactivate(scope: ExternalScope, actorId: number, id: number) {
    const row = await this.load(scope, id);
    await DatabaseService.execute(
      `UPDATE users SET status = 'deactivated', is_active = ${db.bool(false)}, token_version = token_version + 1,
              updated_at = ${db.now()}
       WHERE id = @id`,
      { id }
    );
    const closedSessions = await SessionService.revokeAllForUser(id, 'admin_force_logout');
    await auditExternal(scope, actorId, 'EXTERNAL_DEACTIVATED', 'users', id, { from: row.status, closedSessions });
  }

  /** « Forcer la déconnexion ». */
  static async forceLogout(scope: ExternalScope, actorId: number, id: number) {
    await this.load(scope, id);
    return AuthService.forceLogout(id, scope.tenantId, actorId);
  }

  /** Emails a password reset link (same flow as « Mot de passe oublié »). */
  static async sendPasswordReset(scope: ExternalScope, actorId: number, id: number) {
    const row = await this.load(scope, id);
    if (row.status === 'invited') throw BadRequestError('Resend the invitation instead', 'NOT_ACTIVATED');
    await AuthService.requestPasswordReset(row.email, scope.tenantId);
    await auditExternal(scope, actorId, 'EXTERNAL_PASSWORD_RESET_SENT', 'users', id);
  }

  /**
   * Daily job: « your access ends soon » reminders (once per end date, to the
   * external) with one digest per organization to its admins, then expiry of
   * the accounts whose end date passed (status 'expired', sessions closed).
   */
  static async runDailyExpiry(): Promise<{ reminded: number; expired: number }> {
    let reminded = 0;
    const digest = new Map<number, { soon: ExternalRow[]; expired: ExternalRow[] }>();
    const entry = (tenantId: number) => {
      if (!digest.has(tenantId)) digest.set(tenantId, { soon: [], expired: [] });
      return digest.get(tenantId)!;
    };

    const tenants = await DatabaseService.query<{ tenant_id: number }>(
      `SELECT DISTINCT tenant_id FROM users
       WHERE role = 'externe' AND status = 'active' AND access_expires_at IS NOT NULL AND deleted_at IS NULL`
    );
    for (const { tenant_id } of tenants) {
      const tenantId = Number(tenant_id);
      const { externalExpiryReminderDays } = await TenantSettingsService.get(tenantId);
      if (externalExpiryReminderDays <= 0) continue;
      const soon = await DatabaseService.query<ExternalRow>(
        `SELECT ${EXTERNAL_COLUMNS} FROM users u
         WHERE u.tenant_id = @tenantId AND u.role = 'externe' AND u.status = 'active' AND u.deleted_at IS NULL
           AND u.access_expires_at IS NOT NULL AND u.access_expires_at > ${db.now()}
           AND u.access_expires_at <= ${plusDaysSql(externalExpiryReminderDays)}
           AND u.access_reminder_sent_at IS NULL`,
        { tenantId }
      );
      for (const row of soon) {
        // Claimed first, so two overlapping runs can't both send it.
        const claimed = await DatabaseService.execute(
          `UPDATE users SET access_reminder_sent_at = ${db.now()} WHERE id = @id AND access_reminder_sent_at IS NULL`,
          { id: row.id }
        );
        if (Number(claimed?.rowsAffected) !== 1) continue;
        reminded++;
        entry(tenantId).soon.push(row);
        const until = formatAccessDate(row.access_expires_at);
        await NotificationService.send({
          tenantId,
          userId: Number(row.id),
          channel: 'email',
          essential: true,
          subject: 'Votre accès E-Formation arrive à échéance',
          body: `Bonjour ${row.display_name},\n\nVotre accès à l'espace intervenants externes prendra fin le ${until}. Si vous en avez encore besoin, contactez votre interlocuteur dans l'organisation.`,
          actionUrl: `${config.frontendUrl}/external/login`,
        }).catch((error) => logger.error('Failed to send external expiry reminder', { error, userId: row.id }));
        await AuditService.log(tenantId, null, 'EXTERNAL_EXPIRY_REMINDER', 'users', Number(row.id), {
          accessExpiresAt: row.access_expires_at,
        });
      }
    }

    const due = await DatabaseService.query<ExternalRow>(
      `SELECT ${EXTERNAL_COLUMNS} FROM users u
       WHERE u.role = 'externe' AND u.status = 'active' AND u.deleted_at IS NULL
         AND u.access_expires_at IS NOT NULL AND u.access_expires_at <= ${db.now()}`
    );
    let expired = 0;
    for (const row of due) {
      const result = await DatabaseService.execute(
        `UPDATE users SET status = 'expired', is_active = ${db.bool(false)}, updated_at = ${db.now()}
         WHERE id = @id AND status = 'active'`,
        { id: row.id }
      );
      if (Number(result?.rowsAffected) !== 1) continue;
      expired++;
      const tenantId = Number(row.tenant_id);
      entry(tenantId).expired.push(row);
      const closedSessions = await SessionService.revokeAllForUser(Number(row.id), 'access_expired');
      await AuditService.log(tenantId, null, 'EXTERNAL_EXPIRED', 'users', Number(row.id), {
        accessExpiresAt: row.access_expires_at,
        closedSessions,
      });
      await NotificationService.send({
        tenantId,
        userId: Number(row.id),
        channel: 'email',
        essential: true,
        subject: 'Votre accès E-Formation a expiré',
        body: `Bonjour ${row.display_name},\n\nVotre accès à l'espace intervenants externes a pris fin le ${formatAccessDate(row.access_expires_at)}. Si vous en avez encore besoin, contactez votre interlocuteur dans l'organisation.`,
      }).catch((error) => logger.error('Failed to send external expiry email', { error, userId: row.id }));
    }

    for (const [tenantId, lists] of digest) {
      await this.sendAdminDigest(tenantId, lists).catch((error) =>
        logger.error('Failed to send external access digest', { error, tenantId })
      );
    }

    logger.info('External access expiry job completed', { reminded, expired });
    return { reminded, expired };
  }

  /**
   * The daily point on accesses ending soon / just ended, per recipient: each
   * external goes to their entity's referent, or to the organization's admins
   * when the entity has no (active) referent or the external has no entity.
   */
  private static async sendAdminDigest(tenantId: number, lists: { soon: ExternalRow[]; expired: ExternalRow[] }) {
    const byRecipient = new Map<number, { recipient: Recipient; soon: ExternalRow[]; expired: ExternalRow[] }>();
    const recipientsOf = new Map<string, Recipient[]>();
    const add = async (row: ExternalRow, list: 'soon' | 'expired') => {
      const key = String(row.external_entity_id ?? 'none');
      if (!recipientsOf.has(key)) {
        recipientsOf.set(key, (await ExternalReferentService.recipientsForEntity(tenantId, row.external_entity_id)).recipients);
      }
      for (const recipient of recipientsOf.get(key)!) {
        if (!byRecipient.has(recipient.id)) byRecipient.set(recipient.id, { recipient, soon: [], expired: [] });
        byRecipient.get(recipient.id)![list].push(row);
      }
    };
    for (const row of lists.soon) await add(row, 'soon');
    for (const row of lists.expired) await add(row, 'expired');

    const line = (r: ExternalRow) =>
      `- ${r.display_name}${r.entity_name ? ` (${r.entity_name})` : ''} : ${formatAccessDate(r.access_expires_at)}`;
    for (const { recipient, soon, expired } of byRecipient.values()) {
      const parts: string[] = [];
      if (soon.length) parts.push(`Accès arrivant à échéance :\n${soon.map(line).join('\n')}`);
      if (expired.length) parts.push(`Accès expirés :\n${expired.map(line).join('\n')}`);
      if (parts.length === 0) continue;
      const where = recipient.role === 'admin' ? 'Administration > Intervenants externes' : 'Mon espace > Intervenants externes';
      const body = `Bonjour,\n\nPoint quotidien sur les accès des intervenants externes :\n\n${parts.join('\n\n')}\n\nVous pouvez prolonger ou réactiver un accès depuis ${where}.`;
      for (const channel of ['in_app', 'email'] as const) {
        await NotificationService.send({
          tenantId,
          userId: Number(recipient.id),
          channel,
          subject: soon.length ? 'Intervenants externes : accès arrivant à échéance' : 'Intervenants externes : accès expirés',
          body,
          actionUrl: externalsPageUrl(recipient.role, soon.length ? 'active' : 'inactive'),
        }).catch(() => {});
      }
    }
  }
}

function invitationInvalid() {
  return BadRequestError("Ce lien d'invitation a expiré ou n'est plus valide. Demandez une nouvelle invitation.", 'INVITATION_INVALID');
}
