import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import searchRoutes from './search.routes';
import { DatabaseService } from '../services/database.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');

const mockedQuery = DatabaseService.query as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/search', searchRoutes);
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

describe('GET /search', () => {
  it('returns course results with a public_id URL and real instructor/duration/level metadata', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.includes('FROM categories c')) return Promise.resolve([]);
      if (query.includes('FROM courses c')) {
        return Promise.resolve([{
          id: 8, public_id: 'f5ceca9d-9b99-41a0-8e81-7fc24298fa69', title: 'Sécurité', description: 'Cours de sécu',
          category: 'technology', level: 'advanced', duration: 8, instructor_name: 'Director Demo',
        }]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .get('/search?q=securite&types=course')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data[0]).toMatchObject({
      type: 'course',
      url: '/courses/f5ceca9d-9b99-41a0-8e81-7fc24298fa69',
      metadata: { category: 'technology', instructor: 'Director Demo', duration: 8, level: 'advanced' },
    });
  });

  it('finds courses by category label, including a renamed built-in category', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.includes('FROM categories c')) {
        return Promise.resolve([
          { id: 1, code: 'hr', name: 'Personnel', course_count: 1 },
          { id: 2, code: 'technology', name: null, course_count: 5 },
        ]);
      }
      return Promise.resolve([]);
    });

    await request(makeApp()).get('/search?q=personnel&types=course').set('Authorization', `Bearer ${agentToken}`);

    const [query, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM courses c') && q.includes('LIKE @like'));
    expect(query).toContain('c.category IN (@cat0)');
    expect(query).not.toContain('c.category LIKE');
    expect(params.cat0).toBe('hr');
  });

  it('returns lesson results with a public_id-based course/lesson URL', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.includes('FROM lessons l')) {
        return Promise.resolve([{
          id: 33, public_id: '7c65e53b-8a51-463d-bac5-2b80c14ce330', title: 'P1',
          course_public_id: 'f5ceca9d-9b99-41a0-8e81-7fc24298fa69', course_title: 'Sécurité',
        }]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .get('/search?q=p1&types=lesson')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data[0].url).toBe(
      '/courses/f5ceca9d-9b99-41a0-8e81-7fc24298fa69/lessons/7c65e53b-8a51-463d-bac5-2b80c14ce330'
    );
  });

  it('returns blog results with real author/date metadata', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([mockAuthLookup()]);
      if (query.includes('FROM blog_posts bp')) {
        return Promise.resolve([{
          id: 5, title: 'Nouveautés', published_at: '2026-08-01T00:00:00Z', created_at: '2026-07-30T00:00:00Z',
          author_name: 'Admin Demo',
        }]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .get('/search?q=nouveau&types=blog')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data[0].metadata).toMatchObject({ author: 'Admin Demo', date: '2026-08-01T00:00:00Z' });
  });
});

/** The publication filter every course query must carry (courses.status doesn't exist). */
function expectRealPublicationColumns(sql: string) {
  expect(sql).toMatch(/c\.is_published = (true|1)/);
  expect(sql).toContain('c.deleted_at IS NULL');
  expect(sql).not.toMatch(/\bstatus\s*=\s*'published'/);
}

const externalToken = tokenFor({ id: 38, tenantId: 10, email: 'ext@partner.com', role: 'externe' });
const externalLookup = () => mockAuthLookup({ id: 38, role: 'externe', email: 'ext@partner.com', external_entity_id: 5 });

describe('GET /search/courses', () => {
  beforeEach(() => mockedQuery.mockReset());

  function mockCourses(lookup = mockAuthLookup()) {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([lookup]);
      if (query.startsWith('SELECT COUNT(*) as total FROM courses c')) return Promise.resolve([{ total: '1' }]);
      if (query.includes('FROM courses c')) return Promise.resolve([{ id: 8, title: 'Sécu', enrollment_count: 2 }]);
      return Promise.resolve([]);
    });
  }
  const courseQueries = () => mockedQuery.mock.calls.filter(([q]: [string]) => q.includes('FROM courses c'));

  it('lists published, non-deleted courses through courses.is_published (never c.status)', async () => {
    mockCourses();
    const res = await request(makeApp())
      .get('/search/courses?q=se&difficulty=advanced&sortBy=enrollment_count&sortOrder=desc')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: 8, title: 'Sécu', enrollment_count: 2 }]);
    expect(res.body.meta).toMatchObject({ total: 1, query: 'se' });
    const queries = courseQueries();
    expect(queries).toHaveLength(2); // the page and its count
    for (const [sql, params] of queries) {
      expectRealPublicationColumns(sql);
      expect(sql).toContain('c.level = @difficulty');
      expect(sql).not.toContain('difficulty_level');
      expect(sql).not.toContain('visible_to_externals');
      expect(params).toMatchObject({ tenantId: 10, search: '%se%', difficulty: 'advanced' });
    }
    expect(queries.find(([q]) => q.includes('ORDER BY'))![0]).toContain('ORDER BY enrollment_count DESC');
  });

  it("restricts an external to their catalogue, in the page and the count", async () => {
    mockCourses(externalLookup());
    const res = await request(makeApp()).get('/search/courses').set('Authorization', `Bearer ${externalToken}`);

    expect(res.status).toBe(200);
    for (const [sql, params] of courseQueries()) {
      expectRealPublicationColumns(sql);
      expect(sql).toContain('visible_to_externals');
      expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
    }
  });
});

describe('GET /search/suggestions', () => {
  beforeEach(() => mockedQuery.mockReset());

  function mockSuggestions(lookup = mockAuthLookup()) {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users WHERE id = @id')) return Promise.resolve([lookup]);
      if (query.includes("'course' as type")) return Promise.resolve([{ text: 'Sécu', type: 'course' }]);
      return Promise.resolve([]);
    });
  }
  const suggestionQuery = () => mockedQuery.mock.calls.find(([q]: [string]) => q.includes("'course' as type"))!;

  it('suggests published, non-deleted courses and lessons (courses.is_published, never c.status)', async () => {
    mockSuggestions();
    const res = await request(makeApp()).get('/search/suggestions?q=Se').set('Authorization', `Bearer ${agentToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ text: 'Sécu', type: 'course' }]);
    const [sql, params] = suggestionQuery();
    expectRealPublicationColumns(sql);
    expect(sql).toContain('l.deleted_at IS NULL');
    expect(sql).not.toContain('visible_to_externals');
    expect(params).toMatchObject({ tenantId: 10, prefix: 'Se%' });
  });

  it("limits an external's course and lesson suggestions to their catalogue", async () => {
    mockSuggestions(externalLookup());
    const res = await request(makeApp()).get('/search/suggestions?q=Se').set('Authorization', `Bearer ${externalToken}`);

    expect(res.status).toBe(200);
    const [sql, params] = suggestionQuery();
    // Once for the courses, once for the lessons' courses.
    expect(sql.match(/visible_to_externals/g)).toHaveLength(2);
    expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
  });

  it('answers nothing under two characters, without querying', async () => {
    mockSuggestions();
    const res = await request(makeApp()).get('/search/suggestions?q=S').set('Authorization', `Bearer ${agentToken}`);
    expect(res.body.data).toEqual([]);
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes("'course' as type"))).toBe(false);
  });
});
