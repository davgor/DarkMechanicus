/**
 * The `agentChat:*` channels: exactly the contract's, every one behind the sender guard, each payload validated by the
 * strict schemas and its folder resolved through the registry before the session manager is reached; the push sends
 * only validated events. `attachEvidence` runs against a real temp folder workspace.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '../../core/errors'
import { AGENT_CHAT_CHANNELS, type AgentChatEvent } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CommandResult } from '../../shared/desktop/api'
import type { AttachmentView, CommentView } from '../../shared/domain/views'
import { webpBytes } from '../../test/images'
import { createHarness, type Harness } from '../../test/workspaceHarness'
import type { ChatWindow } from '../agents/chatIpc'
import { createChatStore } from '../agents/chatStore'
import { heldElsewhere, ownedHere } from '../desktopControl/__mocks__/lockedDesktop'
import { refusedWhileLocked, type VoiceLock } from '../desktopControl/lockClassification'
import { guardIpc } from '../ipcGuard'
import { createAgentChatHandlers, createAgentChatPush, registerAgentChatIpc } from './agentChatIpc'
import type { AgentChatSessions } from './agentChatSessions'
import { createChatImages } from './chatImages'
import type { OmpModels } from './ompModels'

type Listener = Parameters<IpcMain['handle']>[1]
const APP_URL = 'http://localhost:5173'
const REPO = '/work/repo'
const INVOKED = Object.values(AGENT_CHAT_CHANNELS).filter(channel => channel !== AGENT_CHAT_CHANNELS.event).sort()
const frame = (url: string, parent: object | null = null) => ({ url, parent, detached: false, isDestroyed: () => false })
const TRUSTED = { sender: {}, senderFrame: frame(`${APP_URL}/`) } as unknown as IpcMainInvokeEvent
const SNAPSHOT = { items: [], status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] } as const
const SWATCH = readFileSync(fileURLToPath(new URL('./__fixtures__/images/swatch.png', import.meta.url)))
const IMAGE = { id: `ci_${'0'.repeat(26)}`, mime: 'image/png', width: 64, height: 64, bytes: SWATCH.length } as const

/** A valid request for each invoked channel. */
const REQUESTS: Record<string, Record<string, unknown>> = {
  [AGENT_CHAT_CHANNELS.start]: { folder: REPO, chatId: 'chat_1' },
  [AGENT_CHAT_CHANNELS.send]: { folder: REPO, chatId: 'chat_1', text: 'Hello' },
  [AGENT_CHAT_CHANNELS.interrupt]: { folder: REPO, chatId: 'chat_1' },
  [AGENT_CHAT_CHANNELS.answer]: { folder: REPO, chatId: 'chat_1', promptId: 'p1', optionId: 'allow_once' },
  [AGENT_CHAT_CHANNELS.setSurface]: { folder: REPO, chatId: 'chat_1', surface: 'gui' },
  [AGENT_CHAT_CHANNELS.snapshot]: { folder: REPO, chatId: 'chat_1' },
  [AGENT_CHAT_CHANNELS.attention]: { folder: REPO },
  [AGENT_CHAT_CHANNELS.stageImage]: { folder: REPO, chatId: 'chat_1', data: SWATCH.toString('base64') },
  [AGENT_CHAT_CHANNELS.attachEvidence]: { folder: REPO, chatId: 'chat_1', imageId: IMAGE.id, epicId: 'ep_1' },
  [AGENT_CHAT_CHANNELS.models]: { folder: REPO, chatId: 'chat_1' },
  [AGENT_CHAT_CHANNELS.setModel]: { folder: REPO, chatId: 'chat_1', provider: 'openai-codex', modelId: 'gpt-6-sol' },
  [AGENT_CHAT_CHANNELS.setMode]: { folder: REPO, chatId: 'chat_1', mode: 'plan' },
  [AGENT_CHAT_CHANNELS.stop]: { folder: REPO, chatId: 'chat_1' },
  [AGENT_CHAT_CHANNELS.transfer]: { folder: REPO, chatId: 'chat_1', agent: 'antigravity' },
  [AGENT_CHAT_CHANNELS.setDesktopControl]: { folder: REPO, chatId: 'chat_1', on: true }
}

