import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CoverChain } from './CoverChain'

// Mirrors the real hook: a file id gets a URL only once its token is "ready".
let readyFileIds: Set<number> = new Set()
vi.mock('@/hooks/useStreamUrl', () => ({
  useStreamUrl: (fileId: number | undefined) =>
    fileId && readyFileIds.has(fileId) ? `/api/v1/files/${fileId}/stream?token=t` : undefined,
}))

const src = (id: number) => `/api/v1/files/${id}/stream?token=t`

beforeEach(() => {
  readyFileIds = new Set([1, 2, 3])
})

describe('CoverChain', () => {
  it('shows the first usable image, skipping null and 0', () => {
    render(<CoverChain sources={[null, 0, undefined, 2, 3]} alt="Cover" fallback={<span>none</span>} />)
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', src(2))
  })

  it('moves to the next image when one fails to load, in order', () => {
    render(<CoverChain sources={[1, 2, 3]} alt="Cover" fallback={<span>none</span>} />)
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', src(1))

    fireEvent.error(screen.getByRole('img', { name: 'Cover' }))
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', src(2))

    fireEvent.error(screen.getByRole('img', { name: 'Cover' }))
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', src(3))
  })

  it('shows the fallback once every image has failed', () => {
    render(<CoverChain sources={[1, 2]} alt="Cover" fallback={<span>placeholder</span>} />)
    fireEvent.error(screen.getByRole('img', { name: 'Cover' }))
    fireEvent.error(screen.getByRole('img', { name: 'Cover' }))

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('placeholder')).toBeInTheDocument()
  })

  it('shows the fallback straight away when no candidate is set', () => {
    render(<CoverChain sources={[null, undefined]} alt="Cover" fallback={<span>placeholder</span>} />)
    expect(screen.getByText('placeholder')).toBeInTheDocument()
  })

  it('stays on a file whose token is still loading instead of jumping to the next image', () => {
    readyFileIds = new Set([2])
    render(<CoverChain sources={[1, 2]} alt="Cover" fallback={<span>placeholder</span>} />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('placeholder')).toBeInTheDocument()
  })

  it('treats an external URL like an image and skips it when it fails', () => {
    render(<CoverChain sources={['https://img.example/thumb.jpg', 3]} alt="Cover" fallback={<span>none</span>} />)
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', 'https://img.example/thumb.jpg')

    fireEvent.error(screen.getByRole('img', { name: 'Cover' }))
    expect(screen.getByRole('img', { name: 'Cover' })).toHaveAttribute('src', src(3))
  })
})
