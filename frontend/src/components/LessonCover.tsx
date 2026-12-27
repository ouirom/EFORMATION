import { CoverChain } from '@/components/CoverChain'
import { MEDIA_KIND_COLORS, type MediaKind } from '@/lib/lessonMedia'
import { MEDIA_KIND_ICONS } from '@/lib/lessonMediaIcons'
import { youtubeThumbnailUrl } from '@/lib/youtube'
import { cn } from '@/lib/utils'

interface LessonCoverProps {
  lessonCoverFileId?: number | null
  /** Link of the lesson's YouTube content, used for its thumbnail. */
  youtubeUrl?: string | null
  /** Cover of another lesson of the same course. */
  siblingCoverFileId?: number | null
  courseCoverFileId?: number | null
  /** Default image of the course's category (categories.cover_file_id, migration 052). */
  categoryCoverFileId?: number | null
  /** Default image of the lesson's main content type (file_type_covers, migration 052). */
  fileTypeCoverFileId?: number | null
  /** Used as the image alt text. */
  alt: string
  /** Main media kind: picks the colour and icon of the placeholder used when there is no image. */
  kind: MediaKind
  /** Sizing / positioning of the wrapper (it fills its parent by default: the image is `h-full w-full`). */
  className?: string
}

/** Generic block shown when no cover image can be loaded: a solid block in the kind's colour with its icon. */
export function MediaPlaceholder({ kind, className }: { kind: MediaKind; className?: string }) {
  const Icon = MEDIA_KIND_ICONS[kind]
  const color = MEDIA_KIND_COLORS[kind]
  return (
    <div
      className={cn('flex h-full w-full items-center justify-center', className)}
      style={{ backgroundColor: color }}
      data-testid="lesson-cover-placeholder"
    >
      <Icon className="h-[30%] max-h-14 w-[30%] max-w-14 text-white/85" aria-hidden="true" />
    </div>
  )
}

/**
 * Cover of a lesson, first one available, in this order:
 * its own cover, the thumbnail of its YouTube video, the cover of another lesson of the course,
 * the course cover, the category image, the file-type image, else a plain block.
 * An image that fails to load is skipped (see CoverChain).
 */
export function LessonCover({
  lessonCoverFileId,
  youtubeUrl,
  siblingCoverFileId,
  courseCoverFileId,
  categoryCoverFileId,
  fileTypeCoverFileId,
  alt,
  kind,
  className,
}: LessonCoverProps) {
  return (
    <CoverChain
      sources={[
        lessonCoverFileId,
        youtubeThumbnailUrl(youtubeUrl),
        siblingCoverFileId,
        courseCoverFileId,
        categoryCoverFileId,
        fileTypeCoverFileId,
      ]}
      alt={alt}
      className={className}
      fallback={<MediaPlaceholder kind={kind} />}
    />
  )
}
