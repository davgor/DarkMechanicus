import { z } from 'zod'
import type { AllowanceReading, AllowanceWindow } from '../../shared/usage/allowance'

/**
 * Pure readers of the three CLI reports. Each takes only the fields an allowance needs, so account data (emails,
 * organisation names, account ids) is never copied. A window missing its figure or reset is left out.
 */

const ompLimit = z.object({
  id: z.string(),
  label: z.string(),
  window: z.object({ resetsAt: z.number() }),
  amount: z.object({ usedFraction: z.number().min(0).max(1) })
})
const ompReport = z.object({ provider: z.string(), fetchedAt: z.number(), limits: z.array(z.unknown()) })

/** The readings of `omp usage --json`, one per provider that reported a usable window. Malformed parts are skipped. */
export function ompAllowances(document: unknown): AllowanceReading[] {
  const reports = z.object({ reports: z.array(z.unknown()) }).safeParse(document)
  if (!reports.success) return []
  return reports.data.reports.flatMap((report) => {
    const parsed = ompReport.safeParse(report)
    if (!parsed.success) return []
    const measuredAt = parsed.data.fetchedAt
    const windows = parsed.data.limits.flatMap((limit): AllowanceWindow[] => {
      const valid = ompLimit.safeParse(limit)
      return valid.success
        ? [{ id: valid.data.id, label: valid.data.label, usedFraction: valid.data.amount.usedFraction, resetsAt: valid.data.window.resetsAt, measuredAt }]
        : []
    })
    return windows.length > 0 ? [{ provider: parsed.data.provider, source: 'omp', windows }] : []
  })
}

const codexWindow = z.object({ usedPercent: z.number().min(0).max(100), windowDurationMins: z.number().positive(), resetsAt: z.number() })

/** The Codex reading of an `account/rateLimits/updated` snapshot: its `primary` and `secondary` windows (percent; reset in seconds). */
export function codexAllowance(rateLimits: unknown, measuredAt: number): AllowanceReading | null {
  const snapshot = z.object({ primary: z.unknown(), secondary: z.unknown() }).safeParse(rateLimits)
  if (!snapshot.success) return null
  const windows = [snapshot.data.primary, snapshot.data.secondary].flatMap((window): AllowanceWindow[] => {
    const parsed = codexWindow.safeParse(window)
    if (!parsed.success) return []
    const { usedPercent, windowDurationMins, resetsAt } = parsed.data
    return [{ id: `openai-codex:${windowDurationMins}m`, label: `Codex ${durationName(windowDurationMins)}`, usedFraction: usedPercent / 100, resetsAt: resetsAt * 1000, measuredAt }]
  })
  return windows.length > 0 ? { provider: 'openai-codex', source: 'codex', windows } : null
}

const claudeInfo = z.object({ rateLimitType: z.string(), utilization: z.number().min(0).max(1), resetsAt: z.number() })
const CLAUDE_WINDOWS: Readonly<Record<string, { id: string; label: string }>> = {
  five_hour: { id: 'anthropic:5h', label: 'Claude 5 Hour' },
  seven_day: { id: 'anthropic:7d', label: 'Claude 7 Day' }
}

/** The Claude reading of a `rate_limit_event`'s `rate_limit_info`; its reset is in seconds. */
export function claudeAllowance(rateLimitInfo: unknown, measuredAt: number): AllowanceReading | null {
  const parsed = claudeInfo.safeParse(rateLimitInfo)
  if (!parsed.success) return null
  const { rateLimitType, utilization, resetsAt } = parsed.data
  const known = CLAUDE_WINDOWS[rateLimitType]
  const window: AllowanceWindow = {
    id: known?.id ?? `anthropic:${rateLimitType}`, label: known?.label ?? `Claude ${rateLimitType}`,
    usedFraction: utilization, resetsAt: resetsAt * 1000, measuredAt
  }
  return { provider: 'anthropic', source: 'claude', windows: [window] }
}

/** `10080` → `7 Day`, `300` → `5 Hour`, `45` → `45 Min`. */
function durationName(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} Day`
  if (minutes % 60 === 0) return `${minutes / 60} Hour`
  return `${minutes} Min`
}
