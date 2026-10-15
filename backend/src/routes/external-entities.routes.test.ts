import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import externalRoutes from './external.routes';
import authRoutes from './auth.routes';
import assignmentRoutes from './assignment.routes';
import { tenantMiddleware } from '../middleware/tenant.middleware';
import { DatabaseService } from '../services/database.service';
import { AuditService } from '../services/audit.service';
import { NotificationService } from '../services/notification.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { SessionService } from '../services/session.service';
import { PendingNotificationService } from '../services/pending-notification.service';
import { ReminderService } from '../services/reminder.service';
import { normalizeEntityName } from '../services/external-entity.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');
jest.mock('../services/audit.service');
jest.mock('../services/notification.service');
jest.mock('../services/pending-notification.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedAudit = AuditService.log as jest.Mock;
const mockedSend = NotificationService.send as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/externals', externalRoutes);
  app.use('/auth', authRoutes);
  app.use('/assignments', assignmentRoutes);
  app.use(errorHandler);
  return app;
}

const adminToken = jwt.sign({ id: 1, tenantId: 10, email: 'admin@test.com', role: 'admin' }, config.jwt.secret);
const asAdmin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);

const requester = (id: number) => ({
  id, tenant_id: 10, email: 'admin@test.com', display_name: 'Admin', avatar_url: null, role: 'admin',
  enterprise_id: null, subsidiary_id: null, direction_id: null, service_id: null, is_active: true,
  access_expires_at: null, access_expired: 0, external_entity_id: null,
});

interface Entity { id: number; tenant_id: number; name: string; status: string; type?: string | null; contact_email?: string | null }
let entities: Record<number, Entity> = {};
let people: Record<number, Record<string, any>> = {};
let settingsRow: Record<string, any> = {};
let nextEntityId = 100;

function person(overrides: Record<string, any>) {
  return {
    id: 50, tenant_id: 10, email: 'p@partner.com', display_name: 'Awa', external_company: null, job_title: null, phone: null,
    status: 'active', is_active: true, last_login_at: null, created_at: new Date(), invited_at: null,
    access_expires_at: null, access_expired: 0, token_version: 0,
    external_entity_id: null, external_entity_proposal: null, entity_name: null, entity_status: null,
    ...overrides,
  };
}

