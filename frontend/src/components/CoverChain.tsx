import { useState, type ReactNode } from 'react'
import { CoverImage } from '@/components/CoverImage'
import { cn } from '@/lib/utils'

/**
 * One image of a fallback chain: a stored file id, or an external URL (a YouTube thumbnail).
 * null, undefined and 0 are skipped.
 */
export type CoverCandidate = number | string | null | undefined

interface CoverChainProps {
  /** Candidates in priority order: the first one that loads is shown. */
  sources: ReadonlyArray<CoverCandidate>
  alt: string
  className?: string
  /** Shown when no candidate is left (none set, or every one failed to load). */
  fallback: ReactNode
}

const isUsable = (source: CoverCandidate): source is number | string =>
  typeof source === 'string' ? source.length > 0 : typeof source === 'number' && source > 0

/**
 * Shows the first usable image of `sources`. An image that fails to load is skipped and the next
 * one is tried; once all have failed, `fallback` is shown. While a file's signed URL is still
 * loading, the chain stays on that file (it does not jump to the next image).
 */
export function CoverChain({ sources, alt, className, fallback }: CoverChainProps) {
  const [failed, setFailed] = useState<ReadonlySet<CoverCandidate>>(() => new Set())
  const markFailed = (source: CoverCandidate) => setFailed((previous) => new Set(previous).add(source))

  const current = sources.find((source) => isUsable(source) && !failed.has(source))

  if (typeof current === 'string') {
    return (
      <div className={cn('overflow-hidden', className)}>
        <img
          src={current}
          alt={alt}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          onError={() => markFailed(current)}
        />
      </div>
    )
  }

  if (typeof current === 'number') {
    return (
      <div className={cn('overflow-hidden', className)}>
        <CoverImage
          key={current}
          fileId={current}
          alt={alt}
          className="h-full w-full"
          onError={() => markFailed(current)}
          fallback={fallback}
        />
      </div>
    )
  }

  return <div className={cn('overflow-hidden', className)}>{fallback}</div>
}
