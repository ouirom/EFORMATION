import { DatabaseService } from './database.service';
import { PreviewService } from './preview.service';
import { BadRequestError } from '../middleware/error.middleware';
import { logger } from '../utils/logger';

// An <img> tag inside a text content, and the uploaded-file URL it points at. The
// editor writes uploads as /api/v1/files/<id>/stream (or /download); only the id matters.
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*["']([^"']*)["']/i;
const FILE_URL_RE = /\/files\/(\d+)\/(?:stream|download)(?:[/?#]|$)/;
// Filename of a generated preview: lesson-preview-<sourceFileId>.jpg (see generatePreviewCover).
const PREVIEW_NAME_RE = /^lesson-preview-(\d+)\.jpg$/;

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

/** Source file id recorded in a generated preview's filename, or null for any other file. */
function previewSourceId(filename: string | null | undefined): number | null {
  const id = PREVIEW_NAME_RE.exec(filename ?? '')?.[1];
  return id ? Number(id) : null;
}

/** An uploaded file a lesson cover can be generated from. */
interface PreviewSource {
  fileId: number;
  storageKey: string;
  kind: 'video' | 'pdf';
}

/**
 * Cover images for courses and lessons (columns cover_file_id, migration 051).
 *
 * A lesson cover is derived from its content, in this order:
 *   1. the first image content, else the first image embedded in a text content;
 *   2. when there is none, a generated preview: a frame of the first uploaded video
 *      (video_mp4), else page 1 of the first PDF (not when the lesson has a YouTube link,
 *      whose thumbnail the UI shows instead). See PreviewService and generatePreviewCover.
 * Derivation only fills a NULL cover, so a cover set explicitly through the API is never
 * overwritten. A generated preview is replaced when the lesson gets a real image, and is
 * cleared when its source file is no longer content of the lesson. A course cover falls back
 * to the first lesson (in course order) that has one. The refresh functions never throw:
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

  /** Source file id if `fileId` is a generated preview of `tenantId`, else null (manual or image covers too). */
  private static async previewSourceOf(tenantId: number, fileId: number): Promise<number | null> {
    const rows = await DatabaseService.query<{ filename: string }>(
      'SELECT filename FROM file_assets WHERE id = @fileId AND tenant_id = @tenantId',
      { fileId, tenantId }
    );
    return previewSourceId(rows[0]?.filename);
  }

  /** Whether the lesson still has the file as one of its contents. */
  private static async isSourceInLesson(tenantId: number, lessonId: number, fileId: number): Promise<boolean> {
    const rows = await DatabaseService.query<{ id: number }>(
      `SELECT id FROM contents
       WHERE lesson_id = @lessonId AND tenant_id = @tenantId AND file_id = @fileId
       LIMIT 1`,
      { lessonId, tenantId, fileId }
    );
    return rows.length > 0;
  }

  /**
   * The uploaded file a preview cover would come from: the first video, else the first PDF,
   * and a PDF is ignored when the lesson has a YouTube link. Null when there is neither.
   */
  static async findPreviewSource(tenantId: number, lessonId: number): Promise<PreviewSource | null> {
    const video = await DatabaseService.query<{ file_id: number; storage_key: string }>(
      `SELECT c.file_id, f.storage_key
       FROM contents c
       JOIN file_assets AS f ON f.id = c.file_id AND f.tenant_id = @tenantId
       WHERE c.lesson_id = @lessonId AND c.tenant_id = @tenantId
         AND c.type = 'video_mp4' AND c.file_id IS NOT NULL
       ORDER BY c.position, c.id
       LIMIT 1`,
      { tenantId, lessonId }
    );
    if (video.length > 0) {
      return { fileId: Number(video[0].file_id), storageKey: video[0].storage_key, kind: 'video' };
    }

    const youtube = await DatabaseService.query<{ id: number }>(
      `SELECT id FROM contents WHERE lesson_id = @lessonId AND tenant_id = @tenantId AND type = 'youtube_link' LIMIT 1`,
      { tenantId, lessonId }
    );
    if (youtube.length > 0) return null;

    const pdf = await DatabaseService.query<{ file_id: number; storage_key: string }>(
      `SELECT c.file_id, f.storage_key
       FROM contents c
       JOIN file_assets AS f ON f.id = c.file_id AND f.tenant_id = @tenantId
       WHERE c.lesson_id = @lessonId AND c.tenant_id = @tenantId
         AND c.type = 'pdf' AND c.file_id IS NOT NULL
       ORDER BY c.position, c.id
       LIMIT 1`,
      { tenantId, lessonId }
    );
    if (pdf.length > 0) {
      return { fileId: Number(pdf[0].file_id), storageKey: pdf[0].storage_key, kind: 'pdf' };
    }
    return null;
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

  /**
   * Brings a lesson's cover in line with its content (see the class comment for the order).
   * `previews`: 'queue' schedules a background generation when nothing else applies (the
   * request path); 'skip' leaves generation to the caller (the backfill).
   */
  static async refreshLessonCover(tenantId: number, lessonId: number, previews: 'queue' | 'skip' = 'queue'): Promise<void> {
    try {
      const rows = await DatabaseService.query<{ cover_file_id: number | null }>(
        'SELECT cover_file_id FROM lessons WHERE id = @lessonId AND tenant_id = @tenantId',
        { lessonId, tenantId }
      );
      if (rows.length === 0) return;

      const current = rows[0].cover_file_id != null ? Number(rows[0].cover_file_id) : null;
      const affectedCourses: number[] = [];
      if (current !== null) {
        const sourceId = await CoverService.previewSourceOf(tenantId, current);
        if (sourceId === null) return; // a manual or image cover: never touched

        const stale = !(await CoverService.isSourceInLesson(tenantId, lessonId, sourceId));
        // A generated preview gives way to a real image of the lesson, and to nothing else.
        if (!stale && (await CoverService.deriveLessonCover(tenantId, lessonId)) === null) return;

        affectedCourses.push(...(await CoverService.clearPreviewCover(tenantId, lessonId, current)));
      }

      const coverId = await CoverService.deriveLessonCover(tenantId, lessonId);
      if (coverId !== null) {
        await DatabaseService.execute(
          `UPDATE lessons SET cover_file_id = @coverId
           WHERE id = @lessonId AND tenant_id = @tenantId AND cover_file_id IS NULL`,
          { coverId, lessonId, tenantId }
        );
      } else if (previews === 'queue' && (await CoverService.findPreviewSource(tenantId, lessonId)) !== null) {
        PreviewService.enqueue(`${tenantId}:${lessonId}`, () => CoverService.generatePreviewCover(tenantId, lessonId));
      }

      for (const courseId of affectedCourses) {
        await CoverService.refreshCourseCover(tenantId, courseId);
      }
    } catch (error) {
      logger.error('Lesson cover refresh failed', { tenantId, lessonId, error });
    }
  }

  /**
   * Clears a lesson's generated preview cover, and the cover of every course that shows that
   * same file. Returns the ids of those courses, so the caller can re-derive their covers.
   */
  private static async clearPreviewCover(tenantId: number, lessonId: number, previewId: number): Promise<number[]> {
    const courses = await DatabaseService.query<{ id: number }>(
      'SELECT id FROM courses WHERE tenant_id = @tenantId AND cover_file_id = @previewId',
      { tenantId, previewId }
    );
    await DatabaseService.execute(
      `UPDATE courses SET cover_file_id = NULL WHERE tenant_id = @tenantId AND cover_file_id = @previewId`,
      { tenantId, previewId }
    );
    await DatabaseService.execute(
      `UPDATE lessons SET cover_file_id = NULL
       WHERE id = @lessonId AND tenant_id = @tenantId AND cover_file_id = @previewId`,
      { lessonId, tenantId, previewId }
    );
    return courses.map((course) => Number(course.id));
  }

  /**
   * Generates the preview cover of a lesson that has no cover: a frame of its video, else page 1
   * of its PDF. Reuses an existing preview of the same source file, and saves a new one as a
   * file_asset of the tenant named lesson-preview-<sourceFileId>.jpg. Returns true when a cover
   * was set. Never throws; runs one at a time through PreviewService.enqueue on the request path.
   */
  static async generatePreviewCover(tenantId: number, lessonId: number): Promise<boolean> {
    try {
      const rows = await DatabaseService.query<{ cover_file_id: number | null }>(
        'SELECT cover_file_id FROM lessons WHERE id = @lessonId AND tenant_id = @tenantId',
        { lessonId, tenantId }
      );
      if (rows.length === 0 || rows[0].cover_file_id != null) return false;

      const source = await CoverService.findPreviewSource(tenantId, lessonId);
      if (source === null) return false;

      let previewId = await CoverService.existingPreviewId(tenantId, source.fileId);
      if (previewId === null) {
        const inputPath = PreviewService.resolveUploadPath(source.storageKey);
        if (!inputPath) return false;

        const jpeg = source.kind === 'video'
          ? await PreviewService.videoFrameJpeg(inputPath)
          : await PreviewService.pdfFirstPageJpeg(inputPath);
        if (!jpeg) return false;

        const storageKey = await PreviewService.writeJpeg(jpeg, source.fileId);
        const inserted = await DatabaseService.query<{ id: number }>(
          `INSERT INTO file_assets (tenant_id, filename, mime_type, size_bytes, storage_key, created_by)
           VALUES (@tenantId, @filename, 'image/jpeg', @sizeBytes, @storageKey, NULL)
           RETURNING id`,
          { tenantId, filename: `lesson-preview-${source.fileId}.jpg`, sizeBytes: jpeg.length, storageKey }
        );
        previewId = Number(inserted[0].id);
      }

      const updated = await DatabaseService.execute(
        `UPDATE lessons SET cover_file_id = @previewId
         WHERE id = @lessonId AND tenant_id = @tenantId AND cover_file_id IS NULL`,
        { previewId, lessonId, tenantId }
      );
      if (!updated || Number(updated.rowsAffected ?? 0) === 0) return false;

      await CoverService.refreshCoversForLessonCourse(tenantId, lessonId);
      return true;
    } catch (error) {
      logger.error('Lesson preview cover generation failed', { tenantId, lessonId, error });
      return false;
    }
  }

  /** The tenant's existing generated preview of `sourceFileId`, if any. */
  private static async existingPreviewId(tenantId: number, sourceFileId: number): Promise<number | null> {
    const rows = await DatabaseService.query<{ id: number }>(
      'SELECT id FROM file_assets WHERE tenant_id = @tenantId AND filename = @filename ORDER BY id DESC LIMIT 1',
      { tenantId, filename: `lesson-preview-${sourceFileId}.jpg` }
    );
    return rows.length > 0 ? Number(rows[0].id) : null;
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
    await CoverService.refreshCoversForLessonCourse(tenantId, lessonId);
  }

  /** Refreshes the cover of the course a lesson belongs to (found through its module). */
  private static async refreshCoversForLessonCourse(tenantId: number, lessonId: number): Promise<void> {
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
   * Manual backfill (not routed, see scripts/generate_covers.ts): refreshes every non-deleted
   * lesson, generating preview covers one lesson at a time where nothing else applies, then
   * every course, so courses see the covers their lessons just gained. Limited to one tenant
   * if given. `previews` counts the covers generated from video or PDF.
   */
  static async backfillAll(tenantId?: number): Promise<{ lessons: number; courses: number; previews: number }> {
    const tenantFilter = tenantId !== undefined ? 'AND tenant_id = @tenantId' : '';
    const params: Record<string, any> = tenantId !== undefined ? { tenantId } : {};
    const counts = { lessons: 0, courses: 0, previews: 0 };
    try {
      const lessons = await DatabaseService.query<{ id: number; tenant_id: number }>(
        `SELECT id, tenant_id FROM lessons WHERE deleted_at IS NULL ${tenantFilter} ORDER BY id`,
        params
      );
      for (const lesson of lessons) {
        const lessonTenantId = Number(lesson.tenant_id);
        const lessonId = Number(lesson.id);
        await CoverService.refreshLessonCover(lessonTenantId, lessonId, 'skip');
        if (await CoverService.generatePreviewCover(lessonTenantId, lessonId)) counts.previews++;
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
