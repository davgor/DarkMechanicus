/**
 * Preload ↔ main channel contract: every bridged method must invoke a channel the main process
 * registers (with its arguments forwarded to the matching handler), and every subscription must
 * listen on the channel main pushes to. Channel-name drift on either side fails here.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { IpcMain } from 'electron'
import { CHAT_EVENT_CHANNEL, CHAT_MAIL_EVENT_CHANNEL } from '../shared/agents/chatApi'
import { CULT_EVENT_CHANNEL } from '../shared/cults/cultApi'
import { registerCultIpc, type CultHandlers } from '../main/cults/cultHandlers'
import { AGENT_CHAT_CHANNELS, type AgentChatApi } from '../shared/agents/agentChat'
import { AUTO_UPDATE_EVENT_CHANNEL } from '../shared/autoUpdate/types'
import { BROWSER_CHANNELS, type BrowserApi, type BrowserState } from '../shared/browser/browserApi'
import { GIT_PROGRESS_CHANNEL } from '../shared/git/api'
import { GITHUB_ACCOUNT_CHANGED_CHANNEL } from '../shared/github/api'
import { startForge } from '../main/desktop/forgeService'
import { registerTelegramIpc } from '../main/telegram'
import { registerChatIpc, registerChatMailIpc } from '../main/agents/chatIpc'
import { registerEpicCleanupIpc, type EpicCleanupHandlers } from '../main/agents/epicChatCleanup'
import type { ChatHandlers } from '../main/agents/chatHandlers'
import type { ChatMailHandlers } from '../main/agents/agentMailDesktop'
import { registerAutoUpdateHandlers } from '../main/autoUpdate'
import { registerBrowserIpc, type BrowserIpcHandlers } from '../main/browser/browserIpc'
import { registerRecoveryIpc, type RecoveryIpcHandlers } from '../main/agents/recoveryIpc'
import { RECOVERY_CHANNELS, type RecoveryApi } from '../shared/agents/toolingRecovery'
import { registerDesktopIpc, registerKnowledgeIpc, registerYoloIpc } from '../main/desktop/ipc'
import type { YoloHandlers } from '../main/desktop/yoloHandlers'
import { registerCrossRepoCorrectionIpc, type CrossRepoCorrectionHandlers } from '../main/desktop/crossRepoCorrections'
import type { DesktopHandlers } from '../main/desktop/handlers'
import type { KnowledgeHandlers } from '../main/desktop/knowledgeHandlers'
import { registerSourceCheckoutIpc, type SourceCheckoutHandlers } from '../main/desktop/sourceCheckoutIpc'
import { registerSettingsIpc, type SettingsHandlers } from '../main/desktop/settingsIpc'
import { registerUsageIpc, type UsageHandlers } from '../main/desktop/usageIpc'
import { registerNotifyIpc, type NotifyHandlers } from '../main/notify/notifyIpc'
import { DEFAULT_APPEARANCE_SETTINGS } from '../shared/desktop/appearanceSettings'
import { DEFAULT_NOTIFICATION_SETTINGS } from '../shared/desktop/notificationSettings'
import { NOTIFICATION_CHANNELS, type NotificationsApi } from '../shared/desktop/notifications'
import { USAGE_CHANGED_CHANNEL } from '../shared/desktop/usage'
import { type LearningApprovalHandlers, registerLearningApprovalIpc } from '../main/desktop/learningApprovalIpc'
import { type AttachmentOpenHandlers, registerAttachmentOpenIpc } from '../main/desktop/attachmentOpenIpc'
import { registerGitIpc } from '../main/git/ipc'
import type { GitHandlers } from '../main/git/handlers'
import { registerGithubIpc } from '../main/github/ipc'
import type { GithubHandlers } from '../main/github/handlers'
import { registerTerminalIpc } from '../main/terminals/terminalHandlers'
import type { TerminalHandlers } from '../main/terminals/terminalHandlers'
import './index'

type Listener = (...args: unknown[]) => unknown
type Api = Record<string, unknown>

const bridge = vi.hoisted(() => ({
  exposed: new Map<string, Record<string, unknown>>(),
  calls: [] as Array<[string, ...unknown[]]>,
  listeners: new Map<string, Set<Listener>>()
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: Record<string, unknown>) => bridge.exposed.set(key, api)
  },
  ipcRenderer: {
    invoke: async (channel: string, ...args: unknown[]) => {
      bridge.calls.push([channel, ...args])
      const handler = registered.get(channel)
      if (!handler) throw new Error('Unregistered channel ' + channel)
      return handler(fakeEvent, ...args)
    },
    on: (channel: string, listener: Listener) => {
      const listeners = bridge.listeners.get(channel) ?? new Set<Listener>()
      listeners.add(listener)
      bridge.listeners.set(channel, listeners)
    },
    removeListener: (channel: string, listener: Listener) => bridge.listeners.get(channel)?.delete(listener)
  },
  app: { getVersion: () => '0.0.0' },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('electron-updater', () => ({ autoUpdater: { on: vi.fn(), checkForUpdates: vi.fn() } }))
vi.mock('../main/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

/** Channels main registers, mapped to their handler; handler calls are recorded in `handled`. */
const registered = new Map<string, Listener>()
const handled: Array<{ method: string; args: unknown[] }> = []
const fakeEvent = { sender: 'renderer' }

