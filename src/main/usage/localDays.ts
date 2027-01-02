/**
 * Local calendar days of a named time zone, as `YYYY-MM-DD`. Each day's start is found in the zone itself, so a day of
 * 23 or 25 hours, or one whose midnight the clock skips, is whole.
 */
const MINUTE_MS = 60_000
const HOUR_MINUTES = 60

/** The day that is `days` after `day` (before it, when negative). */
function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Which local day an instant falls on, in `timeZone` or, without one, in the system's. */
function dayReader(timeZone: string | undefined): (at: number) => string {
  const format = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' })
  return (at) => {
    const parts = new Map(format.formatToParts(at).map(({ type, value }) => [type, value]))
    return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`
  }
}

/** The first minute of `day`: zones run from UTC+14 to UTC-12, so it lies within those hours of the UTC midnight. */
function startOf(day: string, dayOf: (at: number) => string): number {
  const midnight = Date.parse(`${day}T00:00:00.000Z`)
  let low = -14 * HOUR_MINUTES
  let high = 12 * HOUR_MINUTES
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (dayOf(midnight + middle * MINUTE_MS) >= day) high = middle
    else low = middle + 1
  }
  return midnight + low * MINUTE_MS
}

export interface LocalDay {
  day: string
  /** Its first instant, and the first instant after it. */
  since: string
  until: string
}

/** The days of the period that ends with the day of `now`: that many days back, or from the first of its month. */
export function daysUntil(now: number, length: number | 'month', timeZone: string | undefined): [LocalDay, ...LocalDay[]] {
  const dayOf = dayReader(timeZone)
  const today = dayOf(now)
  const count = length === 'month' ? Number(today.slice(8)) : length
  const starts = Array.from({ length: count + 1 }, (_, index) => {
    const day = addDays(today, index + 1 - count)
    return { day, since: new Date(startOf(day, dayOf)).toISOString() }
  })
  return starts.slice(0, -1).map((start, index) => ({ ...start, until: starts[index + 1]!.since })) as [LocalDay, ...LocalDay[]]
}
