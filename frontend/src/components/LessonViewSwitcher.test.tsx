import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { installMemoryLocalStorage } from '@/test/memoryLocalStorage'

async function loadSwitcher() {
  vi.resetModules()
  return await import('./LessonViewSwitcher')
}

let storage: Storage

beforeEach(() => {
  storage = installMemoryLocalStorage()
  storage.clear()
})

describe('LessonViewSwitcher', () => {
  it('offers the three modes with Poster pressed by default', async () => {
    const { LessonViewSwitcher } = await loadSwitcher()
    render(<LessonViewSwitcher />, { wrapper: MemoryRouter })

    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(3)
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
  })

  it('switches mode on click, updates aria-pressed and stores the choice', async () => {
    const { LessonViewSwitcher } = await loadSwitcher()
    render(<LessonViewSwitcher />, { wrapper: MemoryRouter })

    const [showcase] = screen.getAllByRole('button')
    fireEvent.click(showcase)

    expect(showcase).toHaveAttribute('aria-pressed', 'true')
    expect(storage.getItem('lessonViewMode')).toBe('showcase')
  })

  it('is operable from the keyboard (native buttons)', async () => {
    const { LessonViewSwitcher } = await loadSwitcher()
    render(<LessonViewSwitcher />, { wrapper: MemoryRouter })

    const magazine = screen.getAllByRole('button')[1]
    magazine.focus()
    expect(magazine).toHaveFocus()
    expect(magazine.tagName).toBe('BUTTON')
    fireEvent.click(magazine) // Enter and Space on a button trigger a click
    expect(magazine).toHaveAttribute('aria-pressed', 'true')
  })
})
