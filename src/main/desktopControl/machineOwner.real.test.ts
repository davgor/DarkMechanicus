import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { DESKTOP_CONTROL_MUTEX, escHookCommand, parseHookLine, type EscHookLine } from './escHook'
import { createMachineOwner, type MachineOwner } from './machineOwner'
import { startMutexProbe, type MutexProbe, type MutexState } from './mutexProbe'

/**
 * The real hook helpers and the real probe on the Windows host, on the real session mutex
 * `Local\DarkMechanicus.DesktopControl`: nothing else on this desktop holds it unless a build with this change runs.
 * Each helper installs its WH_KEYBOARD_LL hook only once it owns the mutex; no key is injected here beyond the
 * helpers' own swallowed liveness pings. Every process this file starts is killed by pid at the end, even on failure.
 */

const started: ChildProcessWithoutNullStreams[] = []

function running(child: ChildProcessWithoutNullStreams): boolean {
  return child.exitCode === null && child.signalCode === null
}

afterEach(async () => {
  for (const child of started.splice(0)) {
    if (!running(child)) continue
    child.kill()
    await once(child, 'exit')
  }
})

interface Arrival<T> {
  value: T
  /** `performance.now()` when the line arrived. */
  atMs: number
}

/** Lines as they arrive; `next` waits for the first unread one passing `test`. */
interface Arrivals<T> {
  push(value: T): void
  all(): T[]
  /** Marks everything that has arrived so far as read. */
  skip(): void
  next(test?: (value: T) => boolean): Promise<Arrival<T>>
}

function arrivals<T>(): Arrivals<T> {
  const seen: Arrival<T>[] = []
  let read = 0
  let wake: () => void = () => {}
  return {
    push(value) {
      seen.push({ value, atMs: performance.now() })
      wake()
    },
    all: () => seen.map((entry) => entry.value),
    skip: () => { read = seen.length },
    async next(test = () => true) {
      for (;;) {
        while (read < seen.length) {
          const entry = seen[read++]
          if (test(entry.value)) return entry
        }
        await new Promise<void>((resolve) => { wake = resolve })
      }
    }
  }
}

function lineReader<T>(child: ChildProcessWithoutNullStreams, parse: (text: string) => T | null): Arrivals<T> {
  const lines = arrivals<T>()
  createInterface({ input: child.stdout }).on('line', (text) => {
    const value = parse(text)
    if (value !== null) lines.push(value)
  })
  child.stderr.resume()
  return lines
}

/** Starts one real hook helper (parent: this test process); resolves with its first line, the mutex decision. */
async function startHelper() {
  const { file, args } = escHookCommand(process.pid)
  const child = spawn(file, args, { stdio: 'pipe', windowsHide: true })
  started.push(child)
  const exited = once(child, 'exit').then(([code]) => ({ code: code as number | null, atMs: performance.now() }))
  const lines = lineReader<EscHookLine>(child, parseHookLine)
  const first = (await lines.next()).value
  return { child, lines, exited, first }
}

/** A process holding a plain, non-owning handle to the mutex until its stdin closes. */
async function startHandleHolder() {
  const script = `$m = [System.Threading.Mutex]::OpenExisting('${DESKTOP_CONTROL_MUTEX}')
[Console]::Out.WriteLine('open'); [Console]::Out.Flush()
[void][Console]::In.ReadToEnd()
$m.Dispose()`
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { stdio: 'pipe', windowsHide: true })
  started.push(child)
  const lines = lineReader<string>(child, (text) => text.trim() || null)
  expect((await lines.next()).value).toBe('open')
  return child
}

/** One real probe for the enclosing describe; its lines as they arrive. The mutex must start free. */
function watchProbe(): Arrivals<MutexState> {
  const states = arrivals<MutexState>()
  let probe: MutexProbe | undefined
  beforeAll(async () => {
    const source = startMutexProbe()
    probe = source
    source.onState((state) => states.push(state))
    expect((await states.next()).value, 'the desktop-control mutex is already held on this desktop').toBe('free')
  })
  afterAll(async () => {
    await probe?.stop()
  })
  return states
}