/** The real handlers behind the sender guard; with `lock`, the guard and the handlers read desktop control's lock as main does. */
function rig(lock: VoiceLock = { locked: () => false, owner: () => null }) {
  const calls: unknown[][] = []
  const record = (name: string, result: unknown) => vi.fn(async (...args: unknown[]) => { calls.push([name, ...args]); return result })
  const sessions = {
    start: record('start', SNAPSHOT), send: record('send', undefined), interrupt: record('interrupt', undefined),
    answer: record('answer', undefined), setSurface: record('setSurface', SNAPSHOT), snapshot: vi.fn((...args: unknown[]) => { calls.push(['snapshot', ...args]); return SNAPSHOT }),
    attention: vi.fn((...args: unknown[]) => { calls.push(['attention', ...args]); return [] }),
    stageImage: record('stageImage', IMAGE), setModel: record('setModel', SNAPSHOT), setMode: record('setMode', SNAPSHOT), stop: record('stop', undefined),
    transfer: record('transfer', SNAPSHOT), otherHost: record('otherHost', null)
  } as unknown as AgentChatSessions
  const confirmTerminalStop = vi.fn(async () => false)
  const listeners = new Map<string, Listener>()
  const refused: string[] = []
  const guarded = guardIpc({
    handle: (channel, listener) => {
      if (listeners.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
      listeners.set(channel, listener)
    }
  }, { appUrl: APP_URL, onRefused: channel => { refused.push(channel) }, locked: (channel, args) => lock.locked() && refusedWhileLocked(channel, args) })
  const models = { chatModels: record('chatModels', []), catalogModels: record('catalogModels', []) } as unknown as OmpModels
  // The evidence path's own tests use a real workspace (below); here only the chat lookup is recorded.
  const evidence = {
    chats: { getChat: (ref: unknown) => { calls.push(['getChat', ref]); return { id: 'chat_1', folder: REPO, title: 'Chat', epicId: 'ep_1' } as ChatRecord } },
    chatImages: { read: async () => ({ bytes: SWATCH, mime: 'image/png' as const }) },
    workspace: () => ({
      listComments: async () => [], getRun: async () => null,
      uploadAttachment: async () => ({ id: 'im_1' }) as AttachmentView,
      addComment: async () => ({ id: 'cm_1' }) as CommentView
    })
  }
  const checkModel = vi.fn(async () => undefined)
  const desktopControl = {
    set: vi.fn(async (sender: unknown, ref: unknown, on: boolean) => { calls.push(['setDesktopControl', ref, on, sender]); return { phase: 'starting' as const } }),
    phaseOf: vi.fn(() => 'off' as const),
    locked: () => lock.locked(),
    owner: () => lock.owner(),
    elsewhere: vi.fn(() => false)
  }
  const handlers = createAgentChatHandlers({ registry: { resolve: path => (path === REPO ? REPO : null) }, sessions, confirmTerminalStop, models, checkModel, evidence, desktopControl })
  registerAgentChatIpc(guarded, handlers, event => event.sender)
  const invoke = async (channel: string, request: unknown, event = TRUSTED) => (await listeners.get(channel)!(event, request)) as CommandResult<unknown>
  return { calls, sessions, models, confirmTerminalStop, checkModel, listeners, refused, invoke, desktopControl }
}

const codeOf = (result: CommandResult<unknown>) => (result.ok ? 'ok' : result.error.code)

describe('agent chat IPC registration', () => {
  it('registers exactly the invoked agentChat channels, each once, and no chats:* name', () => {
    const channels = [...rig().listeners.keys()].sort()
    expect(channels).toEqual(INVOKED)
    expect(channels.every(channel => channel.startsWith('agentChat:'))).toBe(true)
  })

  it('answers each channel for the app page and reaches the session manager with the resolved chat or folder', async () => {
    const state = rig()
    for (const channel of INVOKED) expect(codeOf(await state.invoke(channel, REQUESTS[channel]))).toBe('ok')
    // `INVOKED` is sorted by channel name, so the manager is reached in that order.
    const ref = { folder: REPO, id: 'chat_1' }
    expect(state.calls.map(call => [call[0], call[1]])).toEqual([
      ['answer', ref], ['getChat', ref], ['attention', REPO], ['interrupt', ref], ['chatModels', ref], ['otherHost', ref], ['send', ref], ['setDesktopControl', ref], ['setMode', ref], ['setModel', ref], ['setSurface', ref], ['snapshot', ref],
      ['stageImage', ref], ['start', ref], ['stop', ref], ['transfer', ref]
    ])
  })

  it('registers agentChat:attention behind the guard and answers the folder’s items or a project-less list', async () => {
    const state = rig()
    expect(state.listeners.has(AGENT_CHAT_CHANNELS.attention)).toBe(true)
    const item = { chatId: 'chat_1', promptId: 'p1', kind: 'approval', threadId: null, callsign: null, arbitration: 'escalated', title: 'Run', shown: true }
    vi.mocked(state.sessions.attention).mockReturnValueOnce([item as never])
    expect(await state.invoke(AGENT_CHAT_CHANNELS.attention, { folder: REPO })).toEqual({ ok: true, data: [item] })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.attention, { folder: null })).toEqual({ ok: true, data: [] })
    // The one-shot return stands in for the recording implementation, so the mock's own calls are the record.
    expect(vi.mocked(state.sessions.attention).mock.calls).toEqual([[REPO], [null]])
    const untrusted = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.attention, { folder: REPO }, untrusted))).toBe('unauthorized')
    expect(state.refused).toEqual([AGENT_CHAT_CHANNELS.attention])
  })

  it('refuses agentChat:attention for an unknown folder before reaching the session manager', async () => {
    const state = rig()
    for (const folder of ['/elsewhere', '/work/repo/../other']) {
      expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.attention, { folder }))).toBe('unauthorized')
    }
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.attention, { folder: REPO, chatId: 'chat_1' }))).toBe('invalid_input')
    expect(state.calls).toEqual([])
  })
})

