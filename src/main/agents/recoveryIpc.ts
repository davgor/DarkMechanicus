/**
 * The read-only `recovery:*` channels behind `window.dm.recovery`, for the epic Techmarine tab and Antics.
 *
 * - `recovery:openRepairs` takes one untrusted payload, validated by the strict contract schema, names a tracked caller
 *   folder (anything else is refused before it is read) and answers a `CommandResult` with that folder's open repair
 *   incidents: ids, states and the caller binding, never a transcript, diagnostic text, evidence or grant.
 * - Main pushes `{ type: 'repairs_changed', folder }` (the caller's folder) on `recovery:event` after every incident
 *   write, close included.
 *
 * The channel only reads the incident store: it mints, widens or binds no grant, and launches nothing. The renderer
 * opens a repair chat through the existing chat channels with the `{ folder, chatId }` this answered, which main
 * validates as it does any chat. Register through the sender guard (`guardIpc`), like every other channel.
 */
import type { IpcMain } from 'electron'
import { DomainError } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import type { CommandResult } from '../../shared/desktop/api'
import { RECOVERY_CHANNELS, recoveryEventSchema, recoveryOpenRepairsRequestSchema, type OpenRepair, type RecoveryEvent } from '../../shared/agents/toolingRecovery'
import type { FolderRegistry } from '../desktop/folderRegistry'
import { answer } from './chatHandlers'
import { sendToWindows, type ChatWindow } from './chatIpc'
import type { DesktopToolingRecovery } from './toolingRecoveryDesktop'

interface RecoveryIpcDeps {
  registry: Pick<FolderRegistry, 'resolve'>
  repairs: Pick<DesktopToolingRecovery, 'openRepairsOf'>
  onUnexpectedError?(error: unknown): void
}

/** Arguments are `unknown` because they come straight from IPC. */
export interface RecoveryIpcHandlers {
  openRepairs(input: unknown): Promise<CommandResult<OpenRepair[]>>
}

export function createRecoveryIpcHandlers(deps: RecoveryIpcDeps): RecoveryIpcHandlers {
  return {
    openRepairs: input => answer(deps, () => {
      const { folder } = parseInput(recoveryOpenRepairsRequestSchema, input, 'open repairs request')
      const tracked = deps.registry.resolve(folder)
      if (tracked === null) throw new DomainError('unauthorized', 'That folder is not tracked by Dark Mechanicus.')
      return deps.repairs.openRepairsOf(tracked)
    })
  }
}

export function registerRecoveryIpc(ipcMain: Pick<IpcMain, 'handle'>, handlers: RecoveryIpcHandlers): void {
  ipcMain.handle(RECOVERY_CHANNELS.openRepairs, (_event, request: unknown) => handlers.openRepairs(request))
}

/** Sends each validated `repairs_changed` push to every open window on `recovery:event`; anything else is dropped. */
export function createRecoveryPush(windows: () => readonly ChatWindow[]): (event: RecoveryEvent) => void {
  return event => {
    const parsed = recoveryEventSchema.safeParse(event)
    if (parsed.success) sendToWindows(windows(), RECOVERY_CHANNELS.event, parsed.data)
  }
}
