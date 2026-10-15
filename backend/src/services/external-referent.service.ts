import { DatabaseService } from './database.service';
import { db } from '../database/db-helpers';
import { config } from '../config';
import { ApiError, BadRequestError } from '../middleware/error.middleware';
import { AuditService } from './audit.service';
import { NotificationService } from './notification.service';
import { logger } from '../utils/logger';
import type { ExternalScope } from './external-participant.service';

/**
 * Internal referent of a partner entity (migration 050,
 * external_entities.referent_user_id): the staff member who manages that
 * entity's external participants in « Intervenants externes » (scoped by
 * externalScopeFor) and receives their notifications instead of the admins.
 *
 * Who can be a referent: admins, directors, managers and supervisors -- people
 * who already manage others. Never an external, an intern or an agent (they
 * have no management role in the organization). An admin can be named too
 * (they see everything anyway, but then receive the entity's notifications).
 */
export const REFERENT_ROLES = ['admin', 'director', 'manager', 'supervisor'] as const;

const ROLE_LIST = REFERENT_ROLES.map((r) => `'${r}'`).join(', ');

/**
 * Without an organization default duration (0 = unlimited), the longest access a
 * referent may grant, in days from today. Unlimited accesses stay an admin decision.
 */
export const REFERENT_FALLBACK_MAX_DAYS = 365;

export interface Recipient {
  id: number;
  display_name: string;
  role: string;
}

export function isReferentRole(role: string | undefined | null): boolean {
  return (REFERENT_ROLES as readonly string[]).includes(String(role));
}

/** Where a staff member manages externals: admins in Administration, referents in their own space. */
export function externalsPagePath(role: string | undefined | null): string {
  return role === 'admin' || role === 'super_admin' ? '/admin/externals' : '/my-externals';
}

/** Absolute link to the externals page (one tab) for this recipient. */
export function externalsPageUrl(role: string | undefined | null, tab?: string): string {
  return `${config.frontendUrl}${externalsPagePath(role)}${tab ? `?tab=${tab}` : ''}`;
}

/** Longest access a referent may grant, in days from today (the organization's default duration). */
export function referentMaxDays(defaultAccessDays: number): number {
  const days = Math.trunc(Number(defaultAccessDays) || 0);
  return days > 0 ? days : REFERENT_FALLBACK_MAX_DAYS;
}