const BROWSER_STATE: BrowserState = {
  folder: '/repo', chatId: 'chat_1', enabled: true, owner: 'agent', ownerLabel: 'Acolyte:DM-870',
  tab: { url: 'https://a.example/', title: 'A', loading: false }, signIn: null,
  pendingOrigin: { id: 'p1', origin: 'https://b.example', requestedBy: 'page' }
}

function recordingHandlers<T>(): T {
  return new Proxy({}, {
    get: (_target, method: string) => (...args: unknown[]) => {
      handled.push({ method, args })
      return `result:${method}`
    }
  }) as T
}

function recorder(routed: boolean): Pick<IpcMain, 'handle'> {
  return {
    handle: (channel, fn) => {
      registered.set(channel, routed ? (fn as Listener) : () => `result:${channel}`)
    }
  }
}

/** Every [path, function] in an exposed API, descending into nested API objects (dm.chats). */
function methodsOf(api: Api, prefix: string): Array<[string, Listener]> {
  return Object.entries(api).flatMap(([name, value]): Array<[string, Listener]> => {
    if (typeof value === 'function') return [[`${prefix}.${name}`, value as Listener]]
    return methodsOf(value as Api, `${prefix}.${name}`)
  })
}

const isSubscription = (path: string): boolean => /\.on[A-Z]\w*$/.test(path)

/** The one method whose wire payload is not its argument list: attach sends one request object, as main's strict schema wants. */
const wireArgs: Record<string, (args: unknown[]) => unknown[]> = {
  'dm.terminals.attach': ([folder, chatId]) => [{ folder, chatId }]
}

/**
 * Bridged methods whose channel main does not register here, so the invoke reaches no handler: the agent-chat contract
 * landed before its main handlers (DM-770).
 */
function unregisteredChannel(path: string): string | undefined {
  return path.startsWith('dm.agentChat.') ? AGENT_CHAT_CHANNELS[path.slice('dm.agentChat.'.length) as Exclude<keyof typeof AGENT_CHAT_CHANNELS, 'event'>] : undefined
}

/** The payload each subscription's push carries when it must be valid to be forwarded; `{ payload: path }` otherwise. */
const PUSH_PAYLOADS: Record<string, unknown> = {
  'dm.agentChat.onEvent': { type: 'status', folder: null, chatId: 'chat_1', status: 'idle' },
  'dm.notifications.onNavigate': { kind: 'epic', folder: '/repo', epicId: 'ep_01j0000000000000000000000e' },
  'dm.browser.onEvent': BROWSER_STATE,
  'dm.recovery.onEvent': { type: 'repairs_changed', folder: '/repo' }
}

/** Folder and usage changes invalidate what the screen read, without forwarding any payload. */
const PAYLOADLESS = new Set(['dm.onFoldersChanged', 'dm.usage.onChanged'])

