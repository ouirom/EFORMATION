import express from 'express';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import authRoutes from './auth.routes';
import { tenantMiddleware } from '../middleware/tenant.middleware';
import { DatabaseService } from '../services/database.service';
import { NotificationService } from '../services/notification.service';
import { errorHandler } from '../middleware/error.middleware';

jest.mock('../services/database.service');
jest.mock('../services/audit.service');
jest.mock('../services/notification.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedSend = NotificationService.send as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/auth', authRoutes);
  app.use(errorHandler);
  return app;
}

describe('POST /auth/register', () => {
  beforeEach(() => {
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
    mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
  });

  it('creates a pending account and issues no tokens', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT id FROM users WHERE email')) return Promise.resolve([]);
      if (query.includes('SELECT id FROM users WHERE username')) return Promise.resolve([]);
      if (query.includes('INSERT INTO users')) return Promise.resolve([{ id: 50 }]);
      if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 1 }]);
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/register')
      .set('X-Tenant-Id', '10')
      .send({ email: 'new@test.com', password: 'Password123!', displayName: 'New User' });

    expect(response.status).toBe(201);
    expect(response.body.data.pending).toBe(true);
    expect(response.body.data.accessToken).toBeUndefined();
    expect(response.body.data.refreshToken).toBeUndefined();
    expect(mockedQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO users'),
      expect.objectContaining({ email: 'new@test.com' })
    );
    // Approval is required by default: the account is inserted pending and inactive.
    const insertCall = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'));
    expect(insertCall[1]).toMatchObject({ status: 'pending', isActive: false });
  });

  it('notifies an admin approver when no service/direction was chosen', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT id FROM users WHERE email')) return Promise.resolve([]);
      if (query.includes('SELECT id FROM users WHERE username')) return Promise.resolve([]);
      if (query.includes('INSERT INTO users')) return Promise.resolve([{ id: 51 }]);
      if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 7 }]);
      return Promise.resolve([]);
    });

    await request(makeApp())
      .post('/auth/register')
      .set('X-Tenant-Id', '10')
      .send({ email: 'new2@test.com', password: 'Password123!', displayName: 'New User 2' });

    // notifyApproversOfPendingRegistration is fire-and-forget; give its microtasks a tick.
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 7, channel: 'in_app' }));
    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 7, channel: 'email' }));
  });

  it('rejects a duplicate email', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT id FROM users WHERE email')) return Promise.resolve([{ id: 1 }]);
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/register')
      .set('X-Tenant-Id', '10')
      .send({ email: 'existing@test.com', password: 'Password123!', displayName: 'Dup' });

    expect(response.status).toBe(409);
  });

  it('rejects an email already used in a different tenant (users.email is globally unique)', async () => {
    // Simulates an email registered under tenant 20 colliding with a new signup
    // against tenant 10 -- the duplicate check must not be tenant-scoped, since
    // the DB's UNIQUE constraint on users.email isn't either.
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('SELECT id FROM users WHERE email')) return Promise.resolve([{ id: 1 }]);
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/register')
      .set('X-Tenant-Id', '10')
      .send({ email: 'cross-tenant@test.com', password: 'Password123!', displayName: 'Cross Tenant' });

    expect(response.status).toBe(409);
    const emailCheckCall = mockedQuery.mock.calls.find(([q]: [string]) =>
      q.includes('SELECT id FROM users WHERE email')
    );
    expect(emailCheckCall[0]).not.toContain('tenant_id');
  });

  it("rejects a password that breaks the organization's policy without creating the account", async () => {
    mockedQuery.mockResolvedValue([]);
    const response = await request(makeApp())
      .post('/auth/register')
      .set('X-Tenant-Id', '10')
      .send({ email: 'weak@test.com', password: 'password123', displayName: 'Weak' });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('PASSWORD_POLICY');
    expect(mockedQuery).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO users'), expect.anything());
  });
});

