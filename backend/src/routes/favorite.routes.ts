import { Router } from 'express';
import { body, param, validationResult } from 'express-validator';
import { DatabaseService } from '../services/database.service';
import { categoryCoverSql, courseFileTypeCoverSql, lessonFileTypeCoverSql } from '../services/cover-fallback';
import { authenticate, AuthRequest } from '../middleware/auth.middleware';
import { BadRequestError, NotFoundError } from '../middleware/error.middleware';
import { andExternalCourseCondition, ExternalCatalogService } from '../services/external-catalog.service';

const router = Router();

const validate = (req: any) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    throw BadRequestError('Validation error', 'VALIDATION_ERROR', errors.array());
  }
};

/**
 * @route GET /api/v1/favorites
 * @desc List the current user's favorited courses and lessons, merged and
 * sorted by most recently favorited first.
 */
router.get('/', authenticate, async (req: AuthRequest, res, next) => {
  try {
    const userId = req.user!.id;
    const tenantId = req.user!.tenantId;
    // External participants: favorites of courses (and their lessons) outside
    // their catalogue are not returned (no-op for staff).
    const ext = andExternalCourseCondition('c', req.user);

    const courseFavorites = await DatabaseService.query<any>(
      `SELECT f.id, f.favoritable_id as item_id, f.created_at, c.public_id, c.title, c.cover_file_id,
              ${categoryCoverSql("c")} as category_cover_file_id,
              ${courseFileTypeCoverSql("c")} as file_type_cover_file_id
       FROM favorites f
       JOIN courses c ON c.id = f.favoritable_id
       WHERE f.user_id = @userId AND f.tenant_id = @tenantId
         AND f.favoritable_type = 'course' AND c.deleted_at IS NULL${ext.sql}`,
      { userId, tenantId, ...ext.params }
    );

    const lessonFavorites = await DatabaseService.query<any>(
      `SELECT f.id, f.favoritable_id as item_id, f.created_at,
              l.public_id, l.title, l.type, l.duration_min, l.is_mandatory, l.cover_file_id,
              m.id as module_id, m.title as module_title,
              m.course_id, c.public_id as course_public_id, c.title as course_title, c.cover_file_id as course_cover_file_id,
              ${categoryCoverSql("c")} as category_cover_file_id,
              ${lessonFileTypeCoverSql("l")} as file_type_cover_file_id,
              (SELECT string_agg(ct.type, ',' ORDER BY ct.position, ct.id) FROM contents ct WHERE ct.lesson_id = l.id AND ct.tenant_id = @tenantId) as content_types,
              (SELECT ct.url FROM contents ct WHERE ct.lesson_id = l.id AND ct.tenant_id = @tenantId AND ct.type = 'youtube_link' ORDER BY ct.position, ct.id LIMIT 1) as youtube_url,
              (SELECT l2.cover_file_id FROM lessons l2 JOIN modules m2 ON l2.module_id = m2.id WHERE m2.course_id = c.id AND l2.tenant_id = @tenantId AND l2.deleted_at IS NULL AND l2.cover_file_id IS NOT NULL ORDER BY m2.position, l2.position LIMIT 1) as sibling_cover_file_id
       FROM favorites f
       JOIN lessons l ON l.id = f.favoritable_id
       JOIN modules m ON m.id = l.module_id
       JOIN courses c ON c.id = m.course_id
       WHERE f.user_id = @userId AND f.tenant_id = @tenantId
         AND f.favoritable_type = 'lesson' AND l.deleted_at IS NULL${ext.sql}`,
      { userId, tenantId, ...ext.params }
    );

    const favorites = [
      ...courseFavorites.map((row: any) => ({
        id: row.id,
        type: 'course' as const,
        itemId: row.item_id,
        publicId: row.public_id,
        title: row.title,
        coverFileId: row.cover_file_id ?? null,
        cover_file_id: row.cover_file_id ?? null,
        categoryCoverFileId: row.category_cover_file_id ?? null,
        category_cover_file_id: row.category_cover_file_id ?? null,
        fileTypeCoverFileId: row.file_type_cover_file_id ?? null,
        file_type_cover_file_id: row.file_type_cover_file_id ?? null,
        createdAt: row.created_at,
      })),
      ...lessonFavorites.map((row: any) => ({
        id: row.id,
        type: 'lesson' as const,
        itemId: row.item_id,
        publicId: row.public_id,
        title: row.title,
        lessonType: row.type,
        durationMin: row.duration_min,
        isMandatory: row.is_mandatory,
        coverFileId: row.cover_file_id ?? null,
        cover_file_id: row.cover_file_id ?? null,
        moduleId: row.module_id,
        moduleTitle: row.module_title,
        courseId: row.course_id,
        coursePublicId: row.course_public_id,
        courseTitle: row.course_title,
        courseCoverFileId: row.course_cover_file_id ?? null,
        course_cover_file_id: row.course_cover_file_id ?? null,
        categoryCoverFileId: row.category_cover_file_id ?? null,
        category_cover_file_id: row.category_cover_file_id ?? null,
        fileTypeCoverFileId: row.file_type_cover_file_id ?? null,
        file_type_cover_file_id: row.file_type_cover_file_id ?? null,
        youtube_url: row.youtube_url ?? null,
        sibling_cover_file_id: row.sibling_cover_file_id ?? null,
        contentTypes: row.content_types ?? null,
        content_types: row.content_types ?? null,
        createdAt: row.created_at,
      })),
    ].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ success: true, data: favorites });
  } catch (error) {
    next(error);
  }
});

