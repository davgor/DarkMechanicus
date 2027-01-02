import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/jitlessZod'
import { FakeDm } from '../../src/renderer/src/__mocks__/fakeDm'
import { usageAmount } from '../../src/renderer/src/__mocks__/idleUsage'
import { browserScheduler } from '../../src/renderer/src/app/scheduler'
import { ToastProvider } from '../../src/renderer/src/app/toasts'
import { ClockContext } from '../../src/renderer/src/epic/clock'
import { KeyboardProvider } from '../../src/renderer/src/keyboard/KeyboardProvider'
import { AppearanceProvider } from '../../src/renderer/src/settings/appearance'
import { SettingsView } from '../../src/renderer/src/settings/SettingsView'
import {
  USAGE_TOKEN_CATEGORIES,
  type UsageAmount,
  type UsageFolder,
  type UsageModel,
  type UsageSummary,
  type UsageTokenCategory
} from '../../src/shared/desktop/usage'
import type { AllowanceReading } from '../../src/shared/usage/allowance'
// After the components, as in the app's main.tsx: at equal specificity styles.css wins over a component's own CSS.
import '../../src/renderer/src/styles.css'
import './preview.css'

/**
 * Settings → Usage over a fake `window.dm` with invented usage, for screenshots, scrolled to the Usage section. `?state=`
 * picks the state, which the page reaches with real DOM clicks before it sets `data-ready` on `#root`: `dollars` and
 * `tokens` are the two units, `days` has the Daily values open, in tokens, over records none of which reported reasoning,
 * `folder` has the largest folder open on its epics, `meters` has one reading from 3 hours
 * ago and a focused meter showing its reset, `no-reading` has a provider that reported nothing, `failed` is a re-read
 * that failed over kept data, `refresh-failed` a Refresh that failed over the kept readings, and `empty` a period without
 * records.
 */
const state = new URLSearchParams(window.location.search).get('state') ?? 'dollars'
const NOW = new Date(2027, 0, 2, 15, 0).getTime()
const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Claude reports no reasoning tokens. */
function claude(records: number, dollars: number): UsageAmount {
  const unit = dollars * 9_000
  const [input, cachedInput, cacheWrite, output] = [0.2, 14, 1.1, 0.7].map((share) => Math.round(unit * share)) as [number, number, number, number]
  return usageAmount({ records, estimateUsd: dollars, tokens: { input, cachedInput, cacheWrite, output, total: input + cachedInput + cacheWrite + output } })
}

/** Codex counts cached input inside input, reports no cache write, and here ran a model without a price in some records. */
function codex(priced: Pick<UsageAmount, 'records' | 'pricedRecords' | 'estimateUsd'>, input: number, output: number): UsageAmount {
  const tokens = { input, cachedInput: Math.round(input * 0.82), output, reasoning: Math.round(output * 0.4), total: input + output }
  return usageAmount({ ...priced, tokens })
}

interface Work {
  day: string
  folder: string | null
  epic: string | null
  host: UsageModel['host']
  model: string | null
  amount: UsageAmount
}

const ALPHA = '/home/u/code/alpha'
const BETA = '/home/u/code/beta-service'
const OLD = '/home/u/archive/2025/prototype-importer'
const opus = { folder: ALPHA, host: 'claude', model: 'claude-opus-5' } as const
const haiku = { folder: ALPHA, epic: null, host: 'claude', model: 'claude-haiku-5' } as const
const queue = { folder: BETA, epic: 'ep_3', host: 'codex', model: 'gpt-6-codex' } as const

