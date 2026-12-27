import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { CheckCircle, Clock } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { LessonCover } from '@/components/LessonCover'
import { MediaKindChip, MediaKindIcon } from '@/components/LessonMediaIndicators'
import { getLessonMedia, getYoutubeUrl } from '@/lib/lessonMedia'
import { cn } from '@/lib/utils'

/**
 * Grid class names for item `index` of `count`, so that 1, 2 or 3+ items fill their rows.
 * The first item is the large one (2 columns; at lg, 2 rows when there are 3+ items).
 * `compact` is for narrow columns (dashboard widgets): at most 2 columns, never 3.
 * Breakpoint prefixes are written out in full so Tailwind generates every class.
 */
function posterSpanClasses(index: number, count: number, compact: boolean): string {
  if (index === 0) {
    if (count === 1) return 'col-span-full'
    return compact || count === 2 ? 'sm:col-span-2' : 'sm:col-span-2 lg:row-span-2'
  }

  const smallCount = count - 1
  const isLast = index === count - 1
  // With an odd number of small cards, the last one takes the full row on 2 columns.
  const smSpan = isLast && smallCount % 2 === 1 ? 2 : 1
  // At lg (3 columns, large card on the first two columns and two rows), the cards after the
  // first two small ones fill rows of 3: a last row with 1 or 2 cards is stretched to fill.
  let lgSpan = 1
  if (!compact && isLast && count >= 3 && smallCount - 2 >= 1) {
    const lastRowSize = ((smallCount - 2 - 1) % 3) + 1
    if (lastRowSize === 1) lgSpan = 3
    else if (lastRowSize === 2) lgSpan = 2
  }

  const classes: string[] = []
  if (smSpan === 2) classes.push('sm:col-span-2')
  if (!compact) {
    if (lgSpan === 3) classes.push('lg:col-span-3')
    else if (lgSpan === 2) classes.push('lg:col-span-2')
    else if (smSpan === 2) classes.push('lg:col-span-1')
  }
  return classes.join(' ')
}

interface LessonPosterGridProps {
  lessons: any[]
  /** `wide`: 1 / 2 / 3 columns (catalogue pages). `compact`: 1 / 2 columns (dashboard widgets). */
  variant?: 'wide' | 'compact'
}

/** Poster-style catalogue of lessons: image cards with a dark band holding the title, media icons, duration and state. */
export function LessonPosterGrid({ lessons, variant = 'wide' }: LessonPosterGridProps) {
  const compact = variant === 'compact'
  return (
    <div className={cn('grid grid-cols-1 gap-3 sm:grid-cols-2', !compact && 'lg:grid-cols-3')}>
      {lessons.map((lesson, index) => (
        <LessonPosterCard
          key={lesson.id}
          lesson={lesson}
          featured={index === 0}
          className={posterSpanClasses(index, lessons.length, compact)}
        />
      ))}
    </div>
  )
}

/** One lesson as a poster card. The whole card links to the lesson. */
export function LessonPosterCard({ lesson, featured = false, className }: { lesson: any; featured?: boolean; className?: string }) {
  const { t } = useTranslation('dashboard')
  const media = getLessonMedia(lesson)
  const isCompleted = lesson.progress_status === 'completed'
  const progress = lesson.progress_percent || 0
  const statusLabel = isCompleted ? t('lessonCatalog.completed') : progress > 0 ? `${progress}%` : t('lessonCatalog.start')

  return (
    <Link
      to={`/courses/${lesson.course_public_id}/lessons/${lesson.public_id}`}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-xl border border-border bg-muted text-white shadow-sm transition-all duration-200',
        'hover:-translate-y-0.5 hover:border-primary hover:shadow-lg',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        featured ? 'min-h-[260px]' : 'min-h-[212px]',
        className
      )}
    >
      <LessonCover
        lessonCoverFileId={lesson.coverFileId ?? lesson.cover_file_id}
        youtubeUrl={getYoutubeUrl(lesson)}
        siblingCoverFileId={lesson.sibling_cover_file_id}
        courseCoverFileId={lesson.courseCoverFileId ?? lesson.course_cover_file_id}
        categoryCoverFileId={lesson.categoryCoverFileId ?? lesson.category_cover_file_id}
        fileTypeCoverFileId={lesson.fileTypeCoverFileId ?? lesson.file_type_cover_file_id}
        alt={lesson.title}
        kind={media.main}
        className="absolute inset-0 transition-transform duration-300 group-hover:scale-105"
      />

      {isCompleted && (
        <span className="absolute right-2 top-2 z-10 rounded-full bg-green-600 p-1 text-white shadow">
          <CheckCircle className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">{t('lessonCatalog.completed')}</span>
        </span>
      )}

      {/* Relative so it paints above the absolutely positioned image. */}
      <div className="relative mt-auto space-y-2 bg-[rgba(11,18,32,0.9)] p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <MediaKindIcon kind={media.main} />
          {media.others.map((kind) => (
            <MediaKindChip key={kind} kind={kind} />
          ))}
        </div>

        <div className="min-w-0">
          <p className={cn('line-clamp-2 font-semibold leading-snug group-hover:underline', featured ? 'text-lg' : 'text-base')}>
            {lesson.title}
          </p>
          <p className="truncate text-xs text-white/70">{lesson.course_title}</p>
        </div>

        <div className="flex items-center justify-between gap-2 text-xs text-white/80">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {t('lessonCatalog.durationMin', { count: lesson.duration_min || 0 })}
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            {lesson.is_mandatory && (
              <Badge variant="outline" className="shrink-0 border-amber-400 text-amber-300">
                {t('lessonCatalog.mandatory')}
              </Badge>
            )}
            <Badge
              variant={isCompleted ? 'default' : 'secondary'}
              className={cn(
                'shrink-0 transition-transform group-hover:scale-105',
                isCompleted ? 'bg-green-500 text-white hover:bg-green-600' : 'bg-white/15 text-white hover:bg-white/25'
              )}
            >
              {statusLabel}
            </Badge>
          </div>
        </div>
      </div>
    </Link>
  )
}