function mockDb() {
  mockedQuery.mockImplementation((query: string, params: any = {}) => {
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) return Promise.resolve([requester(params.id)]);
    if (query.includes('FROM tenant_settings')) return Promise.resolve([settingsRow]);
    // Entity by id (admin scope).
    if (query.includes('FROM external_entities ee') && query.includes('ee.id = @id') && !query.includes('LEFT JOIN')) {
      const e = entities[params.id];
      return Promise.resolve(e ? [{ ...e }] : []);
    }
    // Entity by name (approval: find or create).
    if (query.includes('FROM external_entities ee') && query.includes('LOWER(ee.name) = @name')) {
      return Promise.resolve(Object.values(entities).filter((e) => e.name.toLowerCase() === params.name));
    }
    // Name already used?
    if (query.includes('FROM external_entities') && query.includes('LOWER(name) = @name') && !query.includes("status = 'active'")) {
      return Promise.resolve(Object.values(entities).filter((e) => e.name.toLowerCase() === params.name && e.id !== params.exceptId));
    }
    // Public / registration lookups (active only).
    if (query.includes('FROM external_entities') && query.includes("status = 'active'") && query.includes('LOWER(name) = @name')) {
      return Promise.resolve(Object.values(entities).filter((e) => e.status === 'active' && e.name.toLowerCase() === params.name));
    }
    if (query.includes('FROM external_entities WHERE id = @id') && query.includes("status = 'active'")) {
      const e = entities[params.id];
      return Promise.resolve(e && e.status === 'active' ? [{ id: e.id, name: e.name }] : []);
    }
    if (query.startsWith('SELECT id, name FROM external_entities')) {
      return Promise.resolve(Object.values(entities).filter((e) => e.status === 'active').map((e) => ({ id: e.id, name: e.name })));
    }
    if (query.includes('INSERT INTO external_entities')) {
      const id = nextEntityId++;
      entities[id] = { id, tenant_id: 10, name: params.name, status: 'active', type: params.type, contact_email: params.contactEmail };
      return Promise.resolve([{ id }]);
    }
    // Externals of an entity the deactivation turns off.
    if (query.includes('SELECT id, email, status FROM users')) {
      return Promise.resolve(Object.values(people).filter((p) => p.external_entity_id === params.id && ['active', 'invited', 'pending'].includes(p.status)));
    }
    if (query.includes('FROM users u') && query.includes('u.id = @id')) {
      const p = people[params.id];
      if (!p) return Promise.resolve([]);
      const e = p.external_entity_id ? entities[p.external_entity_id] : null;
      return Promise.resolve([{ ...p, entity_name: e?.name ?? p.external_company, entity_status: e?.status ?? null }]);
    }
    if (query.includes('INSERT INTO users')) return Promise.resolve([{ id: 77 }]);
    return Promise.resolve([]);
  });
  mockedExecute.mockImplementation((query: string, params: any = {}) => {
    if (query.startsWith('UPDATE external_entities SET status')) {
      const e = entities[params.id];
      if (e) e.status = query.includes("'inactive'") ? 'inactive' : 'active';
    }
    if (query.startsWith('UPDATE users SET status = \'deactivated\'') && params.userId) {
      const p = people[params.userId];
      if (!p || p.status !== params.from) return Promise.resolve({ rowsAffected: 0 });
      p.status = 'deactivated';
    }
    if (query.startsWith("UPDATE users SET status = 'active'") && query.includes("status = 'pending'")) {
      const p = people[params.id];
      if (!p || p.status !== 'pending') return Promise.resolve({ rowsAffected: 0 });
      p.status = 'active';
      if (params.entityId) {
        p.external_entity_id = params.entityId;
        p.external_company = params.entityName;
        p.external_entity_proposal = null;
      }
    }
    if (query.includes('UPDATE user_sessions')) return Promise.resolve({ rowsAffected: 2 });
    return Promise.resolve({ rowsAffected: 1 });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  SessionService.clearCache();
  entities = { 5: { id: 5, tenant_id: 10, name: 'Cabinet Conseil', status: 'active' } };
  people = {};
  settingsRow = {};
  nextEntityId = 100;
  mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
  (PendingNotificationService.queue as jest.Mock).mockResolvedValue({ id: 1, subject: 's', recipientEmail: 'r' });
  mockDb();
});

describe('normalizeEntityName', () => {
  it('trims and collapses spaces', () => {
    expect(normalizeEntityName('  Cabinet   Conseil ')).toBe('Cabinet Conseil');
    expect(normalizeEntityName('')).toBe('');
  });
});

describe('Entités partenaires: CRUD', () => {
  it('creates an entity and audits it', async () => {
    const res = await asAdmin(request(makeApp()).post('/externals/entities')).send({ name: '  Organisme  Forma ', type: 'organisme de formation', contactEmail: 'Contact@Forma.test' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ id: 100, name: 'Organisme Forma', status: 'active' });
    const insert = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO external_entities'));
    expect(insert[1]).toMatchObject({ name: 'Organisme Forma', contactEmail: 'contact@forma.test', tenantId: 10 });
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_CREATED', 'external_entities', 100, { name: 'Organisme Forma' });
  });

  it('refuses a name already used, whatever the case', async () => {
    const res = await asAdmin(request(makeApp()).post('/externals/entities')).send({ name: 'cabinet CONSEIL' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ENTITY_NAME_TAKEN');
  });

  it('renames an entity and keeps the deprecated company column in sync', async () => {
    const res = await asAdmin(request(makeApp()).put('/externals/entities/5')).send({ name: 'Cabinet Conseil SA' });
    expect(res.status).toBe(200);
    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('UPDATE users SET external_company = @name'), expect.objectContaining({ id: 5, name: 'Cabinet Conseil SA' }));
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_UPDATED', 'external_entities', 5, expect.objectContaining({ name: { from: 'Cabinet Conseil', to: 'Cabinet Conseil SA' } }));
  });

  it('lists entities with the counts of their externals', async () => {
    const base = mockedQuery.getMockImplementation()!;
    mockedQuery.mockImplementation((q: string, p: any) =>
      q.includes('FROM external_entities ee') && q.includes('LEFT JOIN')
        ? Promise.resolve([{ ...entities[5], active_count: 2, pending_count: 1, invited_count: 0, expired_count: 1, deactivated_count: 0, total_count: 4 }])
        : base(q, p)
    );
    const res = await asAdmin(request(makeApp()).get('/externals/entities'));
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ name: 'Cabinet Conseil', counts: { active: 2, pending: 1, expired: 1, total: 4 } });
  });
});

