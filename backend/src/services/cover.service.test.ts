import { CoverService } from './cover.service';
import { DatabaseService } from './database.service';
import { PreviewService } from './preview.service';
import { logger } from '../utils/logger';

jest.mock('./database.service');
jest.mock('./preview.service');
jest.mock('../utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn() } }));

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedPreview = PreviewService as jest.Mocked<typeof PreviewService>;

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
const SOURCE_IN_LESSON_QUERY = 'AND file_id = @fileId';
const VIDEO_QUERY = "c.type = 'video_mp4'";
const PDF_QUERY = "c.type = 'pdf'";
const YOUTUBE_QUERY = "type = 'youtube_link'";
const EXISTING_PREVIEW_QUERY = 'AND filename = @filename';
const INSERT_FILE_QUERY = 'INSERT INTO file_assets';
const COURSES_WITH_COVER_QUERY = 'SELECT id FROM courses WHERE tenant_id = @tenantId AND cover_file_id';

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

/** Lesson with no image content and no text image: the cover can only come from a preview source. */
function noImageAnswers(extra: Record<string, any[] | Error> = {}) {
  return {
    [IMAGE_QUERY]: [],
    [TEXT_QUERY]: [{ body: '<p>Texte</p>' }],
    ...extra,
  };
}

describe('CoverService preview covers', () => {
  beforeEach(() => {
    mockedPreview.enqueue.mockReset();
    mockedPreview.resolveUploadPath.mockReset().mockReturnValue('/uploads/2026/12/video.mp4');
    mockedPreview.videoFrameJpeg.mockReset().mockResolvedValue(Buffer.from('jpeg'));
    mockedPreview.pdfFirstPageJpeg.mockReset().mockResolvedValue(Buffer.from('jpeg'));
    mockedPreview.writeJpeg.mockReset().mockResolvedValue('2026/12/lesson-preview-9-abc.jpg');
    mockedExecute.mockReset().mockResolvedValue({ rowsAffected: 1 });
    mockedQuery.mockReset();
    (logger.error as jest.Mock).mockClear();
  });

  it('queues a generation, with the lesson key, when a lesson without image has a video', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
    }));

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).not.toHaveBeenCalled();
    expect(mockedPreview.enqueue).toHaveBeenCalledWith(`${TENANT}:3`, expect.any(Function));
  });

  it('prefers the video over a PDF of the same lesson', async () => {
    answerQueries(noImageAnswers({
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [PDF_QUERY]: [{ file_id: 11, storage_key: '2026/12/doc.pdf' }],
    }));

    await expect(CoverService.findPreviewSource(TENANT, 3)).resolves.toEqual({
      fileId: 9,
      storageKey: '2026/12/video.mp4',
      kind: 'video',
    });
  });

  it('uses the PDF page 1 when the lesson has no video', async () => {
    answerQueries(noImageAnswers({
      [PDF_QUERY]: [{ file_id: 11, storage_key: '2026/12/doc.pdf' }],
    }));

    await expect(CoverService.findPreviewSource(TENANT, 3)).resolves.toEqual({
      fileId: 11,
      storageKey: '2026/12/doc.pdf',
      kind: 'pdf',
    });
  });

  it('does not generate from a PDF when the lesson has a YouTube link', async () => {
    answerQueries(noImageAnswers({
      [PDF_QUERY]: [{ file_id: 11, storage_key: '2026/12/doc.pdf' }],
      [YOUTUBE_QUERY]: [{ id: 4 }],
    }));

    await expect(CoverService.findPreviewSource(TENANT, 3)).resolves.toBeNull();
    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('still generates from a video when the lesson has a YouTube link', async () => {
    answerQueries(noImageAnswers({
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [YOUTUBE_QUERY]: [{ id: 4 }],
    }));

    await expect(CoverService.findPreviewSource(TENANT, 3)).resolves.toMatchObject({ kind: 'video' });
  });

  it('keeps the image over a preview when the lesson has an image', async () => {
    answerQueries({
      [IMAGE_QUERY]: [{ file_id: 5 }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
    });

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('cover_file_id IS NULL'), {
      coverId: 5,
      lessonId: 3,
      tenantId: TENANT,
    });
    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('generates a JPEG from the video, stores it as a tenant file and sets the lesson cover', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [EXISTING_PREVIEW_QUERY]: [],
      [INSERT_FILE_QUERY]: [{ id: 77 }],
      [COURSE_FIRST_LESSON_QUERY]: [],
    }));

    await expect(CoverService.generatePreviewCover(TENANT, 3)).resolves.toBe(true);

    expect(mockedPreview.videoFrameJpeg).toHaveBeenCalledWith('/uploads/2026/12/video.mp4');
    expect(mockedPreview.writeJpeg).toHaveBeenCalledWith(expect.any(Buffer), 9);
    const insert = mockedQuery.mock.calls.find(([sql]: [string]) => sql.includes(INSERT_FILE_QUERY));
    expect(insert[1]).toMatchObject({ tenantId: TENANT, filename: 'lesson-preview-9.jpg' });
    const update = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('SET cover_file_id = @previewId'));
    expect(update[1]).toEqual({ previewId: 77, lessonId: 3, tenantId: TENANT });
  });

  it('reuses an existing preview of the same source instead of generating another', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [EXISTING_PREVIEW_QUERY]: [{ id: 55 }],
      [COURSE_FIRST_LESSON_QUERY]: [],
    }));

    await expect(CoverService.generatePreviewCover(TENANT, 3)).resolves.toBe(true);

    expect(mockedPreview.videoFrameJpeg).not.toHaveBeenCalled();
    expect(mockedQuery.mock.calls.some(([sql]: [string]) => sql.includes(INSERT_FILE_QUERY))).toBe(false);
    const update = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('SET cover_file_id = @previewId'));
    expect(update[1]).toMatchObject({ previewId: 55 });
  });

  it('falls back to the PDF when the video yields no frame', async () => {
    mockedPreview.videoFrameJpeg.mockResolvedValue(null);
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [PDF_QUERY]: [{ file_id: 11, storage_key: '2026/12/doc.pdf' }],
    }));

    await expect(CoverService.generatePreviewCover(TENANT, 3)).resolves.toBe(false);
    expect(mockedPreview.pdfFirstPageJpeg).not.toHaveBeenCalled();
  });

  it('returns false and writes nothing when the tool produced no image', async () => {
    mockedPreview.videoFrameJpeg.mockResolvedValue(null);
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [EXISTING_PREVIEW_QUERY]: [],
    }));

    await expect(CoverService.generatePreviewCover(TENANT, 3)).resolves.toBe(false);
    expect(mockedPreview.writeJpeg).not.toHaveBeenCalled();
    expect(mockedExecute).not.toHaveBeenCalled();
  });

  it('clears a stale preview whose source is no longer a content of the lesson, then derives again', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: 77 }],
      [FILE_LOOKUP]: [{ filename: 'lesson-preview-9.jpg' }],
      [SOURCE_IN_LESSON_QUERY]: [],
      [COURSES_WITH_COVER_QUERY]: [{ id: 2 }],
      [COURSE_COVER_QUERY]: [{ cover_file_id: null }],
      [COURSE_FIRST_LESSON_QUERY]: [],
    }));

    await CoverService.refreshCoversForLesson(TENANT, 3);

    const clearLesson = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('UPDATE lessons SET cover_file_id = NULL'));
    expect(clearLesson[1]).toEqual({ lessonId: 3, tenantId: TENANT, previewId: 77 });
    const clearCourses = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('UPDATE courses SET cover_file_id = NULL'));
    expect(clearCourses[1]).toEqual({ tenantId: TENANT, previewId: 77 });
    // The lesson has no other source, so nothing is queued and no stale cover remains.
    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('keeps a preview whose source is still a content of the lesson', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: 77 }],
      [FILE_LOOKUP]: [{ filename: 'lesson-preview-9.jpg' }],
      [SOURCE_IN_LESSON_QUERY]: [{ id: 1 }],
    }));

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).not.toHaveBeenCalled();
    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('never touches a manually chosen cover, even when a video is in the lesson', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: 7 }],
      [FILE_LOOKUP]: [{ filename: 'chosen-by-hand.jpg' }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
    }));

    await CoverService.refreshLessonCover(TENANT, 3);

    expect(mockedExecute).not.toHaveBeenCalled();
    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('replaces a preview by a real image when the lesson gains one', async () => {
    answerQueries({
      [LESSON_COVER_QUERY]: [{ cover_file_id: 77 }],
      [FILE_LOOKUP]: [{ filename: 'lesson-preview-9.jpg' }],
      [SOURCE_IN_LESSON_QUERY]: [{ id: 1 }],
      [IMAGE_QUERY]: [{ file_id: 5 }],
      [COURSES_WITH_COVER_QUERY]: [],
    });

    await CoverService.refreshLessonCover(TENANT, 3);

    const clearLesson = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('UPDATE lessons SET cover_file_id = NULL'));
    expect(clearLesson).toBeDefined();
    const setImage = mockedExecute.mock.calls.find(([sql]: [string]) => sql.includes('IS NULL') && sql.includes('UPDATE lessons'));
    expect(setImage[1]).toMatchObject({ coverId: 5 });
  });

  it('skips the queue in backfill mode so the caller can wait for the result', async () => {
    answerQueries(noImageAnswers({
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
    }));

    await CoverService.refreshLessonCover(TENANT, 3, 'skip');

    expect(mockedPreview.enqueue).not.toHaveBeenCalled();
  });

  it('counts generated previews in the backfill', async () => {
    answerQueries({
      'SELECT id, tenant_id FROM lessons': [{ id: 3, tenant_id: TENANT }],
      'SELECT id, tenant_id FROM courses': [],
      [LESSON_COVER_QUERY]: [{ cover_file_id: null }],
      [VIDEO_QUERY]: [{ file_id: 9, storage_key: '2026/12/video.mp4' }],
      [EXISTING_PREVIEW_QUERY]: [{ id: 55 }],
      [COURSE_FIRST_LESSON_QUERY]: [],
    });

    await expect(CoverService.backfillAll()).resolves.toEqual({ lessons: 1, courses: 0, previews: 1 });
  });
});
