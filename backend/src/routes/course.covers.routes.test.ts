import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import courseRoutes from './course.routes';
import { DatabaseService } from '../services/database.service';
import { CourseService } from '../services/course.service';
import { CategoryService } from '../services/category.service';
import { FileTypeCoverService } from '../services/file-type-cover.service';
import { errorHandler } from '../middleware/error.middleware';
import { config } from '../config';

jest.mock('../services/database.service');
jest.mock('../services/course.service');
jest.mock('../services/category.service');
jest.mock('../services/file-type-cover.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedSetCover = CategoryService.setCover as jest.Mock;
const mockedFileTypeSet = FileTypeCoverService.set as jest.Mock;
const mockedFileTypeList = FileTypeCoverService.list as jest.Mock;
void CourseService;

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/courses', courseRoutes);
  app.use(errorHandler);
  return app;
}

function tokenFor(user: Record<string, any>) {
  return jwt.sign(user, config.jwt.secret);
}

/** Authenticated user lookup: the role decides who may write covers. */
function mockUser(role: string) {
  mockedQuery.mockImplementation((query: string) => {
    if (query.includes('FROM users WHERE id = @id')) {
      return Promise.resolve([{ id: 3, tenant_id: 10, email: 'a@test.com', display_name: 'A', avatar_url: null, role, enterprise_id: null, direction_id: null, service_id: null, is_active: true }]);
    }
    return Promise.resolve([]);
  });
}

const adminToken = tokenFor({ id: 3, tenantId: 10, email: 'a@test.com', role: 'admin' });
const agentToken = tokenFor({ id: 4, tenantId: 10, email: 'agent@test.com', role: 'agent' });

beforeEach(() => {
  mockedQuery.mockReset();
  mockedSetCover.mockReset();
  mockedFileTypeSet.mockReset();
  mockedFileTypeList.mockReset();
});

describe('PUT /courses/categories/:code/cover', () => {
  it('sets the category image for a manager or admin, scoped to the caller tenant', async () => {
    mockUser('admin');
    mockedSetCover.mockResolvedValue({ code: 'technology', name: null, isDefault: true, courseCount: 2, coverFileId: 42 });

    const response = await request(makeApp())
      .put('/courses/categories/technology/cover')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ coverFileId: 42 });

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ id: 'technology', coverFileId: 42 });
    expect(mockedSetCover).toHaveBeenCalledWith(10, 'technology', 42);
  });

  it('removes the image when coverFileId is null', async () => {
    mockUser('admin');
    mockedSetCover.mockResolvedValue({ code: 'technology', name: null, isDefault: true, courseCount: 0, coverFileId: null });

    const response = await request(makeApp())
      .put('/courses/categories/technology/cover')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ coverFileId: null });

    expect(response.status).toBe(200);
    expect(mockedSetCover).toHaveBeenCalledWith(10, 'technology', null);
  });

  it('refuses a user who cannot manage categories', async () => {
    mockUser('agent');
    const response = await request(makeApp())
      .put('/courses/categories/technology/cover')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ coverFileId: 42 });
    expect(response.status).toBe(403);
    expect(mockedSetCover).not.toHaveBeenCalled();
  });

  it('requires the coverFileId key', async () => {
    mockUser('admin');
    const response = await request(makeApp())
      .put('/courses/categories/technology/cover')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(response.status).toBe(400);
    expect(mockedSetCover).not.toHaveBeenCalled();
  });
});

describe('file type covers', () => {
  it('lists the image of every content type to any signed-in user', async () => {
    mockUser('agent');
    mockedFileTypeList.mockResolvedValue([{ contentType: 'pdf', coverFileId: 7 }]);

    const response = await request(makeApp())
      .get('/courses/file-type-covers')
      .set('Authorization', `Bearer ${agentToken}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual([{ contentType: 'pdf', coverFileId: 7 }]);
    expect(mockedFileTypeList).toHaveBeenCalledWith(10);
  });

  it('sets the image of a content type for an admin', async () => {
    mockUser('admin');
    mockedFileTypeSet.mockResolvedValue({ contentType: 'pdf', coverFileId: 7 });

    const response = await request(makeApp())
      .put('/courses/file-type-covers/pdf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ coverFileId: 7 });

    expect(response.status).toBe(200);
    expect(mockedFileTypeSet).toHaveBeenCalledWith(10, 'pdf', 7);
  });

  it('refuses a non-admin, and an invalid file id, before writing', async () => {
    mockUser('agent');
    const forbidden = await request(makeApp())
      .put('/courses/file-type-covers/pdf')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ coverFileId: 7 });
    expect(forbidden.status).toBe(403);

    mockUser('admin');
    const invalid = await request(makeApp())
      .put('/courses/file-type-covers/pdf')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ coverFileId: 'abc' });
    expect(invalid.status).toBe(400);
    expect(mockedFileTypeSet).not.toHaveBeenCalled();
  });
});