describe('Entités partenaires: deactivation', () => {
  it('deactivates the entity and its externals, closing their sessions', async () => {
    people[50] = person({ id: 50, status: 'active', external_entity_id: 5 });
    people[51] = person({ id: 51, status: 'invited', external_entity_id: 5 });
    people[52] = person({ id: 52, status: 'expired', external_entity_id: 5 });
    people[60] = person({ id: 60, status: 'active', external_entity_id: 6 });

    const res = await asAdmin(request(makeApp()).post('/externals/entities/5/deactivate'));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ deactivatedExternals: 2, closedSessions: 4 });
    expect(entities[5].status).toBe('inactive');
    expect([people[50].status, people[51].status, people[52].status, people[60].status]).toEqual(['deactivated', 'deactivated', 'expired', 'active']);
    for (const id of [50, 51]) {
      expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('UPDATE user_sessions SET revoked_at'), expect.objectContaining({ userId: id }));
      expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_DEACTIVATED', 'users', id, expect.objectContaining({ reason: 'entity_deactivated', entityId: 5 }));
    }
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_DEACTIVATED', 'external_entities', 5, expect.objectContaining({ deactivatedExternals: 2 }));
  });

  it('reactivating the entity does not reactivate its people, and they can only be reactivated once it is active', async () => {
    entities[5].status = 'inactive';
    people[50] = person({ id: 50, status: 'deactivated', external_entity_id: 5 });

    const refused = await asAdmin(request(makeApp()).post('/externals/50/reactivate')).send({ days: 30 });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('ENTITY_INACTIVE');

    const res = await asAdmin(request(makeApp()).post('/externals/entities/5/reactivate'));
    expect(res.status).toBe(200);
    expect(entities[5].status).toBe('active');
    expect(people[50].status).toBe('deactivated');
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_REACTIVATED', 'external_entities', 5, expect.anything());

    const ok = await asAdmin(request(makeApp()).post('/externals/50/reactivate')).send({ days: 30 });
    expect(ok.status).toBe(200);
  });

  it('refuses to invite into a deactivated entity', async () => {
    entities[5].status = 'inactive';
    const res = await asAdmin(request(makeApp()).post('/externals/invite')).send({ firstName: 'K', lastName: 'M', email: 'k@m.test', entityId: 5 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ENTITY_INACTIVE');
  });

  it('requires an entity to invite', async () => {
    const res = await asAdmin(request(makeApp()).post('/externals/invite')).send({ firstName: 'K', lastName: 'M', email: 'k@m.test', company: 'Libre' });
    expect(res.status).toBe(400);
  });
});

describe('public list of entities (registration form)', () => {
  it('exposes ids and names of active entities only, no contact', async () => {
    entities[6] = { id: 6, tenant_id: 10, name: 'Ancien partenaire', status: 'inactive', contact_email: 'x@y.test' };
    entities[5].contact_email = 'secret@cabinet.test';
    const res = await request(makeApp()).get('/auth/external/entities').set('X-Tenant-ID', '10');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: 5, name: 'Cabinet Conseil' }]);
    const [sql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.startsWith('SELECT id, name FROM external_entities'));
    expect(sql).toContain("status = 'active'");
    expect(params).toEqual({ tenantId: 10 });
  });

  it('is empty when the external portal is closed', async () => {
    settingsRow = { external_self_registration: false };
    const res = await request(makeApp()).get('/auth/external/entities').set('X-Tenant-ID', '10');
    expect(res.body.data).toEqual([]);
  });
});

