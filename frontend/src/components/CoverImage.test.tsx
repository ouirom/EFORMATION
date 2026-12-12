import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CoverImage } from './CoverImage'

let streamUrl: string | undefined = undefined
// Mirrors the real hook: no id means no URL.
vi.mock('@/hooks/useStreamUrl', () => ({
  useStreamUrl: (fileId: number | undefined) => (fileId ? streamUrl : undefined),
}))

beforeEach(() => {
  streamUrl = undefined
})

describe('CoverImage', () => {
  it('renders the fallback when there is no file id', () => {
    streamUrl = '/api/v1/files/1/stream?token=abc'
    render(<CoverImage fallback={<span>fallback</span>} alt="Cover" />)

    expect(screen.getByText('fallback')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('renders the fallback while the stream URL is not ready', () => {
    render(<CoverImage fileId={5} fallback={<span>fallback</span>} alt="Cover" />)

    expect(screen.getByText('fallback')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })

  it('renders the image when a URL is available', () => {
    streamUrl = '/api/v1/files/5/stream?token=abc'
    render(
      <CoverImage fileId={5} alt="Intro course" className="h-40" fallback={<span>fallback</span>} />
    )

    const img = screen.getByRole('img', { name: 'Intro course' })
    expect(img).toHaveAttribute('src', '/api/v1/files/5/stream?token=abc')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img.parentElement).toHaveClass('relative', 'overflow-hidden', 'h-40')
    expect(screen.queryByText('fallback')).not.toBeInTheDocument()
  })

  it('renders the fallback after the image fires an error event', () => {
    streamUrl = '/api/v1/files/5/stream?token=abc'
    render(<CoverImage fileId={5} alt="Intro course" fallback={<span>fallback</span>} />)

    fireEvent.error(screen.getByRole('img', { name: 'Intro course' }))

    expect(screen.getByText('fallback')).toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
