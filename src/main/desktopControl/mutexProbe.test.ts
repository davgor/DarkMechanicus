import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { DESKTOP_CONTROL_MUTEX } from './escHook'
import { mutexProbeCommand, startMutexProbe, type MutexState } from './mutexProbe'

/** The PowerShell script inside the launch's `-EncodedCommand`. */
function scriptOf(args: string[]): string {
  return Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le')
}

/** A probe child whose stdout the test writes; `kill` ends it at once. */
function fakeChild() {
  const emitter = new EventEmitter()
  const stdout = new PassThrough()
  const state = { exitCode: null as number | null }
  const exit = () => {
    if (state.exitCode !== null) return
    state.exitCode = 1
    emitter.emit('exit', 1, null)
  }
  const kill = vi.fn(() => { exit(); return true })
  const child = Object.defineProperties(Object.assign(emitter, { stdin: new PassThrough(), stdout, stderr: new PassThrough(), pid: 31, kill }), {
    exitCode: { get: () => state.exitCode },
    signalCode: { get: () => null }
  }) as unknown as ChildProcessWithoutNullStreams
  return {
    child, kill, exit,
    async line(text: string) {
      stdout.write(`${text}\r\n`)
      await new Promise((done) => { setImmediate(done) })
    }
  }
}

describe('mutexProbeCommand', () => {
  it('bundles the probe with OpenMutex(SYNCHRONIZE) on the desktop-control mutex and only checked integers', () => {
    const { file, args } = mutexProbeCommand(99, 250)
    expect(file.toLowerCase()).toMatch(/windowspowershell\\v1\.0\\powershell\.exe$/)
    const script = scriptOf(args)
    expect(script).toContain('[DmMutexProbe]::Run(99, 250)')
    expect(script).toContain(`OpenMutex(SYNCHRONIZE, false, @"${DESKTOP_CONTROL_MUTEX}")`)
    expect(script).toContain('CloseHandle(handle)')
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(() => mutexProbeCommand(bad)).toThrow('parentPid must be a positive integer')
    expect(() => mutexProbeCommand(1, 0)).toThrow('tickMs must be a positive integer')
  })
})

describe('startMutexProbe', () => {
  it('reports each held or free line, ignores anything else, and reports its exit once', async () => {
    const fake = fakeChild()
    const spawnHelper = vi.fn((_file: string, _args: string[]) => fake.child)
    const probe = startMutexProbe({ parentPid: 99, spawnHelper })
    expect(scriptOf(spawnHelper.mock.calls[0][1])).toContain('[DmMutexProbe]::Run(99, 250)')
    expect(probe.pid).toBe(31)
    const states: MutexState[] = []
    const exits = vi.fn()
    const unsubscribe = probe.onState((state) => states.push(state))
    probe.onExit(exits)
    for (const text of ['Add-Type noise', 'held', ' free ', 'HELD', '', 'free']) await fake.line(text)
    expect(states).toEqual(['held', 'free', 'free'])
    unsubscribe()
    await fake.line('held')
    expect(states).toEqual(['held', 'free', 'free'])

    fake.exit()
    fake.child.emit('error', new Error('late'))
    expect(exits).toHaveBeenCalledTimes(1)
    await probe.stop()
    expect(fake.kill).not.toHaveBeenCalled()
  })

  it('stops a running probe by killing it, and ignores lines after its end', async () => {
    const fake = fakeChild()
    const probe = startMutexProbe({ spawnHelper: () => fake.child })
    const states: MutexState[] = []
    const exits = vi.fn()
    probe.onState((state) => states.push(state))
    const unsubscribe = probe.onExit(exits)
    await probe.stop()
    expect(fake.kill).toHaveBeenCalledTimes(1)
    expect(exits).toHaveBeenCalledTimes(1)
    unsubscribe()
    await fake.line('free')
    expect(states).toEqual([])
  })

  it('reports a probe that fails to start as ended', async () => {
    const fake = fakeChild()
    const probe = startMutexProbe({ spawnHelper: () => fake.child })
    const exits = vi.fn()
    probe.onExit(exits)
    fake.child.emit('error', new Error('ENOENT'))
    expect(exits).toHaveBeenCalledTimes(1)
    await probe.stop()
    expect(fake.kill).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('refuses to start off Windows', () => {
    expect(() => startMutexProbe()).toThrow('runs on Windows only')
  })
})
