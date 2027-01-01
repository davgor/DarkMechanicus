/** One allowance window as a CLI reported it. A window with no reported figure or reset is never shown, not as 0%. */
export interface AllowanceWindow {
  /** Stable id, e.g. `anthropic:7d` or `openai-codex:10080m`. */
  id: string
  /** The name shown to the person, e.g. `Claude 7 Day`. */
  label: string
  /** Fraction of the window used, 0 to 1. */
  usedFraction: number
  /** Epoch ms when the window resets. */
  resetsAt: number
  /** Epoch ms when the CLI reported this window. */
  measuredAt: number
}

/** The windows one provider reported, read from a CLI's own report. Holds no account data. */
export interface AllowanceReading {
  provider: string
  source: 'omp' | 'codex' | 'claude'
  windows: AllowanceWindow[]
}
