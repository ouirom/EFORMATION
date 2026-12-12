import { DatabaseService } from './database.service';
import { BadRequestError } from '../middleware/error.middleware';
import { logger } from '../utils/logger';

// An <img> tag inside a text content, and the uploaded-file URL it points at. The
// editor writes uploads as /api/v1/files/<id>/stream (or /download); only the id matters.
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*["']([^"']*)["']/i;
const FILE_URL_RE = /\/files\/(\d+)\/(?:stream|download)(?:[/?#]|$)/;

/** First uploaded-file id referenced by an <img> in `body`, or null. */
function referencedFileId(body: string | null | undefined): number | null {
  if (!body) return null;
  for (const tag of body.match(IMG_TAG_RE) || []) {
    const src = SRC_ATTR_RE.exec(tag)?.[1];
    const id = src ? FILE_URL_RE.exec(src)?.[1] : undefined;
    if (id) return Number(id);
  }
  return null;
}

/**
 * Cover images for courses and lessons (columns cover_file_id, migration 051).
 *
 * A lesson cover is derived from its content: the first image content, else the first
 * image embedded in a text content. Derivation only fills a NULL cover, so a cover set
 * explicitly through the API is never overwritten. A course cover falls back to the
 * first lesson (in course order) that has one. The refresh functions never throw:
 * a cover problem must not break content creation.
 */
export class CoverService {
  /** Whether `fileId` is a file_assets row of `tenantId`. */
  private static async isTenantFile(tenantId: number, fileId: number): Promise<boolean> {
    const rows = await DatabaseService.query<{ id: number }>(
      'SELECT id FROM file_assets WHERE id = @fileId AND tenant_id = @tenantId',
      { fileId, tenantId }
    );
    return rows.length > 0;
  }

  /**
   * Validates a cover id sent by a client: undefined (not sent) stays undefined, null
   * clears the cover, and anything else must be a file of the tenant (400 otherwise).
   */
  static async resolveCoverFileId(tenantId: number, value: unknown): Promise<number | null | undefined> {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const fileId = Number(value);
    if (!Number.isInteger(fileId) || fileId <= 0 || !(await CoverService.isTenantFile(tenantId, fileId))) {
      throw BadRequestError('coverFileId must reference a file of this tenant', 'VALIDATION_ERROR');
    }
    return fileId;
  }

  /**
   * Like resolveCoverFileId, and the file must also be an image (mime_type image/*).
   * Used for question images (questions.image_file_id).
   */
  static async resolveImageFileId(tenantId: number, value: unknown): Promise<number | null | undefined> {
    const fileId = await CoverService.resolveCoverFileId(tenantId, value);
    if (fileId === undefined || fileId === null) return fileId;
    const rows = await DatabaseService.query<{ mime_type: string | null }>(
      'SELECT mime_type FROM file_assets WHERE id = @fileId AND tenant_id = @tenantId',
      { fileId, tenantId }
    );
    if (!(rows[0]?.mime_type ?? '').toLowerCase().startsWith('image/')) {
      throw BadRequestError('imageFileId must reference an image file', 'VALIDATION_ERROR');
    }
    return fileId;
  }

  /**
   * The file a lesson's cover would be derived from, or null. Tenant-filtered at every
   * step; never returns an id that is not a file_assets row of the tenant.
   */
  static async deriveLessonCover(tenantId: number, lessonId: number): Promise<number | null> {
    try {
      const images = await DatabaseService.query<{ file_id: number }>(
        `SELECT c.file_id
         FROM contents c
         JOIN file_assets f ON f.id = c.file_id AND f.tenant_id = @tenantId
         WHERE c.lesson_id = @lessonId AND c.tenant_id = @tenantId
           AND c.type = 'image' AND c.file_id IS NOT NULL
         ORDER BY c.position, c.id
         LIMIT 1`,
        { tenantId, lessonId }
      );
      if (images.length > 0) return Number(images[0].file_id);

      const texts = await DatabaseService.query<{ body: string | null }>(
        `SELECT body FROM contents
         WHERE lesson_id = @lessonId AND tenant_id = @tenantId AND type = 'text'
         ORDER BY position, id`,
        { lessonId, tenantId }
      );
      let referenced: number | null = null;
      for (const text of texts) {
        referenced = referencedFileId(text.body);
        if (referenced !== null) break;
      }
      if (referenced === null) return null;

      return (await CoverService.isTenantFile(tenantId, referenced)) ? referenced : null;
    } catch (error) {
      logger.error('Lesson cover derivation failed', { tenantId, lessonId, error });
      return null;
    }
  }

  /** Sets a lesson's cover from its content, only while the lesson has no cover yet. */
  static async refreshLessonCover(tenantId: number, lessonId: number): Promise<void> {
    try {
      const rows = await DatabaseService.query<{ cover_file_id: number | null }>(
        'SELECT cover_file_id FROM lessons WHERE id = @lessonId AND tenant_id = @tenantId',
        { lessonId, tenantId }
      );
      if (rows.length === 0 || rows[0].cover_file_id != null) return;

      const coverId = await CoverService.deriveLessonCover(tenantId, lessonId);
      if (coverId === null) return;

      await DatabaseService.execute(
        `UPDATE lessons SET cover_file_id = @coverId
         WHERE id = @lessonId AND tenant_id = @tenantId AND cover_file_id IS NULL`,
        { coverId, lessonId, tenantId }
      );
    } catch (error) {
      logger.error('Lesson cover refresh failed', { tenantId, lessonId, error });
    }
  }

  /**
   * Sets a course's cover to the cover of its first lesson (modules.position, then
   * lessons.position, non-deleted lessons only), only while the course has no cover.
   */
  static async refreshCourseCover(tenantId: number, courseId: number): Promise<void> {
    try {
      const courses = await DatabaseService.query<{ cover_file_id: number | null }>(
        `SELECT cover_file_id FROM courses
         WHERE id = @courseId AND tenant_id = @tenantId AND deleted_at IS NULL`,
        { courseId, tenantId }
      );
      if (courses.length === 0 || courses[0].cover_file_id != null) return;

      const lessons = await DatabaseService.query<{ cover_file_id: number }>(
        `SELECT l.cover_file_id
         FROM lessons l
         JOIN modules m ON m.id = l.module_id AND m.tenant_id = @tenantId
         WHERE m.course_id = @courseId AND l.tenant_id = @tenantId
           AND l.deleted_at IS NULL AND l.cover_file_id IS NOT NULL
         ORDER BY m.position, l.position, l.id
         LIMIT 1`,
        { courseId, tenantId }
      );
      if (lessons.length === 0) return;

      await DatabaseService.execute(
        `UPDATE courses SET cover_file_id = @coverId
         WHERE id = @courseId AND tenant_id = @tenantId AND cover_file_id IS NULL`,
        { coverId: lessons[0].cover_file_id, courseId, tenantId }
      );
    } catch (error) {
      logger.error('Course cover refresh failed', { tenantId, courseId, error });
    }
  }

  /** Refreshes a lesson's cover, then its course's cover (the course is found through the module). */
  static async refreshCoversForLesson(tenantId: number, lessonId: number): Promise<void> {
    await CoverService.refreshLessonCover(tenantId, lessonId);
    try {
      const rows = await DatabaseService.query<{ course_id: number }>(
        `SELECT m.course_id
         FROM lessons l
         JOIN modules m ON m.id = l.module_id
         WHERE l.id = @lessonId AND l.tenant_id = @tenantId`,
        { lessonId, tenantId }
      );
      if (rows.length > 0) {
        await CoverService.refreshCourseCover(tenantId, Number(rows[0].course_id));
      }
    } catch (error) {
      logger.error('Course cover refresh failed', { tenantId, lessonId, error });
    }
  }

  /**
   * Manual backfill (not routed): refreshes every non-deleted lesson, then every course,
   * so courses see the covers their lessons just gained. Limited to one tenant if given.
   */
  static async backfillAll(tenantId?: number): Promise<{ lessons: number; courses: number }> {
    const tenantFilter = tenantId !== undefined ? 'AND tenant_id = @tenantId' : '';
    const params: Record<string, any> = tenantId !== undefined ? { tenantId } : {};
    const counts = { lessons: 0, courses: 0 };
    try {
      const lessons = await DatabaseService.query<{ id: number; tenant_id: number }>(
        `SELECT id, tenant_id FROM lessons WHERE deleted_at IS NULL ${tenantFilter} ORDER BY id`,
        params
      );
      for (const lesson of lessons) {
        await CoverService.refreshLessonCover(Number(lesson.tenant_id), Number(lesson.id));
        counts.lessons++;
      }

      const courses = await DatabaseService.query<{ id: number; tenant_id: number }>(
        `SELECT id, tenant_id FROM courses WHERE deleted_at IS NULL ${tenantFilter} ORDER BY id`,
        params
      );
      for (const course of courses) {
        await CoverService.refreshCourseCover(Number(course.tenant_id), Number(course.id));
        counts.courses++;
      }
    } catch (error) {
      logger.error('Cover backfill failed', { tenantId, error });
    }
    return counts;
  }
}
