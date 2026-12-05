import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { NamingControlError, type NamingOperation } from '../../shared/agents/chatNaming'
import { TEN_MINUTES } from '../../../resources/skitarii/extension/humanWait'
import { humanWaitCurrent, openHumanWait } from '../../../resources/skitarii/extension/humanWaitLease'
import type { ChatRef } from '../agents/chatStore'
import type { NamingOperationContext } from '../naming/controlPipe'
import type { AgentChatSessions } from './agentChatSessions'
import { createHumanWaitHost, withHumanWait, withPersonMessages, wireHumanWait, type HumanWaitClock } from './humanWaitHost'

const CHAT: ChatRef = { folder: '/repo', id: 'chat-one' }
const REQUEST = { question: 'Approve the blue fixture rollout?', why: 'Deployment may not start until you approve the target.' }
const MINUTE = 60_000

/** A clock the test moves by hand. */
function fakeClock(): HumanWaitClock & { advance(ms: number): void } {
  let now = 0
  const timers = new Set<{ at: number; callback: () => void }>()
  return {
    after(callback, ms) {
      const timer = { at: now + ms, callback }
      timers.add(timer)
      return () => { timers.delete(timer) }
    },
    advance(ms) {
      now += ms
      for (const timer of timers) {
        if (timer.at <= now && timers.delete(timer)) timer.callback()
      }
    }
  }
}