describe.skipIf(process.platform !== 'win32')('the real desktop-control mutex and its holder\'s death', () => {
  const states = watchProbe()

  it('refuses a second helper, frees the mutex within 500 ms of taskkill /F of the holder, then owns a third', async () => {
    const one = await startHelper()
    expect(one.first).toEqual({ type: 'mutex', state: 'owned', abandoned: false })
    expect((await one.lines.next()).value).toMatchObject({ type: 'ready', hook: true })
    states.skip()
    await states.next((state) => state === 'held')

    const two = await startHelper()
    expect(two.first).toEqual({ type: 'mutex', state: 'already-owned', abandoned: false })
    expect((await two.exited).code).toBe(2)
    expect(two.lines.all()).toEqual([two.first])
    expect(running(one.child)).toBe(true)

    states.skip()
    const taskkill = spawn('taskkill.exe', ['/PID', String(one.child.pid), '/F'], { stdio: 'ignore', windowsHide: true })
    const taskkillExit = once(taskkill, 'exit')
    // The bound counts from the holder's observed death, not from taskkill.exe's own start-up.
    const died = await one.exited
    expect((await taskkillExit)[0]).toBe(0)
    const free = await states.next((state) => state === 'free')
    const freeMs = free.atMs - died.atMs
    console.log(`taskkill /F of the holder: probe read free ${freeMs.toFixed(1)} ms after the holder's exit`)
    expect(freeMs).toBeLessThanOrEqual(500)

    const three = await startHelper()
    expect(three.first).toMatchObject({ type: 'mutex', state: 'owned' })
    expect((await three.lines.next()).value).toMatchObject({ type: 'ready', hook: true })
    three.child.stdin.end('quit\n')
    expect((await three.exited).code).toBe(0)
    expect(three.lines.all()).toContainEqual({ type: 'exit', why: 'stdin-closed' })
  })

  it('reads free within 500 ms of TerminateProcess of the holder', async () => {
    const one = await startHelper()
    expect(one.first).toEqual({ type: 'mutex', state: 'owned', abandoned: false })
    states.skip()
    await states.next((state) => state === 'held')

    states.skip()
    const killStart = performance.now()
    process.kill(one.child.pid ?? 0)
    const free = await states.next((state) => state === 'free')
    const freeMs = free.atMs - killStart
    console.log(`TerminateProcess of the holder -> probe read free in ${freeMs.toFixed(1)} ms`)
    expect(freeMs).toBeLessThanOrEqual(500)
  })
})

describe.skipIf(process.platform !== 'win32')('the real desktop-control mutex abandoned by its holder', () => {
  const states = watchProbe()

  it('owns an abandoned mutex while another process keeps a non-owning handle, and the probe reads held', async () => {
    const one = await startHelper()
    expect(one.first).toEqual({ type: 'mutex', state: 'owned', abandoned: false })
    const holder = await startHandleHolder()

    const taskkill = spawn('taskkill.exe', ['/PID', String(one.child.pid), '/F'], { stdio: 'ignore', windowsHide: true })
    const taskkillExit = once(taskkill, 'exit')
    await one.exited
    expect((await taskkillExit)[0]).toBe(0)
    states.skip()
    for (let i = 0; i < 3; i++) expect((await states.next()).value, 'the open handle keeps the mutex alive').toBe('held')

    const two = await startHelper()
    expect(two.first).toEqual({ type: 'mutex', state: 'owned', abandoned: true })
    expect((await two.lines.next()).value).toMatchObject({ type: 'ready', hook: true })
    states.skip()
    await states.next((state) => state === 'held')

    two.child.stdin.end('quit\n')
    expect((await two.exited).code).toBe(0)
    states.skip()
    for (let i = 0; i < 3; i++) expect((await states.next()).value, 'the test handle still keeps the mutex alive').toBe('held')
    const holderExit = once(holder, 'exit')
    holder.stdin.end()
    await holderExit
    expect((await states.next((state) => state === 'free')).value).toBe('free')
  })
})

describe.skipIf(process.platform !== 'win32')('two real machine owners', () => {
  let userDataRoot: string
  const owners: MachineOwner[] = []

  beforeAll(async () => {
    userDataRoot = await mkdtemp(join(tmpdir(), 'dm-machine-owners-'))
  })

  afterAll(async () => {
    for (const owner of owners.splice(0)) {
      await owner.release()
      await owner.dispose()
    }
    await rm(userDataRoot, { recursive: true, force: true })
  })

  /** Polls `test` on the real clock (the probes are real processes); returns the ms it took, or Infinity past `ms`. */
  async function msUntil(test: () => boolean, ms: number): Promise<number> {
    const start = performance.now()
    for (;;) {
      const elapsed = performance.now() - start
      if (test()) return elapsed
      if (elapsed > ms) return Infinity
      await new Promise((resolve) => { setTimeout(resolve, 5) })
    }
  }

  it('refuses B while A owns; B turns held within 500 ms and free within 500 ms of A releasing', async () => {
    const ownerDir = join(userDataRoot, 'desktop-control')
    const a = createMachineOwner({ userData: join(userDataRoot, 'a'), ownerDir })
    const b = createMachineOwner({ userData: join(userDataRoot, 'b'), ownerDir })
    owners.push(a, b)
    expect(await msUntil(() => !a.held() && !b.held(), 10_000)).toBeLessThan(Infinity)

    const acquired = await a.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a' }, () => {})
    expect(acquired.ok).toBe(true)
    const heldMs = await msUntil(() => b.held(), 2000)
    console.log(`A acquired -> B held() true in ${heldMs.toFixed(1)} ms`)
    expect(heldMs).toBeLessThanOrEqual(500)
    expect(await b.acquire({ folder: 'C:\\work\\b', chatId: 'chat-b' }, () => {})).toEqual({ ok: false, reason: 'already-owned' })
    expect((await b.holder())?.note).toBe('chat chat-a in C:\\work\\a')

    await a.release()
    const freeMs = await msUntil(() => !b.held(), 2000)
    console.log(`A released -> B held() false in ${freeMs.toFixed(1)} ms`)
    expect(freeMs).toBeLessThanOrEqual(500)
  })
})
