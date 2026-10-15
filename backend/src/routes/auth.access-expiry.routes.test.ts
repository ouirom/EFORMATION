import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import authRoutes from './auth.routes';
import { tenantMiddleware } from '../middleware/tenant.middleware';
import { DatabaseService } from '../services/database.service';
import { AuditService } from '../services/audit.service';
import { NotificationService } from '../services/notification.service';
import { LdapService } from '../services/ldap.service';
import { SsoConfigService } from '../services/sso-config.service';
import { TenantSettingsService } from '../services/tenant-settings.service';
import { SessionService } from '../services/session.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');
jest.mock('../services/audit.service');
jest.mock('../services/notification.service');
jest.mock('../services/ldap.service');
jest.mock('../services/sso-config.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;
const mockedAudit = AuditService.log as jest.Mock;
const mockedSecurityEmail = NotificationService.sendSecurityEmail as jest.Mock;

let passwordHash: string;
beforeAll(async () => {
  passwordHash = await bcrypt.hash('Correct-Passw0rd', 4);
});

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(tenantMiddleware);
  app.use('/auth', authRoutes);
  app.use(errorHandler);
  return app;
}

const END = new Date(2026, 8, 30, 23, 59, 59); // 30/09/2026

function externalRow(overrides: Record<string, any> = {}) {
  return {
    id: 42, tenant_id: 10, email: 'ext@partner.com', password_hash: passwordHash, display_name: 'Ext', avatar_url: null,
    role: 'externe', enterprise_id: null, direction_id: null, service_id: null, is_active: true, status: 'active',
    token_version: 0, failed_login_attempts: 0, locked_until: null, external_company: 'Partner', two_factor_enabled: false,
    password_set_at: new Date(), db_now: new Date(), access_expires_at: END, access_expired: 0, ...overrides,
  };
}

let challenges: Record<string, any>[] = [];

function mockDb({ mode = 'off', user = externalRow() }: { mode?: string; user?: Record<string, any> } = {}) {
  mockedQuery.mockImplementation((query: string, params: any) => {
    if (query.includes('FROM tenant_settings')) return Promise.resolve([{ two_factor_mode: mode }]);
    if (query.includes('FROM two_factor_challenges')) {
      return Promise.resolve(
        challenges
          .filter((c) => c.token_hash === params.tokenHash)
          .map((c) => ({ ...c, alive: 1, since_sent: 120, email: user.email, display_name: user.display_name }))
      );
    }
    if (query.includes('FROM user_sessions')) return Promise.resolve([{ user_id: user.id }]);
    if (query.includes('FROM users')) return Promise.resolve([user]);
    return Promise.resolve([]);
  });
  mockedExecute.mockImplementation((query: string, params: any) => {
    if (query.includes('INSERT INTO two_factor_challenges')) {
      challenges.push({
        id: challenges.length + 1, token_hash: params.tokenHash, tenant_id: params.tenantId, user_id: params.userId,
        purpose: params.purpose, auth_method: params.authMethod, portal: params.portal, code_hash: params.codeHash,
        attempts: 0, send_count: 1, consumed_at: null,
      });
    }
    return Promise.resolve({ rowsAffected: 1 });
  });
}

const sessionInserts = () => mockedExecute.mock.calls.filter(([q]: [string]) => q.includes('INSERT INTO user_sessions'));

beforeEach(() => {
  jest.clearAllMocks();
  TenantSettingsService.clearCache();
  SessionService.clearCache();
  challenges = [];
  mockedSecurityEmail.mockResolvedValue('id');
});

const login = (body: Record<string, any> = {}) =>
  request(makeApp())
    .post('/auth/login')
    .set('X-Tenant-Id', '10')
    .send({ email: 'ext@partner.com', password: 'Correct-Passw0rd', portal: 'external', ...body });

describe('time-limited access (external participants)', () => {
  it('lets an external sign in before the end date', async () => {
    mockDb();
    const res = await login();
    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toEqual(expect.any(String));
  });

  it('refuses the external portal sign-in past the end date, saying when it ended', async () => {
    mockDb({ user: externalRow({ access_expired: 1 }) });
    const res = await login();

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
    expect(res.body.error.message).toBe('Votre accès a expiré le 30/09/2026. Contactez votre interlocuteur.');
    expect(sessionInserts()).toHaveLength(0);
    expect(mockedAudit).toHaveBeenCalledWith(10, 42, 'LOGIN_FAILED', 'users', 42, expect.objectContaining({ reason: 'access_expired' }));
  });

  it('refuses an account the daily job marked expired (staff login page too)', async () => {
    mockDb({ user: externalRow({ status: 'expired', is_active: false, access_expired: 1 }) });
    const res = await login({ portal: undefined });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
  });

  it('does not reveal the end date to someone without the password', async () => {
    mockDb({ user: externalRow({ status: 'expired', is_active: false, access_expired: 1 }) });
    const res = await login({ password: 'Wrong-Passw0rd' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).not.toBe('ACCESS_EXPIRED');
    expect(res.body.error.message).not.toContain('30/09/2026');
  });

  it('re-checks the end date when the two-step code is entered', async () => {
    mockDb({ mode: 'required' });
    const first = await login();
    expect(first.body.data.twoFactorRequired).toBe(true);
    const code = (mockedSecurityEmail.mock.calls.at(-1)![3] as string).match(/\b(\d{6})\b/)![1];

    mockDb({ mode: 'required', user: externalRow({ access_expired: 1 }) });
    const res = await request(makeApp()).post('/auth/2fa/verify').send({ challengeToken: first.body.data.challengeToken, code });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
    expect(sessionInserts()).toHaveLength(0);
  });

  it('refuses a directory (LDAP) sign-in past the end date', async () => {
    (SsoConfigService.get as jest.Mock).mockResolvedValue({ ldap: { url: 'ldap://x' } });
    (LdapService.authenticate as jest.Mock).mockResolvedValue({ email: 'ext@partner.com', displayName: 'Ext' });
    mockDb({ user: externalRow({ status: 'expired', is_active: false, access_expired: 1 }) });

    const res = await request(makeApp()).post('/auth/ldap/login').set('X-Tenant-Id', '10').send({ username: 'ext', password: 'x' });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
  });

  it('cuts a session opened before the end date (any authenticated request)', async () => {
    mockDb({ user: externalRow({ access_expired: 1 }) });
    const token = jwt.sign({ id: 42, tenantId: 10, email: 'ext@partner.com', role: 'externe', sid: 'sid-1' }, config.jwt.secret);

    const res = await request(makeApp()).get('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
  });

  it('refuses to renew the session past the end date', async () => {
    mockDb({ user: externalRow({ access_expired: 1 }) });
    const refreshToken = jwt.sign(
      { id: 42, type: 'refresh', tokenVersion: 0, authTime: Math.floor(Date.now() / 1000), sid: 'sid-1', jti: 'jti-1' },
      config.jwt.refreshSecret
    );

    const res = await request(makeApp()).post('/auth/refresh').send({ refreshToken });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('ACCESS_EXPIRED');
  });
});
