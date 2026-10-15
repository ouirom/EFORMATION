import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import externalRoutes from './external.routes';
import { tenantMiddleware } from '../middleware/tenant.middleware';
import { DatabaseService } from '../services/database.service';
import { AuditService } from '../services/audit.service';
import { NotificationService } from '../services/notification.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { SessionService } from '../services/session.service';
import { AuthService } from '../services/auth.service';
import { ExternalParticipantService, extendedEndDay } from '../services/external-participant.service';
import {
  ExternalReferentService,
  REFERENT_FALLBACK_MAX_DAYS,
  dayFromToday,
  externalsPagePath,
  referentMaxDays,
} from '../services/external-referent.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');
jest.mock('../services/audit.service');
jest.mock('../services/notification.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedAudit = AuditService.log as jest.Mock;
const mockedSend = NotificationService.send as jest.Mock;
const mockedSecurityEmail = NotificationService.sendSecurityEmail as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/externals', externalRoutes);
  app.use(errorHandler);
  return app;
}

/** Staff of tenant 10: 1 admin, 2 manager (referent of entity 5), 3 manager (referent of nothing), 4 agent. */
const STAFF: Record<number, { role: string; display_name: string }> = {
  1: { role: 'admin', display_name: 'Admin' },
  2: { role: 'manager', display_name: 'Mona Manager' },
  3: { role: 'manager', display_name: 'Other Manager' },
  4: { role: 'agent', display_name: 'Agent' },
};
const token = (id: number) => jwt.sign({ id, tenantId: 10, email: `u${id}@test.com`, role: STAFF[id].role }, config.jwt.secret);
const as = (id: number, req: request.Test) => req.set('Authorization', `Bearer ${token(id)}`);

function requester(id: number) {
  return {
    id, tenant_id: 10, email: `u${id}@test.com`, display_name: STAFF[id].display_name, avatar_url: null, role: STAFF[id].role,
    enterprise_id: null, subsidiary_id: null, direction_id: null, service_id: null, is_active: true,
    access_expires_at: null, access_expired: 0, external_entity_id: null,
  };
}

function external(overrides: Record<string, any> = {}) {
  return {
    id: 50, tenant_id: 10, email: 'ext@partner.com', display_name: 'Awa Konan', external_company: null,
    job_title: null, phone: null, status: 'active', is_active: true, last_login_at: null,
    created_at: new Date(), invited_at: null, access_expires_at: null, access_expired: 0, token_version: 0,
    external_entity_id: 5, external_entity_proposal: null, entity_status: 'active',
    ...overrides,
  };
}

let entities: Record<number, Record<string, any>> = {};
let people: Record<number, Record<string, any>> = {};
let settingsRow: Record<string, any> = {};

const entityOf = (p: Record<string, any>) => (p.external_entity_id ? entities[p.external_entity_id] : null);

/**
 * A small in-memory database honouring the referent scope: queries carrying
 * `@scopeReferentId` only see the entities (and their externals) whose
 * referent is that user -- what the real SQL filters do.
 */
