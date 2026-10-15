import { Request, Response, NextFunction } from 'express';
import { DatabaseService } from './database.service';
import { db } from '../database/db-helpers';
import { NotFoundError } from '../middleware/error.middleware';
import { teamAssignmentClause } from '../utils/teamAssignment';
import type { AuthRequest, UserPayload } from '../middleware/auth.middleware';

/**
 * Reserved catalogue of the external participants (role 'externe', migration 049).
 *
 * An external only sees a course when one of these holds:
 *   - the course is marked « Visible par les intervenants externes » (courses.visible_to_externals);
 *   - they are already enrolled in it (existing enrollments are kept);
 *   - it is assigned to them: directly, to the role 'externe', through a team they
 *     belong to, or to their partner entity (assignment type 'external_entity').
 * Every other rule (published, audience scope...) still applies on top. Staff are
 * never affected: every helper below is a no-op for them (no extra query, no
 * extra SQL), so their behaviour and the existing tests stay exactly the same.
 */

export type CatalogUser = Pick<UserPayload, 'id' | 'role'> & { externalEntityId?: number | null };

export const isExternalUser = (user?: { role?: string } | null): boolean => user?.role === 'externe';

/**
 * Assignment branch for an external's partner entity, against bound params
 * (one already-known user). Empty when the external has no entity.
 */
export function externalEntityAssignmentClause(caAlias: string, entityIdParam: string | null | undefined): string {
  return entityIdParam ? `(${caAlias}.assignment_type = 'external_entity' AND ${caAlias}.target_id = @${entityIdParam})` : '';
}

/**
 * Same branch for bulk queries correlated with a users row (reminders, the
 * learners an assignment notifies): every external of the entity, so people who
 * join it later are covered too.
 */
export function externalEntityAssignmentClauseForUserRow(caAlias: string, userAlias: string): string {
  return `(${caAlias}.assignment_type = 'external_entity' AND ${userAlias}.role = 'externe' AND ${userAlias}.external_entity_id = ${caAlias}.target_id)`;
}

/**
 * SQL condition (against a `courses` alias) restricting an external to the
 * courses described above. `1=1` for everybody else.
 */
export function externalCourseCondition(alias: string, user: CatalogUser | undefined): { clause: string; params: Record<string, unknown> } {
  if (!user || !isExternalUser(user)) return { clause: '1=1', params: {} };
  const entityId = user.externalEntityId ? Number(user.externalEntityId) : null;
  const clause = `(
    ${alias}.visible_to_externals = ${db.bool(true)}
    OR EXISTS (SELECT 1 FROM enrollments xe WHERE xe.course_id = ${alias}.id AND xe.user_id = @extUserId)
    OR EXISTS (
      SELECT 1 FROM course_assignments ca
      WHERE ca.course_id = ${alias}.id AND ca.tenant_id = ${alias}.tenant_id AND (
        (ca.assignment_type = 'user' AND ca.target_id = @extUserId)
        OR (ca.assignment_type = 'role' AND ca.target_role = 'externe')
        ${entityId ? `OR ${externalEntityAssignmentClause('ca', 'extEntityId')}` : ''}
        OR ${teamAssignmentClause('ca', 'extUserId')}
      )
    )
  )`;
  return { clause, params: { extUserId: user.id, ...(entityId ? { extEntityId: entityId } : {}) } };
}

/** `AND <condition>` to append to a WHERE clause, or '' for staff. */
export function andExternalCourseCondition(alias: string, user: CatalogUser | undefined): { sql: string; params: Record<string, unknown> } {
  const { clause, params } = externalCourseCondition(alias, user);
  return clause === '1=1' ? { sql: '', params: {} } : { sql: ` AND ${clause}`, params };
}

/**
 * `AND <condition>` hiding, from an external, the live sessions linked to a
 * course outside their catalogue (against a `live_sessions` alias). Sessions
 * without a course keep their own audience rules. '' for staff.
 */
