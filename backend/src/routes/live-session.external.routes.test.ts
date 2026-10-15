import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import liveSessionRoutes from './live-session.routes';
import searchRoutes from './search.routes';
import { DatabaseService } from '../services/database.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/live-sessions', liveSessionRoutes);
  app.use('/search', searchRoutes);
  app.use(errorHandler);
  return app;
}

const externalToken = jwt.sign({ id: 38, tenantId: 10, email: 'ext@partner.com', role: 'externe' }, config.jwt.secret);
const agentToken = jwt.sign({ id: 3, tenantId: 10, email: 'agent@test.com', role: 'agent' }, config.jwt.secret);

function authRow(id: number) {
  const external = id === 38;
  return {
    id, tenant_id: 10, email: external ? 'ext@partner.com' : 'agent@test.com', display_name: external ? 'Ext' : 'Agent',
    avatar_url: null, role: external ? 'externe' : 'agent', enterprise_id: null, subsidiary_id: null, direction_id: null,
    service_id: null, is_active: true, access_expires_at: null, access_expired: 0, external_entity_id: external ? 5 : null,
  };
}

/**
 * Public sessions of tenant 10: 1 is linked to course 8 (in the external's
 * catalogue), 2 to course 9 (outside it), 3 to no course.
 */
const SESSIONS = [
  { id: 1, title: 'Session cours ouvert', course_id: 8, status: 'live', organizer_id: 2, visibility: 'public' },
  { id: 2, title: 'Session cours réservé', course_id: 9, status: 'live', organizer_id: 2, visibility: 'public' },
  { id: 3, title: 'Session sans cours', course_id: null, status: 'live', organizer_id: 2, visibility: 'public' },
];
const VISIBLE_COURSES = new Set([8]);

/**
 * What the real SQL does: the external condition (alias xlc, bound to
 * @extUserId) drops the sessions linked to a course outside the catalogue.
 */
function sessionsFor(query: string, params: any) {
  const filtered = query.includes('FROM courses xlc') && params.extUserId === 38;
  return SESSIONS.filter((s) => !filtered || s.course_id === null || VISIBLE_COURSES.has(s.course_id))
    .filter((s) => params.sessionId === undefined || s.id === params.sessionId);
}

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  mockedExecute.mockResolvedValue({ rowsAffected: 1 });
  mockedQuery.mockImplementation((query: string, params: any = {}) => {
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL')) return Promise.resolve([authRow(params.id)]);
    if (query.includes('FROM tenant_settings')) return Promise.resolve([]);
    if (query.includes('FROM live_sessions ls')) return Promise.resolve(sessionsFor(query, params));
    if (query.includes('FROM whiteboards')) return Promise.resolve([{ id: 1, session_id: params.sessionId, data: '{}' }]);
    return Promise.resolve([]);
  });
});

const asExternal = (r: request.Test) => r.set('Authorization', `Bearer ${externalToken}`);
const asAgent = (r: request.Test) => r.set('Authorization', `Bearer ${agentToken}`);
const liveQueries = () => mockedQuery.mock.calls.filter(([q]: [string]) => q.includes('FROM live_sessions ls'));

describe('live sessions of external participants (reserved catalogue)', () => {
  it('lists the sessions of their courses and those without a course, not those of a hidden course', async () => {
    const res = await asExternal(request(makeApp()).get('/live-sessions'));
    expect(res.status).toBe(200);
    expect(res.body.data.map((s: any) => s.id)).toEqual([1, 3]);
    const [sql, params] = liveQueries()[0];
    expect(sql).toContain('ls.course_id IS NULL OR EXISTS (SELECT 1 FROM courses xlc');
    expect(sql).toContain('visible_to_externals');
    expect(params).toMatchObject({ extUserId: 38, extEntityId: 5 });
  });

  it('answers 404 for the detail, the join, the video token and the whiteboard of a hidden-course session', async () => {
    expect((await asExternal(request(makeApp()).get('/live-sessions/2'))).status).toBe(404);
    expect((await asExternal(request(makeApp()).post('/live-sessions/2/join'))).status).toBe(404);
    expect((await asExternal(request(makeApp()).get('/live-sessions/2/whiteboard'))).status).toBe(404);
    expect((await asExternal(request(makeApp()).put('/live-sessions/2/whiteboard')).send({ data: { a: 1 } })).status).toBe(404);
    expect(mockedExecute.mock.calls.some(([q]: [string]) => q.includes('live_participants') || q.includes('UPDATE whiteboards'))).toBe(false);
  });

  it('keeps the visible ones reachable: a course in the catalogue, or no course at all', async () => {
    expect((await asExternal(request(makeApp()).get('/live-sessions/1'))).status).toBe(200);
    expect((await asExternal(request(makeApp()).get('/live-sessions/3'))).status).toBe(200);
    const joined = await asExternal(request(makeApp()).post('/live-sessions/3/join'));
    expect(joined.status).toBe(200);
    expect((await asExternal(request(makeApp()).get('/live-sessions/1/whiteboard'))).status).toBe(200);
  });

  it('hides hidden-course sessions from the global search too', async () => {
    const res = await asExternal(request(makeApp()).get('/search?q=Session&types=live_session'));
    expect(res.status).toBe(200);
    const sql = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM live_sessions ls') && q.includes('LIKE @like'))![0];
    expect(sql).toContain('FROM courses xlc');
  });

  it('leaves staff exactly as before (no catalogue condition)', async () => {
    const list = await asAgent(request(makeApp()).get('/live-sessions'));
    expect(list.body.data.map((s: any) => s.id)).toEqual([1, 2, 3]);
    expect((await asAgent(request(makeApp()).get('/live-sessions/2'))).status).toBe(200);
    expect((await asAgent(request(makeApp()).post('/live-sessions/2/join'))).status).toBe(200);
    expect((await asAgent(request(makeApp()).get('/live-sessions/2/whiteboard'))).status).toBe(200);
    await asAgent(request(makeApp()).get('/search?q=Session&types=live_session'));
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('xlc') || q.includes('visible_to_externals'))).toBe(false);
  });
});