function mockDb() {
  mockedQuery.mockImplementation((query: string, params: any = {}) => {
    const referentId = query.includes('@scopeReferentId') ? params.scopeReferentId : undefined;
    const inScope = (entityId: number | null) => referentId === undefined || (!!entityId && entities[entityId]?.referent_user_id === referentId);
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) return Promise.resolve([requester(params.id)]);
    if (query.includes('FROM tenant_settings')) return Promise.resolve([settingsRow]);
    if (query.includes('FROM external_entities') && query.includes('referent_user_id = @userId')) {
      return Promise.resolve([{ n: Object.values(entities).filter((e) => e.referent_user_id === params.userId).length }]);
    }
    // Eligibility of a referent (staff roles only).
    if (query.includes('FROM users') && query.includes('role IN (') && query.includes('id = @userId')) {
      const s = STAFF[params.userId];
      return Promise.resolve(s && s.role !== 'agent' ? [{ id: params.userId, ...s }] : []);
    }
    if (query.includes('FROM external_entities ee') && query.includes('ee.id = @id') && !query.includes('LEFT JOIN')) {
      const e = entities[params.id];
      return Promise.resolve(e && inScope(e.id) ? [{ ...e }] : []);
    }
    if (query.includes('FROM external_entities ee') && query.includes('LEFT JOIN')) {
      return Promise.resolve(Object.values(entities).filter((e) => inScope(e.id)).map((e) => ({ ...e, total_count: 0 })));
    }
    if (query.includes('FROM users u') && query.includes('u.id = @id')) {
      const p = people[params.id];
      if (!p || !inScope(p.external_entity_id)) return Promise.resolve([]);
      return Promise.resolve([{ ...p, entity_name: entityOf(p)?.name ?? null, entity_status: entityOf(p)?.status ?? null }]);
    }
    return Promise.resolve([]);
  });
  mockedExecute.mockImplementation((query: string, params: any = {}) => {
    const p = params.id !== undefined ? people[params.id] : undefined;
    if (p && query.startsWith("UPDATE users SET status = 'active'") && query.includes("status = 'pending'")) {
      if (p.status !== 'pending') return Promise.resolve({ rowsAffected: 0 });
      p.status = 'active';
    }
    if (query.startsWith('UPDATE external_entities SET') && params.referentUserId !== undefined && entities[params.id]) {
      entities[params.id].referent_user_id = params.referentUserId;
    }
    if (query.includes('UPDATE user_sessions')) return Promise.resolve({ rowsAffected: 1 });
    return Promise.resolve({ rowsAffected: 1 });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  SessionService.clearCache();
  settingsRow = { external_default_access_days: 90 };
  entities = {
    5: { id: 5, tenant_id: 10, name: 'Cabinet Conseil', status: 'active', referent_user_id: 2 },
    6: { id: 6, tenant_id: 10, name: 'Partenaires SARL', status: 'active', referent_user_id: null },
  };
  people = {
    50: external({ id: 50, external_entity_id: 5 }),
    51: external({ id: 51, status: 'pending', is_active: false, external_entity_id: 5 }),
    60: external({ id: 60, external_entity_id: 6, display_name: 'Ben Other' }),
    61: external({ id: 61, status: 'pending', external_entity_id: null, external_entity_proposal: 'Nouvelle SA' }),
  };
  mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
  mockedSecurityEmail.mockResolvedValue('id');
  mockDb();
});

describe('referent helpers', () => {
  it('caps a referent at the default duration, or a year when the default is unlimited', () => {
    expect(referentMaxDays(90)).toBe(90);
    expect(referentMaxDays(0)).toBe(REFERENT_FALLBACK_MAX_DAYS);
    expect(dayFromToday(10, new Date('2026-10-14T12:00:00Z'))).toBe('2026-10-24');
  });

  it('extends from the current end while it is ahead, else from now', () => {
    const now = new Date('2026-10-14T12:00:00Z');
    expect(extendedEndDay('2026-10-20T23:59:59Z', 30, now)).toBe('2026-11-19');
    expect(extendedEndDay('2026-10-01T23:59:59Z', 30, now)).toBe('2026-11-13');
    expect(extendedEndDay(null, 30, now)).toBe('2026-11-13');
  });

  it('sends admins to Administration and referents to their own space', () => {
    expect(externalsPagePath('admin')).toBe('/admin/externals');
    expect(externalsPagePath('manager')).toBe('/my-externals');
  });
});

