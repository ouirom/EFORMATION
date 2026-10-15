import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import analyticsRoutes from './analytics.routes';
import reportRoutes from './report.routes';
import { DatabaseService } from '../services/database.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { TeamService } from '../services/team.service';
import { errorHandler } from '../middleware/error.middleware';
import { populationUserSql, staffUserIdSql, staffUserSql } from '../utils/population';
import { config } from '../config';

jest.mock('../services/database.service');

const mockedQuery = DatabaseService.query as jest.Mock;

/**
 * E6: the external participants (role 'externe') are kept out of every staff
 * KPI, ranking, team view and staff report, through utils/population. These
 * tests check each endpoint's SQL carries the filter, and that the figures the
 * database returns reach the response unchanged (staff numbers keep their meaning).
 */

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/analytics', analyticsRoutes);
  app.use('/reports', reportRoutes);
  app.use(errorHandler);
  return app;
}

const ROLES: Record<number, string> = { 1: 'admin', 2: 'manager', 3: 'manager', 9: 'externe' };
const token = (id: number) => jwt.sign({ id, tenantId: 10, email: `u${id}@test.com`, role: ROLES[id], serviceId: 5, directionId: 3 }, config.jwt.secret);

function requester(id: number) {
  return {
    id, tenant_id: 10, email: `u${id}@test.com`, display_name: `U${id}`, avatar_url: null, role: ROLES[id],
    enterprise_id: null, direction_id: 3, service_id: 5, is_active: true, access_expires_at: null, access_expired: 0,
    external_entity_id: null,
  };
}

/** Routes the auth lookup and settings, then `handler` for everything else (default: one empty-ish row). */
function mockDb(handler: (query: string, params: any) => any = () => [{}], settings: Record<string, any> = {}) {
  mockedQuery.mockImplementation((query: string, params: any = {}) => {
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) return Promise.resolve([requester(params.id)]);
    if (query.includes('FROM tenant_settings')) return Promise.resolve([settings]);
    return Promise.resolve(handler(query, params));
  });
}

const STAFF_U = staffUserSql('u');

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
});

describe('population helpers', () => {
  it('builds the role conditions', () => {
    expect(staffUserSql('u')).toBe("u.role <> 'externe'");
    expect(populationUserSql('externals', 'x')).toBe("x.role = 'externe'");
    expect(populationUserSql('all')).toBe('1 = 1');
    expect(staffUserIdSql('e.user_id')).toBe("NOT EXISTS (SELECT 1 FROM users xpop WHERE xpop.id = e.user_id AND xpop.role = 'externe')");
  });
});