/** The period's work. Every figure on the page is a sum over it, so the days, folders and models each add up to the total. */
const everyWork: Work[] = [
  { ...opus, day: '2026-12-27', epic: 'ep_1', amount: claude(22, 4.1) },
  { ...opus, day: '2026-12-28', epic: 'ep_1', amount: claude(51, 14.2) },
  { ...opus, day: '2026-12-28', epic: 'ep_2', amount: claude(20, 4.72) },
  { ...opus, day: '2026-12-29', epic: 'ep_1', amount: claude(62, 20.9) },
  { ...opus, day: '2026-12-29', epic: 'ep_2', amount: claude(28, 7.4) },
  { ...queue, day: '2026-12-29', amount: codex({ records: 33, pricedRecords: 20, estimateUsd: 4.87 }, 1_502_118, 61_904) },
  { day: '2026-12-30', folder: OLD, epic: null, host: 'omp', model: null, amount: usageAmount({ records: 12, tokens: { input: 88_210, output: 4_118, total: 71_306 }, reported: { total: 9 } }) },
  { ...opus, day: '2027-01-01', epic: 'ep_1', amount: claude(40, 11.6) },
  { ...haiku, day: '2027-01-01', amount: claude(18, 2.1) },
  { ...queue, day: '2027-01-01', amount: codex({ records: 25, pricedRecords: 11, estimateUsd: 2.55 }, 908_214, 34_216) },
  { ...opus, day: '2027-01-02', epic: 'ep_1', amount: claude(37, 10.68) },
  { ...opus, day: '2027-01-02', epic: 'ep_2', amount: claude(48, 9.95) },
  { ...haiku, day: '2027-01-02', amount: claude(23, 4.215) },
  { day: '2027-01-02', folder: null, epic: null, host: 'custom', model: 'local-llama', amount: usageAmount({ estimateUsd: 0.0021, tokens: { input: 310, output: 22, total: 332 } }) }
]
// Only Codex reports reasoning: without it, that is a category nobody reported.
const work = state === 'days' ? everyWork.filter(({ host }) => host !== 'codex') : everyWork

const known = (values: (number | null)[]): number[] => values.filter((value) => value !== null)
const plus = (values: number[]): number => values.reduce((sum, value) => sum + value, 0)
/** Null when nobody reported a value, as in the real summary. */
const plusKnown = (values: (number | null)[]): number | null => (known(values).length === 0 ? null : plus(known(values)))

function amountOf(part: (item: Work) => boolean): UsageAmount {
  const amounts = work.filter(part).map(({ amount }) => amount)
  const category = (name: UsageTokenCategory) =>
    ({ value: plusKnown(amounts.map(({ tokens }) => tokens[name].value)), reported: plus(amounts.map(({ tokens }) => tokens[name].reported)) })
  return {
    records: plus(amounts.map(({ records }) => records)),
    estimateUsd: plusKnown(amounts.map(({ estimateUsd }) => estimateUsd)),
    pricedRecords: plus(amounts.map(({ pricedRecords }) => pricedRecords)),
    priceSources: [...new Set(amounts.flatMap(({ priceSources }) => priceSources))],
    tokens: Object.fromEntries(USAGE_TOKEN_CATEGORIES.map((name) => [name, category(name)])) as UsageAmount['tokens']
  }
}

const EPICS: Record<string, string> = { ep_1: 'Usage: one ledger of tokens and cost across chats and runs, with plan allowances and daily values', ep_2: 'Window UX', ep_3: 'Move the job queue to SQLite' }
/** The values of one field that the work has, each once, in its order. */
const distinct = <K extends keyof Work>(key: K, of = work): Work[K][] => [...new Set(of.map((item) => item[key]))]

function folderOf(folder: string | null, name: string): UsageFolder {
  const byEpic = distinct('epic', work.filter((item) => item.folder === folder)).map((epicId) => ({
    epicId, title: epicId === null ? 'Chats and cards' : EPICS[epicId]!, amount: amountOf((item) => item.folder === folder && item.epic === epicId)
  }))
  return { folder, name, amount: amountOf((item) => item.folder === folder), byEpic }
}

