import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_CONTROL_MUTEX, EscHookAlreadyOwnedError, HEARTBEAT_LIMIT_MS, PING_LIMIT_MS, createEscWatchdog, escHookCommand,
  parseHookLine, startEscHook, type EscHookLine, type EscKill
} from './escHook'

const HB: EscHookLine = { type: 'hb', n: 1 }
const PING: EscHookLine = { type: 'key', vk: 0xe8, down: true, injected: true, lowerIl: false, own: true, kind: 1 }
const PHYSICAL_ESC: EscHookLine = { type: 'key', vk: 27, down: true, injected: false, lowerIl: false, own: false, kind: 0 }
const INJECTED_ESC: EscHookLine = { type: 'key', vk: 27, down: true, injected: true, lowerIl: false, own: true, kind: 2 }

/** The PowerShell script inside the launch's `-EncodedCommand`. */
function scriptOf(args: string[]): string {
  return Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le')
}

describe('parseHookLine', () => {
  it('reads each helper line', () => {
    expect(parseHookLine('{"type":"mutex","state":"owned","abandoned":true,"qpcNs":1}')).toEqual({ type: 'mutex', state: 'owned', abandoned: true })
    expect(parseHookLine('{"type":"mutex","state":"already-owned","abandoned":false}'))
      .toEqual({ type: 'mutex', state: 'already-owned', abandoned: false })
    expect(parseHookLine('{"type":"ready","pid":7,"hook":true,"error":0,"qpcNs":1}')).toEqual({ type: 'ready', pid: 7, hook: true, error: 0 })
    expect(parseHookLine('{"type":"key","vk":27,"down":true,"injected":false,"lowerIl":false,"own":false,"kind":0,"qpcNs":5}'))
      .toEqual(PHYSICAL_ESC)
    expect(parseHookLine('{"type":"hb","n":1,"qpcNs":2}')).toEqual(HB)
    expect(parseHookLine('{"type":"sent","kind":2,"vk":27,"count":2,"error":0,"qpcNs":3}')).toEqual({ type: 'sent', kind: 2, vk: 27, count: 2, error: 0 })
    expect(parseHookLine('{"type":"exit","why":"parent-exited","qpcNs":4}')).toEqual({ type: 'exit', why: 'parent-exited' })
  })

  it('ignores anything that is not a well-formed helper line', () => {
    for (const text of [
      '', 'Add-Type: compile error', 'null', '[1]', '"key"', '{"type":"other"}',
      '{"type":"ready","pid":7,"hook":"yes","error":0}',
      '{"type":"key","vk":27,"down":true,"lowerIl":false,"own":false,"kind":0}',
      '{"type":"key","vk":"27","down":true,"injected":false,"lowerIl":false,"own":false,"kind":0}',
      '{"type":"hb"}', '{"type":"sent","kind":1,"vk":232}', '{"type":"exit","why":3}',
      '{"type":"mutex","state":"mine","abandoned":false}', '{"type":"mutex","state":"owned"}'
    ]) {
      expect(parseHookLine(text), text).toBeNull()
    }
  })
})

function clocked() {
  let at = 10_000
  const watchdog = createEscWatchdog(() => at)
  return { watchdog, advance: (ms: number) => { at += ms } }
}

describe('createEscWatchdog gaps with an injected clock', () => {
  it('decides heartbeat-lost after a 1001 ms heartbeat gap and nothing at 999 ms', () => {
    const { watchdog, advance } = clocked()
    watchdog.observe(HB)
    watchdog.observe(PING)
    advance(HEARTBEAT_LIMIT_MS - 1)
    expect(watchdog.check()).toBeNull()
    advance(2)
    expect(watchdog.check()).toBe('heartbeat-lost')
  })

  it('decides ping-lost after a 2501 ms ping gap and nothing at 2499 ms', () => {
    const { watchdog, advance } = clocked()
    watchdog.observe(PING)
    for (let elapsed = 0; elapsed < PING_LIMIT_MS - 1; elapsed += 500) {
      const step = Math.min(500, PING_LIMIT_MS - 1 - elapsed)
      advance(step)
      watchdog.observe(HB)
    }
    expect(watchdog.check()).toBeNull()
    advance(2)
    watchdog.observe(HB)
    expect(watchdog.check()).toBe('ping-lost')
  })

  it('counts both gaps from its creation until the first line', () => {
    const { watchdog, advance } = clocked()
    advance(HEARTBEAT_LIMIT_MS + 1)
    expect(watchdog.check()).toBe('heartbeat-lost')
  })
})