describe('POST /auth/login status handling', () => {
  function mockUserRow(overrides: Partial<Record<string, any>> = {}) {
    return {
      id: 1, tenant_id: 10, email: 'user@test.com', password_hash: '$2a$10$fakehash',
      display_name: 'User', avatar_url: null, role: 'agent',
      enterprise_id: null, direction_id: null, service_id: null, is_active: true, status: 'active',
      ...overrides,
    };
  }

  it.each([
    ['pending', "en attente d'activation"],
    ['suspended', 'suspendu'],
    ['deactivated', 'désactivé'],
  ])('blocks login for a %s account with a status-specific message', async (status, expectedSubstring) => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users') && query.includes('WHERE email = @email')) {
        return Promise.resolve([mockUserRow({ status })]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/login')
      .set('X-Tenant-Id', '10')
      .send({ email: 'user@test.com', password: 'whatever' });

    expect(response.status).toBe(401);
    expect(response.body.error.message).toContain(expectedSubstring);
  });

  it('tells a pending external their request awaits the organization, not only an administrator', async () => {
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users') && query.includes('WHERE email = @email')) {
        return Promise.resolve([mockUserRow({ status: 'pending', role: 'externe' })]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/login')
      .set('X-Tenant-Id', '10')
      .send({ email: 'user@test.com', password: 'whatever' });

    expect(response.status).toBe(401);
    expect(response.body.error.message).toBe(
      "Votre demande d'accès est en attente de validation par l'organisation (votre interlocuteur ou un administrateur)."
    );
  });

  it('logs in successfully for an active account and records last_login_at', async () => {
    const realHash = await bcrypt.hash('password123', 4);

    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM users') && query.includes('WHERE email = @email')) {
        return Promise.resolve([mockUserRow({ password_hash: realHash })]);
      }
      return Promise.resolve([]);
    });

    const response = await request(makeApp())
      .post('/auth/login')
      .set('X-Tenant-Id', '10')
      .send({ email: 'user@test.com', password: 'password123' });

    expect(response.status).toBe(200);
    expect(response.body.data.accessToken).toBeDefined();
    expect(mockedExecute).toHaveBeenCalledWith(
      expect.stringContaining("last_login_at = (now() at time zone 'utc')"),
      expect.objectContaining({ id: 1 })
    );
  });
});

describe('POST /auth/register/external', () => {
  beforeEach(() => {
    mockedQuery.mockReset();
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
    mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('INSERT INTO users')) return Promise.resolve([{ id: 60 }]);
      if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 7 }]);
      return Promise.resolve([]);
    });
  });

  const valid = {
    email: 'consultant@cabinet.com',
    password: 'Password123!',
    displayName: 'Awa Konan',
    company: 'Cabinet Conseil',
    jobTitle: 'Consultante',
    phone: '+225 07 00 00 00',
  };

  it('creates a pending external account with the company, outside the org structure', async () => {
    const response = await request(makeApp()).post('/auth/register/external').set('X-Tenant-Id', '10').send(valid);

    expect(response.status).toBe(201);
    expect(response.body.data.pending).toBe(true);
    expect(response.body.data.accessToken).toBeUndefined();
    const insertCall = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'));
    expect(insertCall[1]).toMatchObject({
      role: 'externe',
      status: 'pending',
      isActive: false,
      externalCompany: 'Cabinet Conseil',
      jobTitle: 'Consultante',
      phone: '+225 07 00 00 00',
      enterpriseId: null,
      directionId: null,
      serviceId: null,
    });
  });

  it('ignores any role or org unit sent by the client', async () => {
    await request(makeApp())
      .post('/auth/register/external')
      .set('X-Tenant-Id', '10')
      .send({ ...valid, role: 'admin', serviceId: 3, directionId: 2 });

    const insertCall = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'));
    expect(insertCall[1]).toMatchObject({ role: 'externe', serviceId: null, directionId: null });
  });

  it('tells the admins the request comes from an external participant', async () => {
    await request(makeApp()).post('/auth/register/external').set('X-Tenant-Id', '10').send(valid);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockedSend).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 7, channel: 'in_app', body: expect.stringContaining('intervenant externe de Cabinet Conseil') })
    );
  });

  it('tells the requester the organization (contact person or admin) will review it, in the response and the email', async () => {
    // Another address: the auth rate limit is keyed on the email.
    const response = await request(makeApp())
      .post('/auth/register/external')
      .set('X-Tenant-Id', '10')
      .send({ ...valid, email: 'trainer@cabinet.com' });
    await new Promise((resolve) => setImmediate(resolve));

    const neutral = "en attente de validation par l'organisation (votre interlocuteur ou un administrateur)";
    expect(response.body.data.message).toContain(neutral);
    const confirmation = mockedSend.mock.calls.map(([p]) => p).find((p) => p.userId === 60);
    expect(confirmation.body).toContain(neutral);
    expect(confirmation.body).not.toContain("d'activation par un administrateur");
  });

  it('requires the company', async () => {
    const response = await request(makeApp())
      .post('/auth/register/external')
      .set('X-Tenant-Id', '10')
      .send({ ...valid, company: '  ' });

    expect(response.status).toBe(400);
    expect(mockedQuery).not.toHaveBeenCalledWith(expect.stringContaining('INSERT INTO users'), expect.anything());
  });
});

