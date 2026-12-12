import { useRef, useState, type ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { CoverImage } from '@/components/CoverImage'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useToast } from '@/components/ui/use-toast'
import { fileService } from '@/services/file.service'

const ACCEPT = '.jpg,.jpeg,.png,.webp'
const ACCEPTED_EXTENSION = /\.(jpe?g|png|webp)$/i
const MAX_BYTES = 5 * 1024 * 1024

export interface CoverPickerProps {
  /** Current file asset id; null or undefined means no image. */
  value: number | null | undefined
  /** Called with the new file asset id after an upload, or null when removed. */
  onChange: (id: number | null) => void
  label: string
  hint?: string
  /** Upload folder, e.g. 'covers' or 'quizzes'. */
  folder: string
  disabled?: boolean
}

/** Image picker for covers and question images: preview, upload with progress, remove. */
export function CoverPicker({ value, onChange, label, hint, folder, disabled = false }: CoverPickerProps) {
  const { t } = useTranslation('admin')
  const { t: tCommon } = useTranslation('common')
  const { toast } = useToast()
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const busy = disabled || uploading
  const hasImage = value !== null && value !== undefined

  const showError = () => {
    toast({ title: tCommon('status.error'), description: t('cover.uploadError'), variant: 'destructive' })
  }

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    // Reset so selecting the same file again still fires onChange.
    e.target.value = ''
    if (!file) return
    if (!ACCEPTED_EXTENSION.test(file.name) || file.size > MAX_BYTES) {
      showError()
      return
    }

    setUploading(true)
    setProgress(0)
    try {
      const uploaded = await fileService.uploadFile(file, setProgress, folder)
      onChange(uploaded.id)
    } catch (error) {
      console.error('Cover upload failed:', error)
      showError()
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>

      {hasImage ? (
        <CoverImage
          fileId={value}
          alt={label}
          className="aspect-video max-w-xs rounded-md bg-muted"
          fallback={<div className="aspect-video max-w-xs rounded-md bg-muted" />}
        />
      ) : (
        // Without an image, the course/lesson/quiz cover is picked from the content.
        // Question images have no such fallback, so the placeholder stays empty there.
        <div className="flex aspect-video max-w-xs items-center justify-center rounded-md bg-muted p-3 text-center text-xs text-muted-foreground">
          {folder === 'covers' ? t('cover.auto') : null}
        </div>
      )}

      {uploading && <Progress value={progress} className="h-1 max-w-xs" />}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {hasImage ? t('cover.change') : t('cover.upload')}
        </Button>
        {hasImage && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => onChange(null)}>
            {t('cover.remove')}
          </Button>
        )}
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          className="hidden"
          disabled={busy}
          aria-label={label}
          onChange={handleFileChange}
        />
      </div>

      <p className="text-xs text-muted-foreground">{hint ?? t('cover.hint')}</p>
    </div>
  )
}