describe('agent chat models IPC', () => {
  it('serves agentChat:models for a chat or, before one starts, an agent, passing only refresh', async () => {
    const state = rig()
    expect(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: null, chatId: 'chat_1', refresh: true })).toEqual({ ok: true, data: { current: [] } })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: REPO, agentId: 'omp' })).toEqual({ ok: true, data: { current: [] } })
    expect(state.calls).toEqual([['chatModels', { folder: null, id: 'chat_1' }, { refresh: true }], ['otherHost', { folder: null, id: 'chat_1' }], ['catalogModels', 'omp', { refresh: false }]])
  })

  it('refuses an agentChat:models request naming both a chat and an agent, neither, or an untracked folder', async () => {
    const state = rig()
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: REPO, chatId: 'chat_1', agentId: 'omp' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: REPO }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: REPO, agentId: '../omp' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: '/elsewhere', agentId: 'omp' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })
})

describe('agent chat setModel IPC', () => {
  it('passes the chat, the choice and a loader of the chat’s own catalog to the session manager', async () => {
    const state = rig()
    expect(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { folder: REPO, chatId: 'chat_1', provider: 'openai-codex', modelId: 'gpt-6-sol', effort: 'medium' })).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { folder: null, chatId: 'chat_1', provider: 'anthropic', modelId: 'claude-opus-5-5' })).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    const [first, second] = state.calls
    expect(first.slice(0, 3)).toEqual(['setModel', { folder: REPO, id: 'chat_1' }, { provider: 'openai-codex', modelId: 'gpt-6-sol', effort: 'medium' }])
    expect(second.slice(0, 3)).toEqual(['setModel', { folder: null, id: 'chat_1' }, { provider: 'anthropic', modelId: 'claude-opus-5-5' }])
    // The loader is the chat's catalog, asked only when the session manager calls it.
    expect(state.calls).toHaveLength(2)
    await (first[3] as () => Promise<unknown>)()
    expect(state.calls.at(-1)).toEqual(['chatModels', { folder: REPO, id: 'chat_1' }])
  })

  it('refuses an unknown effort, a missing model, an extra field or an untracked folder before reaching the session manager', async () => {
    const state = rig(), base = { folder: REPO, chatId: 'chat_1', provider: 'openai-codex', modelId: 'gpt-6-sol' }
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { ...base, effort: 'turbo' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { ...base, modelId: '' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { ...base, executable: 'omp.exe' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setModel, { ...base, folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })
})

describe('agent chat setMode IPC', () => {
  it('passes the chat and the mode to the session manager, behind the sender guard', async () => {
    const state = rig()
    expect(await state.invoke(AGENT_CHAT_CHANNELS.setMode, { folder: REPO, chatId: 'chat_1', mode: 'unattended' })).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    expect(state.calls).toEqual([['setMode', { folder: REPO, id: 'chat_1' }, 'unattended']])
    const untrusted = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, REQUESTS[AGENT_CHAT_CHANNELS.setMode], untrusted))).toBe('unauthorized')
    expect(state.refused).toEqual([AGENT_CHAT_CHANNELS.setMode])
    expect(state.calls).toHaveLength(1)
  })

  it('refuses an unknown mode, a missing mode, an extra field or an untracked folder before reaching the session manager', async () => {
    const state = rig(), base = { folder: REPO, chatId: 'chat_1', mode: 'plan' }
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, { ...base, mode: 'yolo' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, { folder: REPO, chatId: 'chat_1' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, { ...base, flags: ['--dangerously-skip-permissions'] }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, { ...base, folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })

  it('answers a non-Antigravity chat with the session manager\'s own refusal', async () => {
    const state = rig()
    vi.mocked(state.sessions.setMode).mockRejectedValueOnce(new DomainError('unsupported_agent', 'Only an Antigravity chat has a permission mode to switch.'))
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setMode, REQUESTS[AGENT_CHAT_CHANNELS.setMode]))).toBe('unsupported_agent')
  })
})

