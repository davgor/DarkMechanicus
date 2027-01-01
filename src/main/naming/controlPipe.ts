import type { Capability } from '../../core/authz'
import { NAMING_PROTOCOL } from '../../core/desktop/controlProtocol'
import {
  NamingControlError, type NamingErrorCode, type NamingOperation, type NamingReply, type NamingRequest
} from '../../shared/agents/chatNaming'
import { isCultOperation } from '../../shared/cults/cultControl'
import { isComputerOperation } from '../../shared/desktop/desktopActions'
import {
  createControlServer, type ControlBinding, type ControlClock, type ControlDispatcher, type ControlOperationContext,
  type ControlServerHandle, type ControlServerProtocol
} from '../control/controlServer'

/** Created only by the live grant registry, never reconstructed from historical chat records. */
export interface NamingControlBinding extends ControlBinding {
  readonly grantId: string
  readonly generation: string
  readonly runId?: string
  readonly cardId?: string
  /** Narrow repair authority, rechecked independently of naming (not granted to workers/reviewers). */
  assertRecovery?(): void
  verifyAuthority?(capability: Capability): Promise<void>
}
export type NamingOperationContext = ControlOperationContext<NamingControlBinding>
export type NamingDispatcher = ControlDispatcher<NamingOperation, NamingControlBinding>
interface ControlPipeOptions {
  authorize(token: string): NamingControlBinding
  dispatch?: NamingDispatcher
  clock?: ControlClock
}
export type ControlPipe = ControlServerHandle

const NAMING_SERVER_PROTOCOL: ControlServerProtocol<NamingOperation, NamingRequest, NamingReply, NamingErrorCode, NamingControlBinding> = {
  ...NAMING_PROTOCOL,
  laneOf: (operation) => {
    if (operation.op === 'recovery_context') return 'recovery-read'
    // A screenshot takes longer than the chat's other calls, and the computer operations run one at a time.
    if (isComputerOperation(operation)) return 'computer'
    // A wait holds its lane for seconds: it must not hold up the chat's other operations.
    return operation.op === 'wait_agent' ? 'child-wait' : 'write'
  },
  assertOperation(binding, operation) {
    if (operation.op === 'recover_tooling' || operation.op === 'recovery_context') {
      if (binding.assertRecovery === undefined) throw new NamingControlError('unauthorized')
      binding.assertRecovery()
    }
  },
  async verifyOperation(binding, operation) {
    const verify = binding.verifyAuthority
    if (verify !== undefined) {
      await verify('chat.name')
      if (operation.op === 'recover_tooling') await verify('tooling.recover')
      // `cult.act` is necessary for a cult operation, never sufficient: the dispatcher also resolves live membership.
      if (isCultOperation(operation.op)) await verify('cult.act')
    }
  }
}

/** The desktop control pipe (naming, tooling recovery, cult members): `\\.\pipe\dm-desktop-<uuid>` on Windows, a socket in a `dm-n-` temp directory on POSIX. */
export function createControlPipe(options: ControlPipeOptions): Promise<ControlPipe> {
  return createControlServer({ ...options, protocol: NAMING_SERVER_PROTOCOL, addressPrefix: { unix: 'dm-n-', win32: 'dm-desktop-' } })
}
