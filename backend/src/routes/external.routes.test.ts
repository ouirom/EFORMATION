import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import externalRoutes from './external.routes';
import authRoutes from './auth.routes';
import { tenantMiddleware } from '../middleware/tenant.middleware';
import { DatabaseService } from '../services/database.service';
import { AuditService } from '../services/audit.service';
import { NotificationService } from '../services/notification.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { SessionService } from '../services/session.service';
import { ExternalParticipantService } from '../services/external-participant.service';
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
  app.use('/auth', authRoutes);
  app.use(errorHandler);
  return app;
}

const adminToken = jwt.sign({ id: 1, tenantId: 10, email: 'admin@test.com', role: 'admin' }, config.jwt.secret);
const managerToken = jwt.sign({ id: 2, tenantId: 10, email: 'manager@test.com', role: 'manager' }, config.jwt.secret);

function requester(role = 'admin', id = 1) {
  return {
    id, tenant_id: 10, email: `${role}@test.com`, display_name: role, avatar_url: null, role,
    enterprise_id: null, subsidiary_id: null, direction_id: null, service_id: null, is_active: true,
    access_expires_at: null, access_expired: 0,
  };
}

function external(overrides: Record<string, any> = {}) {
  return {
    id: 50, tenant_id: 10, email: 'ext@partner.com', display_name: 'Awa Konan', external_company: 'Partner',
    job_title: 'Consultante', phone: null, status: 'pending', is_active: false, last_login_at: null,
    created_at: new Date(), invited_at: null, access_expires_at: null, access_expired: 0, token_version: 0,
    external_entity_id: 5, external_entity_proposal: null, entity_name: 'Partner', entity_status: 'active',
    ...overrides,
  };
}

/** Accounts by id (the externals the routes read with `FROM users u WHERE u.id = @id`). */
let accounts: Record<number, Record<string, any>> = {};
let settingsRow: Record<string, any> = {};
/** Partner entities by id (read with `FROM external_entities ee WHERE ee.id = @id`). */
let entities: Record<number, Record<string, any>> = {};

function mockDb(role = 'admin') {
  mockedQuery.mockImplementation((query: string, params: any) => {
    if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) {
      return Promise.resolve([requester(role, params.id)]);
    }
    if (query.includes('FROM tenant_settings')) return Promise.resolve([settingsRow]);
    if (query.includes('FROM external_entities ee') && query.includes('ee.id = @id')) {
      const row = entities[params.id];
      return Promise.resolve(row ? [{ ...row }] : []);
    }
    if (query.includes('FROM users u') && query.includes('u.id = @id')) {
      const row = accounts[params.id];
      return Promise.resolve(row && !row.deleted ? [{ ...row }] : []);
    }
    if (query.includes("FROM users WHERE id = @id AND role = 'externe'")) {
      const row = accounts[params.id];
      return Promise.resolve(row && !row.deleted ? [{ ...row }] : []);
    }
    if (query.includes('INSERT INTO users')) {
      accounts[77] = external({ id: 77, status: 'invited', email: params.email, display_name: params.displayName });
      return Promise.resolve([{ id: 77 }]);
    }
    return Promise.resolve([]);
  });
  mockedExecute.mockImplementation((query: string, params: any) => {
    const row = params?.id !== undefined ? accounts[params.id] : undefined;
    if (row && query.startsWith('UPDATE users SET status = \'active\'') && query.includes("status = 'pending'")) {
      if (row.status !== 'pending') return Promise.resolve({ rowsAffected: 0 });
      row.status = 'active';
    }
    if (row && query.includes('deleted_at = ') && query.includes('@releasedEmail')) {
      row.deleted = true;
      row.email = params.releasedEmail;
    }
    if (row && query.includes("status = 'invited' AND token_version = @tokenVersion")) {
      if (row.status !== 'invited' || row.token_version !== params.tokenVersion) return Promise.resolve({ rowsAffected: 0 });
      row.status = 'active';
      row.token_version += 1;
    }
    if (row && query.includes('token_version = token_version + 1, invited_at')) row.token_version += 1;
    return Promise.resolve({ rowsAffected: 1 });
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  SessionService.clearCache();
  accounts = {};
  settingsRow = {};
  entities = { 5: { id: 5, tenant_id: 10, name: 'Partner', status: 'active' } };
  mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
  mockedSecurityEmail.mockResolvedValue('id');
});

const asAdmin = (req: request.Test) => req.set('Authorization', `Bearer ${adminToken}`);

