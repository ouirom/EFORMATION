import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { DatabaseService } from './database.service';
import { COVER_CONTENT_TYPES } from './file-type-cover.service';
import { CATEGORY_COLORS, buildCategoryCoverSvg, buildContentTypeCoverSvg } from './default-cover-art';

export interface DefaultCoverCounts {
  tenants: number;
  categories: number;
  contentTypes: number;
  /** Slots that already had an image and were left alone. */
  skipped: number;
}

/** Keeps a generated filename to safe characters (codes are slugs, but a tenant's own code is not trusted). */
function safeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'default';
}

/**
 * Default images for course categories and content types, per tenant (migration 052).
 *
 * Only EMPTY slots are filled: a category without cover_file_id and a content type without a
 * file_type_covers image. Nothing else is read back or changed, so running it again does not
 * touch images that already exist. Each image is an original JPEG drawn from SVG
 * (default-cover-art.ts) and stored like an upload: a file_assets row of the tenant and a file
 * under the upload directory (YYYY/MM).
 */
export class DefaultCoverService {
  /** Renders an SVG to JPEG and stores it as a file_assets row of `tenantId`. Returns the file id. */
  private static async storeJpeg(tenantId: number, svg: string, name: string): Promise<number> {
    const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
    const folder = new Date().toISOString().slice(0, 7).replace('-', '/');
    const storageKey = `${folder}/${name}-${uuidv4()}.jpg`;
    const target = path.join(config.uploadDir, storageKey);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, jpeg);

    const inserted = await DatabaseService.query<{ id: number }>(
      `INSERT INTO file_assets (tenant_id, filename, mime_type, size_bytes, storage_key, created_by)
       VALUES (@tenantId, @filename, 'image/jpeg', @sizeBytes, @storageKey, NULL)
       RETURNING id`,
      { tenantId, filename: `${name}.jpg`, sizeBytes: jpeg.length, storageKey }
    );
    return Number(inserted[0].id);
  }

  /** Fills the empty default images of one tenant (or of every tenant when `tenantId` is omitted). */
  static async generateMissing(tenantId?: number): Promise<DefaultCoverCounts> {
    const counts: DefaultCoverCounts = { tenants: 0, categories: 0, contentTypes: 0, skipped: 0 };
    const tenants = await DatabaseService.query<{ id: number }>(
      tenantId !== undefined
        ? 'SELECT id FROM tenants WHERE id = @tenantId ORDER BY id'
        : 'SELECT id FROM tenants ORDER BY id',
      tenantId !== undefined ? { tenantId } : {}
    );

    for (const tenant of tenants) {
      const tid = Number(tenant.id);
      counts.tenants++;

      const categories = await DatabaseService.query<{ id: number; code: string }>(
        'SELECT id, code FROM categories WHERE tenant_id = @tenantId ORDER BY id',
        { tenantId: tid }
      );
      for (const category of categories) {
        const current = await DatabaseService.query<{ cover_file_id: number | null }>(
          'SELECT cover_file_id FROM categories WHERE id = @id AND tenant_id = @tenantId',
          { id: category.id, tenantId: tid }
        );
        if (current[0]?.cover_file_id != null) {
          counts.skipped++;
          continue;
        }
        const isDefault = Object.prototype.hasOwnProperty.call(CATEGORY_COLORS, category.code);
        const fileId = await this.storeJpeg(
          tid,
          buildCategoryCoverSvg(category.code, isDefault),
          `default-category-${safeName(category.code)}`
        );
        await DatabaseService.execute(
          'UPDATE categories SET cover_file_id = @fileId WHERE id = @id AND tenant_id = @tenantId AND cover_file_id IS NULL',
          { fileId, id: category.id, tenantId: tid }
        );
        counts.categories++;
      }

      for (const contentType of COVER_CONTENT_TYPES) {
        const current = await DatabaseService.query<{ cover_file_id: number | null }>(
          'SELECT cover_file_id FROM file_type_covers WHERE tenant_id = @tenantId AND content_type = @contentType',
          { tenantId: tid, contentType }
        );
        if (current[0]?.cover_file_id != null) {
          counts.skipped++;
          continue;
        }
        const svg = buildContentTypeCoverSvg(contentType);
        if (!svg) continue;
        const fileId = await this.storeJpeg(tid, svg, `default-type-${safeName(contentType)}`);
        await DatabaseService.execute(
          `INSERT INTO file_type_covers (tenant_id, content_type, cover_file_id, updated_at)
           VALUES (@tenantId, @contentType, @fileId, (now() at time zone 'utc'))
           ON CONFLICT (tenant_id, content_type)
           DO UPDATE SET cover_file_id = EXCLUDED.cover_file_id, updated_at = EXCLUDED.updated_at
           WHERE file_type_covers.cover_file_id IS NULL`,
          { tenantId: tid, contentType, fileId }
        );
        counts.contentTypes++;
      }
    }
    return counts;
  }
}
