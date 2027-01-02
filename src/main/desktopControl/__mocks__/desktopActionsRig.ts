import { createDesktopClient } from '../../../core/desktop/desktopClient'
import type { NamingOperation, NamingReply } from '../../../shared/agents/chatNaming'
import { createControlPipe, type NamingDispatcher } from '../../naming/controlPipe'
import { createDesktopActions } from '../desktopActions'
import type { DesktopControlOwnerRecord } from '../desktopControl'
import type { DesktopHelper } from '../desktopHelper'

/** The chats that may call, by grant: `a` and `b` in one folder, `elsewhere` with a's chat id in another. */
const CALLERS = {
  a: { folder: '/repo', chatId: 'chat-a' },
  b: { folder: '/repo', chatId: 'chat-b' },
  elsewhere: { folder: '/other', chatId: 'chat-a' }
}

/** The computer operations behind the real control pipe, with chat `a` holding active desktop control over `helper`. */
export async function desktopActionsRig(helper: DesktopHelper) {
  const state: { owner: DesktopControlOwnerRecord | null; helper: DesktopHelper | null } = {
    owner: { ...CALLERS.a, pid: 1, since: '2027-01-01T00:00:00.000Z', phase: 'active' }, helper
  }
  /** What reached the chat's transcript, by chat. */
  const screens: { chatId: string; bytes: Uint8Array }[] = []
  const actions = createDesktopActions({
    control: { owner: () => state.owner, helper: () => state.helper },
    sessions: { addComputerScreen: (chatId, bytes) => { screens.push({ chatId, bytes }); return true } }
  })
  /** The operations that ended, or whose caller went away, in that order. */
  const ended: string[] = []
  const dispatch: NamingDispatcher = (operation, context) => {
    context.signal.addEventListener('abort', () => { ended.push(operation.op) })
    return operation.op === 'name_chat' ? { applied: true } : actions(operation, context)
  }
  const pipe = await createControlPipe({
    dispatch,
    authorize: (token) => ({ ...CALLERS[token as keyof typeof CALLERS], grantId: token, generation: 'g1', signal: new AbortController().signal, assertCurrent: () => {} })
  })
  return {
    state, screens, ended,
    send: (caller: keyof typeof CALLERS, operation: NamingOperation, signal?: AbortSignal): Promise<NamingReply> =>
      createDesktopClient({ env: { DM_DESKTOP_PIPE: pipe.address, DM_SESSION_TOKEN: caller } }).request(operation, { signal }),
    close: () => pipe.close()
  }
}