describe('Administration > Intervenants externes: access', () => {
  it('is reserved to admins', async () => {
    mockDb('manager');
    const res = await request(makeApp()).get('/externals').set('Authorization', `Bearer ${managerToken}`);
    expect(res.status).toBe(403);
  });

  it('lists one tab of externals only, with the tab counts', async () => {
    mockDb();
    mockedQuery.mockImplementation((query: string, params: any) => {
      if (query.includes('FROM users WHERE id = @id AND deleted_at IS NULL AND (tenant_id')) return Promise.resolve([requester()]);
      if (query.includes('GROUP BY u.status')) return Promise.resolve([{ status: 'pending', n: 2 }, { status: 'expired', n: 1 }, { status: 'deactivated', n: 1 }]);
      if (query.includes('SELECT COUNT(*) AS total')) return Promise.resolve([{ total: 1 }]);
      if (query.includes('LEFT JOIN')) return Promise.resolve([external({ courses_enrolled: 2, courses_completed: 1, average_progress: '55.5' })]);
      return Promise.resolve([]);
    });

    const res = await asAdmin(request(makeApp()).get('/externals?tab=inactive&search=Awa'));

    expect(res.status).toBe(200);
    expect(res.body.meta.counts).toEqual({ pending: 2, invited: 0, active: 0, inactive: 2 });
    expect(res.body.data[0]).toMatchObject({ company: 'Partner', progress: { enrolled: 2, completed: 1, averagePercent: 56 } });
    const [listSql, params] = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('LEFT JOIN'));
    expect(listSql).toContain("u.role = 'externe'");
    expect([params.status0, params.status1, params.status2]).toEqual(['expired', 'deactivated', 'suspended']);
    expect(params.search).toBe('%awa%');
  });
});

describe('access requests', () => {
  it('approves several requests at once with the default end date and tells each person', async () => {
    mockDb();
    accounts[50] = external({ id: 50 });
    accounts[51] = external({ id: 51, email: 'b@partner.com' });
    accounts[52] = external({ id: 52, status: 'active' });

    const res = await asAdmin(request(makeApp()).post('/externals/approve').send({ ids: [50, 51, 52] }));

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ approved: [50, 51], skipped: [52], needsEntity: [] });
    const update = mockedExecute.mock.calls.find(([q]: [string]) => q.includes("status = 'pending'"));
    // Default duration: 90 days from now.
    expect(update[0]).toMatch(/access_expires_at = \S+\(\D*90\D/);
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_APPROVED', 'users', 50, expect.anything());
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_APPROVED', 'users', 51, expect.anything());
    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 50, channel: 'email', actionUrl: expect.stringContaining('/external/login') }));
  });

  it('gives no end date when the organization set the default duration to unlimited', async () => {
    mockDb();
    settingsRow = { external_default_access_days: 0 };
    accounts[50] = external();
    await asAdmin(request(makeApp()).post('/externals/approve').send({ ids: [50] }));
    const update = mockedExecute.mock.calls.find(([q]: [string]) => q.includes("status = 'pending'"));
    expect(update[0]).toContain('access_expires_at = NULL');
  });

  it('uses the end date chosen by the admin, and refuses one in the past', async () => {
    mockDb();
    accounts[50] = external();
    await asAdmin(request(makeApp()).post('/externals/approve').send({ ids: [50], accessEndDate: '2099-01-31' }));
    const update = mockedExecute.mock.calls.find(([q]: [string]) => q.includes("status = 'pending'"));
    expect(update[1].accessEnd).toBe('2099-01-31 23:59:59');

    const past = await asAdmin(request(makeApp()).post('/externals/approve').send({ ids: [50], accessEndDate: '2001-01-01' }));
    expect(past.status).toBe(400);
  });

  it('rejects with a reason: emails it first, then removes the request and frees the email', async () => {
    mockDb();
    accounts[50] = external();
    accounts[51] = external({ id: 51 });

    const res = await asAdmin(request(makeApp()).post('/externals/reject').send({ ids: [50, 51], reason: 'Pas de mission en cours' }));

    expect(res.status).toBe(200);
    expect(res.body.data.rejected).toEqual([50, 51]);
    const emailOrder = mockedSend.mock.invocationCallOrder[0];
    const deleteOrder = mockedExecute.mock.invocationCallOrder[mockedExecute.mock.calls.findIndex(([q]: [string]) => q.includes('@releasedEmail'))];
    expect(emailOrder).toBeLessThan(deleteOrder);
    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 50, body: expect.stringContaining('Pas de mission en cours') }));
    expect(accounts[50].email).toMatch(/@removed\.invalid$/);
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_REJECTED', 'users', 50, expect.objectContaining({ email: 'ext@partner.com', reason: 'Pas de mission en cours' }));
  });

  it('requires a reason to reject', async () => {
    mockDb();
    const res = await asAdmin(request(makeApp()).post('/externals/reject').send({ ids: [50] }));
    expect(res.status).toBe(400);
  });
});

