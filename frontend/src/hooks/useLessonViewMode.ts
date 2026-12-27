import { useSyncExternalStore } from 'react'

/** How the lesson catalogue is displayed: Showcase (grid), Magazine (list) or Poster (default). */
export type LessonViewMode = 'showcase' | 'magazine' | 'poster'

export const LESSON_VIEW_MODES: readonly LessonViewMode[] = ['showcase', 'magazine', 'poster']
export const DEFAULT_LESSON_VIEW_MODE: LessonViewMode = 'poster'
export const LESSON_VIEW_MODE_STORAGE_KEY = 'lessonViewMode'

/** Anything that is not a known mode (missing, corrupted, old value) means the default. */
export function parseLessonViewMode(value: unknown): LessonViewMode {
  return LESSON_VIEW_MODES.includes(value as LessonViewMode) ? (value as LessonViewMode) : DEFAULT_LESSON_VIEW_MODE
}

// Shared by every component using the hook, so a change is seen everywhere at once.
// `current` is null until first read; keeping it in memory means the choice still
// applies for the session when localStorage is unavailable.
let current: LessonViewMode | null = null
const listeners = new Set<() => void>()

function readStoredMode(): LessonViewMode {
  try {
    return parseLessonViewMode(window.localStorage.getItem(LESSON_VIEW_MODE_STORAGE_KEY))
  } catch {
    return DEFAULT_LESSON_VIEW_MODE
  }
}

function getSnapshot(): LessonViewMode {
  if (current === null) current = readStoredMode()
  return current
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange)
  // Another tab changed the preference: forget the cached value and re-read it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === LESSON_VIEW_MODE_STORAGE_KEY || event.key === null) {
      current = null
      onChange()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

function setStoredMode(mode: LessonViewMode): void {
  current = mode
  try {
    window.localStorage.setItem(LESSON_VIEW_MODE_STORAGE_KEY, mode)
  } catch {
    // Storage full or disabled: the choice still applies until the page is reloaded.
  }
  listeners.forEach((listener) => listener())
}

/** The catalogue display mode and a setter. Shared across components and remembered in localStorage. */
export function useLessonViewMode(): [LessonViewMode, (mode: LessonViewMode) => void] {
  const mode = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  return [mode, setStoredMode]
}
