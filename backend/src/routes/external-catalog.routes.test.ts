import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import courseRoutes from './course.routes';
import lessonRoutes from './lesson.routes';
import quizRoutes from './quiz.routes';
import attemptRoutes from './attempt.routes';
import enrollmentRoutes from './enrollment.routes';
import moduleRoutes from './module.routes';
import contentRoutes from './content.routes';
import searchRoutes from './search.routes';
import { DatabaseService } from '../services/database.service';
import { AuditService } from '../services/audit.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { CourseService } from '../services/course.service';
import { externalCourseCondition, ExternalCatalogService } from '../services/external-catalog.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');
jest.mock('../services/audit.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/courses', courseRoutes);
  app.use('/lessons', lessonRoutes);
  app.use('/quizzes', quizRoutes);
  app.use('/attempts', attemptRoutes);
  app.use('/enrollments', enrollmentRoutes);
  app.use('/modules', moduleRoutes);
  app.use('/contents', contentRoutes);
  app.use('/search', searchRoutes);
  app.use(errorHandler);
  return app;
}

const externalToken = jwt.sign({ id: 38, tenantId: 10, email: 'ext@partner.com', role: 'externe' }, config.jwt.secret);
const agentToken = jwt.sign({ id: 3, tenantId: 10, email: 'agent@test.com', role: 'agent' }, config.jwt.secret);

function authRow(role: string, id: number) {
  return {
    id, tenant_id: 10, email: `${role}@test.com`, display_name: role, avatar_url: null, role,
    enterprise_id: null, subsidiary_id: null, direction_id: null, service_id: null, is_active: true,
    access_expires_at: null, access_expired: 0, external_entity_id: role === 'externe' ? 5 : null,
  };
}

/** Course 8 is open to externals, course 9 is not. Lesson 17 / quiz 30 / content 40 / module 4 belong to course 9. */
const VISIBLE = new Set([8]);

function mockDb() {
  mockedQuery.mockImplementation((query: string, params: any = {}) => {
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) {
      return Promise.resolve([authRow(params.id === 38 ? 'externe' : 'agent', params.id)]);
    }
    if (query.includes('FROM tenant_settings')) return Promise.resolve([]);
    // Guard: id -> course.
    if (query.startsWith('SELECT c.id AS course_id FROM courses c')) return Promise.resolve([8, 9].includes(Number(params.id)) ? [{ course_id: params.id }] : []);
    if (query.startsWith('SELECT m.course_id FROM')) return Promise.resolve([{ course_id: 9 }]);
    // Guard: is it in the external's catalogue?
    if (query.startsWith('SELECT c.id FROM courses c WHERE c.id = @courseId') && query.includes('visible_to_externals')) {
      return Promise.resolve(VISIBLE.has(Number(params.courseId)) ? [{ id: params.courseId }] : []);
    }
    if (query.toLowerCase().includes('count(*) as total')) return Promise.resolve([{ total: 0 }]);
    return Promise.resolve([]);
  });
  mockedExecute.mockResolvedValue({ rowsAffected: 1 });
}

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  (AuditService.log as jest.Mock).mockResolvedValue(undefined);
  mockDb();
});

const asExternal = (r: request.Test) => r.set('Authorization', `Bearer ${externalToken}`);
const asAgent = (r: request.Test) => r.set('Authorization', `Bearer ${agentToken}`);

describe('externalCourseCondition', () => {
  it('is a no-op for staff', () => {
    expect(externalCourseCondition('c', { id: 3, role: 'agent' })).toEqual({ clause: '1=1', params: {} });
    expect(externalCourseCondition('c', { id: 1, role: 'admin' }).clause).toBe('1=1');
  });

  it('opens visible courses, enrollments and assignments (user, role, entity, team) to an external', () => {
    const { clause, params } = externalCourseCondition('c', { id: 38, role: 'externe', externalEntityId: 5 });
    expect(clause).toContain('c.visible_to_externals =');
    expect(clause).toContain('FROM enrollments xe');
    expect(clause).toContain("ca.assignment_type = 'user' AND ca.target_id = @extUserId");
    expect(clause).toContain("ca.target_role = 'externe'");
    expect(clause).toContain("ca.assignment_type = 'external_entity' AND ca.target_id = @extEntityId");
    expect(clause).toContain("ca.assignment_type = 'team'");
    expect(params).toEqual({ extUserId: 38, extEntityId: 5 });
  });

  it('has no entity branch for an external without entity', () => {
    const { clause, params } = externalCourseCondition('c', { id: 38, role: 'externe' });
    expect(clause).not.toContain('external_entity');
    expect(params).toEqual({ extUserId: 38 });
  });
});

