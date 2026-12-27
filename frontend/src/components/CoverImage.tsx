import { useState, type ReactNode } from 'react'
import { useStreamUrl } from '@/hooks/useStreamUrl'
import { cn } from '@/lib/utils'

interface CoverImageProps {
  fileId?: number | null
  alt?: string
  className?: string
  fallback: ReactNode
  /** Called once the image fails to load (lets a caller try another file). */
  onError?: () => void
}

/** Shows an authenticated file id as an image; renders `fallback` while there is
 * no file, the signed URL is not ready yet, or the image fails to load. */
export function CoverImage({ fileId, alt = '', className, fallback, onError }: CoverImageProps) {
  const src = useStreamUrl(fileId ?? undefined)
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined)

  if (!src || src === failedSrc) return <>{fallback}</>

  return (
    <div className={cn('relative overflow-hidden', className)}>
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        className="h-full w-full object-cover"
        onError={() => {
          setFailedSrc(src)
          onError?.()
        }}
      />
    </div>
  )
}
