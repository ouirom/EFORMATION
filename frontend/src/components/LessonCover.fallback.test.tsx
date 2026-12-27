import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { LessonCover } from './LessonCover'

let readyFileIds: Set<number> = new Set()
vi.mock('@/hooks/useStreamUrl', () => ({
  useStreamUrl: (fileId: number | undefined) =>
    fileId && readyFileIds.has(fileId) ? `/api/v1/files/${fileId}/stream?token=t` : undefined,
}))

const src = (id: number) => `/api/v1/files/${id}/stream?token=t`
const LESSON = 11, SIBLING = 12, COURSE = 22, CATEGORY = 33, TYPE = 44

beforeEach(() => {
  readyFileIds = new Set([LESSON, SIBLING, COURSE, CATEGORY, TYPE])
})

describe('LessonCover default image order', () => {
  it('uses the category image when neither the lesson nor the course has one', () => {
    render(<LessonCover lessonCoverFileId={null} courseCoverFileId={null} categoryCoverFileId={CATEGORY} fileTypeCoverFileId={TYPE} alt="L" kind="pdf" />)
    expect(screen.getByRole('img', { name: 'L' })).toHaveAttribute('src', src(CATEGORY))
  })

  it('uses the file-type image when the category has none', () => {
    render(<LessonCover lessonCoverFileId={null} courseCoverFileId={null} categoryCoverFileId={null} fileTypeCoverFileId={TYPE} alt="L" kind="pdf" />)
    expect(screen.getByRole('img', { name: 'L' })).toHaveAttribute('src', src(TYPE))
  })

  it('prefers the course cover over the category image', () => {
    render(<LessonCover lessonCoverFileId={null} courseCoverFileId={COURSE} categoryCoverFileId={CATEGORY} alt="L" kind="pdf" />)
    expect(screen.getByRole('img', { name: 'L' })).toHaveAttribute('src', src(COURSE))
  })

  it('prefers another lesson of the course over the course cover', () => {
    render(<LessonCover lessonCoverFileId={null} siblingCoverFileId={SIBLING} courseCoverFileId={COURSE} alt="L" kind="pdf" />)
    expect(screen.getByRole('img', { name: 'L' })).toHaveAttribute('src', src(SIBLING))
  })

  it('prefers the YouTube thumbnail over every stored image', () => {
    render(<LessonCover lessonCoverFileId={null} youtubeUrl="https://www.youtube.com/watch?v=abc123DEF45" categoryCoverFileId={CATEGORY} alt="L" kind="video" />)
    const img = screen.getByRole('img', { name: 'L' })
    expect(img.getAttribute('src')).toContain('abc123DEF45')
  })

  it('falls through to the file-type image when the category image is broken', () => {
    render(<LessonCover lessonCoverFileId={null} categoryCoverFileId={CATEGORY} fileTypeCoverFileId={TYPE} alt="L" kind="pdf" />)
    fireEvent.error(screen.getByRole('img', { name: 'L' }))
    expect(screen.getByRole('img', { name: 'L' })).toHaveAttribute('src', src(TYPE))
  })

  it('shows the placeholder when the file-type image is broken too', () => {
    render(<LessonCover lessonCoverFileId={null} categoryCoverFileId={CATEGORY} fileTypeCoverFileId={TYPE} alt="L" kind="image" />)
    fireEvent.error(screen.getByRole('img', { name: 'L' }))
    fireEvent.error(screen.getByRole('img', { name: 'L' }))
    expect(screen.getByTestId('lesson-cover-placeholder')).toBeInTheDocument()
  })
})
