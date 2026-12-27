import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import favoriteRoutes from './favorite.routes';
import { DatabaseService } from '../services/database.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/favorites', favoriteRoutes);
  app.use(errorHandler);
  return app;
}

function tokenFor(user: Record<string, any>) {
  return jwt.sign(user, config.jwt.secret);
}

function mockAuthLookup(overrides: Partial<Record<string, any>> = {}) {
  return {
    id: 3, tenant_id: 10, email: 'agent@test.com', display_name: 'Agent',
    avatar_url: null, role: 'agent', enterprise_id: null, direction_id: null, service_id: null, is_active: true,
    ...overrides,
  };
}

const agentToken = tokenFor({ id: 3, tenantId: 10, email: 'agent@test.com', role: 'agent' });

describe('POST /favorites', () => {
  it('adds a valid course favorite', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.startsWith('SELECT id FROM courses')) return Promise.resolve([{ id: 5 }]);
      if (query.startsWith('SELECT id FROM favorites')) return Promise.resolve([]); // not already favorited
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue(undefined);

    const response = await request(makeApp())
      .post('/favorites')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ type: 'course', id: 5 });

    expect(response.status).toBe(201);
    const insertCall = mockedExecute.mock.calls.find(([q]: [string]) => q.startsWith('INSERT INTO favorites'));
    expect(insertCall[1]).toMatchObject({ type: 'course', id: 5, userId: 3, tenantId: 10 });
  });

  it('rejects an invalid type', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/favorites')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ type: 'quiz', id: 5 });

    expect(response.status).toBe(400);
  });

  it('404s when the target course/lesson does not exist for this tenant', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.startsWith('SELECT id FROM lessons')) return Promise.resolve([]); // not found
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/favorites')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ type: 'lesson', id: 999 });

    expect(response.status).toBe(404);
  });

  it('is idempotent -- favoriting an already-favorited item does not insert a duplicate', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.startsWith('SELECT id FROM courses')) return Promise.resolve([{ id: 5 }]);
      if (query.startsWith('SELECT id FROM favorites')) return Promise.resolve([{ id: 1 }]); // already favorited
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue(undefined);

    const response = await request(makeApp())
      .post('/favorites')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ type: 'course', id: 5 });

    expect(response.status).toBe(201);
    const insertCall = mockedExecute.mock.calls.find(([q]: [string]) => q.startsWith('INSERT INTO favorites'));
    expect(insertCall).toBeUndefined();
  });
});

describe('DELETE /favorites/:type/:id', () => {
  it('removes a favorite', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue(undefined);

    const response = await request(makeApp())
      .delete('/favorites/course/5')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    const deleteCall = mockedExecute.mock.calls.find(([q]: [string]) => q.startsWith('DELETE FROM favorites'));
    expect(deleteCall[1]).toMatchObject({ type: 'course', id: 5, userId: 3, tenantId: 10 });
  });

  it('is idempotent -- removing a non-existent favorite is not an error', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue(undefined);

    const response = await request(makeApp())
      .delete('/favorites/lesson/999')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
  });
});

describe('GET /favorites', () => {
  it('returns courses and lessons merged, each with the correct type', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      // Checked before the course-favorites branch below -- the lesson-favorites
      // query also joins courses (for course_title), so it would otherwise match
      // 'JOIN courses c' too.
      if (query.includes('JOIN modules m')) {
        return Promise.resolve([{ id: 2, item_id: 25, created_at: '2026-01-02T00:00:00Z', title: 'Leçon Y', course_id: 19, course_title: 'Cours Y' }]);
      }
      if (query.includes('JOIN courses c')) {
        return Promise.resolve([{ id: 1, item_id: 5, created_at: '2026-01-01T00:00:00Z', title: 'Cours X' }]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .get('/favorites')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(2);
    // Most recently favorited first.
    expect(response.body.data[0]).toMatchObject({ type: 'lesson', itemId: 25, title: 'Leçon Y', courseId: 19, courseTitle: 'Cours Y' });
    expect(response.body.data[1]).toMatchObject({ type: 'course', itemId: 5, title: 'Cours X' });
  });

  it('returns the course cover and content types of favorited lessons for the poster display', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.includes('JOIN modules m')) {
        return Promise.resolve([{
          id: 2, item_id: 25, created_at: '2026-01-02T00:00:00Z', title: 'Leçon Y', course_id: 19, course_title: 'Cours Y',
          course_cover_file_id: 77, content_types: 'video_mp4,pdf',
        }]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .get('/favorites')
      .set('Authorization', `Bearer ${agentToken}`);

    const lessonQuery = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('JOIN modules m') && q.includes('FROM favorites f'))?.[0] as string;
    expect(lessonQuery).toContain('c.cover_file_id as course_cover_file_id');
    expect(lessonQuery).toContain("string_agg(ct.type, ',' ORDER BY ct.position, ct.id)");
    expect(response.body.data[0]).toMatchObject({
      type: 'lesson',
      courseCoverFileId: 77,
      contentTypes: 'video_mp4,pdf',
    });
  });
});

