/**
 * `window.dm.usage`: the usage summary of a period and the plan allowance readings, for Settings → Usage. Main reads
 * both; the renderer names only a period and a folder. Nothing here holds a credential, an account email or a dedupe key.
 */
import { z } from 'zod'
import type { AllowanceReading } from '../usage/allowance'
import type { UsageRecordInput } from '../usage/usage'
import type { CommandResult } from './api'

export const USAGE_CHANNELS = {
  summary: 'usage:summary',
  allowances: 'usage:allowances',
  refreshAllowances: 'usage:refreshAllowances'
} as const

/** Push (main → renderer) without a payload, at most once a second: the ledger or an allowance changed. */
export const USAGE_CHANGED_CHANNEL = 'usage_changed'

/** `7d` and `30d` include today; `month` is the current calendar month. All are days of the computer's time zone. */
export const usageSummaryRequestSchema = z.strictObject({
  period: z.enum(['7d', '30d', 'month']),
  /** Only this folder's rows; absent for every folder and the rows without one. */
  folder: z.string().min(1).optional()
})

export type UsageSummaryRequest = z.infer<typeof usageSummaryRequestSchema>

export const USAGE_TOKEN_CATEGORIES = ['input', 'cachedInput', 'cacheWrite', 'output', 'reasoning', 'total'] as const

export type UsageTokenCategory = (typeof USAGE_TOKEN_CATEGORIES)[number]

/** The sum over the `reported` rows that carry the category; null when no row reported it, which is not 0. */
interface UsageTokenCount {
  value: number | null
  reported: number
}

/** The tokens and the dollars of one group of ledger rows. */
export interface UsageAmount {
  /**
   * Each category as its provider defines it. Input holds the cached input for Codex rows but not for Claude or OMP
   * rows, so categories are never added together. `total` is the provider's own total, where it reported one.
   */
  tokens: Record<UsageTokenCategory, UsageTokenCount>
  records: number
  /** The dollars of the priced rows: a lower bound while `pricedRecords` is below `records`, null when none is priced. */
  estimateUsd: number | null
  pricedRecords: number
  /** Where the prices came from: the host itself, or the app's price table. */
  priceSources: NonNullable<UsageRecordInput['costSource']>[]
}

/** One local calendar day, `YYYY-MM-DD`. */
export interface UsageDay {
  day: string
  amount: UsageAmount
}

export interface UsageEpic {
  /** Null for the rows without an epic. */
  epicId: string | null
  /** The epic's title, its id when the title could not be read, or "Chats and cards". */
  title: string
  amount: UsageAmount
}

export interface UsageFolder {
  /** The canonical path; null for the rows without a folder. */
  folder: string | null
  /** The tracked folder's name, the path of any other folder, or "No folder". */
  name: string
  amount: UsageAmount
  /** Adds up to the folder's amount. By title, the rows without an epic last. */
  byEpic: UsageEpic[]
}

export interface UsageModel {
  host: UsageRecordInput['host']
  /** Null when the host did not name the model. */
  model: string | null
  amount: UsageAmount
}

/** A connected agent whose usage is not read: `codex_terminal` is a Codex chat in its terminal, not in the GUI. */
export type UsageUnavailableHost = 'cursor' | 'autonomous' | 'antigravity' | 'codex_terminal'

/** One period. The days, the folders and the models each add up to `total`. */
export interface UsageSummary {
  period: UsageSummaryRequest['period']
  /** The period's first and last local day (`YYYY-MM-DD`), both included; the last is today. */
  firstDay: string
  lastDay: string
  total: UsageAmount
  /** In order. A day without rows is left out: no activity is not zero usage. */
  byDay: UsageDay[]
  /** By name, the rows without a folder last. */
  byFolder: UsageFolder[]
  /** By host, then model. */
  byModel: UsageModel[]
  unavailableHosts: UsageUnavailableHost[]
}

export interface UsageApi {
  /** Refused with `invalid_input` for an unknown period or any other key. */
  summary(request: UsageSummaryRequest): Promise<CommandResult<UsageSummary>>
  /** The last readings, each with its age; runs nothing. */
  allowances(): Promise<CommandResult<AllowanceReading[]>>
  /** Runs the CLI's report now, and answers the readings after it; `operation_unavailable` when the run gave no report. */
  refreshAllowances(): Promise<CommandResult<AllowanceReading[]>>
  /** Called when the summary or the allowances may have changed, at most once a second. Returns its unsubscribe. */
  onChanged(listener: () => void): () => void
}