describe('referent scope', () => {
  it('lets a referent in, scoped to their entities, and tells the page so', async () => {
    const res = await as(2, request(makeApp()).get('/externals?tab=active'));
    expect(res.status).toBe(200);
    expect(res.body.meta.access).toMatchObject({ kind: 'referent', defaultDays: 90, maxEndDate: dayFromToday(90) });
    // Every list query carries the referent filter.
    const listQueries = mockedQuery.mock.calls.filter(([q]: [string]) => q.includes("u.role = 'externe'") && q.includes('FROM users u'));
    expect(listQueries.length).toBeGreaterThan(0);
    for (const [q, p] of listQueries) {
      expect(q).toContain('referent_user_id = @scopeReferentId');
      expect(p.scopeReferentId).toBe(2);
    }
    // Only their entities in the filter list.
    expect(res.body.meta.entities.map((e: any) => e.id)).toEqual([5]);
  });

  it('gives admins the whole organization, with no cap', async () => {
    const res = await as(1, request(makeApp()).get('/externals?tab=active'));
    expect(res.status).toBe(200);
    expect(res.body.meta.access).toMatchObject({ kind: 'admin', maxEndDate: null });
    expect(res.body.meta.entities.map((e: any) => e.id).sort()).toEqual([5, 6]);
  });

  it('refuses a manager who is referent of nothing, and an agent', async () => {
    expect((await as(3, request(makeApp()).get('/externals'))).status).toBe(403);
    expect((await as(4, request(makeApp()).get('/externals'))).status).toBe(403);
  });

  it('shows a referent their externals and hides the others (404)', async () => {
    expect((await as(2, request(makeApp()).get('/externals/50'))).status).toBe(200);
    expect((await as(2, request(makeApp()).get('/externals/60'))).status).toBe(404);
    expect((await as(2, request(makeApp()).get('/externals/entities/5'))).status).toBe(200);
    expect((await as(2, request(makeApp()).get('/externals/entities/6'))).status).toBe(404);
    expect((await as(2, request(makeApp()).post('/externals/60/deactivate'))).status).toBe(404);
  });

  it('lets a referent approve a request of their entity, audited as referent', async () => {
    const res = await as(2, request(makeApp()).post('/externals/approve')).send({ ids: [51] });
    expect(res.status).toBe(200);
    expect(res.body.data.approved).toEqual([51]);
    expect(mockedAudit).toHaveBeenCalledWith(10, 2, 'EXTERNAL_APPROVED', 'users', 51, expect.objectContaining({ actingAs: 'referent' }));
  });

  it('keeps requests proposing a new entity for admins', async () => {
    const own = await as(2, request(makeApp()).post('/externals/approve')).send({ ids: [61] });
    expect(own.body.data.approved).toEqual([]);
    const create = await as(2, request(makeApp()).post('/externals/approve')).send({ ids: [61], createProposedEntity: true });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe('ADMIN_ONLY');
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('INSERT INTO external_entities'))).toBe(false);
  });

  it('refuses entity management, the referent picker and other entities to a referent', async () => {
    const app = makeApp();
    for (const call of [
      request(app).post('/externals/entities').send({ name: 'Nouvelle' }),
      request(app).put('/externals/entities/5').send({ notes: 'x' }),
      request(app).post('/externals/entities/5/deactivate'),
      request(app).post('/externals/entities/5/reactivate'),
      request(app).get('/externals/referent-candidates'),
    ]) {
      const res = await as(2, call);
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ADMIN_ONLY');
    }
    // An invitation into another entity: that entity is not visible to them.
    const invite = await as(2, request(app).post('/externals/invite')).send({ firstName: 'A', lastName: 'B', email: 'a@b.test', entityId: 6 });
    expect(invite.status).toBe(404);
  });

  it('lets a referent deactivate and force out their externals', async () => {
    expect((await as(2, request(makeApp()).post('/externals/50/deactivate'))).status).toBe(200);
    expect(mockedAudit).toHaveBeenCalledWith(10, 2, 'EXTERNAL_DEACTIVATED', 'users', 50, expect.objectContaining({ actingAs: 'referent' }));
  });
});

