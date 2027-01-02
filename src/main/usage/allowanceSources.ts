import { z } from 'zod'
import type { AllowanceProvider, AllowanceReading, AllowanceWindow } from '../../shared/usage/allowance'

/**
 * Pure readers of the three CLI reports. Each takes only the fields an allowance needs, so account data (emails,
 * organisation names, account ids) is never copied. A window without a usage figure is left out. A missing reset or
 * duration is left out of the window, never guessed. Usage above the window is clamped to full.
 */

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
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
type OmpLimit = z.infer<typeof ompLimit>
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
    const limits = parsed.data.limits.flatMap((limit): OmpLimit[] => {
      const valid = ompLimit.safeParse(limit)
      return valid.success ? [valid.data] : []
    })
    const windows = limits.map((limit) => ompWindow(limit, limits, measuredAt))
    return [{ provider, account: `Account ${ordinal}`, source: 'omp_usage', status: windows.length > 0 ? 'ok' : 'unavailable', measuredAt, windows }]
  })
}

function ompWindow(limit: OmpLimit, limits: readonly OmpLimit[], measuredAt: number): AllowanceWindow {
  const resetsAt = limit.window?.resetsAt
  const durationMs = limit.window?.durationMs
  return {
    ...ompName(limit, limits), usedFraction: Math.min(1, limit.amount.usedFraction),
    resetsAt: present(resetsAt) ? resetsAt : undefined,
    durationMs: present(durationMs) ? durationMs : undefined,
    measuredAt
  }
}

const OMP_CODEX_PRIMARY = 'openai-codex:primary'
const OMP_CODEX_SECONDARY = 'openai-codex:secondary'

/**
 * `omp usage` names the main Codex windows by slot (`openai-codex:primary`, `7 days`), so they are named here by
 * duration, as the live stream's are. Every other limit keeps its id and label: Claude's, a Codex window without a
 * duration, and an extra Codex limit (`openai-codex:<slug>:<slot>`). OMP derives that slug from the limit's name or
 * feature, and no recorded session shows that it equals the stream's limit id, so the two are kept apart.
 */
function ompName(limit: OmpLimit, limits: readonly OmpLimit[]): WindowName {
  const durationMs = limit.window?.durationMs
  if (present(durationMs)) {
    if (limit.id === OMP_CODEX_PRIMARY) return codexName(MAIN_LIMIT, durationMs, false)
    if (limit.id === OMP_CODEX_SECONDARY) {
      const primary = limits.find((other) => other.id === OMP_CODEX_PRIMARY)
      return codexName(MAIN_LIMIT, durationMs, primary?.window?.durationMs === durationMs)
    }
  }
  return { id: limit.id, label: limit.label }
}

const codexWindow = z.object({ usedPercent: z.number().nonnegative().nullish(), windowDurationMins: z.number().positive().nullish(), resetsAt: z.number().nullish() })
const codexSnapshot = z.object({
  limitId: z.string().nullish(), limitName: z.string().nullish(),
  primary: z.unknown(), secondary: z.unknown(), planType: z.string().nullish()
})

type WindowName = Pick<AllowanceWindow, 'id' | 'label'>
interface CodexLimit { id: string; name: string | null }
const MAIN_LIMIT: CodexLimit = { id: 'codex', name: null }
/**
 * The last reported length in ms of each Codex limit slot, keyed `<limit id>:<primary|secondary>`. An update that
 * leaves the duration out takes it from here, and is left out when its slot never had one.
 */
export type CodexSlots = Map<string, number>
/** What one codexAllowance call needs of its snapshot: the limit, its measurement time and the slot memory. */
interface CodexContext { limit: CodexLimit; measuredAt: number; slots: CodexSlots }

/**
 * The Codex reading of an `account/rateLimits/updated` snapshot: the `primary` and `secondary` windows of each limit
 * (percent; reset in seconds) and the plan it reports. Null when no window has a usage figure.
 */
export function codexAllowance(rateLimits: unknown, measuredAt: number, slots: CodexSlots): AllowanceReading | null {
  const snapshot = codexSnapshot.safeParse(rateLimits)
  if (!snapshot.success) return null
  const context: CodexContext = { limit: { id: snapshot.data.limitId ?? MAIN_LIMIT.id, name: snapshot.data.limitName ?? null }, measuredAt, slots }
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
  if (present(minutes)) slots.set(key, minutes * MINUTE_MS)
  const durationMs = slots.get(key)
  const used = parsed.data.usedPercent
  if (!present(durationMs) || !present(used)) return []
  const sharesLength = slot === 'secondary' && slots.get(`${limit.id}:primary`) === durationMs
  const reset = parsed.data.resetsAt
  return [{
    ...codexName(limit, durationMs, sharesLength), usedFraction: Math.min(1, used / 100),
    resetsAt: present(reset) ? reset * 1000 : undefined, durationMs, measuredAt
  }]
}

/**
 * The id and label of a Codex window. The main limit is `openai-codex:<duration>`; any other limit is named by its id
 * and label, so it never shares a main window's id. `sharesLength` marks a secondary window as long as its limit's
 * primary one, which is named apart from it.
 */
function codexName(limit: CodexLimit, durationMs: number, sharesLength: boolean): WindowName {
  const minutes = durationMs / MINUTE_MS
  const scope = limit.id === MAIN_LIMIT.id ? 'openai-codex' : `openai-codex:${limit.id}`
  const title = limit.id === MAIN_LIMIT.id ? 'Codex' : limit.name ?? limit.id
  const name = { id: `${scope}:${durationId(minutes)}`, label: `${title} ${durationName(minutes)}` }
  return sharesLength ? { id: `${name.id}:secondary`, label: `${name.label} (secondary)` } : name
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

/** `10080` → `7d`, `300` → `5h`, `45` → `45m`. */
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
