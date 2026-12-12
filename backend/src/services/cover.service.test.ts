import { CoverService } from './cover.service';
import { DatabaseService } from './database.service';
import { logger } from '../utils/logger';

jest.mock('./database.service');
jest.mock('../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

const TENANT = 10;

/** Answers each query by a distinctive fragment of its SQL; unmatched queries return no rows. */
function answerQueries(answers: Record<string, any[] | Error>) {
  mockedQuery.mockImplementation((sql: string) => {
    const hit = Object.keys(answers).find((needle) => sql.includes(needle));
    if (hit === undefined) return Promise.resolve([]);
    const answer = answers[hit];
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  });
}

const IMAGE_QUERY = 'JOIN file_assets f ON f.id = c.file_id';
const TEXT_QUERY = "AND type = 'text'";
const FILE_LOOKUP = 'FROM file_assets WHERE id';
const LESSON_COVER_QUERY = 'SELECT cover_file_id FROM lessons';
const COURSE_COVER_QUERY = 'SELECT cover_file_id FROM courses';
const COURSE_FIRST_LESSON_QUERY = 'JOIN modules m ON m.id = l.module_id AND m.tenant_id';

describe('CoverService.deriveLessonCover', () => {
  it('prefers the first image content over an image embedded in text', async () => {
    answerQueries({
      [IMAGE_QUERY]: [{ file_id: 5 }],
      [TEXT_QUERY]: [{ body: '<img src="/api/v1/files/12/stream">' }],
    });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBe(5);
  });

  it('only looks at images of the tenant', async () => {
    answerQueries({ [IMAGE_QUERY]: [] });

    await CoverService.deriveLessonCover(TENANT, 3);

    const [sql, params] = mockedQuery.mock.calls[0];
    expect(sql).toContain('f.tenant_id = @tenantId');
    expect(sql).toContain('c.tenant_id = @tenantId');
    expect(params).toEqual({ tenantId: TENANT, lessonId: 3 });
  });

  it('falls back to an <img> pointing at /api/v1/files/<id>/stream in a text body', async () => {
    answerQueries({
      [IMAGE_QUERY]: [],
      [TEXT_QUERY]: [{ body: '<p>Intro</p><img src="/api/v1/files/12/stream" alt="">' }],
      [FILE_LOOKUP]: [{ id: 12 }],
    });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBe(12);
    expect(mockedQuery).toHaveBeenCalledWith(expect.stringContaining(FILE_LOOKUP), { fileId: 12, tenantId: TENANT });
  });

  it('accepts a /download URL and single-quoted src too', async () => {
    answerQueries({
      [IMAGE_QUERY]: [],
      [TEXT_QUERY]: [{ body: "<img alt='x' src='/api/v1/files/7/download'>" }],
      [FILE_LOOKUP]: [{ id: 7 }],
    });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBe(7);
  });

  it('ignores an id that the tenant-filtered file_assets lookup does not return', async () => {
    answerQueries({
      [IMAGE_QUERY]: [],
      [TEXT_QUERY]: [{ body: '<img src="/api/v1/files/99/stream">' }],
      [FILE_LOOKUP]: [],
    });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBeNull();
    expect(mockedQuery).toHaveBeenCalledWith(expect.stringContaining(FILE_LOOKUP), { fileId: 99, tenantId: TENANT });
  });

  it('returns null when nothing usable is found', async () => {
    answerQueries({
      [IMAGE_QUERY]: [],
      [TEXT_QUERY]: [{ body: '<p>Plain text, no picture</p>' }, { body: '<img src="https://example.com/a.png">' }],
    });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBeNull();
    expect(mockedQuery).toHaveBeenCalledTimes(2);
  });

  it('swallows query errors and returns null', async () => {
    answerQueries({ [IMAGE_QUERY]: new Error('connection lost') });

    await expect(CoverService.deriveLessonCover(TENANT, 3)).resolves.toBeNull();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('CoverService.refreshLessonCover', () => {
  it('writes the derived cover while the lesson has none, guarded by IS NULL', async () => {
    answerQueries({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [IMAGE_QUERY]: [{ file_id: 5 }],
    });
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).toHaveBeenCalledTimes(1);
    const [sql, params] = mockedExecute.mock.calls[0];
    expect(sql).toContain('cover_file_id IS NULL');
    expect(params).toEqual({ coverId: 5, lessonId: 3, tenantId: TENANT });
  });

  it('never overwrites an existing (explicit) cover', async () => {
    answerQueries({
      [LESSON_COVER_QUERY]: [{ cover_file_id: 7 }],
      [IMAGE_QUERY]: [{ file_id: 5 }],
    });

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).not.toHaveBeenCalled();
  });

  it('swallows errors so content creation cannot fail on it', async () => {
    answerQueries({ [LESSON_COVER_QUERY]: new Error('deadlock') });

    await expect(CoverService.refreshLessonCover(TENANT, 3)).resolves.toBeUndefined();
    expect(mockedExecute).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('CoverService.refreshCourseCover', () => {
  it('takes the cover of the first lesson (in course order) that has one', async () => {
    answerQueries({
      [COURSE_COVER_QUERY]: [{ cover_file_id: null }],
      [COURSE_FIRST_LESSON_QUERY]: [{ cover_file_id: 8 }],
    });
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });

    await CoverService.refreshCourseCover(TENANT, 2);

    const lessonQuery = mockedQuery.mock.calls.find(([sql]: [string]) => sql.includes(COURSE_FIRST_LESSON_QUERY))[0];
    expect(lessonQuery).toContain('ORDER BY m.position, l.position');
    expect(lessonQuery).toContain('l.deleted_at IS NULL');
    const [sql, params] = mockedExecute.mock.calls[0];
    expect(sql).toContain('cover_file_id IS NULL');
    expect(params).toEqual({ coverId: 8, courseId: 2, tenantId: TENANT });
  });

  it('leaves a course that already has a cover alone', async () => {
    answerQueries({
      [COURSE_COVER_QUERY]: [{ cover_file_id: 4 }],
      [COURSE_FIRST_LESSON_QUERY]: [{ cover_file_id: 8 }],
    });

    await CoverService.refreshCourseCover(TENANT, 2);

    expect(mockedExecute).not.toHaveBeenCalled();
  });

  it('swallows errors', async () => {
    answerQueries({ [COURSE_COVER_QUERY]: new Error('timeout') });

    await expect(CoverService.refreshCourseCover(TENANT, 2)).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('CoverService.resolveCoverFileId', () => {
  it('passes undefined through and turns null into a clear', async () => {
    await expect(CoverService.resolveCoverFileId(TENANT, undefined)).resolves.toBeUndefined();
    await expect(CoverService.resolveCoverFileId(TENANT, null)).resolves.toBeNull();
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('accepts a file of the tenant', async () => {
    answerQueries({ [FILE_LOOKUP]: [{ id: 21 }] });

    await expect(CoverService.resolveCoverFileId(TENANT, '21')).resolves.toBe(21);
  });

  it('rejects a file that is not the tenant\'s', async () => {
    answerQueries({ [FILE_LOOKUP]: [] });

    await expect(CoverService.resolveCoverFileId(TENANT, 21)).rejects.toThrow();
  });
});