describe('agent chat transfer IPC', () => {
  it('passes the chat, the target and main\'s own model check to the session manager, behind the sender guard', async () => {
    const state = rig()
    const request = { folder: REPO, chatId: 'chat_1', agent: 'antigravity', model: 'gemini-4-neon', thinking: 'high' }
    expect(await state.invoke(AGENT_CHAT_CHANNELS.transfer, request)).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { folder: null, chatId: 'chat_1', agent: 'omp' })).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    expect(state.calls).toEqual([
      ['transfer', { folder: REPO, id: 'chat_1' }, { agent: 'antigravity', model: 'gemini-4-neon', thinking: 'high' }, state.checkModel],
      ['transfer', { folder: null, id: 'chat_1' }, { agent: 'omp' }, state.checkModel]
    ])
    const untrusted = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, request, untrusted))).toBe('unauthorized')
    expect(state.refused).toEqual([AGENT_CHAT_CHANNELS.transfer])
    expect(state.calls).toHaveLength(2)
  })

  it('refuses a missing or malformed agent, a bad thinking level, an extra field or an untracked folder before reaching the session manager', async () => {
    const state = rig(), base = { folder: REPO, chatId: 'chat_1', agent: 'antigravity' }
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { folder: REPO, chatId: 'chat_1' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { ...base, agent: '../omp' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { ...base, thinking: 'turbo' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { ...base, model: '' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { ...base, executable: 'agy.exe' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { ...base, folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })

  it('answers a refused move with the session manager\'s own reason', async () => {
    const state = rig()
    vi.mocked(state.sessions.transfer).mockRejectedValueOnce(new DomainError('busy', 'Wait for the current turn to end before moving the chat.'))
    expect(await state.invoke(AGENT_CHAT_CHANNELS.transfer, { folder: REPO, chatId: 'chat_1', agent: 'antigravity' }))
      .toEqual({ ok: false, error: { code: 'busy', message: 'Wait for the current turn to end before moving the chat.' } })
  })
})

describe('agent chat setDesktopControl IPC', () => {
  it('passes only the resolved chat, on/off and the requesting sender, and answers the owner state', async () => {
    const state = rig()
    expect(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { folder: REPO, chatId: 'chat_1', on: true })).toEqual({ ok: true, data: { phase: 'starting' } })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { folder: null, chatId: 'chat_1', on: false })).toEqual({ ok: true, data: { phase: 'starting' } })
    expect(state.calls).toEqual([
      ['setDesktopControl', { folder: REPO, id: 'chat_1' }, true, TRUSTED.sender], ['setDesktopControl', { folder: null, id: 'chat_1' }, false, TRUSTED.sender]
    ])
  })

  it('refuses argv, env, a path, config text, a confirmation or a non-boolean on before reaching desktop control', async () => {
    const state = rig(), base = { folder: REPO, chatId: 'chat_1', on: true }
    for (const extra of [{ args: ['--config', 'x'] }, { env: { TEMP: 'C:\\x' } }, { path: 'C:\\x\\config.yml' }, { tempDir: 'C:\\x' },
      { config: 'computer:\n  enabled: true\n' }, { computer: { enabled: true } }, { confirmed: true }]) {
      expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { ...base, ...extra }))).toBe('invalid_input')
    }
    for (const on of ['true', 1, null]) expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { ...base, on }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { folder: REPO, chatId: 'chat_1' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.setDesktopControl, { ...base, folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })

  it('adds the chat’s desktop-control phase to every snapshot it answers', async () => {
    const state = rig()
    for (const channel of [AGENT_CHAT_CHANNELS.start, AGENT_CHAT_CHANNELS.snapshot, AGENT_CHAT_CHANNELS.setSurface, AGENT_CHAT_CHANNELS.setMode, AGENT_CHAT_CHANNELS.transfer]) {
      expect(await state.invoke(channel, REQUESTS[channel])).toEqual({ ok: true, data: { ...SNAPSHOT, desktopControl: 'off' } })
    }
  })

  it('answers agentChat:desktopElsewhere with whether another instance holds control, reaching nothing else (dc-lock-ui)', async () => {
    const state = rig()
    expect(await state.invoke(AGENT_CHAT_CHANNELS.desktopElsewhere, undefined)).toEqual({ ok: true, data: false })
    state.desktopControl.elsewhere.mockReturnValue(true)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.desktopElsewhere, undefined)).toEqual({ ok: true, data: true })
    expect(state.calls).toEqual([])
  })
})

