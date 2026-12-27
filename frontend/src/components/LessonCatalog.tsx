import { useLessonViewMode } from '@/hooks/useLessonViewMode'
import { LessonPosterGrid } from '@/components/LessonPosterGrid'
import { LessonMagazineList, LessonShowcaseGrid } from '@/components/LessonCatalogViews'

interface LessonCatalogProps {
  lessons: any[]
  /** `wide`: up to 4 columns (catalogue page). `compact`: at most 2 columns (dashboard widgets). */
  variant?: 'wide' | 'compact'
}

/** The lesson list in the display mode chosen by the user (Showcase, Magazine or Poster). */
export function LessonCatalog({ lessons, variant = 'wide' }: LessonCatalogProps) {
  const [mode] = useLessonViewMode()
  if (mode === 'showcase') return <LessonShowcaseGrid lessons={lessons} variant={variant} />
  if (mode === 'magazine') return <LessonMagazineList lessons={lessons} />
  return <LessonPosterGrid lessons={lessons} variant={variant} />
}