const FOLDER_NAMES = new Map<string | null, string>([[ALPHA, 'alpha'], [BETA, 'beta-service'], [OLD, OLD], [null, 'No folder']])
const summary: UsageSummary = {
  period: '7d', firstDay: '2026-12-27', lastDay: '2027-01-02', total: amountOf(() => true),
  byDay: distinct('day').map((day) => ({ day, amount: amountOf((item) => item.day === day) })),
  byFolder: distinct('folder').map((folder) => folderOf(folder, FOLDER_NAMES.get(folder)!)),
  byModel: distinct('model').map((model) => ({ host: work.find((item) => item.model === model)!.host, model, amount: amountOf((item) => item.model === model) })),
  unavailableHosts: ['cursor', 'codex_terminal']
}
const empty: UsageSummary = { ...summary, total: usageAmount({ records: 0 }), byDay: [], byFolder: [], byModel: [] }

const claudeReading: AllowanceReading = {
  provider: 'claude', account: 'Account 1', plan: 'max', source: 'omp_usage', status: 'ok', measuredAt: NOW - 60_000,
  windows: [
    { id: 'anthropic:5h', label: 'Claude 5 Hour', usedFraction: 0.22, durationMs: 5 * HOUR, resetsAt: NOW + 2 * HOUR, measuredAt: NOW - 60_000 },
    { id: 'anthropic:7d', label: 'Claude 7 Day', usedFraction: 0.86, durationMs: 7 * DAY, resetsAt: NOW + 2 * DAY, measuredAt: NOW - 60_000 }
  ]
}
const codexReading: AllowanceReading = {
  provider: 'codex', account: 'Account 1', plan: 'pro', source: 'codex_stream', status: 'ok', measuredAt: NOW - 3 * HOUR,
  windows: [{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0.7, durationMs: 7 * DAY, resetsAt: NOW + 3.5 * DAY - 3 * HOUR, measuredAt: NOW - 3 * HOUR }]
}

const dm = new FakeDm()
let changed = (): void => undefined
let reads = 0
dm.usage = {
  summary: async () => {
    reads += 1
    if (state === 'failed' && reads > 1) return { ok: false, error: { code: 'internal', message: 'The usage database is busy.' } }
    return { ok: true, data: state === 'empty' ? empty : summary }
  },
  allowances: async () => ({ ok: true, data: state === 'no-reading' ? [claudeReading] : [claudeReading, codexReading] }),
  refreshAllowances: async () =>
    state === 'refresh-failed'
      ? { ok: false, error: { code: 'operation_unavailable', message: 'Skitarii (OMP) gave no allowance report. Check that it is connected and signed in.' } }
      : { ok: true, data: [claudeReading, codexReading] },
  onChanged: (listener) => {
    changed = listener
    return () => undefined
  }
}
window.dm = dm

// The preview's ES2022 lib predates Promise.withResolvers, so the executor form stays here.
const tick = (ms = 200): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

const click = (selector: string): void => document.querySelector<HTMLElement>(selector)?.click()

/** Real DOM clicks to reach the state. */
function reachState(): void {
  if (state === 'tokens' || state === 'days') click('.usage-units input')
  if (state === 'days') click('.usage-details:has(.usage-table) > summary')
  if (state === 'folder') click('.usage-folder > summary')
  if (state === 'failed') changed()
  if (state === 'refresh-failed') click('.usage-allowances-head button')
}

async function drive(): Promise<void> {
  await document.fonts.ready
  await tick(400)
  reachState()
  await tick()
  document.querySelector('[aria-labelledby="settings-usage"]')?.scrollIntoView({ block: 'start' })
  if (state === 'meters') document.querySelector<HTMLElement>('.usage-meter:has(.usage-age)')?.focus()
  await tick()
  document.getElementById('root')?.setAttribute('data-ready', state)
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <ToastProvider scheduler={browserScheduler}>
    <AppearanceProvider>
      <ClockContext.Provider value={{ now: () => NOW, subscribe: () => () => undefined }}>
        <div className="app-shell">
          <div className="preview-sidebar" />
          <main className="app-main" aria-label="Workspace">
            <KeyboardProvider><SettingsView onOpenEpic={() => undefined} /></KeyboardProvider>
          </main>
        </div>
      </ClockContext.Provider>
    </AppearanceProvider>
  </ToastProvider>
)
void drive()