describe('agent chat voice while desktop control is active (dc-voice-lock)', () => {
  const cleanups: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!()
  })
  // `ownedHere`'s owner is the project-less chat `chat_owner`; the Magos is a folder chat.
  const OWNER = { folder: null, chatId: 'chat_owner' }
  const MAGOS = { folder: REPO, chatId: 'chat_magos' }
  const refusal = { ok: false, error: { code: 'desktop_control_active', message: 'Locked while desktop control is on: press Esc or Stop first.' } }

  it('refuses a send to the Magos with desktop_control_active and delivers one to the owner chat', async () => {
    const a = await ownedHere()
    cleanups.push(a.dispose)
    const state = rig(a.control)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...MAGOS, text: 'Approve the plan' })).toEqual(refusal)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...OWNER, text: 'Click Save' })).toEqual({ ok: true, data: null })
    expect(state.calls).toEqual([['send', { folder: null, id: 'chat_owner' }, { text: 'Click Save' }]])
  })

  it('refuses any answer to another chat, delivers a deny to the owner chat, and still refuses the owner chat an approving answer', async () => {
    const a = await ownedHere()
    cleanups.push(a.dispose)
    const state = rig(a.control)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.answer, { ...MAGOS, promptId: 'p1', optionId: 'deny' })).toEqual(refusal)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.answer, { ...MAGOS, promptId: 'p2', fields: [{ fieldId: 'f1', optionIds: [], text: 'yes' }] })).toEqual(refusal)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.answer, { ...OWNER, promptId: 'p3', optionId: 'deny' })).toEqual({ ok: true, data: null })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.answer, { ...OWNER, promptId: 'p4', optionId: 'allow_once' })).toEqual(refusal)
    expect(state.calls).toEqual([['answer', { folder: null, id: 'chat_owner' }, { promptId: 'p3', optionId: 'deny' }]])
  })

  it('refuses a send to every chat in instance B while A holds the named mutex, and delivers it once the mutex is free', async () => {
    const b = heldElsewhere()
    cleanups.push(b.dispose)
    const state = rig(b.control)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...OWNER, text: 'Hello' })).toEqual(refusal)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...MAGOS, text: 'Hello' })).toEqual(refusal)
    expect(state.calls).toEqual([])
    b.report('free')
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...MAGOS, text: 'Hello' })).toEqual({ ok: true, data: null })
    expect(state.calls).toEqual([['send', { folder: REPO, id: 'chat_magos' }, { text: 'Hello' }]])
  })

  it('delivers sends and answers to every chat as before once the owner has stopped', async () => {
    const a = await ownedHere()
    cleanups.push(a.dispose)
    const state = rig(a.control)
    const stopped = a.stop()
    a.exitOwner()
    await stopped
    expect(await state.invoke(AGENT_CHAT_CHANNELS.send, { ...MAGOS, text: 'Hello' })).toEqual({ ok: true, data: null })
    expect(await state.invoke(AGENT_CHAT_CHANNELS.answer, { ...MAGOS, promptId: 'p1', optionId: 'allow_once' })).toEqual({ ok: true, data: null })
    expect(state.calls.map(call => call[0])).toEqual(['send', 'answer'])
  })
})

describe('agent chat IPC behind the sender guard', () => {
  for (const [label, event] of [
    ['another page', { sender: {}, senderFrame: frame('https://example.com/') }],
    ['a subframe of the app page', { sender: {}, senderFrame: frame(`${APP_URL}/`, {}) }],
    ['no frame', { sender: {}, senderFrame: null }]
  ] as const) it(`answers unauthorized to ${label} and never reaches a handler`, async () => {
    const state = rig()
    for (const channel of INVOKED) expect(codeOf(await state.invoke(channel, REQUESTS[channel], event as unknown as IpcMainInvokeEvent))).toBe('unauthorized')
    expect(state.calls).toEqual([])
    expect(state.confirmTerminalStop).not.toHaveBeenCalled()
    expect(state.refused.sort()).toEqual(INVOKED)
  })
})

