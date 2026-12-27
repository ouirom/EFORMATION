import { DatabaseService } from './database.service';
import { CoverService } from './cover.service';
import { BadRequestError } from '../middleware/error.middleware';

/**
 * Default image per content type, per tenant (table file_type_covers, migration 052).
 * The types are the ones the application supports (contents.type); no type can be added.
 */
export const COVER_CONTENT_TYPES = ['pdf', 'docx', 'image', 'video_mp4', 'youtube_link', 'text'] as const;
export type CoverContentType = (typeof COVER_CONTENT_TYPES)[number];

export interface FileTypeCover {
  contentType: CoverContentType;
  coverFileId: number | null;
}

export function isCoverContentType(value: unknown): value is CoverContentType {
  return typeof value === 'string' && (COVER_CONTENT_TYPES as readonly string[]).includes(value);
}

export class FileTypeCoverService {
  /** The image of every supported content type, in COVER_CONTENT_TYPES order (null = no image). */
  static async list(tenantId: number): Promise<FileTypeCover[]> {
    const rows = await DatabaseService.query<{ content_type: string; cover_file_id: number | null }>(
      'SELECT content_type, cover_file_id FROM file_type_covers WHERE tenant_id = @tenantId',
      { tenantId }
    );
    const byType = new Map(rows.map((r) => [r.content_type, r.cover_file_id != null ? Number(r.cover_file_id) : null]));
    return COVER_CONTENT_TYPES.map((contentType) => ({
      contentType,
      coverFileId: byType.get(contentType) ?? null,
    }));
  }

  /**
   * Sets (fileId) or removes (null) the image of a content type. The file must be an image of
   * the tenant. Rejects a type the application does not support (400 UNKNOWN_CONTENT_TYPE).
   */
  static async set(tenantId: number, contentType: string, value: unknown): Promise<FileTypeCover> {
    if (!isCoverContentType(contentType)) {
      throw BadRequestError(`Unknown content type "${contentType}"`, 'UNKNOWN_CONTENT_TYPE');
    }
    const fileId = (await CoverService.resolveImageFileId(tenantId, value)) ?? null;
    await DatabaseService.execute(
      `INSERT INTO file_type_covers (tenant_id, content_type, cover_file_id, updated_at)
       VALUES (@tenantId, @contentType, @fileId, (now() at time zone 'utc'))
       ON CONFLICT (tenant_id, content_type)
       DO UPDATE SET cover_file_id = EXCLUDED.cover_file_id, updated_at = EXCLUDED.updated_at`,
      { tenantId, contentType, fileId }
    );
    return { contentType, coverFileId: fileId };
  }
}
