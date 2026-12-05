import { describe, expect, it, vi } from 'vitest'
import { DomainError } from '../../core/errors'
import type { AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { TerminalListener, TerminalStart } from '../terminals/terminalSessions'
import type { AgentView } from '../../shared/desktop/api'
import { createMailTransport, deliverMailOnSurface, pasteBoardOnSurface, launchChatOnSurface, resumeChatOnSurface, startChatOnSurface } from './chatSurfaceStart'

const at = '2026-11-26T00:00:00.000Z'

function chat(surface: ChatRecord['surface']): ChatRecord {
  return { id: 'chat_1', folder: '/repo', agent: 'claude', model: null, role: 'planner', allowSave: true, title: 'Planner', createdAt: at, updatedAt: at, sessionId: null, surface }
}

type GuiStart = AgentChatSnapshot | { code: 'busy_elsewhere' }
const snapshot = (status: string): GuiStart => ({ status }) as unknown as AgentChatSnapshot

function starters(gui: () => Promise<GuiStart>, terminal: () => Promise<TerminalStart> = () => Promise.resolve({ state: 'running', pid: 1 })) {
  return { agentChats: { start: vi.fn(gui) }, terminals: { start: vi.fn(terminal) }, onError: vi.fn() }
}

describe('startChatOnSurface on the GUI', () => {
  it('starts the one GUI session with the kickoff as its first message and answers null once it runs', async () => {
    const deps = starters(() => Promise.resolve(snapshot('idle')))
    expect(await startChatOnSurface(deps, chat('gui'), 'Plan this')).toBeNull()
    expect(deps.agentChats.start.mock.calls).toEqual([[chat('gui'), { firstMessage: 'Plan this' }]])
    expect(deps.terminals.start).not.toHaveBeenCalled()
  })

  it.each([
    [{ code: 'busy_elsewhere' } as const, 'The chat is running in a terminal.'],
    [snapshot('signed_out'), 'The agent is signed out. Sign in from Agents, then start the chat again.'],
    [snapshot('failed'), 'The agent process did not start.'],
    [snapshot('exited'), 'The agent process did not start.']
  ])('says why the GUI agent did not start (%j)', async (started, reason) => {
    expect(await startChatOnSurface(starters(() => Promise.resolve(started)), chat('gui'), 'k')).toBe(reason)
  })
})

describe('startChatOnSurface in a terminal', () => {
  it('starts the terminal with the kickoff, answering null when it runs and its message when it does not', async () => {
    const running = starters(() => Promise.reject(new Error('unused')))
    expect(await startChatOnSurface(running, chat('terminal'), 'k')).toBeNull()
    expect(running.terminals.start.mock.calls).toEqual([[chat('terminal'), { kickoff: 'k' }]])
    const refused = starters(() => Promise.reject(new Error('unused')), () => Promise.resolve({ state: 'refused', message: 'Folder is missing.' }))
    expect(await startChatOnSurface(refused, chat('terminal'), 'k')).toBe('Folder is missing.')
  })
})

describe('startChatOnSurface failures', () => {
  it('answers a refusal without reporting it, and reports an unexpected failure', async () => {
    const refused = starters(() => Promise.reject(new DomainError('busy', 'The chat is busy.')))
    expect(await startChatOnSurface(refused, chat('gui'), 'k')).toBe('The chat is busy.')
    expect(refused.onError).not.toHaveBeenCalled()
    const failed = new Error('spawn EACCES')
    const broken = starters(() => Promise.reject(failed))
    expect(await startChatOnSurface(broken, chat('gui'), 'k')).toBe('spawn EACCES')
    expect(broken.onError.mock.calls).toEqual([[failed]])
  })

  it('answers a thrown non-error as its text', async () => {
    const odd = starters(() => Promise.reject('plain failure'))
    expect(await startChatOnSurface(odd, chat('gui'), 'k')).toBe('plain failure')
    expect(odd.onError.mock.calls).toEqual([['plain failure']])
  })
})

describe('launchChatOnSurface', () => {
  it('tells a signed-out agent apart from a failure on both surfaces, so a caller may try another agent', async () => {
    expect(await launchChatOnSurface(starters(() => Promise.resolve(snapshot('signed_out'))), chat('gui'), 'k'))
      .toEqual({ state: 'signed_out', message: 'The agent is signed out. Sign in from Agents, then start the chat again.' })
    const signedOut = starters(() => Promise.reject(new Error('unused')), () => Promise.resolve({ state: 'signed_out', message: 'Not signed in.' }))
    expect(await launchChatOnSurface(signedOut, chat('terminal'), 'k')).toEqual({ state: 'signed_out', message: 'Not signed in.' })
    const refused = starters(() => Promise.reject(new Error('unused')), () => Promise.resolve({ state: 'refused', message: 'Folder is missing.' }))
    expect(await launchChatOnSurface(refused, chat('terminal'), 'k')).toEqual({ state: 'failed', message: 'Folder is missing.' })
    expect(await launchChatOnSurface(starters(() => Promise.resolve(snapshot('idle'))), chat('gui'), 'k')).toEqual({ state: 'running' })
  })
})

function resumers(gui: () => Promise<GuiStart>) {
  const attached: ChatRecord[] = []
  return {
    attached,
    agentChats: { start: vi.fn(gui) },
    terminals: {
      attach: vi.fn(async (ref: ChatRecord, _listener?: TerminalListener) => { attached.push(ref); return { state: 'running' as const, pid: 1, snapshot: '' } }),
      detach: vi.fn()
    }
  }
}

describe('resumeChatOnSurface', () => {
  it('wakes a GUI chat through the one GUI session manager with no kickoff, never a terminal', async () => {
    const deps = resumers(() => Promise.resolve(snapshot('idle')))
    expect(await resumeChatOnSurface(deps, chat('gui'))).toBeNull()
    expect(deps.agentChats.start.mock.calls).toEqual([[chat('gui')]])
    expect(deps.attached).toEqual([])
    expect(await resumeChatOnSurface(resumers(() => Promise.resolve(snapshot('signed_out'))), chat('gui')))
      .toBe('The agent is signed out. Sign in from Agents, then start the chat again.')
  })

  it('attaches a terminal chat (and a chat stored before surfaces) as before', async () => {
    for (const surface of ['terminal', undefined] as const) {
      const deps = resumers(() => Promise.reject(new Error('unused')))
      expect(await resumeChatOnSurface(deps, chat(surface))).toBeNull()
      expect([deps.attached, deps.agentChats.start.mock.calls, deps.terminals.detach.mock.calls.length]).toEqual([[chat(surface)], [], 1])
    }
  })

  it('lets a GUI refusal reach the caller, as a terminal attach refusal does', async () => {
    const deps = resumers(() => Promise.reject(new DomainError('unsupported', 'Forge World merge resolvers run only in the terminal.')))
    await expect(resumeChatOnSurface(deps, chat('gui'))).rejects.toMatchObject({ code: 'unsupported' })
  })
})

describe('deliverMailOnSurface', () => {
  const mail = [{ id: 'mm_1', seq: 1, body: 'first' }, { id: 'mm_2', seq: 2, body: 'second' }]
  const deliverers = (gui: () => Promise<GuiStart>, claimed = mail, running = false) => ({
    agentChats: { start: vi.fn(gui), send: vi.fn((_ref: unknown, _input: { text: string }) => Promise.resolve()) },
    terminals: { isRunning: vi.fn(() => running), pasteIfRunning: vi.fn((_chat: unknown, _text: string) => running) },
    claimPeerInput: vi.fn(() => claimed)
  })

  it('starts the GUI session and sends the claimed messages as one turn', async () => {
    const deps = deliverers(() => Promise.resolve(snapshot('idle')))
    expect(await deliverMailOnSurface(deps, chat('gui'), mail)).toBeNull()
    expect(deps.agentChats.send).toHaveBeenCalledTimes(1)
    const text = deps.agentChats.send.mock.calls[0]![1].text
    expect(text).toContain('"id": "mm_1"')
    expect(text).toContain('"id": "mm_2"')
  })

  it.each(['terminal', undefined] as const)('leaves the mail of a %s chat whose terminal is stopped pending: nothing is started, claimed or pasted', async surface => {
    const deps = deliverers(() => Promise.resolve(snapshot('idle')))
    expect(await deliverMailOnSurface(deps, chat(surface), mail)).toMatch(/terminal that is not running/)
    expect([deps.agentChats.start, deps.claimPeerInput, deps.agentChats.send, deps.terminals.pasteIfRunning].map(fn => fn.mock.calls.length)).toEqual([0, 0, 0, 0])
  })

  it('claims the mail of a running terminal and pastes it once as one packet, never starting the GUI', async () => {
    const deps = deliverers(() => Promise.resolve(snapshot('idle')), mail, true)
    expect(await deliverMailOnSurface(deps, chat('terminal'), mail)).toBeNull()
    expect(deps.claimPeerInput).toHaveBeenCalledOnce()
    const pastes = deps.terminals.pasteIfRunning.mock.calls
    expect(pastes).toHaveLength(1)
    expect(pastes[0]![1]).toContain('"id": "mm_1"')
    expect(pastes[0]![1]).toContain('"id": "mm_2"')
    expect([deps.agentChats.start, deps.agentChats.send].map(fn => fn.mock.calls.length)).toEqual([0, 0])
  })

  it('pastes nothing when the ledger already holds every message of a running terminal', async () => {
    const deps = deliverers(() => Promise.resolve(snapshot('idle')), [], true)
    expect(await deliverMailOnSurface(deps, chat('terminal'), mail)).toMatch(/already sent/)
    expect(deps.terminals.pasteIfRunning).not.toHaveBeenCalled()
  })

  it('claims nothing and sends nothing when the GUI agent did not start', async () => {
    const deps = deliverers(() => Promise.resolve(snapshot('failed')))
    expect(await deliverMailOnSurface(deps, chat('gui'), mail)).toBe('The agent process did not start.')
    expect([deps.claimPeerInput.mock.calls.length, deps.agentChats.send.mock.calls.length]).toEqual([0, 0])
  })

  it('sends nothing when every message was already claimed', async () => {
    const deps = deliverers(() => Promise.resolve(snapshot('idle')), [])
    expect(await deliverMailOnSurface(deps, chat('gui'), mail)).toMatch(/already sent/)
    expect(deps.agentChats.send).not.toHaveBeenCalled()
  })
})

describe('createMailTransport', () => {
  const message = { id: 'mm_1', seq: 1, body: 'first' }
  const transport = (kind: AgentView['kind']) => {
    const agentChats = { start: vi.fn(() => Promise.resolve(snapshot('idle'))), send: vi.fn((_ref: unknown, _input: { text: string }) => Promise.resolve()) }
    const claimPeerInput = vi.fn((_chat: ChatRecord, messages: readonly typeof message[]) => [...messages])
    const terminals = { isRunning: vi.fn(() => false), pasteIfRunning: vi.fn((_chat: unknown, _text: string) => false) }
    return { agentChats, claimPeerInput, transport: createMailTransport({ agentKind: () => kind, agentChats: () => agentChats, terminals, delivery: { claimPeerInput } }) }
  }

  it.each([['antigravity', true], ['omp', false], ['claude', false], ['custom', false]] as const)('owns the mail of a %s chat: %s', (kind, owns) => {
    expect(transport(kind).transport.owns(chat('gui'))).toBe(owns)
  })

  it('delivers through the ledger claim and the GUI manager', async () => {
    const { transport: mailTransport, claimPeerInput, agentChats } = transport('antigravity')
    expect(await mailTransport.deliver(chat('gui'), [message])).toBeNull()
    expect(claimPeerInput).toHaveBeenCalledWith(chat('gui'), [message])
    expect(agentChats.send.mock.calls[0]![1].text).toContain('"id": "mm_1"')
  })

  it('holds a cult member\'s mail until the cult wake gates it, then opens the one turn with the wake\'s text (DM-1243)', async () => {
    const { transport: mailTransport, agentChats } = transport('antigravity')
    const member = { ...chat('gui'), cultRunId: 'cr_1', cultRole: 'acolyte' as const }
    expect(await mailTransport.deliver(member, [message])).toContain('next cult wake')
    expect(agentChats.start).not.toHaveBeenCalled()
    mailTransport.gateCults({ mailLead: (chatId) => (chatId === member.id ? 'WAKE' : null) })
    expect(await mailTransport.deliver(member, [message])).toBeNull()
    expect(agentChats.send.mock.calls.map(([, input]) => input.text.split('\n\n')[0])).toEqual(['WAKE'])
  })
})

describe('pasteBoardOnSurface for a terminal chat', () => {
  const body = { id: 'board_1', text: 'Please continue.' }
  const pasters = (running: boolean, holds: boolean) => ({
    terminals: { paste: vi.fn((_chat: ChatRecord, _text: string, _id?: string): Promise<TerminalStart> => Promise.resolve({ state: 'running', pid: 4 })), isRunning: vi.fn(() => running) },
    agentChats: { start: vi.fn(), send: vi.fn() },
    agentKind: vi.fn((): AgentView['kind'] => (holds ? 'antigravity' : 'claude')),
    reserveBoardInput: vi.fn(() => true)
  })

  it('starts the terminal to paste, as it always has, for a chat that does not hold its delivery', async () => {
    const deps = pasters(false, false)
    expect(await pasteBoardOnSurface(deps, chat('terminal'), body)).toBeNull()
    expect(deps.terminals.paste).toHaveBeenCalledOnce()
  })

  it('pastes into the running terminal of a chat that holds its delivery', async () => {
    const deps = pasters(true, true)
    expect(await pasteBoardOnSurface(deps, chat('terminal'), body)).toBeNull()
    expect(deps.terminals.paste.mock.calls[0]![2]).toBe('board_1')
  })

  it('starts nothing for a chat that holds its delivery while its terminal is stopped, and says why', async () => {
    const deps = pasters(false, true)
    expect(await pasteBoardOnSurface(deps, chat('terminal'), body)).toMatch(/terminal that is not running/)
    expect(deps.terminals.paste).not.toHaveBeenCalled()
    expect(deps.agentChats.start).not.toHaveBeenCalled()
  })
})
