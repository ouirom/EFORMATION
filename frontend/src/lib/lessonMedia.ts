/**
 * Which kinds of media a lesson holds, for the poster / thumbnail displays.
 *
 * A lesson can hold several contents (e.g. a video and a PDF). The "main" kind is
 * the one shown big (icon on the image, first in the priority order below); the
 * "others" are the remaining distinct kinds, shown as chips.
 */

export type MediaKind = 'video' | 'pdf' | 'docx' | 'image' | 'text'

/** Priority used to pick the main kind: video > pdf > docx > image > text. */
export const MEDIA_KIND_ORDER: readonly MediaKind[] = ['video', 'pdf', 'docx', 'image', 'text']

/** Solid colours per kind. The white icon/label on top of them stays readable in light and dark mode. */
export const MEDIA_KIND_COLORS: Record<MediaKind, string> = {
  video: '#1d4ed8',
  pdf: '#b91c1c',
  docx: '#1e3a8a',
  image: '#15803d',
  text: '#475569',
}

/** Content row types (backend ContentType) mapped to a media kind. Both video types are one "video" kind. */
const CONTENT_TYPE_TO_KIND: Record<string, MediaKind> = {
  video_mp4: 'video',
  youtube_link: 'video',
  pdf: 'pdf',
  docx: 'docx',
  image: 'image',
  text: 'text',
}

/** Fallback when a lesson has no usable content rows: the legacy lesson.type. */
const LESSON_TYPE_TO_KIND: Record<string, MediaKind> = {
  video: 'video',
  document: 'pdf',
}

export interface LessonMediaInput {
  type?: string | null
  /** Comma-separated content types, as returned by the catalog (`content_types`). */
  content_types?: string | null
  /** Same field in camelCase (favorites endpoint). */
  contentTypes?: string | null
  /** Content rows, as returned by GET /courses/:id/full and GET /lessons/:id. */
  contents?: ReadonlyArray<{ type?: string | null }> | null
}

export interface LessonMedia {
  main: MediaKind
  others: MediaKind[]
}

/** Works out the main and secondary media kinds of a lesson. Unknown content types are ignored. */
export function getLessonMedia(lesson: LessonMediaInput): LessonMedia {
  const aggregated = (lesson.content_types ?? lesson.contentTypes ?? '').trim()
  let rawTypes: string[]
  if (aggregated) {
    rawTypes = aggregated.split(',')
  } else if (lesson.contents && lesson.contents.length > 0) {
    rawTypes = lesson.contents.map((content) => content.type ?? '')
  } else {
    rawTypes = []
  }

  const present = new Set<MediaKind>()
  for (const rawType of rawTypes) {
    const kind = CONTENT_TYPE_TO_KIND[rawType.trim()]
    if (kind) present.add(kind)
  }

  if (present.size === 0) {
    present.add(LESSON_TYPE_TO_KIND[lesson.type ?? ''] ?? 'text')
  }

  const ordered = MEDIA_KIND_ORDER.filter((kind) => present.has(kind))
  return { main: ordered[0], others: ordered.slice(1) }
}

/** Link of the lesson's first YouTube content: `youtube_url` in lists, else from its content rows. */
export function getYoutubeUrl(lesson: {
  youtube_url?: string | null
  youtubeUrl?: string | null
  contents?: ReadonlyArray<{ type?: string | null; url?: string | null }> | null
}): string | null {
  return lesson.youtube_url ?? lesson.youtubeUrl ?? lesson.contents?.find((c) => c.type === 'youtube_link')?.url ?? null
}

/** Cover of the first lesson of a course that has one (modules and lessons already in order). */
export function firstLessonCover(
  modules: ReadonlyArray<{ lessons?: ReadonlyArray<{ cover_file_id?: number | null }> | null }>
): number | null {
  for (const module of modules) {
    const lesson = module.lessons?.find((l) => l.cover_file_id)
    if (lesson) return lesson.cover_file_id ?? null
  }
  return null
}
