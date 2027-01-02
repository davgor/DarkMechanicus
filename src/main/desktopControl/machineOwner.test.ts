import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EscHookAlreadyOwnedError, type EscHook } from './escHook'
import { guardLockVerdict } from './lockClassification'
import { ANOTHER_WINDOW, PROBE_FAILING_AFTER, PROBE_RESTART_MS, PROBE_SILENCE_LIMIT_MS, PROBE_START_LIMIT_MS, createMachineOwner, type MachineOwner, type OwnerRecord } from './machineOwner'
import type { MutexProbe, MutexState } from './mutexProbe'

interface FakeProbe extends MutexProbe {
  report(state: MutexState): void
  end(): void
}

/** A probe stream driven by the test. */
function fakeProbe(): FakeProbe {
  const states = new Set<(state: MutexState) => void>()
  const exits = new Set<() => void>()
  return {
    pid: 777,
    onState(listener) { states.add(listener); return () => { states.delete(listener) } },
    onExit(listener) { exits.add(listener); return () => { exits.delete(listener) } },
    stop: vi.fn(async () => {}),
    report(state) { for (const listener of states) listener(state) },
    end() { for (const listener of exits) listener() }
  }
}

function fakeHook(onStop: () => void = () => {}): EscHook {
  return { pid: 4242, onLine: () => () => {}, selfTestEscape: () => {}, releaseButton: async () => false, stop: vi.fn(async () => { onStop() }) }
}

let ownerDir: string
let ownerFile: string
const owners: MachineOwner[] = []

beforeEach(async () => {
  ownerDir = await mkdtemp(join(tmpdir(), 'dm-machine-owner-'))
  ownerFile = join(ownerDir, 'owner.json')
})

afterEach(async () => {
  vi.useRealTimers()
  for (const owner of owners.splice(0)) await owner.dispose()
  await rm(ownerDir, { recursive: true, force: true })
})

function ownerWith(probe: MutexProbe, startHook: () => Promise<EscHook> = async () => fakeHook(), userData = 'C:\\profiles\\a'): MachineOwner {
  const owner = createMachineOwner({ userData, ownerDir, startProbe: () => probe, startHook })
  owners.push(owner)
  return owner
}

const RECORD_X: OwnerRecord = {
  pid: process.pid, processStartTime: '2026-12-05T08:00:00.000Z', userData: 'C:\\profiles\\x', folder: 'C:\\work\\x',
  chatId: 'chat-x', since: '2026-12-05T08:01:00.000Z'
}

/** Reports the first `free` line over a leftover record and waits until the startup removal has deleted it. */
async function freeAfterStartup(probe: FakeProbe): Promise<void> {
  await writeFile(ownerFile, JSON.stringify(RECORD_X))
  probe.report('free')
  await vi.waitFor(() => { expect(existsSync(ownerFile)).toBe(false) })
}

describe('machineOwner held() follows the probe alone', () => {
  it('stays held when owner.json is deleted while the probe reports held; the note names another window', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    await writeFile(ownerFile, JSON.stringify(RECORD_X))
    probe.report('held')
    expect(owner.held()).toBe(true)
    expect(await owner.holder()).toEqual({ owner: RECORD_X, note: 'chat chat-x in C:\\work\\x' })

    await rm(ownerFile)
    probe.report('held')
    expect(owner.held()).toBe(true)
    expect(await owner.holder()).toEqual({ owner: null, note: ANOTHER_WINDOW })
    expect(ANOTHER_WINDOW).toBe('another Dark Mechanicus window')
  })

  it('locks on a corrupt owner.json while held, with the other-window note', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    probe.report('held')
    await writeFile(ownerFile, '{not json')
    expect(owner.held()).toBe(true)
    expect(await owner.holder()).toEqual({ owner: null, note: ANOTHER_WINDOW })
    expect(existsSync(ownerFile)).toBe(true)
  })

  it('does not lock on a corrupt owner.json while free, and removes it', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    await freeAfterStartup(probe)
    await writeFile(ownerFile, '{not json')
    probe.report('free')
    expect(owner.held()).toBe(false)
    expect(await owner.holder()).toBeNull()
    expect(existsSync(ownerFile)).toBe(false)
  })

  it('treats a record naming a live pid as stale while free, and removes it', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    await freeAfterStartup(probe)
    await writeFile(ownerFile, JSON.stringify(RECORD_X))
    expect(owner.held()).toBe(false)
    expect(await owner.holder()).toBeNull()
    expect(existsSync(ownerFile)).toBe(false)
  })
})