describe('referent extension cap', () => {
  it('refuses a referent an extension beyond the default duration from today', async () => {
    const res = await as(2, request(makeApp()).post('/externals/50/extend')).send({ days: 200 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('REFERENT_END_DATE_CAP');
    expect(res.body.error.message).toContain(dayFromToday(90));
    expect(mockedExecute.mock.calls.some(([q]: [string]) => q.includes('SET access_expires_at'))).toBe(false);
  });

  it('accepts a referent extension within the cap (days or date)', async () => {
    expect((await as(2, request(makeApp()).post('/externals/50/extend')).send({ days: 30 })).status).toBe(200);
    expect((await as(2, request(makeApp()).post('/externals/50/extend')).send({ date: dayFromToday(90) })).status).toBe(200);
    const late = await as(2, request(makeApp()).post('/externals/50/extend')).send({ date: dayFromToday(91) });
    expect(late.status).toBe(400);
  });

  it('counts the extension from the current end date', async () => {
    people[50].access_expires_at = new Date(Date.now() + 80 * 86_400_000);
    const res = await as(2, request(makeApp()).post('/externals/50/extend')).send({ days: 30 });
    expect(res.status).toBe(400);
  });

  it('caps reactivation and edits, and forbids removing the end', async () => {
    people[52] = external({ id: 52, status: 'expired', external_entity_id: 5 });
    expect((await as(2, request(makeApp()).post('/externals/52/reactivate')).send({ days: 365 })).status).toBe(400);
    expect((await as(2, request(makeApp()).post('/externals/52/reactivate')).send({ days: 60 })).status).toBe(200);
    expect((await as(2, request(makeApp()).put('/externals/50')).send({ accessEndDate: null })).status).toBe(400);
    expect((await as(2, request(makeApp()).put('/externals/50')).send({ accessEndDate: dayFromToday(10) })).status).toBe(200);
  });

  it('caps a referent invitation; without a date they get the default', async () => {
    const tooLate = await as(2, request(makeApp()).post('/externals/invite')).send({ firstName: 'A', lastName: 'B', email: 'a@b.test', entityId: 5, accessEndDate: dayFromToday(120) });
    expect(tooLate.status).toBe(400);
    expect(tooLate.body.error.code).toBe('REFERENT_END_DATE_CAP');
  });

  it('gives a referent the fallback year when the organization has no default duration', async () => {
    settingsRow = { external_default_access_days: 0 };
    const res = await as(2, request(makeApp()).post('/externals/50/extend')).send({ days: 300 });
    expect(res.status).toBe(200);
    expect((await as(2, request(makeApp()).post('/externals/50/extend')).send({ days: 400 })).status).toBe(400);
  });

  it('leaves admins uncapped', async () => {
    expect((await as(1, request(makeApp()).post('/externals/50/extend')).send({ days: 400 })).status).toBe(200);
    expect((await as(1, request(makeApp()).put('/externals/50')).send({ accessEndDate: null })).status).toBe(200);
  });
});

describe('choosing the referent (admins)', () => {
  it('sets, audits and clears an entity referent', async () => {
    const res = await as(1, request(makeApp()).put('/externals/entities/6')).send({ referentUserId: 3 });
    expect(res.status).toBe(200);
    expect(entities[6].referent_user_id).toBe(3);
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_REFERENT_CHANGED', 'external_entities', 6, { from: null, to: 3, referentName: 'Other Manager' });

    const cleared = await as(1, request(makeApp()).put('/externals/entities/6')).send({ referentUserId: null });
    expect(cleared.status).toBe(200);
    expect(entities[6].referent_user_id).toBeNull();
  });

  it('notifies the new referent (in-app + email) and the previous one (in-app)', async () => {
    const res = await as(1, request(makeApp()).put('/externals/entities/5')).send({ referentUserId: 3 });
    expect(res.status).toBe(200);
    const toNew = mockedSend.mock.calls.filter(([p]) => p.userId === 3).map(([p]) => p);
    expect(toNew.map((p) => p.channel).sort()).toEqual(['email', 'in_app']);
    expect(toNew[0].body).toContain("Vous êtes désormais référent de l'entité partenaire « Cabinet Conseil »");
    expect(toNew[0].actionUrl).toBe(`${config.frontendUrl}/my-externals`);
    const toOld = mockedSend.mock.calls.filter(([p]) => p.userId === 2).map(([p]) => p);
    expect(toOld).toHaveLength(1);
    expect(toOld[0].channel).toBe('in_app');
    expect(toOld[0].body).toContain("Vous n'êtes plus référent de l'entité partenaire « Cabinet Conseil »");
  });

  it('only tells the previous referent when the referent is removed, and nobody when unchanged', async () => {
    const cleared = await as(1, request(makeApp()).put('/externals/entities/5')).send({ referentUserId: null });
    expect(cleared.status).toBe(200);
    expect(mockedSend.mock.calls.map(([p]) => [p.userId, p.channel])).toEqual([[2, 'in_app']]);

    mockedSend.mockClear();
    entities[5].referent_user_id = 2;
    const same = await as(1, request(makeApp()).put('/externals/entities/5')).send({ referentUserId: 2 });
    expect(same.status).toBe(200);
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('never fails the update when a notification fails', async () => {
    mockedSend.mockRejectedValue(new Error('smtp down'));
    const res = await as(1, request(makeApp()).put('/externals/entities/6')).send({ referentUserId: 3 });
    expect(res.status).toBe(200);
    expect(entities[6].referent_user_id).toBe(3);
    expect(mockedSend).toHaveBeenCalledTimes(2);
  });

  it('refuses an agent (or anyone outside the referent roles) as referent', async () => {
    const res = await as(1, request(makeApp()).put('/externals/entities/6')).send({ referentUserId: 4 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('REFERENT_INVALID');
  });

  it('lists the staff who can be referent', async () => {
    mockedQuery.mockImplementationOnce(mockedQuery.getMockImplementation()!);
    const res = await as(1, request(makeApp()).get('/externals/referent-candidates?search=mo'));
    expect(res.status).toBe(200);
    const call = mockedQuery.mock.calls.find(([q]: [string]) => q.includes("role IN ('admin', 'director', 'manager', 'supervisor')") && q.includes('LIKE @search'));
    expect(call[1]).toMatchObject({ tenantId: 10, search: '%mo%' });
  });
});

describe('page header (stats)', () => {
  it('is scoped like the lists', async () => {
    const base = mockedQuery.getMockImplementation()!;
    mockedQuery.mockImplementation((q: string, p: any) => {
      if (q.includes('GROUP BY u.status')) return Promise.resolve([{ status: 'active', n: 3, ending_soon: 1 }, { status: 'expired', n: 1, ending_soon: 0 }]);
      if (q.includes('FROM enrollments en')) return Promise.resolve([{ n: '2' }]);
      if (q.includes('FROM certificates ce')) return Promise.resolve([{ n: 1 }]);
      if (q.includes('COUNT(*) AS n FROM external_entities ee')) return Promise.resolve([{ n: 1 }]);
      return base(q, p);
    });
    const res = await as(2, request(makeApp()).get('/externals/stats'));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      pending: 0, invited: 0, active: 3, inactive: 1, endingSoon: 1, entities: 1, completionsThisMonth: 2, certificatesThisMonth: 1,
    });
    const statsQueries = mockedQuery.mock.calls.filter(([q]: [string]) =>
      q.includes('GROUP BY u.status') || q.includes('FROM enrollments en') || q.includes('FROM certificates ce') || q.includes('COUNT(*) AS n FROM external_entities ee'));
    expect(statsQueries).toHaveLength(4);
    for (const [q, p] of statsQueries) {
      expect(q).toContain('@scopeReferentId');
      expect(p.scopeReferentId).toBe(2);
    }
  });

  it('is refused to non-referents', async () => {
    expect((await as(3, request(makeApp()).get('/externals/stats'))).status).toBe(403);
  });
});

describe('notifications routing', () => {
  const referentRow = { id: 2, display_name: 'Mona Manager', role: 'manager' };
  const adminRow = { id: 1, display_name: 'Admin', role: 'admin' };
  function routingDb() {
    mockedQuery.mockImplementation((query: string, params: any = {}) => {
      if (query.includes('JOIN users r ON r.id = ee.referent_user_id')) {
        return Promise.resolve(params.entityId === 5 ? [referentRow] : []);
      }
      if (query.includes("role = 'admin'")) return Promise.resolve([adminRow]);
      return Promise.resolve([]);
    });
  }

  it('routes to the referent when the entity has one, else to the admins', async () => {
    routingDb();
    expect((await ExternalReferentService.recipientsForEntity(10, 5)).recipients.map((r) => r.id)).toEqual([2]);
    expect((await ExternalReferentService.recipientsForEntity(10, 6)).recipients.map((r) => r.id)).toEqual([1]);
    expect((await ExternalReferentService.recipientsForEntity(10, null)).recipients.map((r) => r.id)).toEqual([1]);
  });

  it('tells the referent about a new request for their entity, admins about a new-entity proposal', async () => {
    routingDb();
    const notify = (AuthService as any).notifyApproversOfPendingRegistration.bind(AuthService);
    await notify({ tenantId: 10, role: 'externe', email: 'x@y.test', displayName: 'X', externalEntityId: 5 });
    expect(mockedSend.mock.calls.map(([p]) => p.userId)).toEqual([2, 2]);
    expect(mockedSend.mock.calls[0][0].actionUrl).toBe(`${config.frontendUrl}/my-externals?tab=pending`);

    mockedSend.mockClear();
    await notify({ tenantId: 10, role: 'externe', email: 'x@y.test', displayName: 'X', externalEntityProposal: 'Nouvelle SA' });
    expect(mockedSend.mock.calls.map(([p]) => p.userId)).toEqual([1, 1]);
    expect(mockedSend.mock.calls[0][0].actionUrl).toBe(`${config.frontendUrl}/admin/externals?tab=pending`);
  });

  it('splits the daily expiry digest between the referent and the admins', async () => {
    const soonRef = external({ id: 70, display_name: 'Ref Person', access_expires_at: new Date(Date.now() + 2 * 86_400_000), external_entity_id: 5, entity_name: 'Cabinet Conseil' });
    const soonAdm = external({ id: 71, display_name: 'Adm Person', access_expires_at: new Date(Date.now() + 2 * 86_400_000), external_entity_id: 6, entity_name: 'Partenaires SARL' });
    mockedQuery.mockImplementation((query: string, params: any = {}) => {
      if (query.includes('SELECT DISTINCT tenant_id')) return Promise.resolve([{ tenant_id: 10 }]);
      if (query.includes('FROM tenant_settings')) return Promise.resolve([{ external_expiry_reminder_days: 7 }]);
      if (query.includes('access_reminder_sent_at IS NULL')) return Promise.resolve([soonRef, soonAdm]);
      if (query.includes('JOIN users r ON r.id = ee.referent_user_id')) return Promise.resolve(params.entityId === 5 ? [referentRow] : []);
      if (query.includes("role = 'admin'")) return Promise.resolve([adminRow]);
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });

    await ExternalParticipantService.runDailyExpiry();

    const toReferent = mockedSend.mock.calls.filter(([p]) => p.userId === 2).map(([p]) => p);
    const toAdmin = mockedSend.mock.calls.filter(([p]) => p.userId === 1).map(([p]) => p);
    expect(toReferent).toHaveLength(2);
    expect(toReferent[0].body).toContain('Ref Person');
    expect(toReferent[0].body).not.toContain('Adm Person');
    expect(toReferent[0].actionUrl).toBe(`${config.frontendUrl}/my-externals?tab=active`);
    expect(toAdmin).toHaveLength(2);
    expect(toAdmin[0].body).toContain('Adm Person');
    expect(toAdmin[0].body).not.toContain('Ref Person');
  });
});