/** 'YYYY-MM-DD' (UTC) of today + days. */
export function dayFromToday(days: number, now = new Date()): string {
  return new Date(now.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

/** 403 ADMIN_ONLY for a referent: entity management, new-entity proposals, settings. */
export function requireAdminScope(scope: ExternalScope, what = 'this action'): void {
  if (scope.kind !== 'admin') {
    throw new ApiError(`Only an administrator can perform ${what}`, 403, 'ADMIN_ONLY');
  }
}

/**
 * Audit entry of an action on externals. A referent's actions say so
 * (`actingAs: 'referent'`); the acting user is the entry's user either way.
 */
export function auditExternal(
  scope: ExternalScope,
  actorId: number | null,
  action: string,
  entity: string,
  entityId: number,
  details?: Record<string, unknown>
) {
  return AuditService.log(
    scope.tenantId,
    actorId,
    action,
    entity,
    entityId,
    scope.kind === 'referent' ? { ...(details ?? {}), actingAs: 'referent' } : details
  );
}

export class ExternalReferentService {
  /** Whether this staff member is the referent of at least one (non-deleted) entity of the organization. */
  static async isReferent(userId: number, tenantId: number): Promise<boolean> {
    const rows = await DatabaseService.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM external_entities
       WHERE tenant_id = @tenantId AND referent_user_id = @userId AND deleted_at IS NULL`,
      { userId, tenantId }
    );
    return Number(rows[0]?.n) > 0;
  }

  /** 400 REFERENT_INVALID unless the user can be named referent (active staff member of the organization). */
  static async assertEligible(tenantId: number, userId: number): Promise<Recipient> {
    const rows = await DatabaseService.query<Recipient>(
      `SELECT id, display_name, role FROM users
       WHERE id = @userId AND tenant_id = @tenantId AND deleted_at IS NULL
         AND is_active = ${db.bool(true)} AND role IN (${ROLE_LIST})`,
      { userId, tenantId }
    );
    if (!rows[0]) {
      throw BadRequestError(
        'The referent must be an active admin, director, manager or supervisor of the organization',
        'REFERENT_INVALID'
      );
    }
    return { ...rows[0], id: Number(rows[0].id) };
  }

  /** Staff members who can be named referent (the entity form's picker). */
  static async candidates(tenantId: number, search?: string, limit = 20) {
    const params: Record<string, unknown> = { tenantId, limit };
    let where = `tenant_id = @tenantId AND deleted_at IS NULL AND is_active = ${db.bool(true)} AND role IN (${ROLE_LIST})`;
    if (search?.trim()) {
      where += ' AND (LOWER(display_name) LIKE @search OR LOWER(email) LIKE @search)';
      params.search = `%${search.trim().toLowerCase()}%`;
    }
    const rows = await DatabaseService.query<{ id: number; display_name: string; email: string; role: string }>(
      `SELECT id, display_name, email, role FROM users WHERE ${where}
       ORDER BY LOWER(display_name) OFFSET 0 ROWS FETCH NEXT @limit ROWS ONLY`,
      params
    );
    return rows.map((r) => ({ id: Number(r.id), displayName: r.display_name, email: r.email, role: r.role }));
  }

  /** The organization's active admins (fallback recipients). */
  static async admins(tenantId: number): Promise<Recipient[]> {
    const rows = await DatabaseService.query<Recipient>(
      `SELECT id, display_name, role FROM users
       WHERE tenant_id = @tenantId AND role = 'admin' AND is_active = ${db.bool(true)} AND deleted_at IS NULL`,
      { tenantId }
    );
    return rows.map((r) => ({ ...r, id: Number(r.id), role: r.role ?? 'admin' }));
  }

  /**
   * The entity's referent while they can still act (active staff member with a
   * referent role), else null -- then the admins are notified instead.
   */
  static async activeReferent(tenantId: number, entityId: number | null | undefined): Promise<Recipient | null> {
    if (!entityId) return null;
    const rows = await DatabaseService.query<Recipient>(
      `SELECT r.id, r.display_name, r.role
       FROM external_entities ee
       JOIN users r ON r.id = ee.referent_user_id
       WHERE ee.id = @entityId AND ee.tenant_id = @tenantId AND ee.deleted_at IS NULL
         AND r.tenant_id = @tenantId AND r.deleted_at IS NULL AND r.is_active = ${db.bool(true)} AND r.role IN (${ROLE_LIST})`,
      { entityId, tenantId }
    );
    return rows[0] ? { ...rows[0], id: Number(rows[0].id) } : null;
  }

  /**
   * Tells the people concerned that an entity's referent changed (set on
   * creation, replaced or removed): the new referent gets an in-app
   * notification and an email pointing to their externals page, the previous
   * one a short in-app note. Best-effort: a failure is logged, never thrown,
   * so the entity change itself always goes through.
   */
  static async notifyReferentChange(
    tenantId: number,
    entityName: string,
    from: number | null,
    to: Recipient | null
  ): Promise<void> {
    const safe = (send: () => Promise<unknown>, userId: number) =>
      Promise.resolve().then(send).catch((error) => logger.error('Failed to send referent change notification', { error, userId, entityName }));
    if (to) {
      const url = externalsPageUrl(to.role);
      const body = `Bonjour ${to.display_name},\n\nVous êtes désormais référent de l'entité partenaire « ${entityName} ». `
        + "Vous recevrez les demandes d'accès et les alertes de ses intervenants externes, et pourrez les gérer depuis votre espace Intervenants externes.";
      for (const channel of ['in_app', 'email'] as const) {
        await safe(() => NotificationService.send({
          tenantId,
          userId: to.id,
          channel,
          subject: `Vous êtes référent de l'entité partenaire « ${entityName} »`,
          body,
          actionUrl: url,
        }), to.id);
      }
    }
    if (from && from !== to?.id) {
      await safe(() => NotificationService.send({
        tenantId,
        userId: from,
        channel: 'in_app',
        subject: `Vous n'êtes plus référent de « ${entityName} »`,
        body: `Vous n'êtes plus référent de l'entité partenaire « ${entityName} » : ses intervenants externes et leurs notifications ne vous sont plus adressés.`,
      }), from);
    }
  }

  /**
   * Who is told about an external of this entity: its referent when it has an
   * active one, otherwise the organization's admins (no entity yet -- e.g. a
   * request proposing a new entity --, no referent, or a referent who left).
   */
  static async recipientsForEntity(
    tenantId: number,
    entityId: number | null | undefined
  ): Promise<{ recipients: Recipient[]; referent: Recipient | null }> {
    const referent = await this.activeReferent(tenantId, entityId);
    if (referent) return { recipients: [referent], referent };
    return { recipients: await this.admins(tenantId), referent: null };
  }
}