describe('machineOwner startup and probe exit', () => {
  it('removes a leftover record at startup, on the first free line', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    expect(owner.held()).toBe(true)
    await freeAfterStartup(probe)
    expect(owner.held()).toBe(false)
  })

  it('reads held before the first line and after the probe exits (fail closed)', () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    expect(owner.held()).toBe(true)
    probe.report('free')
    expect(owner.held()).toBe(false)
    probe.end()
    expect(owner.held()).toBe(true)
    probe.report('free')
    expect(owner.held()).toBe(true)
  })
})

describe('machineOwner firstReport', () => {
  it('settles firstReport on the first line, and only then', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    let settled = false
    void owner.firstReport().then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    probe.report('free')
    await owner.firstReport()
    expect([settled, owner.held()]).toEqual([true, false])
  })

  it('settles firstReport when the probe exits, or reports no line within the start limit, still reading held', async () => {
    const exiting = fakeProbe()
    const exited = ownerWith(exiting)
    exiting.end()
    await exited.firstReport()
    expect(exited.held()).toBe(true)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const silent = ownerWith(fakeProbe())
    let settled = false
    void silent.firstReport().then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(PROBE_START_LIMIT_MS)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect([settled, silent.held()]).toEqual([true, true])
  })

  it('settles firstReport on dispose before any line', async () => {
    const owner = ownerWith(fakeProbe())
    await owner.dispose()
    await owner.firstReport()
    expect(owner.held()).toBe(true)
  })
})

/** A new fake probe for each start, so a test drives the restarted one. */
function restarting(log: (message: string) => void = () => {}) {
  const probes: FakeProbe[] = []
  const owner = createMachineOwner({ userData: 'C:\\profiles\\a', ownerDir, log, startProbe: () => { const probe = fakeProbe(); probes.push(probe); return probe } })
  owners.push(owner)
  return { owner, probes }
}

describe('machineOwner probe restart (fake timers)', () => {
  it('restarts an exited probe after its delay and stays held until the new probe reports free', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const { owner, probes } = restarting()
    probes[0]!.report('free')
    expect(owner.held()).toBe(false)
    probes[0]!.end()
    expect(owner.held()).toBe(true)
    vi.advanceTimersByTime(PROBE_RESTART_MS - 1)
    expect(probes).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(probes).toHaveLength(2)
    // Fail closed until the restarted probe's first line; the exited probe's lines are ignored.
    expect(owner.held()).toBe(true)
    probes[0]!.report('free')
    expect(owner.held()).toBe(true)
    probes[1]!.report('free')
    expect(owner.held()).toBe(false)
    expect(owner.probeFailing()).toBe(false)
  })

  it(`doubles the delay, reports a probe failing after ${PROBE_FAILING_AFTER} exits in a row (logged once), and clears it on its next line`, () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const logs: string[] = []
    const { owner, probes } = restarting(message => { logs.push(message) })
    const delays = [PROBE_RESTART_MS, PROBE_RESTART_MS * 2, PROBE_RESTART_MS * 4]
    for (const [index, delay] of delays.entries()) {
      probes[index]!.end()
      expect(owner.held()).toBe(true)
      expect(owner.probeFailing()).toBe(index + 1 >= PROBE_FAILING_AFTER)
      vi.advanceTimersByTime(delay - 1)
      expect(probes).toHaveLength(index + 1)
      vi.advanceTimersByTime(1)
      expect(probes).toHaveLength(index + 2)
    }
    expect(logs).toEqual([`The desktop-control mutex probe exited ${PROBE_FAILING_AFTER} times in a row; desktop control stays locked until it reports.`])
    probes[3]!.report('held')
    expect(owner.probeFailing()).toBe(false)
    expect(owner.held()).toBe(true)
    probes[3]!.report('free')
    expect(owner.held()).toBe(false)
    expect(logs.at(-1)).toBe('The desktop-control mutex probe reports again.')
  })
})

describe('machineOwner probe that cannot start (fake timers)', () => {
  it('logs a probe that cannot start and keeps retrying, held throughout; dispose stops the retries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const logs: string[] = []
    let starts = 0
    const first = fakeProbe()
    const owner = createMachineOwner({ userData: 'C:\\profiles\\a', ownerDir, log: message => { logs.push(message) }, startProbe: () => {
      starts += 1
      if (starts === 1) return first
      throw new Error('spawn failed')
    } })
    first.end()
    vi.advanceTimersByTime(PROBE_RESTART_MS)
    expect(starts).toBe(2)
    expect(logs).toEqual(['The desktop-control mutex probe could not start: spawn failed'])
    expect(owner.held()).toBe(true)
    vi.advanceTimersByTime(PROBE_RESTART_MS * 2)
    expect(starts).toBe(3)
    await owner.dispose()
    vi.advanceTimersByTime(60_000)
    expect(starts).toBe(3)
  })
})