function rig(options: { sendFails?: true } = {}) {
  const clock = fakeClock()
  const state = { busy: true }
  const send = vi.fn(async (_chat: ChatRef, _text: string) => { if (options.sendFails) throw new Error('refused') })
  const revoke = vi.fn()
  const onError = vi.fn()
  let ids = 0
  const host = createHumanWaitHost({
    clock, send, revoke, onError, busy: () => state.busy,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`
  })
  const endTurn = (completed = true): void => { state.busy = false; host.turnEnded(CHAT.id, completed) }
  const startTurn = (): void => { state.busy = true }
  /** A request made in a turn that then ends: the wait is armed. */
  const arm = (request = REQUEST): void => { host.register(CHAT, request); endTurn() }
  const wakeId = (index = 0): string | undefined => send.mock.calls[index]?.[1].match(/waitId ([\da-f-]{36})/)?.[1]
  return { host, clock, send, revoke, onError, endTurn, startTurn, arm, wakeId, state }
}

describe('a human wait on a GUI chat', () => {
  it('arms only when the turn ends, then sends exactly one wake at ten minutes naming a fresh wait id', async () => {
    const r = rig()
    r.host.register(CHAT, REQUEST)
    r.clock.advance(TEN_MINUTES * 2)
    expect(r.send).not.toHaveBeenCalled()
    r.endTurn()
    r.clock.advance(TEN_MINUTES - 1)
    expect(r.send).not.toHaveBeenCalled()
    r.clock.advance(1)
    expect(r.send).toHaveBeenCalledOnce()
    const [chat, prompt] = r.send.mock.calls[0]!
    expect(chat).toEqual(CHAT)
    expect(prompt).toContain(REQUEST.question)
    expect(prompt).toContain(REQUEST.why)
    expect(prompt).toContain(`waitId ${r.wakeId()}`)
    expect(r.wakeId()).toMatch(/^[\da-f-]{36}$/)
    r.clock.advance(TEN_MINUTES * 3)
    r.endTurn()
    expect(r.send).toHaveBeenCalledOnce()
  })

  it('sends no wake when the person messages at minute five', () => {
    const r = rig()
    r.arm()
    r.clock.advance(5 * MINUTE)
    r.host.personMessage(CHAT.id)
    r.clock.advance(TEN_MINUTES)
    expect(r.send).not.toHaveBeenCalled()
    expect(() => r.host.claim(CHAT.id, r.wakeId() ?? 'x'.repeat(36))).toThrow(NamingControlError)
  })

  it('drops a request the person answers before the turn ends', () => {
    const r = rig()
    r.host.register(CHAT, REQUEST)
    r.host.personMessage(CHAT.id)
    r.endTurn()
    r.clock.advance(TEN_MINUTES * 2)
    expect(r.send).not.toHaveBeenCalled()
  })

})

describe('a human wait’s requests and clearing', () => {
  it('replaces a request made before the turn ended, and refuses another once armed', () => {
    const r = rig()
    r.host.register(CHAT, REQUEST)
    r.host.register(CHAT, { question: 'Choose a target?', why: 'It sets the test matrix.' })
    r.endTurn()
    expect(() => r.host.register(CHAT, REQUEST)).toThrow(expect.objectContaining({ code: 'busy' }))
    r.clock.advance(TEN_MINUTES)
    expect(r.send).toHaveBeenCalledOnce()
    expect(r.send.mock.calls[0]![1]).toContain('Choose a target?')
    expect(r.send.mock.calls[0]![1]).not.toContain(REQUEST.question)
  })

  it('clears the wait when the chat stops', () => {
    const r = rig()
    r.arm()
    r.host.stopped(CHAT.id)
    r.clock.advance(TEN_MINUTES * 2)
    expect(r.send).not.toHaveBeenCalled()
    r.host.stopped(CHAT.id)
  })

  it('does not arm a request whose turn was stopped or failed, and a later normal turn end arms nothing', () => {
    const r = rig()
    r.host.register(CHAT, REQUEST)
    r.endTurn(false)
    r.startTurn()
    r.endTurn()
    r.clock.advance(TEN_MINUTES * 2)
    expect(r.send).not.toHaveBeenCalled()
  })

  it('ignores the turn end of a chat that made no request', () => {
    const r = rig()
    r.endTurn()
    r.clock.advance(TEN_MINUTES * 2)
    expect(r.send).not.toHaveBeenCalled()
  })

  it('refuses a request while no turn runs', () => {
    const r = rig()
    r.state.busy = false
    expect(() => r.host.register(CHAT, REQUEST)).toThrow(expect.objectContaining({ code: 'operation_unavailable' }))
  })

})

describe('a human wait’s wake', () => {
  it('holds a wake that falls due mid-turn until that turn ends', () => {
    const r = rig()
    r.arm()
    r.startTurn()
    r.clock.advance(TEN_MINUTES)
    expect(r.send).not.toHaveBeenCalled()
    r.endTurn()
    expect(r.send).toHaveBeenCalledOnce()
    r.startTurn()
    r.endTurn()
    expect(r.send).toHaveBeenCalledOnce()
  })

  it('gives a new request after the person re-engaged its own fresh wait id', () => {
    const r = rig()
    r.arm()
    r.clock.advance(TEN_MINUTES)
    r.host.personMessage(CHAT.id)
    r.startTurn()
    r.arm({ question: 'Choose a new target?', why: 'It determines the test matrix.' })
    r.clock.advance(TEN_MINUTES - 1)
    expect(r.send).toHaveBeenCalledOnce()
    r.clock.advance(1)
    expect(r.send).toHaveBeenCalledTimes(2)
    expect(r.wakeId(1)).not.toBe(r.wakeId(0))
  })

  it('reports a refused wake send and does not send it again', async () => {
    const r = rig({ sendFails: true })
    r.arm()
    r.clock.advance(TEN_MINUTES)
    await vi.waitFor(() => expect(r.onError).toHaveBeenCalledOnce())
    r.clock.advance(TEN_MINUTES * 2)
    r.endTurn()
    expect(r.send).toHaveBeenCalledOnce()
  })
})

describe('claiming a wake', () => {
  it('returns the request once, for the current wake id only', () => {
    const r = rig()
    r.arm()
    expect(() => r.host.claim(CHAT.id, '00000000-0000-4000-8000-000000000001')).toThrow(NamingControlError)
    r.clock.advance(TEN_MINUTES)
    const id = r.wakeId()!
    expect(() => r.host.claim(CHAT.id, '00000000-0000-4000-8000-0000000000ff')).toThrow(NamingControlError)
    expect(() => r.host.claim('other-chat', id)).toThrow(NamingControlError)
    expect(r.host.claim(CHAT.id, id)).toEqual(REQUEST)
    expect(() => r.host.claim(CHAT.id, id)).toThrow(NamingControlError)
  })

  it('revokes a contacted wait\'s lease when the person replies, and only then', () => {
    const r = rig()
    r.arm()
    r.clock.advance(TEN_MINUTES)
    r.host.personMessage(CHAT.id)
    expect(r.revoke).not.toHaveBeenCalled()
    r.startTurn()
    r.arm()
    r.clock.advance(TEN_MINUTES)
    const id = r.wakeId(1)!
    r.host.claim(CHAT.id, id)
    r.host.personMessage(CHAT.id)
    expect(r.revoke).toHaveBeenCalledExactlyOnceWith(id)
  })
})

describe('the human_wait control operation', () => {
  it('routes human_wait to the host and every other operation to the next dispatcher', () => {
    const r = rig()
    const next = vi.fn(() => ({ applied: true }))
    const routed = withHumanWait(r.host, next)
    const rename: NamingOperation = { op: 'name_chat', args: { title: 'A title' } }
    const bound = { binding: { folder: CHAT.folder, chatId: CHAT.id }, assertActive: vi.fn() } as unknown as NamingOperationContext
    expect(routed(rename, bound)).toEqual({ applied: true })
    expect(routed({ op: 'human_wait', args: REQUEST }, bound)).toEqual({ registered: true })
    expect(next).toHaveBeenCalledOnce()
  })

  const context = (chatId = CHAT.id): NamingOperationContext => ({
    binding: { folder: CHAT.folder, chatId }, assertActive: vi.fn()
  } as unknown as NamingOperationContext)
  const register: NamingOperation = { op: 'human_wait', args: REQUEST }

  it('registers a request for the chat its binding names, and claims the wake for that chat only', () => {
    const r = rig()
    expect(r.host.dispatch(register, context())).toEqual({ registered: true })
    r.endTurn()
    r.clock.advance(TEN_MINUTES)
    const claim: NamingOperation = { op: 'human_wait', args: { waitId: r.wakeId()! } }
    expect(() => r.host.dispatch(claim, context('other-chat'))).toThrow(NamingControlError)
    expect(r.host.dispatch(claim, context())).toEqual(REQUEST)
  })

  it('answers no other operation', () => {
    const r = rig()
    expect(() => r.host.dispatch({ op: 'name_chat', args: { title: 'A title' } }, context())).toThrow(expect.objectContaining({ code: 'operation_unavailable' }))
  })
})

describe('the host over the GUI session manager', () => {
  function sessions() {
    const state = { status: 'busy' as 'busy' | 'idle' }
    const listeners = { idle: new Set<(chatId: string, completed: boolean) => void>(), exit: new Set<(chatId: string) => void>() }
    const send = vi.fn(async (_ref: ChatRef, _input: { text: string }) => undefined)
    const fake = {
      send, snapshot: () => ({ status: state.status }) as ReturnType<AgentChatSessions['snapshot']>,
      onIdle: (listener: (chatId: string, completed: boolean) => void) => { listeners.idle.add(listener); return () => listeners.idle.delete(listener) },
      onExit: (listener: (chatId: string) => void) => { listeners.exit.add(listener); return () => listeners.exit.delete(listener) }
    }
    return { fake, send, listeners, state }
  }

  it('arms at the manager\'s idle, wakes with the real clock through a user turn, and revokes a contact in the app home', () => {
    vi.useFakeTimers()
    try {
      const home = mkdtempSync(join(tmpdir(), 'dm-human-wait-host-'))
      const { fake, send, listeners, state } = sessions()
      const host = wireHumanWait(fake, { home: () => home, onError: vi.fn() })
      host.register(CHAT, REQUEST)
      state.status = 'idle'
      for (const listener of listeners.idle) listener(CHAT.id, true)
      vi.advanceTimersByTime(TEN_MINUTES)
      expect(send).toHaveBeenCalledOnce()
      const id = (send.mock.calls[0]![1].text.match(/waitId ([\da-f-]{36})/))![1]!
      host.claim(CHAT.id, id)
      const release = openHumanWait(home, id, vi.fn())
      host.personMessage(CHAT.id)
      expect(humanWaitCurrent(home, id)).toBe(false)
      release()
      rmSync(home, { recursive: true, force: true })
    } finally {
      vi.useRealTimers()
    }
  })

})

describe('the host’s exit and person-message seams', () => {
  const sessions = () => {
    const listeners = { idle: new Set<(chatId: string, completed: boolean) => void>(), exit: new Set<(chatId: string) => void>() }
    const send = vi.fn(async (_ref: ChatRef, _input: { text: string }) => undefined)
    return { send, listeners, fake: { send, snapshot: () => ({ status: 'busy' }) as ReturnType<AgentChatSessions['snapshot']>,
      onIdle: (listener: (chatId: string, completed: boolean) => void) => { listeners.idle.add(listener); return () => listeners.idle.delete(listener) },
      onExit: (listener: (chatId: string) => void) => { listeners.exit.add(listener); return () => listeners.exit.delete(listener) } } }
  }

  it('clears the wait when the chat exits', () => {
    vi.useFakeTimers()
    try {
      const { fake, send, listeners } = sessions()
      const host = wireHumanWait(fake, { home: () => tmpdir(), onError: vi.fn() })
      host.register(CHAT, REQUEST)
      for (const listener of listeners.idle) listener(CHAT.id, true)
      for (const listener of listeners.exit) listener(CHAT.id)
      vi.advanceTimersByTime(TEN_MINUTES * 2)
      expect(send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats the person\'s message through the app window\'s sessions as the end of the wait, then sends it', async () => {
    const order: string[] = []
    const send = vi.fn(async (_ref: ChatRef, _input: { text: string }) => { order.push('send') })
    const wrapped = withPersonMessages({ send, other: 1 }, { personMessage: id => { order.push(`person ${id}`) } })
    await wrapped.send(CHAT, { text: 'hello' })
    expect(order).toEqual([`person ${CHAT.id}`, 'send'])
    expect(send).toHaveBeenCalledExactlyOnceWith(CHAT, { text: 'hello' })
    expect(wrapped.other).toBe(1)
  })
})

/** The host with a terminal: running or not, pasting into it, and the clock moved by hand. */
function terminalWaitRig(running = true) {
  const clock = fakeClock()
  const state = { running }
  const send = vi.fn(async (_chat: ChatRef, _text: string) => undefined)
  const paste = vi.fn((_chat: ChatRef, _text: string) => state.running)
  const revoke = vi.fn()
  let ids = 0
  const host = createHumanWaitHost({
    clock, send, revoke, onError: vi.fn(), busy: () => false,
    terminal: { running: () => state.running, paste },
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`
  })
  const wakeId = (): string | undefined => paste.mock.calls[0]?.[1].match(/waitId ([\da-f-]{36})/)?.[1]
  return { host, clock, state, send, paste, revoke, wakeId }
}