/**
 * @route POST /api/v1/favorites
 * @desc Favorite a course or a lesson. Idempotent -- favoriting an
 * already-favorited item is a no-op, not an error (toggle-button friendly).
 */
router.post(
  '/',
  authenticate,
  [
    body('type').isIn(['course', 'lesson']),
    body('id').isInt(),
  ],
  async (req: AuthRequest, res, next) => {
    try {
      validate(req);
      const { type, id } = req.body;
      const userId = req.user!.id;
      const tenantId = req.user!.tenantId;

      const targetTable = type === 'course' ? 'courses' : 'lessons';
      const target = await DatabaseService.query<{ id: number }>(
        `SELECT id FROM ${targetTable} WHERE id = @id AND tenant_id = @tenantId AND deleted_at IS NULL`,
        { id, tenantId }
      );
      if (target.length === 0) {
        throw NotFoundError(type === 'course' ? 'Course' : 'Lesson');
      }
      // An external can't favorite a course (or lesson) outside their catalogue: 404 like an unknown one.
      await ExternalCatalogService.assertVisible(type, id, tenantId, req.user);

      const existing = await DatabaseService.query<{ id: number }>(
        `SELECT id FROM favorites
         WHERE user_id = @userId AND tenant_id = @tenantId AND favoritable_type = @type AND favoritable_id = @id`,
        { userId, tenantId, type, id }
      );

      if (existing.length === 0) {
        await DatabaseService.execute(
          `INSERT INTO favorites (tenant_id, user_id, favoritable_type, favoritable_id)
           VALUES (@tenantId, @userId, @type, @id)`,
          { tenantId, userId, type, id }
        );
      }

      res.status(201).json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route DELETE /api/v1/favorites/:type/:id
 * @desc Remove a favorite. Idempotent -- removing one that isn't favorited
 * is not an error.
 */
router.delete(
  '/:type/:id',
  authenticate,
  [
    param('type').isIn(['course', 'lesson']),
    param('id').isInt(),
  ],
  async (req: AuthRequest, res, next) => {
    try {
      validate(req);
      const { type } = req.params;
      const id = parseInt(req.params.id, 10);

      await DatabaseService.execute(
        `DELETE FROM favorites
         WHERE user_id = @userId AND tenant_id = @tenantId AND favoritable_type = @type AND favoritable_id = @id`,
        { userId: req.user!.id, tenantId: req.user!.tenantId, type, id }
      );

      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