describe('admin analytics exclude the externals', () => {
  it('filters every people-based KPI of the dashboard, and returns the numbers unchanged', async () => {
    mockDb((query) => {
      if (query.includes('total_users')) return [{ total_users: 12, new_users: 2, prev_new_users: 1, active_users: 10 }];
      if (query.includes('total_enrollments')) return [{ total_enrollments: 30, new_enrollments: 4, avg_progress: '41.6', cohort_avg_progress: 50, prev_cohort_avg_progress: 40 }];
      if (query.includes('unique_completers')) return [{ completions: 6, unique_completers: 5 }];
      if (query.includes('pass_rate')) return [{ total_attempts: 9, avg_score: 71.2, pass_rate: 66.6 }];
      if (query.includes('FROM certificates')) return [{ total: 7 }];
      if (query.includes('SUM(time_spent_seconds)')) return [{ total_seconds: 7200 }];
      return [{}];
    });
    const res = await request(makeApp()).get('/analytics/dashboard').set('Authorization', `Bearer ${token(1)}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      users: { total: 12, new: 2, active: 10 },
      enrollments: { total: 30, new: 4, averageProgress: 42 },
      completions: { total: 6, uniqueUsers: 5 },
      quizzes: { totalAttempts: 9, averageScore: 71, passRate: 67 },
      certificatesIssued: 7,
      learningHours: 2,
    });

    const calls = mockedQuery.mock.calls.map(([q]: [string]) => q);
    const expectFiltered = (marker: string, filter: string) => {
      const matching = calls.filter((q) => q.includes(marker));
      expect(matching.length).toBeGreaterThan(0);
      for (const q of matching) expect(q).toContain(filter);
    };
    expectFiltered('total_users', STAFF_U);
    expectFiltered('total_enrollments', staffUserIdSql('e.user_id'));
    expectFiltered('unique_completers', staffUserIdSql('e.user_id'));
    expectFiltered('pass_rate', staffUserIdSql('qa.user_id'));
    expectFiltered("'USER_LOGIN', 'LDAP_LOGIN'", staffUserIdSql('audit_logs.user_id'));
    expectFiltered('SUM(time_spent_seconds)', staffUserIdSql('lesson_progress.user_id'));
    expectFiltered('FROM certificates', staffUserIdSql('certificates.user_id'));
  });

  it('filters the users, courses, learning and badges analytics', async () => {
    mockDb(() => []);
    const app = makeApp();
    for (const path of ['/analytics/users', '/analytics/courses', '/analytics/learning', '/analytics/badges', '/analytics/courses/4/lesson-dropoff']) {
      expect((await request(app).get(path).set('Authorization', `Bearer ${token(1)}`)).status).toBe(200);
    }
    const calls = mockedQuery.mock.calls.map(([q]: [string]) => q).filter((q) => !q.includes('deleted_at IS NULL AND (tenant_id'));
    const peopleQueries = calls.filter((q) => /FROM users|enrollments|lesson_progress|quiz_attempts|user_badges/.test(q));
    expect(peopleQueries.length).toBeGreaterThanOrEqual(14);
    for (const q of peopleQueries) {
      expect(q.includes("role <> 'externe'") || q.includes("xpop.role = 'externe'")).toBe(true);
    }
  });
});

describe('leaderboard', () => {
  it('ranks staff only', async () => {
    mockDb((query) => (query.includes(' as xp') ? [{ id: 5, display_name: 'Staff', xp: '40' }] : []), { enable_xp: true, leaderboard_scope: 'organization' });
    const res = await request(makeApp()).get('/analytics/leaderboard').set('Authorization', `Bearer ${token(2)}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: 5, display_name: 'Staff', xp: 40 }]);
    const board = mockedQuery.mock.calls.find(([q]: [string]) => q.includes(' as xp'))![0];
    expect(board).toContain(STAFF_U);
  });

  it('is hidden for an external participant', async () => {
    mockDb(() => [{ id: 5, xp: 40 }], { enable_xp: true, leaderboard_scope: 'organization' });
    const res = await request(makeApp()).get('/analytics/leaderboard').set('Authorization', `Bearer ${token(9)}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ data: [], meta: { scope: 'hidden' } });
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes(' as xp'))).toBe(false);
  });
});

describe('« Mon équipe » and team digests', () => {
  it('leaves the externals out of every team (admin included)', async () => {
    mockDb(() => [{ id: 7, display_name: 'Agent', email: 'a@t', role: 'agent', enrolled_count: 2, completed_count: 1, avg_progress: 50, overdue_count: 0 }]);
    const team = await TeamService.getTeamActivity({ tenantId: 10, id: 1, role: 'admin' });
    expect(team).toEqual([expect.objectContaining({ id: 7, enrolledCount: 2, completedCount: 1, avgProgress: 50 })]);
    const [q] = mockedQuery.mock.calls.find(([sql]: [string]) => sql.includes('overdue_count'))!;
    expect(q).toContain(`AND ${STAFF_U}`);
  });
});

describe('reports', () => {
  const generate = (reportType: string, body: Record<string, unknown> = {}, as = 1) =>
    request(makeApp()).post('/reports/generate').set('Authorization', `Bearer ${token(as)}`).send({ reportType, format: 'json', ...body });

  it.each([
    ['user_progress', STAFF_U],
    ['course_completion', staffUserIdSql('e.user_id')],
    ['quiz_performance', staffUserIdSql('qa.user_id')],
    ['enrollment_summary', staffUserIdSql('e.user_id')],
    ['badge_awards', staffUserIdSql('ab.user_id')],
    ['certificate_issuance', STAFF_U],
    ['organization_overview', STAFF_U],
  ])('%s is a staff report', async (reportType, filter) => {
    mockDb(() => []);
    expect((await generate(reportType)).status).toBe(200);
    const sql = mockedQuery.mock.calls.map(([q]: [string]) => q).filter((q) => !q.includes('(tenant_id') && !q.includes('tenant_settings') && !q.includes('FROM categories'));
    expect(sql.some((q) => q.includes(filter))).toBe(true);
  });

  it('keeps the activity log for everybody (audit trail)', async () => {
    mockDb(() => []);
    expect((await generate('activity_log')).status).toBe(200);
    const sql = mockedQuery.mock.calls.map(([q]: [string]) => q).find((q) => q.includes('FROM audit_logs al'))!;
    expect(sql).not.toContain("'externe'");
  });

  it('builds « Progression des intervenants externes par entité » per entity, period on the enrollment date', async () => {
    mockDb((query) =>
      query.includes('FROM external_entities ee')
        ? [{ entity_name: 'Cabinet', referent_name: 'Mona', active_externals: 2, expired_externals: 1, enrollments: 3, completions: 1, avg_progress: '33.333', last_activity_at: null }]
        : []
    );
    const res = await generate('external_progress', { startDate: '2026-01-01', endDate: '2026-03-31', language: 'en' });
    expect(res.status).toBe(200);
    expect(res.body.meta.title).toBe('External participants progress by entity');
    expect(res.body.meta.columns.map((c: any) => c.label)).toEqual([
      'Partner entity', 'Internal referent', 'Active externals', 'Expired / deactivated externals', 'Enrollments', 'Completions', 'Average progress', 'Last activity',
    ]);
    expect(res.body.data[0].avg_progress).toBe(33.3);
    const [sql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM external_entities ee'))!;
    expect(sql).toContain('en.enrolled_at >= @startDate');
    expect(sql).toContain('en.enrolled_at < @endDate');
    expect(params).toMatchObject({ tenantId: 10, startDate: '2026-01-01', endDate: '2026-04-01' });
  });

  it('builds « Certificats des intervenants externes », period on the issuance date', async () => {
    mockDb(() => []);
    expect((await generate('external_certificates', { startDate: '2026-01-01' })).status).toBe(200);
    const sql = mockedQuery.mock.calls.map(([q]: [string]) => q).find((q) => q.includes('FROM certificates c'))!;
    expect(sql).toContain("u.role = 'externe'");
    expect(sql).toContain('c.issued_at >= @startDate');
  });

  it('builds « Accès arrivant à échéance »: upcoming accesses without a period, the end date within one', async () => {
    mockDb(() => [{ user_name: 'Awa', email: 'a@p', entity_name: 'Cabinet', access_status: 'active', access_expires_at: '2026-11-01', days_left: '18', referent_name: null }]);
    const res = await generate('external_access_expiring', { language: 'fr' });
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ access_status: 'Actif', days_left: 18 });
    expect(res.body.meta.columns.map((c: any) => c.label)).toEqual(['Utilisateur', 'E-mail', 'Entité partenaire', 'Statut', "Fin d'accès", 'Jours restants', 'Référent interne']);
    let sql = mockedQuery.mock.calls.map(([q]: [string]) => q).find((q) => q.includes('AS days_left'))!;
    expect(sql).toContain("u.status = 'active' AND u.access_expires_at >");

    mockedQuery.mockClear();
    expect((await generate('external_access_expiring', { startDate: '2026-09-01', endDate: '2026-09-30' })).status).toBe(200);
    sql = mockedQuery.mock.calls.map(([q]: [string]) => q).find((q) => q.includes('AS days_left'))!;
    expect(sql).toContain('u.access_expires_at >= @startDate');
    expect(sql).toContain("u.status <> 'pending'");
  });

  it('scopes the external reports to a referent, and refuses non-referents', async () => {
    mockDb((query, params) => (query.includes('referent_user_id = @userId') ? [{ n: params.userId === 2 ? 1 : 0 }] : []));
    expect((await generate('external_certificates', {}, 2)).status).toBe(200);
    const [sql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM certificates c'))!;
    expect(sql).toContain('@scopeReferentId');
    expect(params.scopeReferentId).toBe(2);

    expect((await generate('external_progress', {}, 3)).status).toBe(403);
    // Staff reports stay open to managers.
    expect((await generate('user_progress', {}, 3)).status).toBe(200);
  });
});
