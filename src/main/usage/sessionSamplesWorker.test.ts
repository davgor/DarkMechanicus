import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionReadReply } from './sessionSamplesLane'

/** The worker's port as the thread sees it: messages in, replies recorded. */
class FakePort extends EventEmitter {
  readonly replies: SessionReadReply[] = []
  postMessage(reply: SessionReadReply): void {
    this.replies.push(reply)
  }
}

afterEach(() => {
  vi.doUnmock('node:worker_threads')
  vi.resetModules()
})

async function startWorker(port: FakePort | null): Promise<void> {
  vi.resetModules()
  vi.doMock('node:worker_threads', () => ({ parentPort: port }))
  // Dynamic on purpose: the worker wires its port when the module loads, so each test loads it afresh with its own port.
  await import('./sessionSamplesWorker')
}

const CLAUDE_FIXTURE = fileURLToPath(new URL('../../core/space/fixtures/usage/claude/6f1c2a4e-9b3d-4c8a-a1e2-3f4b5c6d7e8f.jsonl', import.meta.url))

it('refuses to start outside a worker thread', async () => {
  await expect(startWorker(null)).rejects.toThrow('The session reader runs only as a worker thread.')
})

it('answers one read with the samples of the session file it names, under the id it was sent with', async () => {
  const port = new FakePort()
  await startWorker(port)
  port.emit('message', { id: 7, session: { host: 'claude', file: CLAUDE_FIXTURE, asOf: Date.parse('2030-01-01T00:00:00Z') } })
  expect(port.replies).toHaveLength(1)
  const [reply] = port.replies
  expect(reply).toMatchObject({ id: 7, ok: true })
  expect(reply.ok && reply.samples).toHaveLength(6)
})

it('answers a read it cannot run with an error shape and keeps answering', async () => {
  const port = new FakePort()
  await startWorker(port)
  port.emit('message', { id: 1, session: { host: 'claude', file: '/no/such/session.jsonl', asOf: 0 } })
  port.emit('message', { id: 2, session: { host: 'claude', file: CLAUDE_FIXTURE, asOf: Date.parse('2030-01-01T00:00:00Z') } })
  expect(port.replies[0]).toMatchObject({ id: 1, ok: false, error: { code: expect.any(String) } })
  expect(port.replies[1]).toMatchObject({ id: 2, ok: true })
})