describe('machineOwner probe silence (fake timers)', () => {
  it('reads held once the probe has been silent for 1501 ms, and not at 1500 ms', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    const changes: boolean[] = []
    owner.onChange((held) => changes.push(held))
    probe.report('free')
    expect(owner.held()).toBe(false)
    vi.advanceTimersByTime(PROBE_SILENCE_LIMIT_MS)
    expect(owner.held()).toBe(false)
    vi.advanceTimersByTime(1)
    expect(owner.held()).toBe(true)
    expect(changes).toEqual([false, true])
    probe.report('free')
    expect(owner.held()).toBe(false)
  })

  it('never locks on free heartbeats arriving 1047 ms apart for 10 s', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    const changes: boolean[] = []
    probe.report('free')
    owner.onChange((held) => changes.push(held))
    let readings = 0
    for (let elapsed = 1047; elapsed <= 10_000; elapsed += 1047) {
      vi.advanceTimersByTime(1047)
      probe.report('free')
      expect(owner.held(), `after the heartbeat at ${elapsed} ms`).toBe(false)
      readings += 1
    }
    expect(readings).toBe(9)
    expect(changes).toEqual([])
  })
})

/** A starting owner over one fake probe: its logs, its `held()` changes, its firstReport, and the guard's verdict asked at once. */
function slowStart() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  const logs: string[] = []
  const probe = fakeProbe()
  const owner = createMachineOwner({ userData: 'C:\\profiles\\a', ownerDir, log: message => { logs.push(message) }, startProbe: () => probe })
  owners.push(owner)
  const changes: boolean[] = []
  owner.onChange((held) => changes.push(held))
  let settled = false
  void owner.firstReport().then(() => { settled = true })
  // The IPC guard's verdict for a locked channel, asked at startup (as in `bootstrap.ts`).
  const verdict = guardLockVerdict({ locked: () => owner.held(), settled: () => owner.firstReport() }, 'telegram:pair', [])
  return { owner, probe, logs, changes, verdict, settled: () => settled }
}

describe('machineOwner probe slow to start (fake timers)', () => {
  it('reads held, with the first check undecided, until a first line 4 s after the start, then free (logged)', async () => {
    const start = slowStart()
    await vi.advanceTimersByTimeAsync(PROBE_SILENCE_LIMIT_MS + 1)
    expect([start.settled(), start.owner.held()]).toEqual([false, true])
    await vi.advanceTimersByTimeAsync(4000 - PROBE_SILENCE_LIMIT_MS - 1)
    expect([start.settled(), start.owner.held()]).toEqual([false, true])
    start.probe.report('free')
    await start.owner.firstReport()
    expect([start.settled(), start.owner.held(), start.changes]).toEqual([true, false, [false]])
    expect(start.logs).toEqual(['The desktop-control mutex probe took 4000 ms to report its first check.'])
  })

  it('lets a locked-channel call made during the slow start through once the first line reads free, not refused at the silence limit', async () => {
    const start = slowStart()
    expect(start.verdict).toBeInstanceOf(Promise)
    let verdict: boolean | undefined
    void Promise.resolve(start.verdict).then((value) => { verdict = value })
    await vi.advanceTimersByTimeAsync(4000)
    expect(verdict).toBeUndefined()
    start.probe.report('free')
    expect(await start.verdict).toBe(false)
  })

  it('refuses that call when no line comes within the start limit, and a later free line still unlocks', async () => {
    const start = slowStart()
    await vi.advanceTimersByTimeAsync(PROBE_START_LIMIT_MS + 1)
    expect(await start.verdict).toBe(true)
    expect([start.settled(), start.owner.held()]).toEqual([true, true])
    start.probe.report('free')
    expect([start.owner.held(), start.changes]).toEqual([false, [false]])
  })

  it('reads held again on silence over the limit after its first free line, and free on the next line', async () => {
    const start = slowStart()
    await vi.advanceTimersByTimeAsync(4000)
    start.probe.report('free')
    await vi.advanceTimersByTimeAsync(PROBE_SILENCE_LIMIT_MS)
    expect(start.owner.held()).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(start.owner.held()).toBe(true)
    start.probe.report('free')
    expect([start.owner.held(), start.changes]).toEqual([false, [false, true, false]])
  })
})

/** One desktop's mutex shared by fake hook helpers and fake probes ticking every 250 ms. */
function fakeDesktop() {
  let holder: string | null = null
  return {
    probe(): FakeProbe {
      const probe = fakeProbe()
      const timer = setInterval(() => probe.report(holder ? 'held' : 'free'), 250)
      probe.stop = vi.fn(async () => { clearInterval(timer) })
      return probe
    },
    hook(name: string): () => Promise<EscHook> {
      return async () => {
        if (holder) throw new EscHookAlreadyOwnedError()
        holder = name
        return fakeHook(() => { holder = null })
      }
    }
  }
}