describe('registration with a partner entity', () => {
  const register = (body: Record<string, any>) =>
    request(makeApp())
      .post('/auth/register/external')
      .set('X-Tenant-ID', '10')
      .send({ email: `p${Date.now()}@partner.test`, password: 'Str0ng-Passw0rd', displayName: 'Awa Konan', ...body });
  const inserted = () => mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'))?.[1];

  it('links the entity picked in the list', async () => {
    const res = await register({ entityId: 5 });
    expect(res.status).toBe(201);
    expect(inserted()).toMatchObject({ externalEntityId: 5, externalCompany: 'Cabinet Conseil', externalEntityProposal: null });
  });

  it('refuses an unknown or deactivated entity', async () => {
    entities[6] = { id: 6, tenant_id: 10, name: 'Ancien', status: 'inactive' };
    const res = await register({ entityId: 6 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ENTITY_UNKNOWN');
  });

  it('keeps a proposed entity for the admin to create or link', async () => {
    const res = await register({ proposedEntity: '  Nouveau  Cabinet ' });
    expect(res.status).toBe(201);
    expect(inserted()).toMatchObject({ externalEntityId: null, externalEntityProposal: 'Nouveau Cabinet', externalCompany: 'Nouveau Cabinet' });
  });

  it('links a typed name that matches an active entity', async () => {
    const res = await register({ proposedEntity: 'cabinet conseil' });
    expect(res.status).toBe(201);
    expect(inserted()).toMatchObject({ externalEntityId: 5, externalEntityProposal: null });
  });

  it('refuses a proposal when the organization turned proposals off', async () => {
    settingsRow = { external_allow_entity_proposal: false };
    const res = await register({ proposedEntity: 'Nouveau Cabinet' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ENTITY_PROPOSAL_DISABLED');
    expect(inserted()).toBeUndefined();
  });

  it('requires an entity', async () => {
    const res = await register({});
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('ENTITY_REQUIRED');
  });

  it('tells the form whether proposals are allowed', async () => {
    settingsRow = { external_allow_entity_proposal: false };
    const res = await request(makeApp()).get('/auth/registration-settings').set('X-Tenant-ID', '10');
    expect(res.body.data.externalAllowEntityProposal).toBe(false);
  });
});

describe('approval of a request with a proposed entity', () => {
  it('creates the proposed entity in one click and links the person', async () => {
    people[50] = person({ id: 50, status: 'pending', is_active: false, external_entity_proposal: 'Nouveau Cabinet' });
    const res = await asAdmin(request(makeApp()).post('/externals/approve')).send({ ids: [50], createProposedEntity: true });
    expect(res.status).toBe(200);
    expect(res.body.data.approved).toEqual([50]);
    expect(entities[100]).toMatchObject({ name: 'Nouveau Cabinet', status: 'active' });
    expect(people[50]).toMatchObject({ status: 'active', external_entity_id: 100, external_company: 'Nouveau Cabinet', external_entity_proposal: null });
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_CREATED', 'external_entities', 100, expect.anything());
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_LINKED', 'users', 50, expect.objectContaining({ entityId: 100, entityCreated: true }));
  });

  it('reuses an existing entity of the same name instead of creating a duplicate', async () => {
    people[50] = person({ id: 50, status: 'pending', is_active: false, external_entity_proposal: 'CABINET CONSEIL' });
    await asAdmin(request(makeApp()).post('/externals/approve')).send({ ids: [50], createProposedEntity: true });
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('INSERT INTO external_entities'))).toBe(false);
    expect(people[50].external_entity_id).toBe(5);
  });

  it('links an existing entity chosen by the admin', async () => {
    people[50] = person({ id: 50, status: 'pending', is_active: false, external_entity_proposal: 'Cab. Conseil' });
    const res = await asAdmin(request(makeApp()).post('/externals/approve')).send({ ids: [50], entityId: 5 });
    expect(res.body.data.approved).toEqual([50]);
    expect(people[50].external_entity_id).toBe(5);
  });

  it('does not approve a request left without an entity', async () => {
    people[50] = person({ id: 50, status: 'pending', is_active: false, external_entity_proposal: 'Nouveau Cabinet' });
    const res = await asAdmin(request(makeApp()).post('/externals/approve')).send({ ids: [50] });
    expect(res.body.data).toEqual({ approved: [], skipped: [50], needsEntity: [50] });
    expect(people[50].status).toBe('pending');
  });

  it('changes the entity of an external from the edit dialog', async () => {
    entities[7] = { id: 7, tenant_id: 10, name: 'Autre', status: 'active' };
    people[50] = person({ id: 50, status: 'active', external_entity_id: 5 });
    const res = await asAdmin(request(makeApp()).put('/externals/50')).send({ entityId: 7 });
    expect(res.status).toBe(200);
    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('external_entity_id = @entityId'), expect.objectContaining({ entityId: 7, company: 'Autre' }));
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ENTITY_LINKED', 'users', 50, { entityId: 7, entityName: 'Autre', from: 5 });
  });
});

describe('assignment to a partner entity', () => {
  it('accepts an active entity as target and notifies its externals (present and future: resolved by entity)', async () => {
    const base = mockedQuery.getMockImplementation()!;
    mockedQuery.mockImplementation((q: string, p: any) => {
      if (q.startsWith('SELECT id, title FROM courses')) return Promise.resolve([{ id: 9, title: 'Sécurité' }]);
      if (q.startsWith('SELECT id FROM external_entities')) return Promise.resolve([{ id: 5 }]);
      if (q.includes('INSERT INTO course_assignments')) return Promise.resolve([{ id: 300 }]);
      if (q.startsWith('SELECT DISTINCT u.id')) return Promise.resolve([{ id: 50 }, { id: 51 }]);
      return base(q, p);
    });
    const res = await asAdmin(request(makeApp()).post('/assignments')).send({
      courseId: 9, assignmentType: 'external_entity', targetIds: [5], isMandatory: true, dueDate: '2099-01-31',
    });
    expect(res.status).toBe(201);
    const [targetSql] = mockedQuery.mock.calls.find(([q]: [string]) => q.startsWith('SELECT id FROM external_entities'));
    expect(targetSql).toContain("status = 'active'");
    const [affectedSql] = mockedQuery.mock.calls.find(([q]: [string]) => q.startsWith('SELECT DISTINCT u.id'));
    expect(affectedSql).toContain("ca.assignment_type = 'external_entity' AND u.role = 'externe' AND u.external_entity_id = ca.target_id");
    expect(PendingNotificationService.queue).toHaveBeenCalledTimes(2);
  });

  it('refuses a deactivated entity', async () => {
    const base = mockedQuery.getMockImplementation()!;
    mockedQuery.mockImplementation((q: string, p: any) => {
      if (q.startsWith('SELECT id, title FROM courses')) return Promise.resolve([{ id: 9, title: 'Sécurité' }]);
      if (q.startsWith('SELECT id FROM external_entities')) return Promise.resolve([]);
      return base(q, p);
    });
    const res = await asAdmin(request(makeApp()).post('/assignments')).send({ courseId: 9, assignmentType: 'external_entity', targetIds: [6] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_TARGET');
  });
});

describe('reminders of an entity assignment', () => {
  it('reaches every external of the entity and escalates to the admins (externals have no manager)', async () => {
    const due = new Date();
    due.setDate(due.getDate() - 3);
    mockedQuery.mockImplementation((q: string) => {
      if (q.includes('FROM course_assignments ca') && q.includes('JOIN users u')) {
        return Promise.resolve([{
          assignment_id: 300, tenant_id: 10, course_id: 9, course_title: 'Sécurité', due_date: due.toISOString(),
          user_id: 50, display_name: 'Awa', service_id: null, direction_id: null, supervisor_id: null, role: 'externe',
          external_entity_name: 'Cabinet Conseil',
        }]);
      }
      if (q.includes('FROM tenant_settings')) return Promise.resolve([{ escalation_days_overdue: 3 }]);
      if (q.includes("role = 'admin'")) return Promise.resolve([{ id: 1, display_name: 'Admin' }]);
      return Promise.resolve([]);
    });
    const result = await ReminderService.runDailyAssignmentReminders();
    const [sql] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('FROM course_assignments ca'));
    expect(sql).toContain("ca.assignment_type = 'external_entity' AND u.role = 'externe' AND u.external_entity_id = ca.target_id");
    expect(result).toEqual({ remindersSent: 1, escalationsSent: 1 });
    const toAdmin = mockedSend.mock.calls.filter(([p]) => p.userId === 1);
    expect(toAdmin.map(([p]) => p.channel).sort()).toEqual(['email', 'in_app']);
    expect(toAdmin[0][0].body).toContain('intervenant externe, Cabinet Conseil');
    // No manager lookup for an external.
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes("role IN ('supervisor', 'manager')"))).toBe(false);
  });
});
