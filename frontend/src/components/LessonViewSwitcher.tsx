import { useTranslation } from 'react-i18next'
import { LayoutGrid, LayoutTemplate, Newspaper, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LESSON_VIEW_MODES, useLessonViewMode, type LessonViewMode } from '@/hooks/useLessonViewMode'
import { cn } from '@/lib/utils'

const VIEW_MODE_ICONS: Record<LessonViewMode, LucideIcon> = {
  showcase: LayoutGrid,
  magazine: Newspaper,
  poster: LayoutTemplate,
}

/** Segmented control choosing how the lesson catalogue is displayed. Native buttons: keyboard accessible. */
export function LessonViewSwitcher({ className }: { className?: string }) {
  const { t } = useTranslation('dashboard')
  const [mode, setMode] = useLessonViewMode()

  return (
    <div role="group" aria-label={t('lessonCatalog.viewMode')} className={cn('inline-flex flex-wrap gap-1 rounded-lg border bg-muted/50 p-1', className)}>
      {LESSON_VIEW_MODES.map((option) => {
        const Icon = VIEW_MODE_ICONS[option]
        const selected = mode === option
        return (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={selected ? 'default' : 'ghost'}
            aria-pressed={selected}
            onClick={() => setMode(option)}
            className="gap-1.5"
          >
            <Icon className="h-4 w-4" aria-hidden="true" />
            {t(`lessonCatalog.viewModes.${option}`)}
          </Button>
        )
      })}
    </div>
  )
}
