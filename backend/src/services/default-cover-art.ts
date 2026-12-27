/**
 * Original default images for course categories and content types (migration 052), drawn
 * as SVG from plain shapes: a solid background and one simple white pictogram. No font, no
 * downloaded or third-party artwork. The script scripts/generate_default_covers.ts renders
 * them to JPEG with sharp.
 */

export const COVER_WIDTH = 960;
export const COVER_HEIGHT = 540;

/** Solid background per course category code (close to the category gradients of the UI). */
export const CATEGORY_COLORS: Record<string, string> = {
  technology: '#2563eb',
  management: '#9333ea',
  marketing: '#f43f5e',
  finance: '#059669',
  hr: '#7c3aed',
  'soft-skills': '#0d9488',
  compliance: '#d97706',
  other: '#64748b',
};

/** Background for a category created by the tenant. */
export const CUSTOM_CATEGORY_COLOR = '#0284c7';

/** Solid background per content type (same family as the lesson media colours). */
export const CONTENT_TYPE_COLORS: Record<string, string> = {
  pdf: '#b91c1c',
  docx: '#1e3a8a',
  image: '#15803d',
  video_mp4: '#1d4ed8',
  youtube_link: '#dc2626',
  text: '#475569',
};

const STROKE = 'fill="none" stroke="#ffffff" stroke-width="22" stroke-linecap="round" stroke-linejoin="round"';
const SOLID = 'fill="#ffffff"';

/** Pictograms, drawn centred in a 540x540 box at the middle of the image. */
const PICTOGRAMS: Record<string, string> = {
  // A stack of three books: the category pictogram.
  category: `
    <rect x="-150" y="-150" width="300" height="60" rx="14" ${SOLID}/>
    <rect x="-120" y="-75" width="240" height="60" rx="14" ${SOLID} opacity="0.85"/>
    <rect x="-150" y="0" width="300" height="60" rx="14" ${SOLID}/>
    <rect x="-150" y="75" width="300" height="60" rx="14" ${SOLID} opacity="0.85"/>`,
  // A page with three lines.
  pdf: `
    <path d="M-110 -150 H40 L110 -80 V150 H-110 Z" ${STROKE}/>
    <path d="M-50 -20 H50 M-50 40 H50 M-50 100 H10" ${STROKE}/>`,
  // A page with lines of different length.
  docx: `
    <path d="M-110 -150 H40 L110 -80 V150 H-110 Z" ${STROKE}/>
    <path d="M-60 -30 H60 M-60 30 H60 M-60 90 H0" ${STROKE}/>`,
  // A "T" made of two bars: plain text.
  text: `
    <rect x="-130" y="-130" width="260" height="46" rx="12" ${SOLID}/>
    <rect x="-23" y="-130" width="46" height="260" rx="12" ${SOLID}/>`,
  // A landscape frame with a mountain and a sun.
  image: `
    <rect x="-150" y="-110" width="300" height="220" rx="18" ${STROKE}/>
    <path d="M-150 80 L-50 -10 L10 50 L60 0 L150 80" ${STROKE}/>
    <circle cx="70" cy="-45" r="20" ${SOLID}/>`,
  // A screen with a play triangle.
  video_mp4: `
    <rect x="-150" y="-100" width="300" height="200" rx="22" ${STROKE}/>
    <path d="M-30 -50 L50 0 L-30 50 Z" ${SOLID}/>`,
  // A wide video frame with a play triangle: the YouTube-link pictogram.
  youtube_link: `
    <rect x="-160" y="-110" width="320" height="220" rx="60" ${SOLID}/>
    <path d="M-40 -55 L60 0 L-40 55 Z" fill="#dc2626"/>`,
};

/** Pictogram key of each content type. */
const TYPE_PICTOGRAM: Record<string, string> = {
  pdf: 'pdf',
  docx: 'docx',
  image: 'image',
  video_mp4: 'video_mp4',
  youtube_link: 'youtube_link',
  text: 'text',
};

function frame(background: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${COVER_WIDTH}" height="${COVER_HEIGHT}" viewBox="0 0 ${COVER_WIDTH} ${COVER_HEIGHT}">
  <rect width="${COVER_WIDTH}" height="${COVER_HEIGHT}" fill="${background}"/>
  <g transform="translate(${COVER_WIDTH / 2} ${COVER_HEIGHT / 2}) scale(0.8)">${body}</g>
</svg>`;
}

/** SVG of the default image of a course category (`code` = its categories.code). */
export function buildCategoryCoverSvg(code: string, isDefaultCode: boolean): string {
  const background = isDefaultCode ? (CATEGORY_COLORS[code] ?? CATEGORY_COLORS.other) : CUSTOM_CATEGORY_COLOR;
  return frame(background, PICTOGRAMS.category);
}

/** SVG of the default image of a content type. Returns null for a type the application does not support. */
export function buildContentTypeCoverSvg(contentType: string): string | null {
  const background = CONTENT_TYPE_COLORS[contentType];
  const pictogram = PICTOGRAMS[TYPE_PICTOGRAM[contentType] ?? ''];
  if (!background || !pictogram) return null;
  return frame(background, pictogram);
}
