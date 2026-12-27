import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { CheckCircle, Clock } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import { LessonCover } from '@/components/LessonCover'
import { MediaKindChip, MediaKindIcon } from '@/components/LessonMediaIndicators'
import { getLessonMedia, getYoutubeUrl } from '@/lib/lessonMedia'
import { cn } from '@/lib/utils'

/** State shared by the catalogue views: completed flag, progress percentage and the status label. */
function useLessonState(lesson: any) {
  const { t } = useTranslation('dashboard')
  const isCompleted = lesson.progress_status === 'completed'
  const progress = isCompleted ? 100 : lesson.progress_percent || 0
  const statusLabel = isCompleted ? t('lessonCatalog.completed') : progress > 0 ? `${progress}%` : t('lessonCatalog.start')
  return { isCompleted, progress, statusLabel }
}

function MandatoryBadge() {
  const { t } = useTranslation('dashboard')
  return (
    <Badge variant="outline" className="shrink-0 border-amber-400 text-amber-600 dark:text-amber-400">
      {t('lessonCatalog.mandatory')}
    </Badge>
  )
}

function StatusBadge({ isCompleted, statusLabel }: { isCompleted: boolean; statusLabel: string }) {
  return (
    <Badge
      variant={isCompleted ? 'default' : 'secondary'}
      className={cn('shrink-0', isCompleted && 'bg-green-500 text-white hover:bg-green-600')}
    >
      {statusLabel}
    </Badge>
  )
}

function lessonHref(lesson: any) {
  return `/courses/${lesson.course_public_id}/lessons/${lesson.public_id}`
}

/** Showcase: 16:9 image on top, the main type icon on its bottom edge, then title, chips, progress and state. */
export function LessonShowcaseGrid({ lessons, variant = 'wide' }: { lessons: any[]; variant?: 'wide' | 'compact' }) {
  return (
    <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2', variant === 'wide' && 'xl:grid-cols-4')}>
      {lessons.map((lesson) => (
        <LessonShowcaseCard key={lesson.id} lesson={lesson} />
      ))}
    </div>
  )
}

function LessonShowcaseCard({ lesson }: { lesson: any }) {
  const { t } = useTranslation('dashboard')
  const media = getLessonMedia(lesson)
  const { isCompleted, progress, statusLabel } = useLessonState(lesson)

  return (
    <Link
      to={lessonHref(lesson)}
      className="group flex flex-col rounded-xl border border-border bg-card text-card-foreground shadow-sm transition-all duration-200 hover:border-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <div className="relative">
        <LessonCover
          lessonCoverFileId={lesson.coverFileId ?? lesson.cover_file_id}
          youtubeUrl={getYoutubeUrl(lesson)}
          siblingCoverFileId={lesson.sibling_cover_file_id}
          courseCoverFileId={lesson.courseCoverFileId ?? lesson.course_cover_file_id}
          categoryCoverFileId={lesson.categoryCoverFileId ?? lesson.category_cover_file_id}
          fileTypeCoverFileId={lesson.fileTypeCoverFileId ?? lesson.file_type_cover_file_id}
          alt={lesson.title}
          kind={media.main}
          className="relative aspect-video w-full overflow-hidden rounded-t-xl transition-transform duration-300 group-hover:scale-[1.02]"
        />
        <span className="absolute -bottom-3 left-3 z-10 rounded-full ring-2 ring-card">
          <MediaKindIcon kind={media.main} />
        </span>
        {isCompleted && (
          <span className="absolute right-2 top-2 z-10 rounded-full bg-green-600 p-1 text-white shadow">
            <CheckCircle className="h-4 w-4" aria-hidden="true" />
            <span className="sr-only">{t('lessonCatalog.completed')}</span>
          </span>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-3 pt-5">
        <p className="line-clamp-2 font-semibold leading-snug group-hover:text-primary">{lesson.title}</p>
        {media.others.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {media.others.map((kind) => (
              <MediaKindChip key={kind} kind={kind} />
            ))}
          </div>
        )}
        <Progress value={progress} className="h-1.5" aria-label={t('lessonCatalog.progressLabel')} />
        <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {t('lessonCatalog.durationMin', { count: lesson.duration_min || 0 })}
          </span>
          <div className="flex min-w-0 items-center gap-1.5">
            {lesson.is_mandatory && <MandatoryBadge />}
            <StatusBadge isCompleted={isCompleted} statusLabel={statusLabel} />
          </div>
        </div>
      </div>
    </Link>
  )
}

/** Magazine: one row per lesson, with a thumbnail on the left and the state on the right. */
export function LessonMagazineList({ lessons }: { lessons: any[] }) {
  return (
    <div className="flex flex-col gap-3">
      {lessons.map((lesson) => (
        <LessonMagazineRow key={lesson.id} lesson={lesson} />
      ))}
    </div>
  )
}

function LessonMagazineRow({ lesson }: { lesson: any }) {
  const { t } = useTranslation('dashboard')
  const media = getLessonMedia(lesson)
  const { isCompleted, progress, statusLabel } = useLessonState(lesson)

  return (
    <Link
      to={lessonHref(lesson)}
      className="group flex items-stretch gap-3 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-sm transition-all duration-200 hover:border-primary hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:gap-4"
    >
      <div className="relative shrink-0 self-center">
        <LessonCover
          lessonCoverFileId={lesson.coverFileId ?? lesson.cover_file_id}
          youtubeUrl={getYoutubeUrl(lesson)}
          siblingCoverFileId={lesson.sibling_cover_file_id}
          courseCoverFileId={lesson.courseCoverFileId ?? lesson.course_cover_file_id}
          categoryCoverFileId={lesson.categoryCoverFileId ?? lesson.category_cover_file_id}
          fileTypeCoverFileId={lesson.fileTypeCoverFileId ?? lesson.file_type_cover_file_id}
          alt={lesson.title}
          kind={media.main}
          className="relative aspect-video w-[110px] rounded-lg sm:w-[240px]"
        />
        {isCompleted && (
          <span className="absolute right-1 top-1 rounded-full bg-green-600 p-0.5 text-white shadow">
            <CheckCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only">{t('lessonCatalog.completed')}</span>
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-center gap-2">
        <div className="min-w-0">
          <p className="line-clamp-2 font-semibold leading-snug group-hover:text-primary">{lesson.title}</p>
          <p className="truncate text-xs text-muted-foreground">{lesson.course_title}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <MediaKindIcon kind={media.main} />
          {media.others.map((kind) => (
            <MediaKindChip key={kind} kind={kind} />
          ))}
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" aria-hidden="true" />
            {t('lessonCatalog.durationMin', { count: lesson.duration_min || 0 })}
          </span>
        </div>
        <Progress value={progress} className="h-1.5" aria-label={t('lessonCatalog.progressLabel')} />
      </div>

      <div className="flex shrink-0 flex-col items-end justify-center gap-2">
        {lesson.is_mandatory && <MandatoryBadge />}
        <StatusBadge isCompleted={isCompleted} statusLabel={statusLabel} />
      </div>
    </Link>
  )
}