describe('POST /auth/register/external: the organization rules for externals', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { TenantSettingsService } = require('../services/tenant-settings.service');
  const valid = {
    email: 'consultant@cabinet.com',
    password: 'Password123!',
    displayName: 'Awa Konan',
    company: 'Cabinet Conseil',
  };

  function withSettings(settings: Record<string, any>) {
    TenantSettingsService.clearCache();
    mockedQuery.mockReset();
    mockedExecute.mockReset();
    mockedExecute.mockResolvedValue({ rowsAffected: 1 });
    mockedSend.mockResolvedValue({ id: 1, status: 'sent', channel: 'email' });
    mockedQuery.mockImplementation((query: string) => {
      if (query.includes('FROM tenant_settings')) return Promise.resolve([settings]);
      if (query.includes('INSERT INTO users')) return Promise.resolve([{ id: 61 }]);
      if (query.includes("role = 'admin'")) return Promise.resolve([{ id: 7 }]);
      return Promise.resolve([]);
    });
  }
  const send = (body: Record<string, any> = {}) =>
    request(makeApp()).post('/auth/register/external').set('X-Tenant-Id', '10').send({ ...valid, ...body });

  it('follows the external switch, not the staff one', async () => {
    withSettings({ allow_self_registration: false, external_self_registration: true });
    expect((await send()).status).toBe(201);

    withSettings({ allow_self_registration: true, external_self_registration: false });
    const closed = await send();
    expect(closed.status).toBe(403);
    expect(closed.body.error.code).toBe('REGISTRATION_CLOSED');
  });

  it('applies the allowed and blocked domains for externals (not the staff list)', async () => {
    withSettings({ allowed_email_domains: 'belife.ci', external_blocked_email_domains: 'gmail.com,yahoo.fr' });
    expect((await send()).status).toBe(201);

    withSettings({ external_blocked_email_domains: 'gmail.com,yahoo.fr' });
    const blocked = await send({ email: 'someone@gmail.com' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('EMAIL_DOMAIN_NOT_ALLOWED');

    withSettings({ external_allowed_email_domains: 'partner.com' });
    expect((await send()).status).toBe(403);
    expect((await send({ email: 'awa@partner.com' })).status).toBe(201);
  });

  it('activates at once with the default end date when approval is off', async () => {
    withSettings({ external_require_approval: false, external_default_access_days: 30 });
    const res = await send();

    expect(res.status).toBe(201);
    expect(res.body.data.pending).toBe(false);
    const insertCall = mockedQuery.mock.calls.find(([q]: [string]) => q.includes('INSERT INTO users'));
    expect(insertCall[1]).toMatchObject({ status: 'active', isActive: true });
    const endUpdate = mockedExecute.mock.calls.find(([q]: [string]) => q.includes('SET access_expires_at'));
    expect(endUpdate[0]).toMatch(/\D30\D/);
    // Nobody to notify: no approval needed.
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockedSend).not.toHaveBeenCalledWith(expect.objectContaining({ userId: 7 }));
  });

  it('keeps requests pending by default and points the admins to the externals page', async () => {
    withSettings({});
    const res = await send();
    expect(res.body.data.pending).toBe(true);
    expect(mockedExecute.mock.calls.some(([q]: [string]) => q.includes('SET access_expires_at'))).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockedSend).toHaveBeenCalledWith(expect.objectContaining({ userId: 7, actionUrl: expect.stringContaining('/admin/externals') }));
  });
});