describe('invitations', () => {
  const invite = () =>
    asAdmin(request(makeApp()).post('/externals/invite')).send({
      firstName: 'Kofi',
      lastName: 'Mensah',
      email: 'kofi@partner.com',
      entityId: 5,
      jobTitle: 'Formateur',
    });

  /** The activation token in the last invitation email. */
  const invitationToken = () => (mockedSecurityEmail.mock.calls.at(-1)![3] as string).match(/token=([^\s]+)/)![1];

  it('creates an invited account without a usable password and emails a single-use link', async () => {
    mockDb();
    const res = await invite();

    expect(res.status).toBe(201);
    const insert = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'));
    expect(insert[0]).toContain("'invited'");
    expect(insert[1]).toMatchObject({ email: 'kofi@partner.com', displayName: 'Kofi Mensah', company: 'Partner', isActive: false });
    expect(mockedSecurityEmail).toHaveBeenCalledWith(10, 'kofi@partner.com', expect.any(String), expect.stringContaining('/external/activate?token='), expect.any(String));
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_INVITED', 'users', 77, expect.anything());
  });

  it('refuses an email already used', async () => {
    mockDb();
    const base = mockedQuery.getMockImplementation()!;
    mockedQuery.mockImplementation((q: string, p: any) => (q.includes('WHERE LOWER(email) = @email') ? Promise.resolve([{ id: 3 }]) : base(q, p)));
    const res = await invite();
    expect(res.status).toBe(409);
  });

  it('activates the account once with a password that follows the policy', async () => {
    mockDb();
    await invite();
    const token = invitationToken();

    const info = await request(makeApp()).get(`/auth/external/invitation?token=${token}`);
    expect(info.status).toBe(200);
    expect(info.body.data).toMatchObject({ email: 'kofi@partner.com', passwordPolicy: { minLength: 8 } });

    const weak = await request(makeApp()).post('/auth/external/activate').send({ token, password: 'password' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('PASSWORD_POLICY');
    expect(accounts[77].status).toBe('invited');

    const ok = await request(makeApp()).post('/auth/external/activate').send({ token, password: 'Str0ng-Passw0rd' });
    expect(ok.status).toBe(200);
    expect(accounts[77].status).toBe('active');
    expect(mockedAudit).toHaveBeenCalledWith(10, 77, 'EXTERNAL_INVITATION_ACCEPTED', 'users', 77);

    // Single use.
    const again = await request(makeApp()).post('/auth/external/activate').send({ token, password: 'An0ther-Passw0rd' });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVITATION_INVALID');
  });

  it('refuses an expired link and a link replaced by « Renvoyer »', async () => {
    mockDb();
    accounts[77] = external({ id: 77, status: 'invited', token_version: 0 });
    const expired = jwt.sign({ userId: 77, type: 'external_invite', tokenVersion: 0, exp: Math.floor(Date.now() / 1000) - 10 }, config.jwt.secret);
    const res = await request(makeApp()).post('/auth/external/activate').send({ token: expired, password: 'Str0ng-Passw0rd' });
    expect(res.body.error.code).toBe('INVITATION_INVALID');

    const first = jwt.sign({ userId: 77, type: 'external_invite', tokenVersion: 0 }, config.jwt.secret, { expiresIn: '7d' });
    await asAdmin(request(makeApp()).post('/externals/77/resend-invitation'));
    expect(accounts[77].token_version).toBe(1);
    const stale = await request(makeApp()).post('/auth/external/activate').send({ token: first, password: 'Str0ng-Passw0rd' });
    expect(stale.body.error.code).toBe('INVITATION_INVALID');
    // The new link works.
    const fresh = await request(makeApp()).post('/auth/external/activate').send({ token: invitationToken(), password: 'Str0ng-Passw0rd' });
    expect(fresh.status).toBe(200);
  });

  it('refuses another kind of token (e.g. a password reset link)', async () => {
    mockDb();
    accounts[77] = external({ id: 77, status: 'invited' });
    const reset = jwt.sign({ userId: 77, type: 'password_reset', tokenVersion: 0 }, config.jwt.secret);
    const res = await request(makeApp()).post('/auth/external/activate').send({ token: reset, password: 'Str0ng-Passw0rd' });
    expect(res.body.error.code).toBe('INVITATION_INVALID');
  });

  it('cancels an invitation: removed, email freed, link dead', async () => {
    mockDb();
    accounts[77] = external({ id: 77, status: 'invited' });
    const res = await asAdmin(request(makeApp()).delete('/externals/77/invitation'));
    expect(res.status).toBe(200);
    expect(accounts[77].deleted).toBe(true);
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_INVITATION_CANCELLED', 'users', 77, expect.anything());
  });
});

describe('end of access', () => {
  it('extends an active access by N days from the current end date', async () => {
    mockDb();
    accounts[50] = external({ status: 'active', is_active: true });
    const res = await asAdmin(request(makeApp()).post('/externals/50/extend').send({ days: 30 }));
    expect(res.status).toBe(200);
    const update = mockedExecute.mock.calls.find(([q]: [string]) => q.includes('access_reminder_sent_at = NULL'));
    expect(update[0]).toMatch(/[^0-9]30[^0-9]/);
    expect(update[0]).toContain('CASE WHEN access_expires_at IS NOT NULL AND access_expires_at >');
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_ACCESS_EXTENDED', 'users', 50, expect.anything());
  });

  it('reactivates an expired account with a new end date', async () => {
    mockDb();
    accounts[50] = external({ status: 'expired' });
    const res = await asAdmin(request(makeApp()).post('/externals/50/reactivate').send({ date: '2099-06-30' }));
    expect(res.status).toBe(200);
    const update = mockedExecute.mock.calls.find(([q]: [string]) => q.includes("SET status = 'active'"));
    expect(update[1].accessEnd).toBe('2099-06-30 23:59:59');
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_REACTIVATED', 'users', 50, expect.anything());
  });

  it('deactivates and closes the sessions at once', async () => {
    mockDb();
    accounts[50] = external({ status: 'active' });
    const res = await asAdmin(request(makeApp()).post('/externals/50/deactivate'));
    expect(res.status).toBe(200);
    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('UPDATE user_sessions SET revoked_at'), expect.objectContaining({ userId: 50 }));
    expect(mockedAudit).toHaveBeenCalledWith(10, 1, 'EXTERNAL_DEACTIVATED', 'users', 50, expect.anything());
  });

  it('only manages externals (a staff id is not found)', async () => {
    mockDb();
    const res = await asAdmin(request(makeApp()).post('/externals/9/deactivate'));
    expect(res.status).toBe(404);
  });
});

describe('daily expiry job', () => {
  it('reminds once before the end date, expires past it, closes sessions, audits and sends the admins one digest', async () => {
    const soon = external({ id: 60, status: 'active', access_expires_at: new Date(2026, 9, 20) });
    const due = external({ id: 61, status: 'active', access_expires_at: new Date(2026, 9, 1) });
    let reminderClaimed = false;
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT DISTINCT tenant_id')) return Promise.resolve([{ tenant_id: 10 }]);
      if (query.includes('FROM tenant_settings')) return Promise.resolve([{ external_expiry_reminder_days: 7 }]);
      if (query.includes('access_reminder_sent_at IS NULL')) return Promise.resolve(reminderClaimed ? [] : [soon]);
      if (!query.includes('@tenantId') && query.includes('u.access_expires_at <=')) return Promise.resolve([due]);
      if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 1 }]);
      return Promise.resolve([]);
    });
    mockedExecute.mockImplementation((query: string) => {
      if (query.includes('SET access_reminder_sent_at')) {
        if (reminderClaimed) return Promise.resolve({ rowsAffected: 0 });
        reminderClaimed = true;
      }
      return Promise.resolve({ rowsAffected: 1 });
    });

    const result = await ExternalParticipantService.runDailyExpiry();

    expect(result).toEqual({ reminded: 1, expired: 1 });
    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 60, body: expect.stringContaining('20/10/2026') }));
    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining("SET status = 'expired'"), { id: 61 });
    expect(mockedExecute).toHaveBeenCalledWith(expect.stringContaining('UPDATE user_sessions'), expect.objectContaining({ userId: 61, reason: 'access_expired' }));
    expect(mockedAudit).toHaveBeenCalledWith(10, null, 'EXTERNAL_EXPIRED', 'users', 61, expect.anything());
    expect(mockedAudit).toHaveBeenCalledWith(10, null, 'EXTERNAL_EXPIRY_REMINDER', 'users', 60, expect.anything());
    const digests = mockedSend.mock.calls.filter(([p]) => p.userId === 1);
    expect(digests.map(([p]) => p.channel).sort()).toEqual(['email', 'in_app']);
    expect(digests[0][0].body).toContain('Awa Konan');

    // Next day: the reminder is not sent again.
    jest.clearAllMocks();
    mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
    const second = await ExternalParticipantService.runDailyExpiry();
    expect(second.reminded).toBe(0);
  });

  it('sends no reminder when the organization turned them off', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT DISTINCT tenant_id')) return Promise.resolve([{ tenant_id: 10 }]);
      if (query.includes('FROM tenant_settings')) return Promise.resolve([{ external_expiry_reminder_days: 0 }]);
      return Promise.resolve([]);
    });
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
    const result = await ExternalParticipantService.runDailyExpiry();
    expect(result.reminded).toBe(0);
    expect(mockedQuery.mock.calls.some(([q]: [string]) => q.includes('access_reminder_sent_at IS NULL'))).toBe(false);
  });
});
