/**
 * What Settings → Usage shows, worked out from `window.dm.usage`'s answers: amounts in the chosen unit and what they
 * cover, the days of a period with their gaps, and the allowance meters' share left, pace, level and age. A figure
 * nobody reported reads "Not available", never 0, and token categories are never added up here: providers define them
 * differently, so the only total is the one the summary gives.
 */
import type { AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { AGENT_DEFINITIONS } from '../../../shared/desktop/agentKinds'
import type { UsageAmount, UsageFolder, UsageModel, UsageSummary, UsageTokenCategory, UsageUnavailableHost } from '../../../shared/desktop/usage'
import type { AllowanceProvider, AllowanceReading, AllowanceWindow } from '../../../shared/usage/allowance'
import { plural } from '../app/plural'

export type UsageUnit = AppearanceSettings['usageUnit']

const NOT_AVAILABLE = 'Not available'
/** The agent whose report holds the allowances, by the app's name for it and its own. */
const OMP = 'Skitarii (OMP)'
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
/** A reading older than this names its age and is dimmed. */
const STALE_AFTER_MS = 15 * MINUTE_MS

const integers = new Intl.NumberFormat('en-US')
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const calendarDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const resetMoment = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function dollarsText(value: number | null): string {
  if (value === null) return NOT_AVAILABLE
  return value > 0 && value < 0.005 ? '<$0.01' : dollars.format(value)
}

function measure(amount: UsageAmount, unit: UsageUnit): number | null {
  return unit === 'usd' ? amount.estimateUsd : amount.tokens.total.value
}

/** An amount in the chosen unit: `$1.20`, `<$0.01`, `48,200 tokens` or `Not available`. */
export function amountText(amount: UsageAmount, unit: UsageUnit): string {
  if (unit === 'usd') return dollarsText(amount.estimateUsd)
  const { value } = amount.tokens.total
  return value === null ? NOT_AVAILABLE : `${integers.format(value)} ${value === 1 ? 'token' : 'tokens'}`
}

/** What a partial amount leaves out, for a row; null when it covers every record or there is no amount to qualify. */
export function coverageText(amount: UsageAmount, unit: UsageUnit): string | null {
  if (measure(amount, unit) === null) return null
  const covered = unit === 'usd' ? amount.pricedRecords : amount.tokens.total.reported
  if (covered >= amount.records) return null
  const coverage = `covers ${covered} of ${plural(amount.records, 'record')}`
  return unit === 'usd' ? coverage : `${coverage}, reported categories only`
}

/** The sentence under the period's total: what the figure is and, when it is partial, what it covers. */
export function totalNote(amount: UsageAmount, unit: UsageUnit): string {
  const coverage = coverageText(amount, unit)
  if (unit === 'tokens') {
    if (amount.tokens.total.value === null) return 'No record reported a total.'
    return coverage === null ? `From ${plural(amount.records, 'record')}.` : `This total ${coverage}.`
  }
  if (amount.estimateUsd === null) return `No price is known for ${amount.records === 1 ? 'the record' : `any of the ${amount.records} records`}.`
  return coverage === null ? 'A pay-as-you-go estimate, not a bill.' : `This total ${coverage}. It is a pay-as-you-go estimate, not a bill.`
}

const CATEGORY_LABELS: readonly [Exclude<UsageTokenCategory, 'total'>, string][] = [
  ['input', 'Input'],
  ['cachedInput', 'Cached input'],
  ['cacheWrite', 'Cache write'],
  ['output', 'Output'],
  ['reasoning', 'Reasoning']
]

interface CategoryRow {
  label: string
  value: string
  /** How many records reported the category, when not all did. */
  note: string | null
}

/** The token categories as the providers reported them, each on its own. */
export function categoryRows(amount: UsageAmount): CategoryRow[] {
  return CATEGORY_LABELS.map(([category, label]) => {
    const { value, reported } = amount.tokens[category]
    const partial = value !== null && reported < amount.records
    return { label, value: value === null ? NOT_AVAILABLE : integers.format(value), note: partial ? `from ${reported} of ${plural(amount.records, 'record')}` : null }
  })
}

/** A `YYYY-MM-DD` day as `Jan 2`. The day is already local to the computer, so no time zone moves it. */
function dayText(day: string): string {
  return calendarDay.format(Date.parse(`${day}T00:00:00Z`))
}

/** The days a summary covers, such as `Dec 27 – Jan 2`. */
export function rangeText({ firstDay, lastDay }: Pick<UsageSummary, 'firstDay' | 'lastDay'>): string {
  return firstDay === lastDay ? dayText(firstDay) : `${dayText(firstDay)} – ${dayText(lastDay)}`
}

interface DayRow {
  day: string
  label: string
  /** The amount, or "No activity" for a day without records, which is not zero usage. */
  value: string
  note: string | null
  /** The bar's height, as a percentage of the largest day; 0 without an amount. */
  percent: number
}

function everyDay(firstDay: string, lastDay: string): string[] {
  const days: string[] = []
  const last = Date.parse(`${lastDay}T00:00:00Z`)
  for (let at = Date.parse(`${firstDay}T00:00:00Z`); at <= last; at += DAY_MS) days.push(new Date(at).toISOString().slice(0, 10))
  return days
}

/** Every calendar day of the period, the ones the summary leaves out included. */
export function dayRows(summary: Pick<UsageSummary, 'firstDay' | 'lastDay' | 'byDay'>, unit: UsageUnit): DayRow[] {
  const amounts = new Map(summary.byDay.map(({ day, amount }) => [day, amount]))
  const largest = Math.max(0, ...summary.byDay.map(({ amount }) => measure(amount, unit) ?? 0))
  return everyDay(summary.firstDay, summary.lastDay).map((day) => {
    const amount = amounts.get(day)
    const label = dayText(day)
    if (amount === undefined) return { day, label, value: 'No activity', note: null, percent: 0 }
    const percent = largest === 0 ? 0 : ((measure(amount, unit) ?? 0) / largest) * 100
    return { day, label, value: amountText(amount, unit), note: coverageText(amount, unit), percent }
  })
}

/** Largest first in the chosen unit; the ones without an amount last, otherwise in the order given. */
export function largestFirst<T extends { amount: UsageAmount }>(rows: readonly T[], unit: UsageUnit): T[] {
  const size = (row: T): number => measure(row.amount, unit) ?? -1
  return [...rows].sort((a, b) => size(b) - size(a))
}

/** A model as a row names it, with the agent that ran it. */
export function modelName({ host, model }: Pick<UsageModel, 'host' | 'model'>): { agent: string; model: string } {
  return { agent: host === 'custom' ? 'Custom agent' : AGENT_DEFINITIONS[host].displayName, model: model ?? 'Model not named' }
}

/** The tracked folder whose epics can be opened; null for "No folder" and for an untracked folder, which is named by its path. */
export function openableFolder({ folder, name }: Pick<UsageFolder, 'folder' | 'name'>): string | null {
  return name === folder ? null : folder
}

const UNAVAILABLE_HOSTS: Record<UsageUnavailableHost, { name: string; many: boolean }> = {
  cursor: { name: 'Cursor Agent', many: false },
  autonomous: { name: 'Autonomous', many: false },
  codex_terminal: { name: 'Codex terminal chats', many: true }
}

/** "Cursor Agent and Codex terminal chats do not report usage."; null when every connected agent does. */
export function unavailableHostsText(hosts: readonly UsageUnavailableHost[]): string | null {
  if (hosts.length === 0) return null
  const names = new Intl.ListFormat('en-US').format(hosts.map((host) => UNAVAILABLE_HOSTS[host].name))
  const many = hosts.length > 1 || hosts.some((host) => UNAVAILABLE_HOSTS[host].many)
  return `${names} ${many ? 'do' : 'does'} not report usage.`
}

export interface MeterView {
  id: string
  label: string
  /** Whole percent of the window left, 0 to 100. */
  left: number
  /** Below 50% left is `low`, below 20% is `critical`. */
  level: 'ok' | 'low' | 'critical'
  levelText: string | null
  /** Used more than an even pace to the reset allows; null when the reset or the window's length is unknown. */
  ahead: boolean | null
  paceText: string | null
  resetText: string
  /** `as of 3h ago` once the reading is over 15 minutes old. */
  ageText: string | null
}

function levelOf(left: number): Pick<MeterView, 'level' | 'levelText'> {
  if (left < 20) return { level: 'critical', levelText: 'Very low' }
  return left < 50 ? { level: 'low', levelText: 'Low' } : { level: 'ok', levelText: null }
}

/** Compared at the time of the reading: how much was used later is not known. */
function aheadOfPace({ usedFraction, resetsAt, durationMs, measuredAt }: AllowanceWindow): boolean | null {
  if (resetsAt === undefined || durationMs === undefined || durationMs <= 0) return null
  return usedFraction > 1 - (resetsAt - measuredAt) / durationMs
}

function spanText(ms: number): string {
  if (ms >= 2 * DAY_MS) return `${Math.floor(ms / DAY_MS)}d`
  return ms >= HOUR_MS ? `${Math.floor(ms / HOUR_MS)}h` : `${Math.max(1, Math.floor(ms / MINUTE_MS))}m`
}

function resetText(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined) return 'Reset time not reported'
  const moment = resetMoment.format(resetsAt)
  return resetsAt > now ? `Resets ${moment}, in ${spanText(resetsAt - now)}` : `Reset ${moment}`
}

