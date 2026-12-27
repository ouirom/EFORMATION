/**
 * SQL fragments for the default-image fallback (migration 052). They return the image a
 * course or lesson falls back to when it has no cover of its own. The frontend walks the
 * chain in order and skips any image that fails to load (see CoverChainImage):
 *
 *   Lesson : own cover -> YouTube thumbnail -> another lesson's cover -> course cover
 *            -> category image -> file-type image  (the last two are the fragments below)
 *   Course : own cover -> category image -> file-type image of its first lesson
 *
 * Every fragment is a scalar subquery, so it can be selected next to any course or lesson row.
 * Each one is tenant-scoped through the row's own tenant_id.
 */

/** Priority of a lesson's contents when several have a file-type image: main media first. */
const CONTENT_TYPE_PRIORITY = `CASE ct.type
  WHEN 'video_mp4' THEN 1
  WHEN 'youtube_link' THEN 2
  WHEN 'pdf' THEN 3
  WHEN 'docx' THEN 4
  WHEN 'image' THEN 5
  ELSE 6 END`;

/** Category image of a course: the cover of the categories row its `category` code points at. */
export function categoryCoverSql(courseAlias: string): string {
  return `(SELECT cat.cover_file_id FROM categories cat
    WHERE cat.tenant_id = ${courseAlias}.tenant_id AND cat.code = ${courseAlias}.category
    LIMIT 1)`;
}

/**
 * File-type image of a lesson: the image of its main content type that has one
 * (a content type without an image is skipped in favour of the next content).
 */
export function lessonFileTypeCoverSql(lessonAlias: string): string {
  return `(SELECT ftc.cover_file_id FROM contents ct
    JOIN file_type_covers ftc
      ON ftc.tenant_id = ct.tenant_id AND ftc.content_type = ct.type AND ftc.cover_file_id IS NOT NULL
    WHERE ct.lesson_id = ${lessonAlias}.id AND ct.tenant_id = ${lessonAlias}.tenant_id
    ORDER BY ${CONTENT_TYPE_PRIORITY}, ct.position, ct.id
    LIMIT 1)`;
}

/** File-type image of a course: the lesson file-type image of its first lesson (module, then lesson order). */
export function courseFileTypeCoverSql(courseAlias: string): string {
  return `(SELECT ${lessonFileTypeCoverSql('fl')} FROM lessons fl
    JOIN modules fm ON fm.id = fl.module_id
    WHERE fm.course_id = ${courseAlias}.id AND fl.deleted_at IS NULL
    ORDER BY fm.position, fl.position, fl.id
    LIMIT 1)`;
}
