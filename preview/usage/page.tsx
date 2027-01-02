import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/jitlessZod'
import '../../src/renderer/src/styles.css'
import './preview.css'
import { FakeDm } from '../../src/renderer/src/__mocks__/fakeDm'
import { usageAmount } from '../../src/renderer/src/__mocks__/idleUsage'
import { browserScheduler } from '../../src/renderer/src/app/scheduler'
import { ToastProvider } from '../../src/renderer/src/app/toasts'
import { ClockContext } from '../../src/renderer/src/epic/clock'
import { AppearanceProvider } from '../../src/renderer/src/settings/appearance'
import { SettingsView } from '../../src/renderer/src/settings/SettingsView'
import type { UsageAmount, UsageDay, UsageSummary } from '../../src/shared/desktop/usage'
import type { AllowanceReading } from '../../src/shared/usage/allowance'

/**
 * Settings → Usage over a fake `window.dm` with invented usage, for screenshots, scrolled to the Usage section. `?state=`
 * picks the state, which the page reaches with real DOM clicks before it sets `data-ready` on `#root`: `dollars` and
 * `tokens` are the two units, `folder` has the largest folder open on its epics, `meters` has one reading from 3 hours
 * ago and a focused meter showing its reset, `no-reading` has a provider that reported nothing, `failed` is a re-read
 * that failed over kept data, and `empty` a period without records.
 */
const state = new URLSearchParams(window.location.search).get('state') ?? 'dollars'
const NOW = new Date(2027, 0, 2, 15, 0).getTime()
const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Claude reports no total in some records and no reasoning at all; Codex reports no cache write. */
function claude(records: number, dollars: number): UsageAmount {
  const unit = dollars * 9_000
  return usageAmount({
    records, estimateUsd: dollars, tokens: { input: Math.round(unit * 0.2), cachedInput: Math.round(unit * 14), cacheWrite: Math.round(unit * 1.1), output: Math.round(unit * 0.7), total: Math.round(unit * 16) }
  })
}

const ledger = claude(212, 61.48)
const windowUx = claude(96, 22.07)
const chats = claude(41, 6.315)
const alpha = claude(349, 89.865)
const beta = usageAmount({ records: 58, estimateUsd: 7.42, pricedRecords: 31, tokens: { input: 2_410_332, cachedInput: 1_988_004, output: 96_120, reasoning: 41_007, total: 2_506_452 } })
const old = usageAmount({ records: 12, tokens: { input: 88_210, output: 4_118, total: 92_328 }, reported: { total: 9 } })
const none = usageAmount({ records: 1, estimateUsd: 0.0021, tokens: { input: 310, output: 22, total: 332 } })
const total = usageAmount({
  records: 420, estimateUsd: 97.2871, pricedRecords: 381,
  tokens: { input: 2_660_609, cachedInput: 13_310_994, cacheWrite: 889_664, output: 666_410, reasoning: 41_007, total: 15_539_672 },
  reported: { cacheWrite: 349, cachedInput: 407, reasoning: 58, total: 417 }
})

const day = (date: string, records: number, dollars: number): UsageDay => ({ day: date, amount: claude(records, dollars) })
const summary: UsageSummary = {
  period: '7d', firstDay: '2026-12-27', lastDay: '2027-01-02', total,
  byDay: [day('2026-12-27', 22, 4.1), day('2026-12-28', 71, 18.92), day('2026-12-29', 104, 31.4), { day: '2026-12-30', amount: old }, day('2027-01-01', 88, 14.3671), day('2027-01-02', 123, 28.5)],
  byFolder: [
    { folder: '/home/u/code/alpha', name: 'alpha', amount: alpha, byEpic: [
      { epicId: 'ep_1', title: 'Usage: one ledger of tokens and cost across chats and runs', amount: ledger },
      { epicId: 'ep_2', title: 'Window UX', amount: windowUx },
      { epicId: null, title: 'Chats and cards', amount: chats }
    ] },
    { folder: '/home/u/code/beta-service', name: 'beta-service', amount: beta, byEpic: [{ epicId: 'ep_3', title: 'Move the job queue to SQLite', amount: beta }] },
    { folder: '/home/u/archive/2025/prototype-importer', name: '/home/u/archive/2025/prototype-importer', amount: old, byEpic: [{ epicId: null, title: 'Chats and cards', amount: old }] },
    { folder: null, name: 'No folder', amount: none, byEpic: [{ epicId: null, title: 'Chats and cards', amount: none }] }
  ],
  byModel: [
    { host: 'claude', model: 'claude-opus-5', amount: claude(301, 82.1) },
    { host: 'claude', model: 'claude-haiku-5', amount: claude(48, 7.765) },
    { host: 'codex', model: 'gpt-6-codex', amount: beta },
    { host: 'omp', model: null, amount: old },
    { host: 'custom', model: 'local-llama', amount: none }
  ],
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
  refreshAllowances: async () => ({ ok: true, data: [claudeReading, codexReading] }),
  onChanged: (listener) => {
    changed = listener
    return () => undefined
  }
}
window.dm = dm

// The preview's ES2022 lib predates Promise.withResolvers, so the executor form stays here.
const tick = (ms = 200): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** Real DOM clicks to reach the state. */
async function drive(): Promise<void> {
  await document.fonts.ready
  await tick(400)
  if (state === 'tokens') document.querySelector<HTMLInputElement>('.usage-units input')?.click()
  if (state === 'folder') document.querySelector<HTMLElement>('.usage-folder > summary')?.click()
  if (state === 'failed') changed()
  await tick()
  document.querySelector('[aria-labelledby="settings-usage"]')?.scrollIntoView({ block: 'start' })
  if (state === 'meters') document.querySelector<HTMLElement>('.usage-meter[data-stale]')?.focus()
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
            <SettingsView onOpenEpic={() => undefined} />
          </main>
        </div>
      </ClockContext.Provider>
    </AppearanceProvider>
  </ToastProvider>
)
void drive()