export function andExternalLiveSessionCondition(lsAlias: string, user: CatalogUser | undefined): { sql: string; params: Record<string, unknown> } {
  const { clause, params } = externalCourseCondition('xlc', user);
  if (clause === '1=1') return { sql: '', params: {} };
  return {
    sql: ` AND (${lsAlias}.course_id IS NULL OR EXISTS (SELECT 1 FROM courses xlc WHERE xlc.id = ${lsAlias}.course_id AND ${clause}))`,
    params,
  };
}

export type CatalogKind ='course' | 'module' | 'lesson' | 'quiz' | 'content';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The course an id of `kind` belongs to (numeric id, or public id for courses/lessons), null when unknown. */
async function courseIdOf(kind: CatalogKind, rawId: unknown, tenantId: number): Promise<number | null> {
  const raw = String(rawId ?? '').trim();
  const isNumeric = /^\d+$/.test(raw);
  const isPublic = UUID.test(raw) && (kind === 'course' || kind === 'lesson');
  if (!isNumeric && !isPublic) return null;
  const key = isNumeric ? 'id' : 'public_id';
  const params = { id: isNumeric ? Number(raw) : raw, tenantId };
  const sql: Record<CatalogKind, string> = {
    course: `SELECT c.id AS course_id FROM courses c WHERE c.${key} = @id AND c.tenant_id = @tenantId`,
    module: `SELECT m.course_id FROM modules m WHERE m.id = @id AND m.tenant_id = @tenantId`,
    lesson: `SELECT m.course_id FROM lessons l JOIN modules m ON m.id = l.module_id WHERE l.${key} = @id AND l.tenant_id = @tenantId`,
    quiz: `SELECT m.course_id FROM quizzes q JOIN lessons l ON l.id = q.lesson_id JOIN modules m ON m.id = l.module_id
           WHERE q.id = @id AND q.tenant_id = @tenantId`,
    content: `SELECT m.course_id FROM contents ct JOIN lessons l ON l.id = ct.lesson_id JOIN modules m ON m.id = l.module_id
              WHERE ct.id = @id AND ct.tenant_id = @tenantId`,
  };
  const rows = await DatabaseService.query<{ course_id: number }>(sql[kind], params);
  return rows[0] ? Number(rows[0].course_id) : null;
}

export class ExternalCatalogService {
  /** Whether `user` may see this course. Always true for staff (no query). */
  static async canSeeCourse(tenantId: number, courseId: number, user: CatalogUser | undefined): Promise<boolean> {
    if (!user || !isExternalUser(user)) return true;
    const { clause, params } = externalCourseCondition('c', user);
    const rows = await DatabaseService.query<{ id: number }>(
      `SELECT c.id FROM courses c WHERE c.id = @courseId AND c.tenant_id = @tenantId AND ${clause}`,
      { ...params, courseId, tenantId }
    );
    return rows.length > 0;
  }

  /**
   * 404 « Course » when an external asks for something (course, module, lesson,
   * quiz, content) of a course outside their catalogue -- the same answer as a
   * course that doesn't exist, so a hidden course's existence isn't revealed.
   * Unknown ids are let through: the route answers as it always does.
   */
  static async assertVisible(kind: CatalogKind, rawId: unknown, tenantId: number, user: CatalogUser | undefined): Promise<void> {
    if (!user || !isExternalUser(user)) return;
    if (rawId === undefined || rawId === null || rawId === '') return;
    const courseId = await courseIdOf(kind, rawId, tenantId);
    if (courseId === null) return;
    if (!(await this.canSeeCourse(tenantId, courseId, user))) throw NotFoundError('Course');
  }
}

/**
 * Route guard: `guardExternalCatalog('lesson', 'params', 'id')` refuses an external
 * whose lesson (or course, quiz...) named by req.params.id is outside their
 * catalogue. Must run after `authenticate`. Does nothing for staff.
 */
export function guardExternalCatalog(kind: CatalogKind, from: 'params' | 'query' | 'body', key: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const authReq = req as AuthRequest;
    if (!isExternalUser(authReq.user)) return next();
    const source = (req as any)[from] || {};
    ExternalCatalogService.assertVisible(kind, source[key], authReq.user!.tenantId, authReq.user)
      .then(() => next())
      .catch(next);
  };
}