async function recordForgeChannels(): Promise<void> {
  const deps = recordingHandlers<Parameters<typeof startForge>[1]>()
  const setup = recordingHandlers<NonNullable<typeof deps.setup>>()
  const forge = startForge(recorder(false), {
    ...deps, registry: { ...deps.registry, list: () => [] },
    provisioning: {
      journal: 'forge-provisioning-fixture.json',
      publisher: recordingHandlers(),
      discover: async () => { throw new Error('This fixture only records Forge IPC registration.') }
    },
    setup: {
      file: 'forge-onboarding-fixture.json', scratch: 'forge-onboarding-fixture',
      preferred: setup.preferred, agent: setup.agent, getStandards: setup.getStandards, getChat: setup.getChat,
      findChat: setup.findChat, createChat: setup.createChat, start: setup.start, hasInput: setup.hasInput,
      running: setup.running, announce: setup.announce
    }
  })
  await forge.stop()
  await forge.ready
}

beforeAll(async () => {
  await recordForgeChannels()
  registerGitIpc(recorder(true), recordingHandlers<GitHandlers>())
  registerGithubIpc(recorder(true), recordingHandlers<GithubHandlers>())
  registerDesktopIpc(recorder(true), recordingHandlers<DesktopHandlers>())
  registerYoloIpc(recorder(true), recordingHandlers<YoloHandlers>())
  registerSourceCheckoutIpc(recorder(true), recordingHandlers<SourceCheckoutHandlers>())
  registerSettingsIpc(recorder(true), recordingHandlers<SettingsHandlers>())
  registered.set('firstLaunch:get', () => 'result:get')
  registered.set('firstLaunch:finish', () => 'result:finish')
  registerUsageIpc(recorder(true), recordingHandlers<UsageHandlers>())
  registerNotifyIpc(recorder(true), recordingHandlers<NotifyHandlers>())
  registerCrossRepoCorrectionIpc(recorder(true), recordingHandlers<CrossRepoCorrectionHandlers>())
  registerKnowledgeIpc(recorder(true), recordingHandlers<KnowledgeHandlers>())
  registerLearningApprovalIpc(recorder(true), recordingHandlers<LearningApprovalHandlers>())
  registerAttachmentOpenIpc(recorder(true), recordingHandlers<AttachmentOpenHandlers>())
  registerChatIpc(recorder(true), recordingHandlers<ChatHandlers>())
  registerChatMailIpc(recorder(true), recordingHandlers<ChatMailHandlers>())
  registerEpicCleanupIpc(recorder(true), recordingHandlers<EpicCleanupHandlers>())
  registerBrowserIpc(recorder(true), recordingHandlers<BrowserIpcHandlers>())
  registerRecoveryIpc(recorder(true), recordingHandlers<RecoveryIpcHandlers>())
  registerCultIpc(recorder(true), recordingHandlers<CultHandlers>())
  registerTelegramIpc(recorder(false), { status: () => ({}), pair: async () => 'code', setEnabled: () => {}, setOptions: () => {} })
  registerAutoUpdateHandlers(recorder(false))
  // Terminal handlers take the sender's frame, not the event, so these are checked by channel and payload only.
  registerTerminalIpc(recorder(false), recordingHandlers<TerminalHandlers>())
  // Registered inline in src/main/index.ts (app bootstrap, not importable without launching the app).
  registered.set('app:getVersion', () => 'result:app:getVersion')

})

describe('preload Telegram bridge', () => {
  it('invokes telegram:setOptions with the options', async () => {
    const dm = bridge.exposed.get('dm') as unknown as { setTelegramOptions(options: unknown): Promise<unknown> }
    const options = { preview: 'generic', events: { blocking: true, agent: false } }
    bridge.calls.length = 0
    await dm.setTelegramOptions(options)
    expect(bridge.calls).toEqual([['telegram:setOptions', options]])
  })

  it('rejects when the main guard answers telegram:setOptions with a refusal', async () => {
    const dm = bridge.exposed.get('dm') as unknown as { setTelegramOptions(options: unknown): Promise<unknown> }
    const handler = registered.get('telegram:setOptions')!
    registered.set('telegram:setOptions', () => ({ ok: false, error: { code: 'desktop_control_active', message: 'Locked.' } }))
    try {
      await expect(dm.setTelegramOptions({ preview: 'masked', events: { blocking: true, agent: true } })).rejects.toThrow('Locked.')
    } finally { registered.set('telegram:setOptions', handler) }
  })
})

