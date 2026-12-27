import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { installMemoryLocalStorage } from '@/test/memoryLocalStorage'

const STORAGE_KEY = 'lessonViewMode'

// The hook keeps a module-level cache, so each test loads a fresh copy of the module.
async function loadModule() {
  vi.resetModules()
  return await import('./useLessonViewMode')
}

let storage: Storage

beforeEach(() => {
  storage = installMemoryLocalStorage()
  storage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useLessonViewMode', () => {
  it('defaults to the Poster mode when nothing is stored', async () => {
    const { useLessonViewMode } = await loadModule()
    const { result } = renderHook(() => useLessonViewMode())

    expect(result.current[0]).toBe('poster')
  })

  it('stores the choice and updates every component using it at once', async () => {
    const { useLessonViewMode } = await loadModule()
    const first = renderHook(() => useLessonViewMode())
    const second = renderHook(() => useLessonViewMode())

    act(() => first.result.current[1]('showcase'))

    expect(first.result.current[0]).toBe('showcase')
    expect(second.result.current[0]).toBe('showcase')
    expect(storage.getItem(STORAGE_KEY)).toBe('showcase')
  })

  it('remembers the choice across a reload', async () => {
    const before = await loadModule()
    const { result } = renderHook(() => before.useLessonViewMode())
    act(() => result.current[1]('magazine'))

    const afterReload = await loadModule()
    const reloaded = renderHook(() => afterReload.useLessonViewMode())

    expect(reloaded.result.current[0]).toBe('magazine')
  })

  it.each(['', 'bogus', 'MAGAZINE', 'null'])('treats the stored value %j as the Poster default', async (stored) => {
    storage.setItem(STORAGE_KEY, stored)
    const { useLessonViewMode } = await loadModule()
    const { result } = renderHook(() => useLessonViewMode())

    expect(result.current[0]).toBe('poster')
  })

  it('falls back to the Poster default when localStorage cannot be read', async () => {
    vi.spyOn(storage, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled')
    })
    const { useLessonViewMode } = await loadModule()
    const { result } = renderHook(() => useLessonViewMode())

    expect(result.current[0]).toBe('poster')
  })

  it('still applies the choice for the session when localStorage cannot be written', async () => {
    vi.spyOn(storage, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded')
    })
    const { useLessonViewMode } = await loadModule()
    const { result } = renderHook(() => useLessonViewMode())

    act(() => result.current[1]('showcase'))

    expect(result.current[0]).toBe('showcase')
  })
})