const PACE_TEXT = { ahead: 'Ahead of an even pace', within: 'Within an even pace' } as const

/** One allowance window as its meter shows it at `now`. */
export function meterView(window: AllowanceWindow, now: number): MeterView {
  const left = Math.round((1 - window.usedFraction) * 100)
  const ahead = aheadOfPace(window)
  const age = now - window.measuredAt
  return {
    id: window.id,
    label: window.label,
    left,
    ...levelOf(left),
    ahead,
    paceText: ahead === null ? null : PACE_TEXT[ahead ? 'ahead' : 'within'],
    resetText: resetText(window.resetsAt, now),
    ageText: age > STALE_AFTER_MS ? `as of ${spanText(age)} ago` : null
  }
}

interface AccountView {
  key: string
  /** Named only when the provider has more than one reading. */
  account: string | null
  plan: string | null
  meters: MeterView[]
  /** Why there is no meter; null when there is one. */
  reason: string | null
}

export interface ProviderCard {
  provider: AllowanceProvider
  name: string
  accounts: AccountView[]
  /** Why the provider has no reading at all; null when it has one. */
  reason: string | null
}

const PROVIDERS: readonly { provider: AllowanceProvider; name: string }[] = [
  { provider: 'claude', name: 'Claude' },
  { provider: 'codex', name: 'Codex' }
]

