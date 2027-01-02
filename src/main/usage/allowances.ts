import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import type { Db } from '../../core/db/database'
import type { AllowanceReading, AllowanceWindow } from '../../shared/usage/allowance'
import { ompAllowances } from './allowanceSources'

const KEY = 'usageAllowances'
/** The `omp usage` CLI runs at most this often unless forced. */
const OMP_REFRESH_INTERVAL_MS = 5 * 60_000

const windowSchema = z.object({
  id: z.string(),
  label: z.string(),
  usedFraction: z.number().min(0).max(1),
  resetsAt: z.number().optional(),
  durationMs: z.number().optional(),
  measuredAt: z.number()
})
const readingSchema = z.object({
  provider: z.enum(['claude', 'codex']),
  account: z.string(),
  plan: z.string().optional(),
  source: z.enum(['omp_usage', 'codex_stream', 'claude_stream']),
  status: z.enum(['ok', 'unavailable']),
  measuredAt: z.number(),
  windows: z.array(windowSchema)
})
const storedSchema = z.object({ ompCheckedAt: z.number(), readings: z.array(readingSchema) })
type Stored = z.infer<typeof storedSchema>

interface AllowanceDeps {
  db: Db
  /** Runs `omp usage --json` and returns its parsed document; null when the CLI is not connected or its run failed. */
  readOmpUsage: () => Promise<unknown>
  /** Records one line when the `omp usage` run, a save or a listener fails. Never carries report content. */
  log: (message: string) => void
  now?: () => number
}

export interface Allowances {
  /** Runs the `omp` report unless one ran within the interval (or `force`). Shares a run already in flight. Resolves to whether a report came in; never rejects. */
  refresh(options?: { force?: boolean }): Promise<boolean>
  /** Merges one live CLI reading into the stored windows of its own source. */
  ingest(reading: AllowanceReading): void
  /** Calls `listener` after different readings are stored. Returns the function that removes it. */
  onChanged(listener: () => void): () => void
  /** Windows still in effect. A window past its reset is dropped; a window two sources report shows once, from the newer report. */
  read(): AllowanceReading[]
}

function emptyState(): Stored {
  return { ompCheckedAt: 0, readings: [] }
}

/** The stored state, or an empty one when it is absent or does not match its schema. */
function loadState(text: string | null | undefined): Stored {
  if (!text) return emptyState()
  try {
    const parsed = storedSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : emptyState()
  } catch {
    return emptyState()
  }
}

function keyOf(reading: Pick<AllowanceReading, 'provider' | 'account' | 'source'>): string {
  return `${reading.provider}|${reading.account}|${reading.source}`
}

/** A sparse window keeps its reset while that is still in effect at the new measurement, and its duration always. */
function mergeWindow(previous: AllowanceWindow | undefined, window: AllowanceWindow, measuredAt: number): AllowanceWindow {
  const carried = previous?.resetsAt !== undefined && previous.resetsAt > measuredAt ? previous.resetsAt : undefined
  return { ...window, resetsAt: window.resetsAt ?? carried, durationMs: window.durationMs ?? previous?.durationMs }
}

/** Merges one live reading into the held ones. A sparse update keeps the window fields it leaves out. */
function mergeReading(held: Stored['readings'], reading: AllowanceReading): Stored['readings'] {
  const key = keyOf(reading)
  const existing = held.find((item) => keyOf(item) === key)
  const windows = new Map((existing?.windows ?? []).map((window) => [window.id, window]))
  for (const window of reading.windows) windows.set(window.id, mergeWindow(windows.get(window.id), window, reading.measuredAt))
  const next: Stored['readings'][number] = {
    provider: reading.provider,
    account: reading.account,
    plan: reading.plan ?? existing?.plan,
    source: reading.source,
    status: reading.status,
    measuredAt: reading.measuredAt,
    windows: [...windows.values()]
  }
  return [...held.filter((item) => keyOf(item) !== key), next]
}

const CURRENT_SESSION = 'Current session'