describe('preload bridge', () => {
  it('exposes exactly the five world APIs', () => {
    expect([...bridge.exposed.keys()].sort()).toEqual(['appInfo', 'autoUpdate', 'dm', 'git', 'github'])
  })

  it('invokes only channels main registers and forwards every argument to the handler', async () => {
    const invoked = new Set<string>()
    const methods = [...bridge.exposed].flatMap(([key, api]) => methodsOf(api, key))
    for (const [path, method] of methods.filter(([p]) => !isSubscription(p))) {
      bridge.calls.length = 0
      handled.length = 0
      const args = Array.from({ length: method.length }, (_, i) => `${path}#${i}`)
      const unregistered = unregisteredChannel(path)
      if (unregistered !== undefined) {
        await expect(method(...args)).rejects.toThrow(`Unregistered channel ${unregistered}`)
        expect(bridge.calls, path).toEqual([[unregistered, ...args]])
        continue
      }
      const result = await method(...args)
      expect(bridge.calls, path).toHaveLength(1)
      const [channel, ...sent] = bridge.calls[0] as [string, ...unknown[]]
      expect(registered.has(channel), `${path} → ${channel}`).toBe(true)
      expect(sent, path).toEqual(wireArgs[path]?.(args) ?? args)
      if (handled.length > 0) {
        expect(handled, path).toEqual([{ method: expect.any(String), args }])
        expect(result, path).toBe(`result:${handled[0].method}`)
      }
      invoked.add(channel)
    }
    expect([...registered.keys()].filter((channel) => !invoked.has(channel))).toEqual([])
  })

  it('exposes board conversation send and state through their guarded chat channels', async () => {
    const dm = bridge.exposed.get('dm') as { chats: Record<string, Listener> }
    const send = { folder: '/repo', target: { epicId: 'ep_1' }, body: 'Can you help?' }
    const state = { folder: '/repo', target: { epicId: 'ep_1' }, messageIds: ['cm_1'] }

    bridge.calls.length = 0
    await dm.chats.sendConversationMessage(send)
    await dm.chats.conversationState(state)

    expect(bridge.calls).toEqual([['chats:sendConversationMessage', send], ['chats:conversationState', state]])
  })

  it('exposes Start planner through its guarded chat channel, forwarding only the request', async () => {
    const dm = bridge.exposed.get('dm') as { chats: Record<string, Listener> }
    const request = { folder: '/repo', epicId: 'ep_1' }

    bridge.calls.length = 0
    await dm.chats.startPlanner(request)

    expect(bridge.calls).toEqual([['chats:startPlanner', request]])
    expect(registered.has('chats:startPlanner')).toBe(true)
  })
})

describe('preload bridge forge', () => {
  it('sends a Forge convert without options as exactly the world and the source', async () => {
    const dm = bridge.exposed.get('dm') as { forge: Record<string, Listener> }

    bridge.calls.length = 0
    await dm.forge.convert('/world', '/source')
    await dm.forge.convert('/world', '/source', { publish: true })

    expect(bridge.calls).toEqual([['forge:convert', '/world', '/source'], ['forge:convert', '/world', '/source', { publish: true }]])
  })
})

describe('preload bridge settings', () => {
  it('exposes the notification, appearance and keymap settings and the privacy context through exactly their seven settings channels', async () => {
    const dm = bridge.exposed.get('dm') as { settings: Record<string, Listener> }
    const next = { ...DEFAULT_NOTIFICATION_SETTINGS, sound: false }
    const appearance = { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }

    const keymap = { version: 1, commands: {} }

    expect(Object.keys(dm.settings).sort()).toEqual(['getAppearance', 'getKeymap', 'getNotifications', 'getPrivacyContext',
      'setAppearance', 'setKeymap', 'setNotifications'])
    bridge.calls.length = 0
    handled.length = 0
    await expect(dm.settings.getNotifications()).resolves.toBe('result:getNotifications')
    await expect(dm.settings.setNotifications(next)).resolves.toBe('result:setNotifications')
    await expect(dm.settings.getAppearance()).resolves.toBe('result:getAppearance')
    await expect(dm.settings.setAppearance(appearance)).resolves.toBe('result:setAppearance')
    await expect(dm.settings.getKeymap()).resolves.toBe('result:getKeymap')
    await expect(dm.settings.setKeymap(keymap)).resolves.toBe('result:setKeymap')
    await expect(dm.settings.getPrivacyContext()).resolves.toBe('result:getPrivacyContext')

    expect(bridge.calls).toEqual([['settings:getNotifications'], ['settings:setNotifications', next], ['settings:getAppearance'],
      ['settings:setAppearance', appearance], ['settings:getKeymap'], ['settings:setKeymap', keymap], ['settings:getPrivacyContext']])
    expect(handled).toEqual([{ method: 'getNotifications', args: [] }, { method: 'setNotifications', args: [next] },
      { method: 'getAppearance', args: [] }, { method: 'setAppearance', args: [appearance] },
      { method: 'getKeymap', args: [] }, { method: 'setKeymap', args: [keymap] }, { method: 'getPrivacyContext', args: [] }])
  })
})

