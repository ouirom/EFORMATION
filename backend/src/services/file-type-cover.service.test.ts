import { FileTypeCoverService, COVER_CONTENT_TYPES, isCoverContentType } from './file-type-cover.service';
import { DatabaseService } from './database.service';
import { CoverService } from './cover.service';

jest.mock('./database.service');
jest.mock('./cover.service');

const mockedQuery = DatabaseService.query as jest.Mock;
const mockedExecute = DatabaseService.execute as jest.Mock;

beforeEach(() => {
  mockedQuery.mockReset();
  mockedExecute.mockReset();
  (CoverService.resolveImageFileId as jest.Mock).mockReset();
});

describe('FileTypeCoverService.list', () => {
  it('returns every supported content type, with null where no image is set', async () => {
    mockedQuery.mockResolvedValue([{ content_type: 'pdf', cover_file_id: '12' }]);

    const covers = await FileTypeCoverService.list(10);

    expect(covers.map((c) => c.contentType)).toEqual(['pdf', 'docx', 'image', 'video_mp4', 'youtube_link', 'text']);
    expect(covers[0]).toEqual({ contentType: 'pdf', coverFileId: 12 });
    expect(covers[1]).toEqual({ contentType: 'docx', coverFileId: null });
  });
});

describe('FileTypeCoverService.set', () => {
  it('upserts the image of a supported type after checking it belongs to the tenant as an image', async () => {
    (CoverService.resolveImageFileId as jest.Mock).mockResolvedValue(5);

    const cover = await FileTypeCoverService.set(10, 'video_mp4', 5);

    expect(cover).toEqual({ contentType: 'video_mp4', coverFileId: 5 });
    expect(CoverService.resolveImageFileId).toHaveBeenCalledWith(10, 5);
    expect(mockedExecute).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (tenant_id, content_type)'),
      { tenantId: 10, contentType: 'video_mp4', fileId: 5 }
    );
  });

  it('removes the image with null', async () => {
    (CoverService.resolveImageFileId as jest.Mock).mockResolvedValue(null);
    expect(await FileTypeCoverService.set(10, 'text', null)).toEqual({ contentType: 'text', coverFileId: null });
  });

  it('rejects a content type the application does not support, without writing', async () => {
    await expect(FileTypeCoverService.set(10, 'zip', 5)).rejects.toThrow('Unknown content type');
    expect(mockedExecute).not.toHaveBeenCalled();
    expect(CoverService.resolveImageFileId).not.toHaveBeenCalled();
  });

  it('propagates a rejected (non-image or foreign) file', async () => {
    (CoverService.resolveImageFileId as jest.Mock).mockRejectedValue(new Error('imageFileId must reference an image file'));
    await expect(FileTypeCoverService.set(10, 'pdf', 9)).rejects.toThrow('image');
    expect(mockedExecute).not.toHaveBeenCalled();
  });
});

describe('content type guard', () => {
  it('accepts exactly the supported types', () => {
    expect(COVER_CONTENT_TYPES).toHaveLength(6);
    expect(isCoverContentType('youtube_link')).toBe(true);
    expect(isCoverContentType('mp3')).toBe(false);
    expect(isCoverContentType(undefined)).toBe(false);
  });
});