describe('agent chat IPC requests a renderer cannot shape', () => {
  it('refuses unknown keys on every channel, including launch fields and a confirmation', async () => {
    const state = rig()
    for (const channel of INVOKED) {
      for (const extra of [{ executable: '/bin/sh' }, { args: ['-c'] }, { cwd: '/' }, { env: { A: '1' } }, { confirmed: true }, { force: true }]) {
        expect(codeOf(await state.invoke(channel, { ...REQUESTS[channel], ...extra }))).toBe('invalid_input')
      }
    }
    expect(state.calls).toEqual([])
    expect(state.confirmTerminalStop).not.toHaveBeenCalled()
  })

  // `desktopElsewhere` names no chat or folder: it takes no payload at all, refused by the shape test above.
  const CHAT_CHANNELS = INVOKED.filter(channel => channel !== AGENT_CHAT_CHANNELS.desktopElsewhere)

  it('refuses a missing or malformed payload', async () => {
    const state = rig()
    for (const channel of CHAT_CHANNELS) {
      expect(codeOf(await state.invoke(channel, undefined))).toBe('invalid_input')
      expect(codeOf(await state.invoke(channel, { ...REQUESTS[channel], chatId: '../escape' }))).toBe('invalid_input')
    }
    expect(state.calls).toEqual([])
  })

  it('refuses a folder outside the registry before reaching the session manager', async () => {
    const state = rig()
    for (const channel of CHAT_CHANNELS) expect(codeOf(await state.invoke(channel, { ...REQUESTS[channel], folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })

  it('passes a project-less chat with a null folder', async () => {
    const state = rig()
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.snapshot, { folder: null, chatId: 'chat_1' }))).toBe('ok')
    expect(state.calls).toEqual([['snapshot', { folder: null, id: 'chat_1' }]])
  })

  it('passes setSurface the Main-owned confirmation for this request’s sender only', async () => {
    const state = rig()
    const sender = { id: 'requesting window' }
    await state.invoke(AGENT_CHAT_CHANNELS.setSurface, REQUESTS[AGENT_CHAT_CHANNELS.setSurface], { ...TRUSTED, sender } as unknown as IpcMainInvokeEvent)
    const confirm = state.calls[0][3] as (chat: unknown) => Promise<boolean>
    expect(state.calls[0].slice(0, 3)).toEqual(['setSurface', { folder: REPO, id: 'chat_1' }, 'gui'])
    await confirm({ id: 'chat_1' })
    expect(state.confirmTerminalStop).toHaveBeenCalledExactlyOnceWith(sender, { id: 'chat_1' })
  })

  it('answers a GUI start refused for a live terminal as busy_elsewhere', async () => {
    const state = rig()
    vi.mocked(state.sessions.start).mockResolvedValueOnce({ code: 'busy_elsewhere' })
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.start, REQUESTS[AGENT_CHAT_CHANNELS.start]))).toBe('busy_elsewhere')
  })
})

describe('agent chat images over IPC', () => {
  it('stages an image behind the guard: the decoded bytes reach the manager for the resolved chat, and its ref is answered', async () => {
    const state = rig()
    expect(state.listeners.has(AGENT_CHAT_CHANNELS.stageImage)).toBe(true)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, REQUESTS[AGENT_CHAT_CHANNELS.stageImage])).toEqual({ ok: true, data: { image: IMAGE } })
    expect(state.calls).toHaveLength(1)
    const [name, ref, bytes] = state.calls[0]
    expect([name, ref]).toEqual(['stageImage', { folder: REPO, id: 'chat_1' }])
    expect(Buffer.compare(bytes as Buffer, SWATCH)).toBe(0)
  })

  it('refuses an untrusted sender, an unknown key and a data URL before the manager', async () => {
    const state = rig(), request = REQUESTS[AGENT_CHAT_CHANNELS.stageImage]
    const untrusted = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, request, untrusted))).toBe('unauthorized')
    expect(state.refused).toEqual([AGENT_CHAT_CHANNELS.stageImage])
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, { ...request, mime: 'image/png' }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, { ...request, data: `data:image/png;base64,${request.data as string}` }))).toBe('invalid_input')
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, { ...request, folder: '/elsewhere' }))).toBe('unauthorized')
    expect(state.calls).toEqual([])
  })

  it('answers the manager’s not_found for a chat that does not exist', async () => {
    const state = rig()
    vi.mocked(state.sessions.stageImage).mockRejectedValueOnce(new DomainError('not_found', 'The chat no longer exists.'))
    expect(codeOf(await state.invoke(AGENT_CHAT_CHANNELS.stageImage, REQUESTS[AGENT_CHAT_CHANNELS.stageImage]))).toBe('not_found')
  })

  it('forwards a send’s image ids with its text, and leaves them out of a text-only send', async () => {
    const state = rig()
    await state.invoke(AGENT_CHAT_CHANNELS.send, { ...REQUESTS[AGENT_CHAT_CHANNELS.send], text: '', imageIds: [IMAGE.id] })
    await state.invoke(AGENT_CHAT_CHANNELS.send, REQUESTS[AGENT_CHAT_CHANNELS.send])
    expect(state.calls).toEqual([
      ['send', { folder: REPO, id: 'chat_1' }, { text: '', imageIds: [IMAGE.id] }],
      ['send', { folder: REPO, id: 'chat_1' }, { text: 'Hello' }]
    ])
  })
})

let harness: Harness | undefined
let userData: string | undefined
afterEach(() => {
  harness?.cleanup()
  if (userData !== undefined) rmSync(userData, { recursive: true, force: true })
  harness = userData = undefined
})

