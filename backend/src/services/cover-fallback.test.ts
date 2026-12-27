import { categoryCoverSql, courseFileTypeCoverSql, lessonFileTypeCoverSql } from './cover-fallback';

describe('default image fallback SQL', () => {
  it('takes the category image from the course row, tenant-scoped', () => {
    const sql = categoryCoverSql('c');
    expect(sql).toContain('cat.code = c.category');
    expect(sql).toContain('cat.tenant_id = c.tenant_id');
    expect(sql).toContain('cat.cover_file_id');
  });

  it('takes the file-type image of the main content that has one, in priority order', () => {
    const sql = lessonFileTypeCoverSql('l');
    expect(sql).toContain('ftc.content_type = ct.type');
    expect(sql).toContain('ftc.cover_file_id IS NOT NULL');
    expect(sql.indexOf("'video_mp4' THEN 1")).toBeLessThan(sql.indexOf("'pdf' THEN 3"));
    expect(sql.indexOf("'pdf' THEN 3")).toBeLessThan(sql.indexOf("ELSE 6"));
    expect(sql).toContain('ct.lesson_id = l.id');
  });

  it('takes the course file-type image from its first lesson', () => {
    const sql = courseFileTypeCoverSql('c');
    expect(sql).toContain('fm.course_id = c.id');
    expect(sql).toContain('ORDER BY fm.position, fl.position, fl.id');
    expect(sql).toContain('fl.deleted_at IS NULL');
  });
});
