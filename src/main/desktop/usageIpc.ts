/**
 * The `usage:*` channels behind `window.dm.usage`, and the `usage_changed` push. `ipc` is the sender-guarded registrar;
 * the summary request arrives untrusted and is validated strictly before the report runs. All answer `{ ok, data }` or
 * `{ ok: false, error }` like `settings:*`.
 */
import type { IpcMain } from 'electron'
import { DomainError } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import type { CommandResult } from '../../shared/desktop/api'
import { USAGE_CHANGED_CHANNEL, USAGE_CHANNELS, type UsageSummary, usageSummaryRequestSchema } from '../../shared/desktop/usage'
import type { AllowanceReading } from '../../shared/usage/allowance'
import { answer } from '../agents/chatHandlers'
import { type ChatWindow, sendToWindows } from '../agents/chatIpc'
import type { Allowances } from '../usage/allowances'
import type { UsageLedger } from '../usage/usageLedger'
import type { UsageReport } from '../usage/usageReport'

const PUSH_INTERVAL_MS = 1_000

/** Arguments are `unknown` because they come straight from IPC. */
export interface UsageHandlers {
  summary(request: unknown): Promise<CommandResult<UsageSummary>>
  allowances(): Promise<CommandResult<AllowanceReading[]>>
  refreshAllowances(): Promise<CommandResult<AllowanceReading[]>>
}

interface UsageHandlerDeps {
  report: UsageReport
  allowances: Pick<Allowances, 'read' | 'refresh'>
  /** Told about every failure that is not a `DomainError`, which the renderer sees as `internal`. */
  onUnexpectedError?: (error: unknown) => void
}

export function createUsageHandlers(deps: UsageHandlerDeps): UsageHandlers {
  const { report, allowances } = deps
  return {
    summary: (request) => answer(deps, () => report.summary(parseInput(usageSummaryRequestSchema, request, 'usage request'))),
    allowances: () => answer(deps, () => allowances.read()),
    refreshAllowances: () => answer(deps, async () => {
      if (!(await allowances.refresh({ force: true }))) {
        throw new DomainError('operation_unavailable', 'Skitarii (OMP) gave no allowance report. Check that it is connected and signed in.')
      }
      return allowances.read()
    })
  }
}

export function registerUsageIpc(ipc: Pick<IpcMain, 'handle'>, handlers: UsageHandlers): void {
  ipc.handle(USAGE_CHANNELS.summary, (_event, request: unknown) => handlers.summary(request))
  ipc.handle(USAGE_CHANNELS.allowances, () => handlers.allowances())
  ipc.handle(USAGE_CHANNELS.refreshAllowances, () => handlers.refreshAllowances())
}

interface UsagePushDeps {
  ledger: Pick<UsageLedger, 'onRecorded'>
  allowances: Pick<Allowances, 'onChanged'>
  windows: () => readonly ChatWindow[]
}

/**
 * Tells every open window that usage changed, a second after the first change not yet told: a burst of rows is one push,
 * and its last row is always covered. Returns the function that stops it and drops a waiting push.
 */
export function startUsageChangedPush({ ledger, allowances, windows }: UsagePushDeps): () => void {
  let timer: NodeJS.Timeout | undefined
  const changed = (): void => {
    timer ??= setTimeout(() => {
      timer = undefined
      sendToWindows(windows(), USAGE_CHANGED_CHANNEL)
    }, PUSH_INTERVAL_MS)
  }
  const unsubscribe = [ledger.onRecorded(changed), allowances.onChanged(changed)]
  return () => {
    for (const stop of unsubscribe) stop()
    clearTimeout(timer)
  }
}
