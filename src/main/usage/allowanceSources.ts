import { z } from 'zod'
import type { AllowanceProvider, AllowanceReading, AllowanceWindow } from '../../shared/usage/allowance'

/**
 * Pure readers of the three CLI reports. Each takes only the fields an allowance needs, so account data (emails,
 * organisation names, account ids) is never copied. A window without a usage figure is left out. A missing reset or
 * duration is left out of the window, never guessed. Usage above the window is clamped to full.
 */

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const DAY_MINUTES = 1440

const PROVIDERS: Readonly<Record<string, AllowanceProvider>> = { anthropic: 'claude', 'openai-codex': 'codex' }

function present<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

const ompLimit = z.object({
  id: z.string(),
  label: z.string(),
  window: z.object({ resetsAt: z.number().nullish(), durationMs: z.number().positive().nullish() }).nullish(),
  amount: z.object({ usedFraction: z.number().nonnegative() })
})
const ompReport = z.object({ provider: z.string(), fetchedAt: z.number(), limits: z.array(z.unknown()) })

/**
 * The readings of `omp usage --json`: one per reported account of a provider the app shows. Accounts of one provider
 * are labelled `Account 1`, `Account 2`, ... by position. Null when the document holds no report list at all.
 */
export function ompAllowances(document: unknown): AllowanceReading[] | null {
  const reports = z.object({ reports: z.array(z.unknown()) }).safeParse(document)
  if (!reports.success) return null
  const ordinals = new Map<AllowanceProvider, number>()
  return reports.data.reports.flatMap((report): AllowanceReading[] => {
    const parsed = ompReport.safeParse(report)
    if (!parsed.success) return []
    const provider = PROVIDERS[parsed.data.provider]
    if (!provider) return []
    const ordinal = (ordinals.get(provider) ?? 0) + 1
    ordinals.set(provider, ordinal)
    const measuredAt = parsed.data.fetchedAt
    const windows = parsed.data.limits.flatMap((limit): AllowanceWindow[] => {
      const valid = ompLimit.safeParse(limit)
      if (!valid.success) return []
      const resetsAt = valid.data.window?.resetsAt
      const durationMs = valid.data.window?.durationMs
      return [{
        id: valid.data.id, label: valid.data.label, usedFraction: Math.min(1, valid.data.amount.usedFraction),
        resetsAt: present(resetsAt) ? resetsAt : undefined,
        durationMs: present(durationMs) ? durationMs : undefined,
        measuredAt
      }]
    })
    return [{ provider, account: `Account ${ordinal}`, source: 'omp_usage', status: windows.length > 0 ? 'ok' : 'unavailable', measuredAt, windows }]
  })
}

const codexWindow = z.object({ usedPercent: z.number().nonnegative().nullish(), windowDurationMins: z.number().positive().nullish(), resetsAt: z.number().nullish() })
const codexSnapshot = z.object({
  limitId: z.string().nullish(), limitName: z.string().nullish(),
  primary: z.unknown(), secondary: z.unknown(), planType: z.string().nullish()
})

/** A named Codex window: the id and label `omp usage` would give it, and its length. */
interface CodexSlot { id: string; label: string; durationMs: number }
/**
 * The last named window of each Codex limit slot, keyed `<limit id>:<primary|secondary>`. An update that leaves the
 * duration out takes its name from here, and is left out when its slot was never named.
 */
export type CodexSlots = Map<string, CodexSlot>
/** What one codexAllowance call needs of its snapshot: the limit, its measurement time and the slot memory. */
interface CodexContext { limit: { id: string; name: string | null }; measuredAt: number; slots: CodexSlots }

/**
 * The Codex reading of an `account/rateLimits/updated` snapshot: the `primary` and `secondary` windows of each limit
 * (percent; reset in seconds) and the plan it reports. Null when no window has a usage figure.
 */