/** A saved epic with one ticket in a temp repository, its desktop workspace, and the app's chat and image stores. */
async function evidenceRig() {
  const h = harness = createHarness()
  const data = userData = mkdtempSync(join(tmpdir(), 'dm-evidence-'))
  const orchestrator = h.open('orchestrator')
  await orchestrator.initializeRepository({ name: 'evidence-repo' })
  const epic = await orchestrator.createEpic({ title: 'Sign-in' })
  const draft = await orchestrator.updatePlanDraft({ epicId: epic.id, ops: [{ op: 'add_ticket', ref: 'one', sprint: '1', ticket: { title: 'Fix the form' } }] })
  await orchestrator.savePlan({ epicId: epic.id, expectedDraftRevision: draft.draftRevision })
  const ticketId = draft.refMap['one'] ?? ''
  const desktop = h.open('desktop', { transport: 'desktop' })
  const upload = vi.spyOn(desktop, 'uploadAttachment')
  const chatImages = createChatImages({ root: join(data, 'chat-images') })
  const store = createChatStore({ root: join(data, 'chats'), images: chatImages })
  const folder = h.root
  const handlers = createAgentChatHandlers({
    registry: { resolve: path => (path === folder ? folder : null) },
    sessions: {} as AgentChatSessions, confirmTerminalStop: async () => false, models: {} as OmpModels, checkModel: async () => undefined,
    evidence: { chats: store, chatImages, workspace: path => { expect(path).toBe(folder); return desktop } },
    desktopControl: { set: async () => ({ phase: 'off' as const }), phaseOf: () => 'off' as const, locked: () => false, owner: () => null, elsewhere: () => false }
  })
  const listeners = new Map<string, Listener>()
  registerAgentChatIpc(guardIpc({ handle: (channel, listener) => void listeners.set(channel, listener) }, { appUrl: APP_URL }), handlers, event => event.sender)
  const attach = async (request: Record<string, unknown>) => (await listeners.get(AGENT_CHAT_CHANNELS.attachEvidence)!(TRUSTED, request)) as CommandResult<{ commentId: string; attachmentId: string }>
  const chat = (fields: Partial<ChatRecord> = {}): ChatRecord =>
    store.createChat({ folder, agent: 'omp', model: null, role: 'worker', allowSave: false, title: 'Sign-in review', ...fields })
  const image = async (owner: ChatRecord) => (await chatImages.put({ folder: owner.folder, chatId: owner.id }, SWATCH)).id
  const toolImage = async (owner: ChatRecord, bytes: Buffer) => (await chatImages.putToolImage({ folder: owner.folder, chatId: owner.id }, bytes)).id
  return { desktop, upload, folder, epicId: epic.id, ticketId, attach, chat, image, toolImage }
}

describe('agentChat:attachEvidence on a real folder workspace', () => {
  it('stores the image as one evidence attachment claimed by one comment on the bound ticket; a repeat returns that comment', async () => {
    const r = await evidenceRig()
    const bound = r.chat({ epicId: r.epicId })
    const imageId = await r.image(bound)
    const request = { folder: r.folder, chatId: bound.id, imageId, epicId: r.epicId, ticketId: r.ticketId }
    const first = await r.attach(request)
    expect(first).toEqual({ ok: true, data: { commentId: expect.stringMatching(/^cm_/), attachmentId: expect.stringMatching(/^im_/) } })
    // A repeat after it, and two at once, all answer the first comment and stage nothing more.
    expect(await r.attach(request)).toEqual(first)
    expect(await Promise.all([r.attach(request), r.attach(request)])).toEqual([first, first])
    expect(r.upload).toHaveBeenCalledTimes(1)
    if (!first.ok) throw new Error(first.error.message)
    const { commentId, attachmentId } = first.data
    const comments = await r.desktop.listComments({ epicId: r.epicId })
    expect(comments).toHaveLength(1)
    expect(comments[0]).toMatchObject({
      id: commentId, ticketId: r.ticketId, author: { role: 'desktop' }, body: `Evidence from Sign-in review (chat image ${imageId})`,
      attachments: [{ id: attachmentId, mime: 'image/png', width: 64, height: 64, bytes: SWATCH.length, label: `Chat image ${imageId}`, purpose: 'evidence' }]
    })
    expect(await r.desktop.getAttachment({ attachmentId, as: 'metadata' })).toMatchObject({ owner: { kind: 'comment', id: commentId } })
  })

  it('comments on the epic itself without a ticket, and accepts a chat bound before epicId by its transfer', async () => {
    const r = await evidenceRig()
    const legacy = r.chat({ transferEpicId: r.epicId })
    const imageId = await r.image(legacy)
    const attached = await r.attach({ folder: r.folder, chatId: legacy.id, imageId, epicId: r.epicId })
    expect(attached.ok).toBe(true)
    const [comment] = await r.desktop.listComments({ epicId: r.epicId })
    expect(comment).toMatchObject({ ticketId: null, attachments: [{ label: `Chat image ${imageId}`, purpose: 'evidence' }] })
  })
})