describe('createEscWatchdog decisions', () => {
  it('takes only own-tagged key-down pings as liveness', () => {
    const { watchdog, advance } = clocked()
    advance(PING_LIMIT_MS)
    watchdog.observe(HB)
    watchdog.observe({ ...PING, down: false })
    watchdog.observe({ ...PING, own: false, kind: 0 })
    watchdog.observe({ ...PING, kind: 2 })
    advance(1)
    expect(watchdog.check()).toBe('ping-lost')
  })

  it('decides hook-exited for the helper exit and its exit line', () => {
    const { watchdog } = clocked()
    expect(watchdog.exited()).toBe('hook-exited')
    expect(watchdog.observe({ type: 'exit', why: 'stdin-closed' })).toBe('hook-exited')
  })

  it('decides physical-esc only for a physical Escape key-down', () => {
    const { watchdog } = clocked()
    expect(watchdog.observe(INJECTED_ESC)).toBeNull()
    expect(watchdog.observe({ ...PHYSICAL_ESC, lowerIl: true })).toBeNull()
    expect(watchdog.observe({ ...PHYSICAL_ESC, down: false })).toBeNull()
    expect(watchdog.observe({ type: 'sent', kind: 2, vk: 27, count: 2, error: 0 })).toBeNull()
    expect(watchdog.observe(PHYSICAL_ESC)).toBe('physical-esc')
  })
})

