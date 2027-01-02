import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { startDesktopHelper } from './desktopHelper'

/** A helper process speaking the line protocol from the test; `kill` ends it at once. */
function fakeProcess() {
  const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough()
  const written: Buffer[] = []
  stdin.on('data', (chunk: Buffer) => { written.push(chunk) })
  const emitter = new EventEmitter()
  const exit = (code: number | null): void => { emitter.emit('exit', code); emitter.emit('close', code) }
  const kill = vi.fn((_signal?: string) => { exit(null); return true })
  const child = Object.assign(emitter, { pid: 77, stdin, stdout, stderr, kill }) as unknown as ChildProcessWithoutNullStreams
  return {
    child, kill, exit, stderr, emitter,
    say: (line: unknown) => { stdout.write(`${JSON.stringify(line)}\n`) },
    /** The assembly frame and the request lines after it. */
    sent: () => {
      const bytes = Buffer.concat(written), end = 8 + bytes.readUInt32LE(4)
      return { magic: bytes.toString('latin1', 0, 4), requests: bytes.subarray(end).toString().split('\n').filter(Boolean).map((line) => JSON.parse(line) as unknown) }
    }
  }
}

async function started() {
  const fake = fakeProcess()
  const starting = startDesktopHelper(() => fake.child)
  fake.say({ ready: true })
  return { ...fake, helper: await starting }
}

describe('startDesktopHelper', () => {
  it('sends the assembly, then one line per request, and matches each reply by its id', async () => {
    const r = await started()
    const typed = r.helper.request('type', { text: 'é "日本"\n🙂' })
    const pressed = r.helper.request('key', { codes: [13] })
    await vi.waitFor(() => expect(r.sent()).toEqual({ magic: 'DMA1', requests: [{ id: 1, cmd: 'type', text: 'é "日本"\n🙂' }, { id: 2, cmd: 'key', codes: [13] }] }))
    r.say({ id: 2, ok: true, data: { window: null } })
    r.say({ id: 1, ok: true, data: { window: { title: 'é', process: 'p' } } })
    expect(await pressed).toEqual({ window: null })
    expect(await typed).toEqual({ window: { title: 'é', process: 'p' } })
  })

  it('rejects a refused request with the helper\'s code', async () => {
    const r = await started()
    const shot = r.helper.request('screenshot', { area: 'window', maxEdge: 1, maxBytes: 1 })
    r.say({ id: 1, ok: false, code: 'desktop_blocked' })
    await expect(shot).rejects.toMatchObject({ code: 'desktop_blocked' })
  })

  it('terminates the process directly: waiting requests fail, later ones are never written', async () => {
    const r = await started()
    const exits = vi.fn(), unheard = vi.fn()
    r.helper.onExit(exits)
    r.helper.onExit(unheard)()
    const waiting = expect(r.helper.request('key', { codes: [13] })).rejects.toMatchObject({ code: 'computer_off' })
    await r.helper.terminate()
    await waiting
    expect(r.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    expect(exits).toHaveBeenCalledOnce()
    expect(unheard).not.toHaveBeenCalled()
    await expect(r.helper.request('key', { codes: [13] })).rejects.toMatchObject({ code: 'computer_off' })
    expect(r.sent().requests).toHaveLength(1)
  })
})

describe('a desktop helper that does not start', () => {
  it('fails the start with what the process said when it ends before it is ready', async () => {
    const fake = fakeProcess()
    const starting = expect(startDesktopHelper(() => fake.child)).rejects.toThrow('(exit 1): desktop helper setup failed: no assembly')
    fake.stderr.write('desktop helper setup failed: no assembly\n')
    await vi.waitFor(() => expect(fake.stderr.readableLength).toBe(0))
    fake.exit(1)
    await starting
  })

  it('fails the start when the process cannot be spawned', async () => {
    const fake = fakeProcess()
    const starting = expect(startDesktopHelper(() => fake.child)).rejects.toThrow('spawn ENOENT')
    fake.emitter.emit('error', new Error('spawn ENOENT'))
    await starting
  })

  it('ends a process that never becomes ready', async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeProcess()
      const starting = expect(startDesktopHelper(() => fake.child)).rejects.toThrow('not ready within 30000 ms')
      await vi.advanceTimersByTimeAsync(30_000)
      await starting
      expect(fake.kill).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })
})
