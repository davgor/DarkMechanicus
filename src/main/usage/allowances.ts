import { parseJson, type Db } from '../../core/db/database'
import type { AllowanceReading } from '../../shared/usage/allowance'
import { ompAllowances } from './allowanceSources'

const KEY = 'usageAllowances'
/** The `omp usage` CLI runs at most this often unless forced. */
export const OMP_REFRESH_INTERVAL_MS = 5 * 60_000

interface Stored {
  /** Epoch ms of the last `omp usage` run, successful or not. */
  ompCheckedAt: number
  readings: AllowanceReading[]
}

export interface AllowanceDeps {
  db: Db
  /** Runs `omp usage --json` and returns its parsed document. */
  readOmpUsage: () => Promise<unknown>
  now?: () => number
}

export interface Allowances {
  /** Runs the `omp` report unless one ran within the interval (or `force`). */
  refresh(options?: { force?: boolean }): Promise<void>
  /** Merges one CLI reading (from a live session event) into the stored windows. */
  ingest(reading: AllowanceReading): void
  /** Windows still in effect, each with its own `measuredAt`. A window past its reset is dropped. */
  read(): AllowanceReading[]
}

/** Keeps the last reported allowance windows in `app_meta`, so they survive restarts with their age. */
export function createAllowances(deps: AllowanceDeps): Allowances {
  const now = deps.now ?? Date.now
  const row = deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', KEY)
  let state = parseJson<Stored>(row?.value, { ompCheckedAt: 0, readings: [] })

  function save(): void {
    deps.db.run(
      'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      KEY, JSON.stringify(state)
    )
  }

  function merge(readings: AllowanceReading[]): void {
    const byProvider = new Map(state.readings.map((reading) => [reading.provider, reading]))
    for (const reading of readings) {
      const existing = byProvider.get(reading.provider)
      const windows = new Map((existing?.windows ?? []).map((window) => [window.id, window]))
      for (const window of reading.windows) windows.set(window.id, window)
      byProvider.set(reading.provider, { provider: reading.provider, source: reading.source, windows: [...windows.values()] })
    }
    state = { ...state, readings: [...byProvider.values()] }
  }

  return {
    async refresh(options = {}) {
      if (!options.force && now() - state.ompCheckedAt < OMP_REFRESH_INTERVAL_MS) return
      state = { ...state, ompCheckedAt: now() }
      save()
      merge(ompAllowances(await deps.readOmpUsage()))
      save()
    },
    ingest(reading) {
      merge([reading])
      save()
    },
    read() {
      const at = now()
      return state.readings.flatMap((reading): AllowanceReading[] => {
        const windows = reading.windows.filter((window) => window.resetsAt > at)
        return windows.length > 0 ? [{ ...reading, windows }] : []
      })
    }
  }
}