describe('escHookCommand', () => {
  it('runs the bundled helper in Windows PowerShell with the validated -ParentPid, heartbeat and ping', () => {
    const { file, args } = escHookCommand(4321, 200, 900)
    expect(file.toLowerCase()).toMatch(/windowspowershell\\v1\.0\\powershell\.exe$/)
    expect(args.slice(0, -1)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand'])
    const script = scriptOf(args)
    expect(script).toContain('Add-Type -TypeDefinition @\'')
    expect(script).toContain('exit [DmEscHook]::Run(4321, 200, 900)')
    expect(scriptOf(escHookCommand(17).args)).toContain('exit [DmEscHook]::Run(17, 250, 1000)')
  })

  it('refuses anything but positive integers', () => {
    expect(() => escHookCommand(0)).toThrow(/parentPid/)
    expect(() => escHookCommand(1.5)).toThrow(/parentPid/)
    expect(() => escHookCommand(1, -1)).toThrow(/heartbeatMs/)
    expect(() => escHookCommand(1, 250, Number.NaN)).toThrow(/pingMs/)
  })

  it('stops the ping thread before it unhooks, and sends no tagged key after the unhook', () => {
    const script = scriptOf(escHookCommand(1).args)
    const quit = script.slice(script.indexOf('static void Quit(string why)'))
    const stop = quit.indexOf('StopPings.Set();')
    const join = quit.indexOf('pinger.Join();')
    const guard = quit.indexOf('lock (SendLock) { unhooked = true; }')
    const unhook = quit.indexOf('UnhookWindowsHookEx(hook)')
    expect(stop).toBeGreaterThan(-1)
    expect(stop).toBeLessThan(join)
    expect(join).toBeLessThan(guard)
    expect(guard).toBeLessThan(unhook)
    expect(script).toContain('while (!StopPings.WaitOne(pingMs)) Send(1, 0xE8);')
    expect(script).toMatch(/static void Send\(int kind, ushort vk\) \{\s+lock \(SendLock\) \{\s+if \(unhooked\) return;/)
  })

  it('logs only Escape and its own tagged keys, and swallows its own keys', () => {
    const script = scriptOf(escHookCommand(1).args)
    expect(script).toMatch(/if \(k\.vkCode == 0x1B \|\| own\) \{\s+Emit\(/)
    expect(script).toContain('if (own) return (IntPtr)1;')
    expect(script.match(/Emit\("\{\\"type\\":\\"key\\"/g)).toHaveLength(1)
  })
})

interface FakeHelper {
  child: ChildProcessWithoutNullStreams
  stdin: string[]
  line(value: EscHookLine | string): Promise<void>
  exit(): void
  kill: ReturnType<typeof vi.fn>
}

/** A helper child speaking the JSON-lines protocol from the test; `kill` ends it at once. */
function fakeHelper(): FakeHelper {
  const emitter = new EventEmitter()
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const written: string[] = []
  stdin.on('data', (chunk: Buffer) => { written.push(chunk.toString()) })
  const state = { exitCode: null as number | null, signalCode: null as string | null }
  const exit = () => {
    if (state.exitCode !== null) return
    state.exitCode = 1
    emitter.emit('exit', 1, null)
  }
  const kill = vi.fn(() => { exit(); return true })
  const child = Object.defineProperties(Object.assign(emitter, { stdin, stdout, stderr: new PassThrough(), pid: 4242, kill }), {
    exitCode: { get: () => state.exitCode },
    signalCode: { get: () => state.signalCode }
  }) as unknown as ChildProcessWithoutNullStreams
  return {
    child, stdin: written, kill, exit,
    async line(value) {
      stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\r\n`)
      await new Promise((done) => { setImmediate(done) })
    }
  }
}

const OWNED: EscHookLine = { type: 'mutex', state: 'owned', abandoned: false }
const READY = { type: 'ready', pid: 4242, hook: true, error: 0 } as const

/** The helper's first two lines once it owns the mutex and has installed the hook. */
async function ready(helper: FakeHelper): Promise<void> {
  await helper.line(OWNED)
  await helper.line(READY)
}

function startWith(helper: FakeHelper, kills: EscKill[]) {
  return startEscHook({ onKill: (kill) => kills.push(kill), now: () => Date.now(), parentPid: 99, spawnHelper: () => helper.child })
}

afterEach(() => { vi.useRealTimers() })
const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })

describe('startEscHook start and ping loss', () => {
  it('starts the helper with -ParentPid and resolves once the hook is installed', async () => {
    const helper = fakeHelper()
    const spawnHelper = vi.fn((_file: string, _args: string[]) => helper.child)
    const starting = startEscHook({ onKill: () => {}, parentPid: 99, spawnHelper })
    await helper.line('Add-Type output that is not JSON')
    await helper.line(HB)
    await helper.line(OWNED)
    await helper.line(READY)
    const hook = await starting
    expect(hook.pid).toBe(4242)
    expect(scriptOf(spawnHelper.mock.calls[0][1])).toContain('[DmEscHook]::Run(99, 250, 1000)')
    expect(scriptOf(spawnHelper.mock.calls[0][1])).toContain(`new Mutex(false, @"${DESKTOP_CONTROL_MUTEX}")`)
    expect(DESKTOP_CONTROL_MUTEX).toBe('Local\\DarkMechanicus.DesktopControl')
    await hook.stop()
  })

  it('decides ping-lost on its watchdog when pings stop while heartbeats continue', async () => {
    fake()
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    await starting
    const start = Date.now()
    await helper.line(PING)
    for (let i = 0; i < 9; i++) {
      vi.advanceTimersByTime(250)
      await helper.line(HB)
    }
    expect(kills).toEqual([])
    vi.advanceTimersByTime(PING_LIMIT_MS + 100 - (Date.now() - start))
    expect(kills).toEqual([{ reason: 'ping-lost', atMs: expect.any(Number) }])
    expect(kills[0].atMs - start).toBeGreaterThan(PING_LIMIT_MS)
    helper.exit()
    expect(kills).toHaveLength(1)
  })
})

describe('startEscHook heartbeat loss and Escape', () => {
  it('decides heartbeat-lost when the helper goes silent', async () => {
    fake()
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    await starting
    vi.advanceTimersByTime(HEARTBEAT_LIMIT_MS)
    expect(kills).toEqual([])
    vi.advanceTimersByTime(100)
    expect(kills.map((kill) => kill.reason)).toEqual(['heartbeat-lost'])
  })

  it('passes an injected Escape through and decides physical-esc on a physical one, once', async () => {
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    const hook = await starting
    const seen: EscHookLine[] = []
    const unsubscribe = hook.onLine((line) => seen.push(line))
    hook.selfTestEscape()
    await helper.line(INJECTED_ESC)
    expect(helper.stdin.join('')).toBe('esc\n')
    expect(kills).toEqual([])
    await helper.line(PHYSICAL_ESC)
    await helper.line(PHYSICAL_ESC)
    expect(kills).toEqual([{ reason: 'physical-esc', atMs: expect.any(Number), line: PHYSICAL_ESC }])
    unsubscribe()
    await helper.line(HB)
    expect(seen).toEqual([INJECTED_ESC, PHYSICAL_ESC, PHYSICAL_ESC])
    await hook.stop()
  })
})

describe('startEscHook exit and stop', () => {
  it('decides hook-exited when the helper process ends', async () => {
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    const hook = await starting
    helper.exit()
    expect(kills.map((kill) => kill.reason)).toEqual(['hook-exited'])
    hook.selfTestEscape()
    await hook.stop()
    expect(helper.kill).not.toHaveBeenCalled()
  })

  it('decides hook-exited from the helper exit line', async () => {
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    await starting
    await helper.line({ type: 'exit', why: 'parent-exited' })
    expect(kills.map((kill) => kill.reason)).toEqual(['hook-exited'])
  })

  it('stops without a decision: quit on stdin, then force after the grace', async () => {
    fake()
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    const hook = await starting
    const stopped = hook.stop()
    await new Promise((done) => { setImmediate(done) })
    expect(helper.stdin.join('')).toBe('quit\n')
    expect(helper.kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(3000)
    await stopped
    expect(helper.kill).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(10_000)
    expect(kills).toEqual([])
  })
})

describe('startEscHook readiness failures', () => {
  it('rejects when the helper cannot install the hook', async () => {
    const helper = fakeHelper()
    const starting = startWith(helper, [])
    const rejected = expect(starting).rejects.toThrow('could not install the hook (error 5)')
    await helper.line(OWNED)
    await helper.line({ ...READY, hook: false, error: 5 })
    await rejected
    expect(helper.kill).toHaveBeenCalledTimes(1)
  })

  it('rejects when the helper exits before it is ready', async () => {
    const helper = fakeHelper()
    const starting = startWith(helper, [])
    helper.exit()
    await expect(starting).rejects.toThrow('exited before it was ready')
  })

  it('rejects when the helper fails to start', async () => {
    const helper = fakeHelper()
    const starting = startWith(helper, [])
    helper.child.emit('error', new Error('ENOENT'))
    await expect(starting).rejects.toThrow('failed to start: ENOENT')
  })

  it('rejects and ends the helper when no ready line comes within 30 s', async () => {
    fake()
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    vi.advanceTimersByTime(30_000)
    await expect(starting).rejects.toThrow('sent no ready line')
    expect(helper.kill).toHaveBeenCalledTimes(1)
    expect(kills).toEqual([])
  })
})

describe('startEscHook mutex ownership', () => {
  it('rejects with EscHookAlreadyOwnedError when another process holds the mutex', async () => {
    const helper = fakeHelper()
    const kills: EscKill[] = []
    const starting = startWith(helper, kills)
    const rejected = expect(starting).rejects.toBeInstanceOf(EscHookAlreadyOwnedError)
    await helper.line({ type: 'mutex', state: 'already-owned', abandoned: false })
    await rejected
    helper.exit()
    expect(kills).toEqual([])
  })

  it('rejects a ready line that no owned mutex line preceded', async () => {
    const helper = fakeHelper()
    const starting = startWith(helper, [])
    const rejected = expect(starting).rejects.toThrow('without owning the desktop-control mutex')
    await helper.line(READY)
    await rejected
    expect(helper.kill).toHaveBeenCalledTimes(1)
  })
})

describe('releasing a mouse button a terminated desktop helper left pressed', () => {
  async function running() {
    const helper = fakeHelper(), kills: EscKill[] = []
    const starting = startWith(helper, kills)
    await ready(helper)
    return { helper, kills, hook: await starting }
  }

  it.each([[1, true], [0, false]])('asks the helper and answers once it did (count %i)', async (count, released) => {
    const { helper, hook, kills } = await running()
    const releasing = hook.releaseButton('right')
    await helper.line({ type: 'released', count, error: 0 })
    expect(await releasing).toBe(released)
    expect(helper.stdin).toEqual(['release right\n'])
    expect(kills).toEqual([])
    await hook.stop()
  })

  it('still asks it after its decision, while control ends', async () => {
    const { helper, hook, kills } = await running()
    await helper.line(PHYSICAL_ESC)
    expect(kills).toHaveLength(1)
    const releasing = hook.releaseButton('left')
    await helper.line({ type: 'released', count: 1, error: 0 })
    expect(await releasing).toBe(true)
    await hook.stop()
  })

  it('answers false when the helper is gone, ends meanwhile or stays silent', async () => {
    const ends = await running()
    const releasing = ends.hook.releaseButton('left')
    ends.helper.exit()
    expect(await releasing).toBe(false)
    expect(await ends.hook.releaseButton('left')).toBe(false)
    expect(ends.helper.stdin).toEqual(['release left\n'])
    fake()
    const silent = await running()
    const waiting = silent.hook.releaseButton('left')
    await vi.advanceTimersByTimeAsync(500)
    expect(await waiting).toBe(false)
    silent.helper.exit()
  })
})
