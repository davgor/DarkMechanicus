import type { CommandName } from '../../../shared/domain/api'
import type { DomainErrorCode, DomainErrorShape } from '../../../shared/domain/errors'
import type { CommandInput, CommandOutput } from '../../../shared/desktop/api'
import { desktopLockRefusalNote, lockRefusal, type LockRefusal } from '../agentChat/useDesktopControlOwners'

/** A structured command failure surfaced to UI code (code + human message). */
export class CommandError extends Error {
  readonly code: DomainErrorCode
  readonly details: Record<string, unknown> | undefined

  constructor(shape: DomainErrorShape) {
    super(shape.message)
    this.name = 'CommandError'
    this.code = shape.code
    this.details = shape.details
  }
}

/** Invokes a core command for a tracked folder; resolves with data or throws CommandError. */
export async function runCommand<K extends CommandName>(
  folder: string,
  name: K,
  input: CommandInput<K>
): Promise<CommandOutput<K>> {
  const result = await window.dm.command(folder, name, input)
  if (result.ok) {
    return result.data
  }
  throw new CommandError(result.error)
}

/** A failure's message; a desktop-control lock refusal reads as the lock note, for a push that arrived late. */
export function errorMessage(error: unknown): string {
  if (error instanceof CommandError && error.code === 'desktop_control_active') return desktopLockRefusalNote()
  return error instanceof Error ? error.message : String(error)
}

/**
 * A failure a view keeps on screen: a desktop-control lock refusal as itself, whose note follows the live lock
 * (`useFailureNote`) and clears with it; anything else as its message.
 */
export function keptFailure(error: unknown): string | LockRefusal {
  if (error instanceof CommandError && error.code === 'desktop_control_active') return lockRefusal()
  return errorMessage(error)
}