describe('agentChat:attachEvidence refusals', () => {
  it('refuses an unbound epic, a project-less chat and another chat’s image, attaching nothing', async () => {
    const r = await evidenceRig()
    const bound = r.chat({ epicId: r.epicId })
    const elsewhere = r.chat({ epicId: 'ep_other' })
    const unbound = r.chat()
    const projectless = r.chat({ folder: null, epicId: r.epicId })
    const foreign = await r.image(elsewhere)
    const ask = (chat: ChatRecord, imageId: string) => r.attach({ folder: r.folder, chatId: chat.id, imageId, epicId: r.epicId, ticketId: r.ticketId })
    expect(codeOf(await ask(elsewhere, foreign))).toBe('unauthorized')
    expect(codeOf(await ask(unbound, await r.image(unbound)))).toBe('unauthorized')
    // A project-less chat is in no folder: named with this one it is not found, and a null folder is no request.
    expect(codeOf(await ask(projectless, await r.image(projectless)))).toBe('unauthorized')
    expect(codeOf(await r.attach({ folder: null, chatId: projectless.id, imageId: foreign, epicId: r.epicId }))).toBe('invalid_input')
    expect(codeOf(await ask(bound, foreign))).toBe('not_found')
    expect(r.upload).not.toHaveBeenCalled()
    expect(await r.desktop.listComments({ epicId: r.epicId })).toEqual([])
  })

  it('refuses a WebP tool image as invalid_input before staging anything', async () => {
    const r = await evidenceRig()
    const bound = r.chat({ epicId: r.epicId })
    const webp = await r.toolImage(bound, webpBytes(64, 64))
    const refused = await r.attach({ folder: r.folder, chatId: bound.id, imageId: webp, epicId: r.epicId, ticketId: r.ticketId })
    expect(refused).toEqual({ ok: false, error: expect.objectContaining({ code: 'invalid_input', message: 'Only PNG and JPEG images can be attached as evidence; this one is WebP.' }) })
    expect(r.upload).not.toHaveBeenCalled()
    expect(await r.desktop.listComments({ epicId: r.epicId })).toEqual([])
  })
})

describe('agent chat push', () => {
  function window(): ChatWindow & { sent: unknown[][] } {
    const sent: unknown[][] = []
    return { sent, isDestroyed: () => false, webContents: { isDestroyed: () => false, send: (channel, ...args) => { sent.push([channel, ...args]) } } }
  }

  it('sends validated events on agentChat:event and drops anything else', () => {
    const open = window()
    const push = createAgentChatPush(() => [open])
    const event: AgentChatEvent = { type: 'status', folder: REPO, chatId: 'chat_1', status: 'idle' }
    push(event)
    push({ ...event, raw: '{"type":"system"}' } as unknown as AgentChatEvent)
    push({ type: 'line', folder: REPO, chatId: 'chat_1', text: 'raw CLI line' } as unknown as AgentChatEvent)
    expect(open.sent).toEqual([[AGENT_CHAT_CHANNELS.event, event]])
  })
})

describe('agent chat models IPC: the other host', () => {
  const ANTIGRAVITY = { id: 'antigravity', kind: 'antigravity', displayName: 'Antigravity' }
  const OPTION = { provider: 'antigravity', id: 'gemini-4-neon', name: 'Gemini 4 Neon', line: 'gemini', revision: '4', efforts: ['high'], images: true, contextWindow: null, reasoning: true, inputCost: null }

  it('adds the other host, with its catalog, for a chat that may move to a signed-in host', async () => {
    const state = rig()
    vi.mocked(state.sessions.otherHost).mockResolvedValueOnce({ agent: ANTIGRAVITY, kept: true } as never)
    vi.mocked(state.models.catalogModels).mockResolvedValueOnce([OPTION] as never)
    expect(await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: null, chatId: 'chat_1' }))
      .toEqual({ ok: true, data: { current: [], other: { agentId: 'antigravity', displayName: 'Antigravity', options: [OPTION], kept: true } } })
    expect(state.sessions.otherHost).toHaveBeenCalledWith({ folder: null, id: 'chat_1' })
    expect(state.models.catalogModels).toHaveBeenCalledWith('antigravity', { refresh: false })
  })

  it('has no other field when the other host is signed out or not connected, and none for an agent before a chat starts', async () => {
    const state = rig()
    const view = await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: null, chatId: 'chat_1' })
    expect(view).toEqual({ ok: true, data: { current: [] } })
    expect(view.ok && 'other' in (view.data as object)).toBe(false)
    await state.invoke(AGENT_CHAT_CHANNELS.models, { folder: REPO, agentId: 'omp' })
    expect(state.calls.filter(call => call[0] === 'otherHost')).toHaveLength(1)
  })
})
