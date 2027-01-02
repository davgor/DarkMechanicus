import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentChatRig } from '../../agentChat/__mocks__/agentChatRig'
import { buildChatBridge } from '../../agentChat/__mocks__/builtBridge'
import type { AgentChatSessionsDeps } from '../../agentChat/agentChatSessions'
import type { ChatRecord } from '../../../shared/agents/chat'
import { createControlPipe } from '../../naming/controlPipe'
import { createDesktopActions } from '../desktopActions'
import type { DesktopControl } from '../desktopControl'
import { desktopControlRig, type SENDER } from './desktopControlRig'

/**
 * The whole path of an Antigravity chat's computer tools, wired as main wires it: the fake `agy acp`, the built computer
 * server, the real control pipe under the chat's grant, the dispatcher and desktop control. Only what `options` leaves
 * out is fake (the desktop helper, the Escape hook, the border).
 */
export async function antigravityDesktop(options: Parameters<typeof desktopControlRig>[2] & Pick<AgentChatSessionsDeps, 'startProcess' | 'nativeBridge'> = {}) {
  let control: DesktopControl<typeof SENDER> | undefined
  const bound: { chat?: ChatRecord } = {}
  const r = agentChatRig('antigravity', {
    holdsDesktopControl: id => control?.holds(id) ?? false,
    desktopAllowsTool: request => control?.allowsTool(request) ?? false,
    endDesktopControl: (reason, selects) => control?.endDesktopControl(reason, selects) ?? Promise.resolve(),
    ...(options.startProcess === undefined ? {} : { startProcess: options.startProcess }),
    ...(options.nativeBridge === undefined ? {} : { nativeBridge: options.nativeBridge })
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
  const built = await buildChatBridge(r.root)
  const chat = bound.chat = r.newChat()
  // Ask: agy asks before every MCP call.
  r.store.updateChat(chat, { permissionMode: 'default' })
  const frames = () => r.writes.map(line => JSON.parse(line) as { id?: unknown; method?: string; params?: { mcpServers?: { name: string }[] } })
  return {
    ...desktop, r, chat,
    /** What main answered agy's own requests, in order. */
    answers: () => frames().filter(frame => frame.method === undefined),
    /** The names of the servers each launch passed agy. */
    servers: () => frames().flatMap(frame => frame.params?.mcpServers === undefined ? [] : [frame.params.mcpServers.map(server => server.name)]),
    /** Puts the chat bridge in the fake agy's own configuration, as `agy mcp add` does. */
    registerGlobalBridge: () => {
      const folder = join(r.root, '.gemini', 'config')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, 'mcp_config.json'), JSON.stringify({ mcpServers: { darkmechanicus: { command: process.execPath, args: [join(built, 'chatBridge.js')], env: { ELECTRON_RUN_AS_NODE: '1' } } } }))
    },
    dispose: async () => {
      await desktop.dispose()
      await pipe.close()
      await r.cleanup()
    }
  }
}
