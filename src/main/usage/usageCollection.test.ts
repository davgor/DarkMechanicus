import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatRecord } from '../../shared/agents/chat'
import { startUsageCollection } from './usageCollection'

const MINUTE = 60_000
const DAY = 86_400_000
const NOW = Date.parse('2027-01-10T00:00:00.000Z')

function chatOf(id: string, updatedAt = NOW): ChatRecord {
  return { id, folder: '/work', updatedAt: new Date(updatedAt).toISOString() } as ChatRecord
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {}
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function rig(options: { running?: ChatRecord[]; startup?: ChatRecord[]; collect?: (chat: ChatRecord) => Promise<unknown> } = {}) {
  const turnListeners: Array<(chat: ChatRecord) => void> = []
  const exitListeners: Array<(chat: ChatRecord) => void> = []
  const collect = vi.fn(options.collect ?? (async () => ({ recorded: 0, skipped: 0 })))
  const warn = vi.fn()
  const deps = {
    collect,
    onTurnEnd: (listener: (chat: ChatRecord) => void) => { turnListeners.push(listener); return () => undefined },
    onExit: (listener: (chat: ChatRecord) => void) => { exitListeners.push(listener); return () => undefined },
    running: () => options.running ?? [],
    startupChats: () => options.startup ?? [],
    now: () => NOW,
    log: { warn }
  }
  return {
    deps, collect, warn,
    turn: (chat: ChatRecord) => { for (const listener of turnListeners) listener(chat) },
    exit: (chat: ChatRecord) => { for (const listener of exitListeners) listener(chat) }
  }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('usage collection: triggers', () => {
  it('collects a running terminal every five minutes, and never again once the app quits', async () => {
    const terminal = chatOf('terminal')
    const r = rig({ running: [terminal] })
    const collection = startUsageCollection(r.deps)
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(r.collect.mock.calls).toEqual([[terminal], [terminal]])
    await collection.close()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(r.collect).toHaveBeenCalledTimes(2)
  })

  it('collects a chat once at its exit, at once', async () => {
    const chat = chatOf('gui')
    const r = rig()
    startUsageCollection(r.deps)
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.collect).toHaveBeenCalledExactlyOnceWith(chat)
  })

  it('waits two seconds after a turn ends, and a newer turn end restarts the wait', async () => {
    const chat = chatOf('gui')
    const r = rig()
    startUsageCollection(r.deps)
    r.turn(chat)
    await vi.advanceTimersByTimeAsync(1500)
    r.turn(chat)
    await vi.advanceTimersByTimeAsync(1500)
    expect(r.collect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(500)
    expect(r.collect).toHaveBeenCalledExactlyOnceWith(chat)
  })
})

describe('usage collection: ordering and startup', () => {
  it('runs a turn-end collect and an exit collect of one chat one after the other, never together', async () => {
    const chat = chatOf('gui'), events: string[] = []
    const gates: Array<{ promise: Promise<void>; resolve: () => void }> = []
    const r = rig({ collect: async (collected) => {
      const gate = deferred()
      gates.push(gate)
      events.push(`start ${collected.id}`)
      await gate.promise
      events.push(`end ${collected.id}`)
      return { recorded: 0, skipped: 0 }
    } })
    startUsageCollection(r.deps)
    r.turn(chat)
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(2000)
    expect(events).toEqual(['start gui'])
    gates[0].resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['start gui', 'end gui', 'start gui'])
    gates[1].resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(events).toEqual(['start gui', 'end gui', 'start gui', 'end gui'])
  })

  it('collects only chats updated in the last seven days at startup, newest first', async () => {
    const fresh = chatOf('fresh', NOW - 2 * DAY), newest = chatOf('newest', NOW - DAY), old = chatOf('old', NOW - 8 * DAY)
    const r = rig({ startup: [fresh, old, newest] })
    startUsageCollection(r.deps)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.collect.mock.calls.map(([chat]) => chat.id)).toEqual(['newest', 'fresh'])
  })
})

describe('usage collection: quit and failures', () => {
  it('stops the timers and starts nothing at quit, even for a turn or exit already seen', async () => {
    const chat = chatOf('gui')
    const r = rig({ running: [chat] })
    const collection = startUsageCollection(r.deps)
    r.turn(chat)
    await collection.close()
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.collect).not.toHaveBeenCalled()
  })

  it('starts no collect queued before quit, and lets the running one finish', async () => {
    const chat = chatOf('gui'), started: string[] = []
    const gate = deferred()
    const r = rig({ collect: async (collected) => {
      started.push(collected.id)
      await gate.promise
      return { recorded: 0, skipped: 0 }
    } })
    const collection = startUsageCollection(r.deps)
    r.exit(chat)
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(0)
    const closing = collection.close()
    gate.resolve()
    await closing
    expect(started).toEqual(['gui'])
  })

  it('logs a failed collect with the chat id and error code only, and keeps collecting', async () => {
    const chat = chatOf('gui')
    let failing = true
    const r = rig({ collect: async () => {
      if (failing) { failing = false; throw Object.assign(new Error('private path /Users/x'), { code: 'EACCES' }) }
      return { recorded: 0, skipped: 0 }
    } })
    startUsageCollection(r.deps)
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('EACCES'))
    expect(r.warn.mock.calls[0][0]).toContain('gui')
    expect(r.warn.mock.calls[0][0]).not.toContain('private path')
    r.exit(chat)
    await vi.advanceTimersByTimeAsync(0)
    expect(r.collect).toHaveBeenCalledTimes(2)
  })
})
