import { agentChatRig } from '../../agentChat/__mocks__/agentChatRig'
import { buildChatBridge } from '../../agentChat/__mocks__/builtBridge'
import type { AgentChatSessionsDeps } from '../../agentChat/agentChatSessions'
import type { ChatRecord } from '../../../shared/agents/chat'
import { createControlPipe } from '../../naming/controlPipe'
import { createDesktopActions } from '../desktopActions'
import type { DesktopControl } from '../desktopControl'
import { desktopControlRig, type SENDER } from './desktopControlRig'

/**
 * The whole path of an Antigravity chat's computer tools, wired as main wires it: the fake `agy acp`, the built chat
 * bridge, the real control pipe under the chat's grant, the dispatcher and desktop control. Only what `options` leaves
 * out is fake (the desktop helper, the Escape hook, the border).
 */
export async function antigravityDesktop(options: Parameters<typeof desktopControlRig>[2] & Pick<AgentChatSessionsDeps, 'startProcess'> = {}) {
  let control: DesktopControl<typeof SENDER> | undefined
  const bound: { chat?: ChatRecord } = {}
  const r = agentChatRig('antigravity', {
    holdsDesktopControl: id => control?.holds(id) ?? false,
    desktopAllowsTool: request => control?.allowsTool(request) ?? false,
    endDesktopControl: (reason, selects) => control?.endDesktopControl(reason, selects) ?? Promise.resolve(),
    ...(options.startProcess === undefined ? {} : { startProcess: options.startProcess })
  })
  const desktop = desktopControlRig(r, r.sessions, options)
  control = desktop.control
  const actions = createDesktopActions({ control: desktop.control, sessions: r.sessions })
  const pipe = await createControlPipe({
    dispatch: actions,
    authorize: token => {
      if (token !== r.token || bound.chat === undefined) throw new Error('Not this rig\'s grant')
      return { folder: bound.chat.folder, chatId: bound.chat.id, grantId: 'grant-1', generation: r.sessions.generationOf(bound.chat.id) ?? '', signal: new AbortController().signal, assertCurrent: () => {} }
    }
  })
  const issue = r.deps.issueChatCli
  r.deps.issueChatCli = async (...args) => {
    const issued = await issue(...args)
    return { ...issued, cli: { ...issued.cli, env: { ...issued.cli.env, DM_DESKTOP_PIPE: pipe.address } } }
  }
  await buildChatBridge(r.root)
  const chat = bound.chat = r.newChat()
  // Ask: agy asks before every MCP call.
  r.store.updateChat(chat, { permissionMode: 'default' })
  return {
    ...desktop, r, chat,
    dispose: async () => {
      await desktop.dispose()
      await pipe.close()
      await r.cleanup()
    }
  }
}