export function codexAllowance(rateLimits: unknown, measuredAt: number, slots: CodexSlots): AllowanceReading | null {
  const snapshot = codexSnapshot.safeParse(rateLimits)
  if (!snapshot.success) return null
  const context: CodexContext = { limit: { id: snapshot.data.limitId ?? 'codex', name: snapshot.data.limitName ?? null }, measuredAt, slots }
  const windows = (['primary', 'secondary'] as const).flatMap((slot) => codexWindowAt(context, slot, snapshot.data[slot]))
  if (windows.length === 0) return null
  const plan = snapshot.data.planType
  return { provider: 'codex', account: 'Account 1', plan: present(plan) ? plan : undefined, source: 'codex_stream', status: 'ok', measuredAt, windows }
}

function codexWindowAt(
  context: CodexContext, slot: 'primary' | 'secondary', raw: unknown
): AllowanceWindow[] {
  const { limit, measuredAt, slots } = context
  const parsed = codexWindow.safeParse(raw)
  if (!parsed.success) return []
  const key = `${limit.id}:${slot}`
  const minutes = parsed.data.windowDurationMins
  if (present(minutes)) slots.set(key, codexSlotOf(limit, minutes))
  const known = slots.get(key)
  const used = parsed.data.usedPercent
  if (!known || !present(used)) return []
  const reset = parsed.data.resetsAt
  return [{
    id: known.id, label: known.label, usedFraction: Math.min(1, used / 100),
    resetsAt: present(reset) ? reset * 1000 : undefined, durationMs: known.durationMs, measuredAt
  }]
}

/** The main limit is `openai-codex:<duration>`; any other limit is named by its id and label, so it never shares a main window's id. */
function codexSlotOf(limit: { id: string; name: string | null }, minutes: number): CodexSlot {
  const durationMs = minutes * 60_000
  if (limit.id === 'codex') return { id: `openai-codex:${durationId(minutes)}`, label: `Codex ${durationName(minutes)}`, durationMs }
  return { id: `openai-codex:${limit.id}:${durationId(minutes)}`, label: `${limit.name ?? limit.id} ${durationName(minutes)}`, durationMs }
}

const claudeInfo = z.object({ rateLimitType: z.string(), utilization: z.number().nonnegative().nullish(), resetsAt: z.number().nullish() })
const CLAUDE_WINDOWS: Readonly<Record<string, { id: string; label: string; durationMs: number }>> = {
  five_hour: { id: 'anthropic:5h', label: 'Claude 5 Hour', durationMs: 5 * HOUR_MS },
  seven_day: { id: 'anthropic:7d', label: 'Claude 7 Day', durationMs: 7 * DAY_MS }
}

/** The Claude reading of a `rate_limit_event`'s `rate_limit_info`: one window per event, its reset in seconds. Null without a usage figure. */
export function claudeAllowance(rateLimitInfo: unknown, measuredAt: number): AllowanceReading | null {
  const parsed = claudeInfo.safeParse(rateLimitInfo)
  if (!parsed.success) return null
  const { rateLimitType, utilization, resetsAt } = parsed.data
  if (!present(utilization)) return null
  const known = CLAUDE_WINDOWS[rateLimitType]
  const window: AllowanceWindow = {
    id: known?.id ?? `anthropic:${rateLimitType}`, label: known?.label ?? `Claude ${rateLimitType}`,
    usedFraction: Math.min(1, utilization), resetsAt: present(resetsAt) ? resetsAt * 1000 : undefined,
    durationMs: known?.durationMs, measuredAt
  }
  return { provider: 'claude', account: 'Account 1', source: 'claude_stream', status: 'ok', measuredAt, windows: [window] }
}

/** `10080` → `7d`, `300` → `5h`, `45` → `45m`: the same id `omp usage` gives the window. */
function durationId(minutes: number): string {
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

/** `10080` → `7 Day`, `300` → `5 Hour`, `45` → `45 Min`. */
function durationName(minutes: number): string {
  if (minutes % DAY_MINUTES === 0) return `${minutes / DAY_MINUTES} Day`
  if (minutes % 60 === 0) return `${minutes / 60} Hour`
  return `${minutes} Min`
}