describe('a human wait on a chat in an agy terminal', () => {
  it('is armed by the call itself: one wake is pasted at ten minutes, naming a fresh wait id, and never sent as a GUI turn', () => {
    const r = terminalWaitRig()
    r.host.register(CHAT, REQUEST)
    r.clock.advance(TEN_MINUTES - 1)
    expect(r.paste).not.toHaveBeenCalled()
    r.clock.advance(1)
    expect(r.paste).toHaveBeenCalledOnce()
    const [chat, text] = r.paste.mock.calls[0]!
    expect(chat).toEqual(CHAT)
    expect(text).toContain(REQUEST.question)
    expect(text).toContain(`waitId ${r.wakeId()}`)
    r.clock.advance(TEN_MINUTES * 3)
    r.host.turnEnded(CHAT.id, true)
    expect(r.paste).toHaveBeenCalledOnce()
    expect(r.send).not.toHaveBeenCalled()
  })

  it('pastes no wake when the person types in the terminal at minute five, though the clock passes minute ten', () => {
    const r = terminalWaitRig()
    r.host.register(CHAT, REQUEST)
    r.clock.advance(5 * MINUTE)
    r.host.personMessage(CHAT.id)
    r.clock.advance(TEN_MINUTES)
    expect(r.paste).not.toHaveBeenCalled()
    expect(r.send).not.toHaveBeenCalled()
  })

})

