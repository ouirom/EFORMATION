import { AlignLeft, FileImage, FileText, FileType, Film, type LucideIcon } from 'lucide-react'
import type { MediaKind } from '@/lib/lessonMedia'

/** lucide icon of each media kind. */
export const MEDIA_KIND_ICONS: Record<MediaKind, LucideIcon> = {
  video: Film,
  pdf: FileText,
  docx: FileType,
  image: FileImage,
  text: AlignLeft,
}