/** Providers whose `omp usage` report holds two or more accounts. */
function multiAccountProviders(held: Stored['readings']): Set<string> {
  const accounts = new Map<string, Set<string>>()
  for (const reading of held) {
    if (reading.source !== 'omp_usage') continue
    accounts.set(reading.provider, (accounts.get(reading.provider) ?? new Set<string>()).add(reading.account))
  }
  return new Set([...accounts].filter(([, names]) => names.size > 1).map(([provider]) => provider))
}

/** The windows still in effect at `at`, each shown once, from the source that measured it last. A live stream beside several OMP accounts is labelled as the current session. */
function liveReadings(held: Stored['readings'], at: number): AllowanceReading[] {
  const multi = multiAccountProviders(held)
  const live = held.map((stored) => {
    const reading = stored.source !== 'omp_usage' && multi.has(stored.provider) ? { ...stored, account: CURRENT_SESSION } : stored
    return { ...reading, windows: reading.windows.filter((window) => window.resetsAt === undefined || window.resetsAt > at) }
  })
  const newest = new Map<string, { source: string; measuredAt: number }>()
  for (const reading of live) {
    for (const window of reading.windows) {
      const key = `${reading.provider}|${reading.account}|${window.id}`
      const previous = newest.get(key)
      if (!previous || window.measuredAt > previous.measuredAt) newest.set(key, { source: reading.source, measuredAt: window.measuredAt })
    }
  }
  return live.flatMap((reading): AllowanceReading[] => {
    const windows = reading.windows.filter((window) => newest.get(`${reading.provider}|${reading.account}|${window.id}`)?.source === reading.source)
    if (windows.length === 0 && reading.status === 'ok') return []
    return [{ ...reading, windows }]
  })
}

/** The listeners of the stored readings: `stored` calls each of them when the readings differ from the last stored ones. */
function createChanges(initial: Stored['readings'], log: AllowanceDeps['log']) {
  let last = initial
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    stored(readings: Stored['readings']): void {
      if (isDeepStrictEqual(readings, last)) return
      last = readings
      for (const listener of listeners) {
        try {
          listener()
        } catch {
          log('an allowance listener failed')
        }
      }
    }
  }
}

/** The readings of one `omp usage` run; null when it failed or gave no report. */
async function runReadings({ readOmpUsage, log }: AllowanceDeps): Promise<AllowanceReading[] | null> {
  try {
    return ompAllowances(await readOmpUsage())
  } catch {
    log('omp usage run failed; kept the previous allowance readings')
    return null
  }
}

/** Keeps the last reported allowance windows in `app_meta`, so they survive restarts with their age. */
export function createAllowances(deps: AllowanceDeps): Allowances {
  const now = deps.now ?? Date.now
  let state = loadState(deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', KEY)?.value)
  let inFlight: Promise<boolean> | null = null
  const changes = createChanges(state.readings, deps.log)

  function save(): void {
    try {
      deps.db.run(
        'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        KEY, JSON.stringify(state)
      )
    } catch {
      deps.log('allowance readings were not saved')
      return
    }
    changes.stored(state.readings)
  }

  async function runOmp(): Promise<boolean> {
    const readings = await runReadings(deps)
    if (readings === null) return false
    state = { ...state, readings: [...state.readings.filter((reading) => reading.source !== 'omp_usage'), ...readings] }
    save()
    return true
  }

  return {
    refresh(options = {}) {
      if (inFlight) return inFlight
      if (!options.force && now() - state.ompCheckedAt < OMP_REFRESH_INTERVAL_MS) return Promise.resolve(false)
      state = { ...state, ompCheckedAt: now() }
      save()
      inFlight = runOmp().finally(() => { inFlight = null })
      return inFlight
    },
    ingest(reading) {
      state = { ...state, readings: mergeReading(state.readings, reading) }
      save()
    },
    onChanged: changes.subscribe,
    read() {
      return liveReadings(state.readings, now())
    }
  }
}