/** Advances 10 ms steps until `test` holds; returns the fake ms it took (Infinity past `limit`). */
function msUntil(test: () => boolean, limit = 2000): number {
  for (let elapsed = 0; elapsed <= limit; elapsed += 10) {
    if (test()) return elapsed
    vi.advanceTimersByTime(10)
  }
  return Infinity
}

describe('machineOwner across two instances', () => {
  it('refuses B while A owns, turns B held within 500 ms, and free within 500 ms of A releasing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    const desktop = fakeDesktop()
    const a = ownerWith(desktop.probe(), desktop.hook('A'), 'C:\\profiles\\a')
    const b = ownerWith(desktop.probe(), desktop.hook('B'), 'C:\\profiles\\b')
    expect(msUntil(() => !a.held() && !b.held())).toBeLessThanOrEqual(250)

    const acquired = await a.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a' }, () => {})
    expect(acquired.ok).toBe(true)
    const record = JSON.parse(await readFile(ownerFile, 'utf8')) as OwnerRecord
    expect(record).toMatchObject({ pid: process.pid, userData: 'C:\\profiles\\a', folder: 'C:\\work\\a', chatId: 'chat-a' })
    expect(Object.keys(record).sort()).toEqual(['chatId', 'folder', 'pid', 'processStartTime', 'since', 'userData'])

    expect(msUntil(() => b.held())).toBeLessThanOrEqual(500)
    expect(await b.acquire({ folder: 'C:\\work\\b', chatId: 'chat-b' }, () => {})).toEqual({ ok: false, reason: 'already-owned' })
    expect(await b.holder()).toEqual({ owner: record, note: 'chat chat-a in C:\\work\\a' })
    expect(a.held()).toBe(true)
    expect(await a.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a2' }, () => {})).toEqual({ ok: false, reason: 'already-owned' })

    await a.release()
    expect(existsSync(ownerFile)).toBe(false)
    expect(msUntil(() => !b.held())).toBeLessThanOrEqual(500)
    expect(msUntil(() => !a.held())).toBeLessThanOrEqual(500)
    expect((await b.acquire({ folder: 'C:\\work\\b', chatId: 'chat-b' }, () => {})).ok).toBe(true)
    await b.release()
  })
})

describe('machineOwner acquire and release edges', () => {
  it('rethrows a helper failure other than already-owned and writes no record', async () => {
    const owner = ownerWith(fakeProbe(), async () => { throw new Error('Escape hook helper exited before it was ready') })
    await expect(owner.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a' }, () => {})).rejects.toThrow('exited before it was ready')
    expect(existsSync(ownerFile)).toBe(false)
    await owner.release()
  })

  it('names another window for a record that is not an object or misses a field', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    probe.report('held')
    for (const text of ['[1]', 'null', JSON.stringify({ ...RECORD_X, pid: 'one' })]) {
      await writeFile(ownerFile, text)
      expect(await owner.holder(), text).toEqual({ owner: null, note: ANOTHER_WINDOW })
    }
  })

  it('stops reporting changes after unsubscribe and stops its probe on dispose', async () => {
    const probe = fakeProbe()
    const owner = createMachineOwner({ userData: 'C:\\profiles\\a', ownerDir, startProbe: () => probe })
    const changes: boolean[] = []
    const unsubscribe = owner.onChange((held) => changes.push(held))
    probe.report('free')
    unsubscribe()
    probe.report('held')
    expect(changes).toEqual([false])
    await owner.dispose()
    expect(probe.stop).toHaveBeenCalledTimes(1)
  })

  it('leaves another instance\'s record in place when releasing after its own helper died', async () => {
    const probe = fakeProbe()
    const owner = ownerWith(probe)
    expect((await owner.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a' }, () => {})).ok).toBe(true)
    await writeFile(ownerFile, JSON.stringify({ ...RECORD_X, pid: process.pid + 1 }))
    await owner.release()
    expect(existsSync(ownerFile)).toBe(true)
  })

  it('stops the helper and rethrows when the owner record cannot be written', async () => {
    const probe = fakeProbe()
    const hook = fakeHook()
    const owner = createMachineOwner({ userData: 'C:\\profiles\\a', ownerDir: join(ownerFile, 'not-a-dir'), startProbe: () => probe, startHook: async () => hook })
    owners.push(owner)
    await writeFile(ownerFile, 'a file where the folder should be')
    await expect(owner.acquire({ folder: 'C:\\work\\a', chatId: 'chat-a' }, () => {})).rejects.toThrow()
    expect(hook.stop).toHaveBeenCalledTimes(1)
  })
})
