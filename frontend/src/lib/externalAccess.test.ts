import { describe, expect, it } from 'vitest'
import { accessState, addDaysInput, daysLeft, defaultEndInput, endAfterDays, isExternalTab, progressLabel, toDateInput, withinEndCap } from './externalAccess'

const NOW = new Date('2026-10-13T10:00:00Z')

describe('external access dates', () => {
  it('edits the stored end of access as a UTC day', () => {
    expect(toDateInput('2026-12-31T23:59:59.000Z')).toBe('2026-12-31')
    expect(toDateInput(null)).toBe('')
    expect(toDateInput('not a date')).toBe('')
  })

  it('adds days from today', () => {
    expect(addDaysInput(90, NOW)).toBe('2027-01-11')
    expect(addDaysInput(30, NOW)).toBe('2026-11-12')
  })

  it('gives the default end date of the organization (none when unlimited)', () => {
    expect(defaultEndInput(90, NOW)).toBe('2027-01-11')
    expect(defaultEndInput(0, NOW)).toBe('')
  })

  it('counts the days left and classifies the access', () => {
    expect(daysLeft(null, NOW)).toBeNull()
    expect(daysLeft('2026-10-15T23:59:59Z', NOW)).toBe(3)
    expect(accessState(null, 7, NOW)).toBe('unlimited')
    expect(accessState('2026-12-31T23:59:59Z', 7, NOW)).toBe('ok')
    expect(accessState('2026-10-15T23:59:59Z', 7, NOW)).toBe('soon')
    expect(accessState('2026-10-12T23:59:59Z', 7, NOW)).toBe('expired')
    // Reminders off: never "soon".
    expect(accessState('2026-10-15T23:59:59Z', 0, NOW)).toBe('ok')
  })

  it('recognizes the page tabs', () => {
    expect(isExternalTab('pending')).toBe(true)
    expect(isExternalTab('inactive')).toBe(true)
    expect(isExternalTab('expired')).toBe(false)
    expect(isExternalTab(null)).toBe(false)
  })

  it('summarizes the course progress', () => {
    expect(progressLabel(undefined)).toBe('—')
    expect(progressLabel({ enrolled: 0, completed: 0, averagePercent: 0 })).toBe('—')
    expect(progressLabel({ enrolled: 3, completed: 1, averagePercent: 56 })).toBe('1/3 · 56%')
  })
})

describe('referent end-date cap', () => {
  const now = new Date('2026-10-14T12:00:00Z')

  it('adds the days to the current end while it is ahead (extend), else to today', () => {
    expect(endAfterDays('2026-10-20T23:59:59Z', 30, true, now)).toBe('2026-11-19')
    expect(endAfterDays('2026-10-01T23:59:59Z', 30, true, now)).toBe('2026-11-13')
    expect(endAfterDays(null, 30, true, now)).toBe('2026-11-13')
    // Reactivation always counts from today.
    expect(endAfterDays('2026-12-01T23:59:59Z', 30, false, now)).toBe('2026-11-13')
  })

  it('checks a date against the cap, none for admins', () => {
    expect(withinEndCap('2027-01-12', '2027-01-12')).toBe(true)
    expect(withinEndCap('2027-01-13', '2027-01-12')).toBe(false)
    expect(withinEndCap('2099-01-01', null)).toBe(true)
    expect(withinEndCap('', '2027-01-12')).toBe(true)
  })
})