describe('preload bridge usage', () => {
  it('invokes exactly the three usage channels, forwarding only the summary request', async () => {
    const dm = bridge.exposed.get('dm') as { usage: Record<string, Listener> }
    const request = { period: '30d', folder: '/repo' }

    expect(Object.keys(dm.usage).sort()).toEqual(['allowances', 'onChanged', 'refreshAllowances', 'summary'])
    bridge.calls.length = 0
    await expect(dm.usage.summary(request)).resolves.toBe('result:summary')
    await expect(dm.usage.allowances()).resolves.toBe('result:allowances')
    await expect(dm.usage.refreshAllowances()).resolves.toBe('result:refreshAllowances')
    expect(bridge.calls).toEqual([['usage:summary', request], ['usage:allowances'], ['usage:refreshAllowances']])
  })
})

describe('preload bridge subscriptions', () => {
  it('subscribes each on* method to its push channel and unsubscribes the same handler', () => {
    const expected: Record<string, string> = {
      'autoUpdate.onEvent': AUTO_UPDATE_EVENT_CHANNEL,
      'dm.chats.onEvent': CHAT_EVENT_CHANNEL,
      'dm.chats.mail.onEvent': CHAT_MAIL_EVENT_CHANNEL,
      'dm.cults.onEvent': CULT_EVENT_CHANNEL,
      'dm.agentChat.onEvent': AGENT_CHAT_CHANNELS.event,
      'dm.browser.onEvent': BROWSER_CHANNELS.event,
      'dm.recovery.onEvent': RECOVERY_CHANNELS.event,
      'dm.onAgentDownloadProgress': 'agents:downloadProgress',
      'dm.onFoldersChanged': 'forge:foldersChanged',
      'dm.usage.onChanged': USAGE_CHANGED_CHANNEL,
      'git.onProgress': GIT_PROGRESS_CHANNEL,
      'github.onAccountChanged': GITHUB_ACCOUNT_CHANGED_CHANNEL,
      'dm.notifications.onNavigate': NOTIFICATION_CHANNELS.navigate
    }
    const methods = [...bridge.exposed].flatMap(([key, api]) => methodsOf(api, key))
    const subscriptions = methods.filter(([path]) => isSubscription(path))
    expect(subscriptions.map(([path]) => path).sort()).toEqual(Object.keys(expected).sort())
    for (const [path, subscribe] of subscriptions) {
      const received: unknown[][] = []
      const unsubscribe = subscribe((...args: unknown[]) => received.push(args)) as () => void
      const listeners = bridge.listeners.get(expected[path])
      expect(listeners?.size, path).toBe(1)
      const payload = PUSH_PAYLOADS[path] ?? { payload: path }
      for (const listener of listeners ?? []) listener(fakeEvent, payload)
      const expectedArgs = PAYLOADLESS.has(path) ? [] : [payload]
      expect(received, path).toEqual([expectedArgs])
      unsubscribe()
      expect(listeners?.size, path).toBe(0)
    }
  })

  it('drops invalid GUI pushes, including malformed to-do lists, and forwards valid events', () => {
    const dm = bridge.exposed.get('dm') as { agentChat: AgentChatApi }
    const received: unknown[] = []
    const unsubscribe = dm.agentChat.onEvent(event => received.push(event))
    const listeners = bridge.listeners.get(AGENT_CHAT_CHANNELS.event)
    const valid = { type: 'todos', folder: null, chatId: 'chat_1', threadId: null, phases: [] }
    const invalid = [
      null, { type: 'unknown' }, { ...valid, extra: true },
      { ...valid, phases: Array(21).fill({ name: 'phase', tasks: [] }) },
      { ...valid, phases: [{ name: 'phase', tasks: [{ id: null, content: 'Task', status: 'unknown' }] }] }
    ]
    for (const event of [...invalid, valid]) for (const listener of listeners ?? []) listener(fakeEvent, event)
    expect(received).toEqual([valid])
    unsubscribe()
    expect(listeners?.size).toBe(0)
  })
})