describe('ExternalCatalogService.assertVisible', () => {
  it('never queries for staff', async () => {
    await ExternalCatalogService.assertVisible('course', 9, 10, { id: 3, role: 'agent' });
    expect(mockedQuery).not.toHaveBeenCalled();
  });

  it('lets unknown ids through (the route answers as usual)', async () => {
    await expect(ExternalCatalogService.assertVisible('course', 'categories', 10, { id: 38, role: 'externe' })).resolves.toBeUndefined();
    await expect(ExternalCatalogService.assertVisible('course', 999, 10, { id: 38, role: 'externe' })).resolves.toBeUndefined();
  });
});

describe('course catalogue of an external participant', () => {
  it('lists only published courses of the reserved catalogue', async () => {
    const res = await asExternal(request(makeApp()).get('/courses'));
    expect(res.status).toBe(200);
    const [countSql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.startsWith('SELECT COUNT(*) as total FROM courses c'));
    expect(countSql).toContain('c.visible_to_externals');
    expect(countSql).toContain('c.is_published');
    expect(countSql).toContain("ca.assignment_type = 'external_entity' AND ca.target_id = @userExternalEntityId");
    expect(params).toMatchObject({ extUserId: 38, extEntityId: 5, userExternalEntityId: 5 });
  });

  it('leaves the staff catalogue unchanged', async () => {
    const res = await asAgent(request(makeApp()).get('/courses'));
    expect(res.status).toBe(200);
    const [countSql] = mockedQuery.mock.calls.find(([q]: [string]) => q.startsWith('SELECT COUNT(*) as total FROM courses c'));
    expect(countSql).not.toContain('visible_to_externals');
    expect(countSql).not.toContain('external_entity');
  });

  it.each([
    ['course detail', (r: any) => r.get('/courses/9')],
    ['course structure', (r: any) => r.get('/courses/9/full')],
    ['course progress', (r: any) => r.get('/courses/9/my-progress')],
    ['modules of a course', (r: any) => r.get('/modules?courseId=9')],
    ['lesson', (r: any) => r.get('/lessons/17')],
    ['lesson start', (r: any) => r.post('/lessons/17/start').send({ courseId: 9 })],
    ['lesson completion', (r: any) => r.post('/lessons/17/complete')],
    ['lessons of a module', (r: any) => r.get('/lessons?moduleId=4')],
    ['quiz', (r: any) => r.get('/quizzes/30')],
    ['quiz to take', (r: any) => r.get('/quizzes/30/take')],
    ['quizzes of a lesson', (r: any) => r.get('/quizzes?lessonId=17')],
    ['quiz attempt', (r: any) => r.post('/attempts/begin').send({ quizId: 30 })],
    ['contents of a lesson', (r: any) => r.get('/contents?lessonId=17')],
    ['content', (r: any) => r.get('/contents/40')],
    ['enrollment', (r: any) => r.post('/enrollments').send({ courseId: 9 })],
  ])('refuses a hidden course by direct URL: %s -> 404', async (_label, call) => {
    const res = await asExternal(call(request(makeApp())));
    expect(res.status).toBe(404);
    // Nothing was written (no enrollment, no progress, no attempt).
    expect(mockedExecute).not.toHaveBeenCalled();
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('INSERT INTO'))).toBe(false);
  });

  it('opens a course of the catalogue', async () => {
    const spy = jest.spyOn(CourseService, 'findById').mockResolvedValue({ id: 8, title: 'Ouvert' } as any);
    const res = await asExternal(request(makeApp()).get('/courses/8'));
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('Ouvert');
    spy.mockRestore();
  });

  it('lets staff open any course as before (no catalogue check)', async () => {
    const spy = jest.spyOn(CourseService, 'findById').mockResolvedValue({ id: 9, title: 'Interne' } as any);
    const res = await asAgent(request(makeApp()).get('/courses/9'));
    expect(res.status).toBe(200);
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('visible_to_externals'))).toBe(false);
    spy.mockRestore();
  });

  it('filters the global search', async () => {
    const res = await asExternal(request(makeApp()).get('/search?q=securite'));
    expect(res.status).toBe(200);
    const courseSearch = mockedQuery.mock.calls.filter(([q]: [string]) => q.includes('c.is_published'));
    expect(courseSearch.length).toBeGreaterThanOrEqual(3);
    for (const [sql, params] of courseSearch) {
      expect(sql).toContain('visible_to_externals');
      expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
    }
  });

  it('does not filter the search of staff', async () => {
    await asAgent(request(makeApp()).get('/search?q=securite'));
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('visible_to_externals'))).toBe(false);
  });

  it('lesson catalogue (dashboard) is limited to the reserved catalogue', async () => {
    const res = await asExternal(request(makeApp()).get('/lessons/catalog'));
    expect(res.status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM lessons l') && q.includes('COUNT(*)'));
    expect(sql).toContain('visible_to_externals');
    expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
  });
});
