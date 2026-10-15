/**
 * Time-limited access of external participants (Administration > Intervenants
 * externes). The server stores the end of access as the last second of a day
 * (UTC); the page edits it as a 'YYYY-MM-DD' date.
 */

export type ExternalTab = 'pending' | 'invited' | 'active' | 'inactive'

export const EXTERNAL_TABS: ExternalTab[] = ['pending', 'invited', 'active', 'inactive']

/** Quick choices of the « Prolonger » / « Réactiver » dialog, in days. */
export const EXTENSION_CHOICES = [30, 90] as const

export function isExternalTab(value: string | null | undefined): value is ExternalTab {
  return !!value && (EXTERNAL_TABS as string[]).includes(value)
}

/** 'YYYY-MM-DD' of a date (UTC day), '' for none. */
export function toDateInput(value: string | Date | null | undefined): string {
  if (!value) return ''
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10)
}

/** Today + `days`, as 'YYYY-MM-DD' (UTC). */
export function addDaysInput(days: number, from: Date = new Date()): string {
  const date = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()))
  date.setUTCDate(date.getUTCDate() + days)
  return toDateInput(date)
}

/** Whole days left before the end of access (negative once passed), null when unlimited. */
export function daysLeft(end: string | Date | null | undefined, now: Date = new Date()): number | null {
  if (!end) return null
  const time = new Date(end).getTime()
  if (Number.isNaN(time)) return null
  return Math.ceil((time - now.getTime()) / 86_400_000)
}

export type AccessState = 'unlimited' | 'ok' | 'soon' | 'expired'

/** How the end of access looks today: `soonDays` is the organization's reminder delay (7 by default). */
export function accessState(end: string | Date | null | undefined, soonDays = 7, now: Date = new Date()): AccessState {
  const left = daysLeft(end, now)
  if (left === null) return 'unlimited'
  if (new Date(end as string | Date).getTime() <= now.getTime()) return 'expired'
  return left <= Math.max(soonDays, 0) ? 'soon' : 'ok'
}

/** The end of access a newly approved/invited external gets when the admin doesn't pick a date. */
export function defaultEndInput(defaultDays: number, from: Date = new Date()): string {
  return defaultDays > 0 ? addDaysInput(defaultDays, from) : ''
}

/** Percent of a course list completed, for the « Progression » column. */
export function progressLabel(progress: { enrolled: number; completed: number; averagePercent: number } | undefined): string {
  if (!progress || progress.enrolled === 0) return '—'
  return `${progress.completed}/${progress.enrolled} · ${progress.averagePercent}%`
}

/** How the page adapts to its viewer (GET /externals `meta.access`). */
export interface ExternalAccessInfo {
  /** 'referent': an internal referent, scoped to their partner entities. */
  kind: 'admin' | 'referent'
  defaultDays: number
  reminderDays: number
  /** Latest end date a referent may give ('YYYY-MM-DD'); null for admins (no cap). */
  maxEndDate: string | null
}

/**
 * End date ('YYYY-MM-DD') a « + N jours » choice gives: added to the current end
 * while it is still ahead (« Prolonger »), else to today (« Réactiver », or an
 * end already passed) -- the server's rule.
 */
export function endAfterDays(
  currentEnd: string | Date | null | undefined,
  days: number,
  fromCurrent: boolean,
  now: Date = new Date()
): string {
  const current = fromCurrent && currentEnd ? new Date(currentEnd) : null
  const from = current && !Number.isNaN(current.getTime()) && current.getTime() > now.getTime() ? current : now
  return new Date(from.getTime() + days * 86_400_000).toISOString().slice(0, 10)
}

/** Whether an end date respects the referent's cap (always true without a cap). */
export function withinEndCap(date: string, maxEndDate: string | null | undefined): boolean {
  return !maxEndDate || !date || date <= maxEndDate
}
