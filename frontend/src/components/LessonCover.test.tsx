import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { LessonCover } from './LessonCover'

// Mirrors the real hook: a file id gets a URL only once its token is "ready".
let readyFileIds: Set<number> = new Set()
vi.mock('@/hooks/useStreamUrl', () => ({
  useStreamUrl: (fileId: number | undefined) =>
    fileId && readyFileIds.has(fileId) ? `/api/v1/files/${fileId}/stream?token=t` : undefined,
}))

const LESSON_COVER = 11
const COURSE_COVER = 22

beforeEach(() => {
  readyFileIds = new Set([LESSON_COVER, COURSE_COVER])
})

describe('LessonCover fallback chain', () => {
  it('shows the lesson cover when there is one', () => {
    render(<LessonCover lessonCoverFileId={LESSON_COVER} courseCoverFileId={COURSE_COVER} alt="Lesson" kind="pdf" />)

    expect(screen.getByRole('img', { name: 'Lesson' })).toHaveAttribute('src', `/api/v1/files/${LESSON_COVER}/stream?token=t`)
  })

  it('shows the course cover when the lesson has none', () => {
    render(<LessonCover lessonCoverFileId={null} courseCoverFileId={COURSE_COVER} alt="Lesson" kind="pdf" />)

    expect(screen.getByRole('img', { name: 'Lesson' })).toHaveAttribute('src', `/api/v1/files/${COURSE_COVER}/stream?token=t`)
  })

  it('falls back to the course cover when the lesson image fails to load', () => {
    render(<LessonCover lessonCoverFileId={LESSON_COVER} courseCoverFileId={COURSE_COVER} alt="Lesson" kind="pdf" />)

    fireEvent.error(screen.getByRole('img', { name: 'Lesson' }))

    expect(screen.getByRole('img', { name: 'Lesson' })).toHaveAttribute('src', `/api/v1/files/${COURSE_COVER}/stream?token=t`)
  })

  it('falls back to the placeholder when the course image fails too', () => {
    render(<LessonCover lessonCoverFileId={LESSON_COVER} courseCoverFileId={COURSE_COVER} alt="Lesson" kind="video" />)

    fireEvent.error(screen.getByRole('img', { name: 'Lesson' }))
    fireEvent.error(screen.getByRole('img', { name: 'Lesson' }))

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByTestId('lesson-cover-placeholder')).toBeInTheDocument()
  })

  it('shows the placeholder with the main kind when there is no image at all', () => {
    render(<LessonCover lessonCoverFileId={null} courseCoverFileId={null} alt="Lesson" kind="image" />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByTestId('lesson-cover-placeholder').style.backgroundColor).not.toBe('')
  })

  it('does not show the course cover while the lesson cover token is still loading', () => {
    readyFileIds = new Set([COURSE_COVER])
    render(<LessonCover lessonCoverFileId={LESSON_COVER} courseCoverFileId={COURSE_COVER} alt="Lesson" kind="text" />)

    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByTestId('lesson-cover-placeholder')).toBeInTheDocument()
  })
})