describe('favorites of external participants (reserved catalogue)', () => {
  const externalToken = tokenFor({ id: 38, tenantId: 10, email: 'ext@partner.com', role: 'externe' });
  const externalLookup = () => mockAuthLookup({ id: 38, role: 'externe', email: 'ext@partner.com', external_entity_id: 5 });
  /** Course 8 is in the external's catalogue, course 9 is not; lesson 17 belongs to course 9. */
  const VISIBLE = new Set([8]);

  beforeEach(() => {
    mockedQuery.mockReset();
    mockedExecute.mockReset();
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
  });

  function mockDb(lookup: Record<string, any>) {
    mockedQuery.mockImplementation((query: string, params: any = {}) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([lookup]);
      if (query.startsWith('SELECT id FROM courses') || query.startsWith('SELECT id FROM lessons')) return Promise.resolve([{ id: params.id }]);
      if (query.startsWith('SELECT c.id AS course_id FROM courses c')) return Promise.resolve([{ course_id: params.id }]);
      if (query.startsWith('SELECT m.course_id FROM lessons')) return Promise.resolve([{ course_id: 9 }]);
      if (query.startsWith('SELECT c.id FROM courses c WHERE c.id = @courseId')) {
        return Promise.resolve(VISIBLE.has(Number(params.courseId)) ? [{ id: params.courseId }] : []);
      }
      return Promise.resolve([]);
    });
  }
  const favoriteQueries = () => mockedQuery.mock.calls.filter(([q]: [string]) => q.includes('FROM favorites f'));

  it('only lists favorites whose course is in the catalogue', async () => {
    mockDb(externalLookup());
    const res = await request(makeApp()).get('/favorites').set('Authorization', `Bearer ${externalToken}`);

    expect(res.status).toBe(200);
    const queries = favoriteQueries();
    expect(queries).toHaveLength(2); // course and lesson favorites
    for (const [sql, params] of queries) {
      expect(sql).toContain('visible_to_externals');
      expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
    }
  });

  it('404s when favoriting a course or a lesson outside the catalogue, and adds one inside it', async () => {
    mockDb(externalLookup());
    const hiddenCourse = await request(makeApp()).post('/favorites').set('Authorization', `Bearer ${externalToken}`).send({ type: 'course', id: 9 });
    expect(hiddenCourse.status).toBe(404);
    const hiddenLesson = await request(makeApp()).post('/favorites').set('Authorization', `Bearer ${externalToken}`).send({ type: 'lesson', id: 17 });
    expect(hiddenLesson.status).toBe(404);
    expect(mockedExecute.mock.calls.some(([q]: [string]) => q.startsWith('INSERT INTO favorites'))).toBe(false);

    const visible = await request(makeApp()).post('/favorites').set('Authorization', `Bearer ${externalToken}`).send({ type: 'course', id: 8 });
    expect(visible.status).toBe(201);
    expect(mockedExecute.mock.calls.some(([q]: [string]) => q.startsWith('INSERT INTO favorites'))).toBe(true);
  });

  it('leaves staff untouched (no catalogue filter, no extra query)', async () => {
    mockDb(mockAuthLookup());
    await request(makeApp()).get('/favorites').set('Authorization', `Bearer ${agentToken}`);
    for (const [sql] of favoriteQueries()) expect(sql).not.toContain('visible_to_externals');

    const res = await request(makeApp()).post('/favorites').set('Authorization', `Bearer ${agentToken}`).send({ type: 'course', id: 9 });
    expect(res.status).toBe(201);
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('visible_to_externals'))).toBe(false);
  });
});