describe('preload bridge browser', () => {
  it('maps each browser method to its own browser:* channel, forwarding only the request', async () => {
    const dm = bridge.exposed.get('dm') as { browser: BrowserApi }
    const request = { folder: '/repo', chatId: 'chat_1' }
    for (const method of ['state', 'back', 'forward', 'reload', 'stopAgent', 'takeControl', 'handBack', 'closeSignIn'] as const) {
      bridge.calls.length = 0
      handled.length = 0
      expect(await dm.browser[method](request), method).toBe(`result:${method}`)
      expect(bridge.calls, method).toEqual([[BROWSER_CHANNELS[method], request]])
      expect(handled, method).toEqual([{ method, args: [request] }])
    }
  })

  it('drops an invalid browser:event push and forwards a valid state', () => {
    const dm = bridge.exposed.get('dm') as { browser: BrowserApi }
    const received: unknown[] = []
    const unsubscribe = dm.browser.onEvent((state) => received.push(state))
    const invalid = [
      null, 'state', { ...BROWSER_STATE, extra: true }, { ...BROWSER_STATE, owner: 'someone' },
      { ...BROWSER_STATE, pendingOrigin: { id: 'p1', origin: 'https://b.example/path', requestedBy: 'page' } },
      { ...BROWSER_STATE, ownerLabel: 'x'.repeat(41) }
    ]
    for (const state of [...invalid, BROWSER_STATE]) for (const listener of bridge.listeners.get(BROWSER_CHANNELS.event) ?? []) listener(fakeEvent, state)
    expect(received).toEqual([BROWSER_STATE])
    unsubscribe()
    expect(bridge.listeners.get(BROWSER_CHANNELS.event)?.size).toBe(0)
  })
})

describe('preload bridge recovery', () => {
  it('drops an invalid recovery:event push and forwards a valid one', () => {
    const dm = bridge.exposed.get('dm') as { recovery: RecoveryApi }
    const received: unknown[] = []
    const unsubscribe = dm.recovery.onEvent((event) => received.push(event))
    const valid = PUSH_PAYLOADS['dm.recovery.onEvent']
    for (const event of [null, { type: 'unknown' }, { ...(valid as object), extra: true }, valid]) {
      for (const listener of bridge.listeners.get(RECOVERY_CHANNELS.event) ?? []) listener(fakeEvent, event)
    }
    expect(received).toEqual([valid])
    unsubscribe()
    expect(bridge.listeners.get(RECOVERY_CHANNELS.event)?.size).toBe(0)
  })
})

describe('preload bridge agent chat attention', () => {
  it('maps agentChat.attention, before the image methods, to agentChat:attention with only its request and forwards attention pushes', async () => {
    const dm = bridge.exposed.get('dm') as { agentChat: AgentChatApi }
    expect(Object.keys(dm.agentChat).slice(-3)).toEqual(['attention', 'stageImage', 'attachEvidence'])
    bridge.calls.length = 0
    await expect(dm.agentChat.attention({ folder: '/repo' })).rejects.toThrow(`Unregistered channel ${AGENT_CHAT_CHANNELS.attention}`)
    expect(bridge.calls).toEqual([['agentChat:attention', { folder: '/repo' }]])
    const received: unknown[] = []
    const unsubscribe = dm.agentChat.onEvent(event => received.push(event))
    const item = { chatId: 'chat_1', promptId: 'p1', kind: 'approval', threadId: null, callsign: null, arbitration: 'deciding', title: 'Bash', shown: true }
    const valid = { type: 'attention', folder: '/repo', chatId: 'chat_1', items: [item] }
    for (const event of [{ ...valid, items: [{ ...item, tool: { name: 'Bash', input: { command: 'secret' } } }] }, valid]) {
      for (const listener of bridge.listeners.get(AGENT_CHAT_CHANNELS.event) ?? []) listener(fakeEvent, event)
    }
    expect(received).toEqual([valid])
    unsubscribe()
  })
})

