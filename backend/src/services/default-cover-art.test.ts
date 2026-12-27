import sharp from 'sharp';
import {
  COVER_HEIGHT,
  COVER_WIDTH,
  CONTENT_TYPE_COLORS,
  CUSTOM_CATEGORY_COLOR,
  buildCategoryCoverSvg,
  buildContentTypeCoverSvg,
} from './default-cover-art';

describe('default cover art', () => {
  it('draws every supported content type with its solid colour and a pictogram', () => {
    for (const type of Object.keys(CONTENT_TYPE_COLORS)) {
      const svg = buildContentTypeCoverSvg(type);
      expect(svg).toContain(`<svg`);
      expect(svg).toContain(`fill="${CONTENT_TYPE_COLORS[type]}"`);
    }
  });

  it('returns null for an unknown content type', () => {
    expect(buildContentTypeCoverSvg('zip')).toBeNull();
  });

  it('uses the category colour for built-in codes and a custom colour otherwise', () => {
    expect(buildCategoryCoverSvg('finance', true)).toContain('#059669');
    expect(buildCategoryCoverSvg('annonces', false)).toContain(CUSTOM_CATEGORY_COLOR);
  });

  it('renders to a JPEG of the cover size', async () => {
    const jpeg = await sharp(Buffer.from(buildCategoryCoverSvg('technology', true))).jpeg().toBuffer();
    const meta = await sharp(jpeg).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(COVER_WIDTH);
    expect(meta.height).toBe(COVER_HEIGHT);
  });
});