describe('a human wait on a chat in an agy terminal: its end', () => {
  it('refuses a second request once armed, and arms a new one after the person typed', () => {
    const r = terminalWaitRig()
    r.host.register(CHAT, REQUEST)
    expect(() => r.host.register(CHAT, REQUEST)).toThrow(NamingControlError)
    r.host.personMessage(CHAT.id)
    r.host.register(CHAT, { question: 'Another?', why: 'New.' })
    r.clock.advance(TEN_MINUTES)
    expect(r.paste.mock.calls[0]![1]).toContain('Another?')
  })

  it('pastes nothing and drops the wait when the terminal stopped before ten minutes, and its claim is not found', () => {
    const r = terminalWaitRig()
    r.host.register(CHAT, REQUEST)
    r.state.running = false
    r.clock.advance(TEN_MINUTES)
    expect(r.paste).toHaveBeenCalledOnce()
    expect(() => r.host.claim(CHAT.id, '00000000-0000-4000-8000-000000000001')).toThrow(NamingControlError)
    r.state.running = true
    r.host.register(CHAT, REQUEST)
  })

  it('lets the wake be claimed once for its own id, and typing afterwards revokes a contact already made', () => {
    const r = terminalWaitRig()
    r.host.register(CHAT, REQUEST)
    r.clock.advance(TEN_MINUTES)
    const id = r.wakeId()!
    expect(r.host.claim(CHAT.id, id)).toEqual(REQUEST)
    expect(() => r.host.claim(CHAT.id, id)).toThrow(NamingControlError)
    r.host.personMessage(CHAT.id)
    expect(r.revoke).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('still needs a running turn for a chat that has no terminal either', () => {
    const r = terminalWaitRig(false)
    expect(() => r.host.register(CHAT, REQUEST)).toThrow(NamingControlError)
  })

})

describe('a human wait on a chat in an agy terminal: wiring', () => {
  it('wires the terminal sessions: running and paste are the terminal manager\'s own', () => {
    vi.useFakeTimers()
    try {
      const listeners: ((chatId: string, completed: boolean) => void)[] = []
      const fake = {
        send: vi.fn(async (_ref: ChatRef, _input: { text: string }) => undefined),
        snapshot: () => ({ status: 'idle' }) as ReturnType<AgentChatSessions['snapshot']>,
        onIdle: (listener: (chatId: string, completed: boolean) => void) => { listeners.push(listener); return () => undefined },
        onExit: () => () => undefined
      }
      const typed: ((chatId: string) => void)[] = []
      const terminals = {
        isRunning: vi.fn((chatId: string) => chatId === CHAT.id), pasteIfRunning: vi.fn((_chat: ChatRef, _text: string) => true),
        onPersonInput: vi.fn((listener: (chatId: string) => void) => { typed.push(listener); return () => undefined })
      }
      const host = wireHumanWait(fake, { home: () => 'unused', terminals, onError: vi.fn() })
      host.register(CHAT, REQUEST)
      typed[0]!(CHAT.id)
      vi.advanceTimersByTime(TEN_MINUTES)
      expect(terminals.pasteIfRunning).not.toHaveBeenCalled()
      host.register(CHAT, REQUEST)
      vi.advanceTimersByTime(TEN_MINUTES)
      expect(terminals.pasteIfRunning).toHaveBeenCalledOnce()
      expect(fake.send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
