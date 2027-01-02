/** A provider whose plan allowance the app shows. */
export type AllowanceProvider = 'claude' | 'codex'

/** Where a reading came from: the `omp usage --json` report, or a live Codex or Claude session event. */
type AllowanceSource = 'omp_usage' | 'codex_stream' | 'claude_stream'

/** One allowance window as a CLI reported it. A missing usage figure drops the window; a missing reset or duration is left out, never guessed. */
export interface AllowanceWindow {
  /**
   * Stable id, e.g. `anthropic:7d` or `openai-codex:7d`, shared by every source of a main window. OMP derives an extra
   * Codex limit's id from its name or feature. No recorded session shows that it matches the live session's limit id,
   * so the two are kept apart and such a limit can show twice.
   */
  id: string
  /** The name shown to the person, e.g. `Claude 7 Day`. */
  label: string
  /** Fraction of the window used, 0 to 1. */
  usedFraction: number
  /** Epoch ms when the window resets, when the CLI reported it. */
  resetsAt?: number
  /** Length of the window in ms, when known. */
  durationMs?: number
  /** Epoch ms when the CLI last reported this window. */
  measuredAt: number
}

/** What one CLI reported for one account. Holds no account data: accounts are labelled by position. */
export interface AllowanceReading {
  provider: AllowanceProvider
  /** `Account 1`, `Account 2`, ... by position in the report. */
  account: string
  /** The plan the provider reports, e.g. `pro`. */
  plan?: string
  source: AllowanceSource
  /** `unavailable` when the report held no usable window. */
  status: 'ok' | 'unavailable'
  /** Epoch ms when the CLI reported this reading. */
  measuredAt: number
  windows: AllowanceWindow[]
}
