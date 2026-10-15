import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { DatabaseService } from './database.service';
import { TenantSettingsService, DEFAULT_PLATFORM_SETTINGS, isEmailDomainBlocked } from './tenant-settings.service';
import organizationRoutes from '../routes/organization.routes';
import userRoutes from '../routes/user.routes';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('./database.service');
jest.mock('./audit.service');
jest.mock('./notification.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/organizations', organizationRoutes);
  app.use('/users', userRoutes);
  app.use(errorHandler);
  return app;
}

const token = jwt.sign({ id: 3, tenantId: 10, email: 'admin@test.com', role: 'admin' }, config.jwt.secret);

function mockDb(settings: Record<string, any> | null) {
  mockedQuery.mockImplementation((query: string) => {
    if (query.includes('SELECT id FROM tenant_settings')) return Promise.resolve([{ id: 1 }]);
    if (query.includes('FROM tenant_settings WHERE tenant_id')) return Promise.resolve(settings ? [settings] : []);
    if (query.includes('FROM users WHERE id = @id')) {
      return Promise.resolve([{ id: 3, tenant_id: 10, email: 'admin@test.com', role: 'admin', is_active: true }]);
    }
    if (query.includes('SELECT COUNT(*) as total')) return Promise.resolve([{ total: 0 }]);
    return Promise.resolve([]);
  });
  mockedExecute.mockResolvedValue({ rowsAffected: 1 });
}

beforeEach(() => {
  TenantSettingsService.clearCache();
  mockedQuery.mockReset();
  mockedExecute.mockReset();
});

describe('external participants settings', () => {
  it('defaults: own sign-up switch on, approval required, 90 days of access, reminder 7 days before', async () => {
    mockDb(null);
    const settings = await TenantSettingsService.get(10);
    expect(settings).toMatchObject({
      externalSelfRegistration: true,
      externalRequireApproval: true,
      externalDefaultAccessDays: 90,
      externalExpiryReminderDays: 7,
      externalAllowedEmailDomains: [],
      externalBlockedEmailDomains: [],
    });
    expect(DEFAULT_PLATFORM_SETTINGS.externalDefaultAccessDays).toBe(90);
  });

  it('reads the stored lists and values', async () => {
    mockDb({ external_blocked_email_domains: 'gmail.com,yahoo.fr', external_default_access_days: 0, external_self_registration: false });
    const settings = await TenantSettingsService.get(10);
    expect(settings.externalBlockedEmailDomains).toEqual(['gmail.com', 'yahoo.fr']);
    expect(settings.externalDefaultAccessDays).toBe(0);
    expect(settings.externalSelfRegistration).toBe(false);
  });

  it('matches blocked domains case-insensitively, never when the list is empty', () => {
    expect(isEmailDomainBlocked('A@Gmail.com', ['gmail.com'])).toBe(true);
    expect(isEmailDomainBlocked('a@partner.com', ['gmail.com'])).toBe(false);
    expect(isEmailDomainBlocked('a@gmail.com', [])).toBe(false);
  });

  const save = (body: Record<string, any>) =>
    request(makeApp()).put('/organizations/current/settings').set('Authorization', `Bearer ${token}`).send(body);

  it('stores them (domains normalized) and keeps the other settings', async () => {
    mockDb({ max_login_attempts: 9 });
    const response = await save({
      externalSelfRegistration: false,
      externalAllowedEmailDomains: '@Partner.com, cabinet.ci',
      externalBlockedEmailDomains: ['gmail.com'],
      externalDefaultAccessDays: 30,
      externalExpiryReminderDays: 0,
      externalRequireApproval: false,
    });
    expect(response.status).toBe(200);
    const [sql, params] = mockedExecute.mock.calls.find(([q]: [string]) => q.includes('UPDATE tenant_settings'));
    expect(sql).toContain('external_default_access_days = @externalDefaultAccessDays');
    expect(params).toMatchObject({
      externalSelfRegistration: false,
      externalAllowedEmailDomains: 'partner.com,cabinet.ci',
      externalBlockedEmailDomains: 'gmail.com',
      externalDefaultAccessDays: 30,
      externalExpiryReminderDays: 0,
      externalRequireApproval: false,
      maxLoginAttempts: 9,
    });
  });

  it.each([
    [{ externalDefaultAccessDays: -1 }],
    [{ externalDefaultAccessDays: 3651 }],
    [{ externalExpiryReminderDays: 91 }],
    [{ externalBlockedEmailDomains: 'not a domain!' }],
    [{ externalAllowedEmailDomains: 'partner' }],
    [{ externalRequireApproval: 'maybe' }],
  ])('rejects %j', async (body) => {
    mockDb(null);
    expect((await save(body)).status).toBe(400);
  });
});

describe('GET /users (Administration > Utilisateurs)', () => {
  const list = (query = '') => request(makeApp()).get(`/users${query}`).set('Authorization', `Bearer ${token}`);
  const countSql = () => mockedQuery.mock.calls.find(([q]: [string]) => q.includes('SELECT COUNT(*) as total'))[0] as string;

  it('lists staff only by default', async () => {
    mockDb(null);
    expect((await list()).status).toBe(200);
    expect(countSql()).toContain("u.role <> 'externe'");
  });

  it('includes the externals on request, or when filtering on their role', async () => {
    mockDb(null);
    await list('?includeExternals=true');
    expect(countSql()).not.toContain("u.role <> 'externe'");

    mockedQuery.mockClear();
    await list('?role=externe');
    expect(countSql()).toContain('u.role = @role');
    expect(countSql()).not.toContain("u.role <> 'externe'");
  });
});
