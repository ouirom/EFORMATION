import { useTranslation } from 'react-i18next'
import { MEDIA_KIND_COLORS, type MediaKind } from '@/lib/lessonMedia'
import { MEDIA_KIND_ICONS } from '@/lib/lessonMediaIcons'
import { cn } from '@/lib/utils'

/** Localised label of a media kind (i18n key `common:mediaKinds.<kind>`). */
function useMediaKindLabel() {
  const { t } = useTranslation('common')
  return (kind: MediaKind) => t(`mediaKinds.${kind}`)
}

/** Round, coloured icon for a media kind. Carries an accessible name (the kind label). */
export function MediaKindIcon({ kind, className }: { kind: MediaKind; className?: string }) {
  const label = useMediaKindLabel()(kind)
  const Icon = MEDIA_KIND_ICONS[kind]
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn('inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white shadow-sm', className)}
      style={{ backgroundColor: MEDIA_KIND_COLORS[kind] }}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  )
}

/** Small pill with the kind's icon and label. Solid colour + white text, so it reads the same in light and dark mode. */
export function MediaKindChip({ kind, className }: { kind: MediaKind; className?: string }) {
  const label = useMediaKindLabel()(kind)
  const Icon = MEDIA_KIND_ICONS[kind]
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 text-white', className)}
      style={{ backgroundColor: MEDIA_KIND_COLORS[kind] }}
    >
      <Icon className="h-3 w-3" aria-hidden="true" />
      {label}
    </span>
  )
}