describe('preload bridge agent chat images', () => {
  it('maps stageImage and attachEvidence to their own channels, forwarding only the request', async () => {
    const dm = bridge.exposed.get('dm') as { agentChat: AgentChatApi }
    const stage = { folder: '/repo', chatId: 'chat_1', data: 'iVBORw0KGgo=' }
    const evidence = { folder: '/repo', chatId: 'chat_1', imageId: 'ci_01m8ec59dbq52ydhsy6ry7knhv', epicId: 'ep_1', ticketId: 'tk_1' }
    bridge.calls.length = 0
    await expect(dm.agentChat.stageImage(stage)).rejects.toThrow(`Unregistered channel ${AGENT_CHAT_CHANNELS.stageImage}`)
    await expect(dm.agentChat.attachEvidence(evidence)).rejects.toThrow(`Unregistered channel ${AGENT_CHAT_CHANNELS.attachEvidence}`)
    expect(bridge.calls).toEqual([['agentChat:stageImage', stage], ['agentChat:attachEvidence', evidence]])
  })
})

describe('preload bridge agent chat desktop control', () => {
  it('maps setDesktopControl to agentChat:setDesktopControl, forwarding only the request', async () => {
    const dm = bridge.exposed.get('dm') as { agentChat: AgentChatApi }
    const request = { folder: '/repo', chatId: 'chat_1', on: true }
    bridge.calls.length = 0
    await expect(dm.agentChat.setDesktopControl(request)).rejects.toThrow(`Unregistered channel ${AGENT_CHAT_CHANNELS.setDesktopControl}`)
    expect(bridge.calls).toEqual([['agentChat:setDesktopControl', request]])
  })
})

describe('preload bridge notifications', () => {
  it('appends notifications last, raising on notifications:raise with only its request', async () => {
    const dm = bridge.exposed.get('dm') as unknown as { notifications: NotificationsApi } & Record<string, unknown>
    expect(Object.keys(dm).at(-1)).toBe('notifications')
    expect(Object.keys(dm.notifications)).toEqual(['raise', 'onNavigate'])
    const request = { folder: '/repo', kind: 'checkpoint_ready', epicId: 'ep_01j0000000000000000000000e', runId: 'rn_01j0000000000000000000000r' } as const
    bridge.calls.length = 0
    handled.length = 0
    await expect(dm.notifications.raise(request)).resolves.toBe('result:raise')
    expect(bridge.calls).toEqual([['notifications:raise', request]])
    expect(handled).toEqual([{ method: 'raise', args: [request] }])
  })

  it('drops an invalid navigate push and forwards a valid target', () => {
    const dm = bridge.exposed.get('dm') as unknown as { notifications: NotificationsApi }
    const received: unknown[] = []
    const unsubscribe = dm.notifications.onNavigate(target => received.push(target))
    const listeners = bridge.listeners.get(NOTIFICATION_CHANNELS.navigate)
    const valid = { kind: 'chat', folder: '/repo', chatId: 'chat_1', threadId: 'thread:1', promptId: 'p1' }
    const invalid = [
      null, 'chat_1', { kind: 'unknown' }, { ...valid, extra: true }, { ...valid, chatId: '../chat' },
      { kind: 'checkpoint', folder: '/repo', epicId: 'ep_1' }, { kind: 'epic', folder: '', epicId: 'ep_01j0000000000000000000000e' }
    ]
    for (const target of [...invalid, valid]) for (const listener of listeners ?? []) listener(fakeEvent, target)
    expect(received).toEqual([valid])
    unsubscribe()
    expect(listeners?.size).toBe(0)
  })
})

describe('preload bridge first launch', () => {
  it('exposes the first-launch record through exactly its two firstLaunch channels', async () => {
    const dm = bridge.exposed.get('dm') as { firstLaunch: Record<string, Listener> }
    bridge.calls.length = 0
    handled.length = 0
    await expect(dm.firstLaunch.get()).resolves.toBe('result:get')
    await expect(dm.firstLaunch.finish('skipped')).resolves.toBe('result:finish')
    expect(Object.keys(dm.firstLaunch).sort()).toEqual(['finish', 'get'])
    expect(bridge.calls).toEqual([['firstLaunch:get'], ['firstLaunch:finish', 'skipped']])
  })
})