/** The readings of one account: a report and a live chat may each hold some of its windows. */
function accountView(readings: AllowanceReading[], provider: string, named: boolean, now: number): AccountView {
  const { account } = readings[0]!
  const meters = readings
    .filter((reading) => reading.status === 'ok')
    .flatMap((reading) => reading.windows.map((window) => meterView(window, now)))
  const source = readings.some((reading) => reading.source === 'omp_usage') ? OMP : `The last ${provider} GUI chat`
  return {
    key: account,
    account: named ? account : null,
    plan: readings.find((reading) => reading.plan !== undefined)?.plan ?? null,
    meters,
    reason: meters.length === 0 ? `${source} reported no allowance window for this account.` : null
  }
}

/** One card per provider, in a fixed order, with its accounts' meters or the reason there are none. */
export function providerCards(readings: readonly AllowanceReading[], now: number): ProviderCard[] {
  return PROVIDERS.map(({ provider, name }) => {
    const own = readings.filter((reading) => reading.provider === provider)
    const accounts = [...new Set(own.map((reading) => reading.account))].map((account) => own.filter((reading) => reading.account === account))
    return {
      provider,
      name,
      accounts: accounts.map((readings) => accountView(readings, name, own.length > 1, now)),
      reason: own.length === 0 ? `No current reading. Sign in to ${OMP} to read allowances. They are also reported while a ${name} GUI chat runs.` : null
    }
  })
}
