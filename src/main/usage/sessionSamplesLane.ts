/** The usage collector's side of the session reader: one `worker_threads` Worker that parses sessions off the main thread. */
import { Worker } from 'node:worker_threads'
import { DomainError } from '../../core/errors'
import type { DomainErrorShape } from '../../shared/domain/errors'
import type { SessionRead, SessionSample } from './sessionSamples'

export type SessionReadReply = { id: number } & ({ ok: true; samples: SessionSample[] } | { ok: false; error: DomainErrorShape })

export interface SessionSamplesLane {
  read(session: SessionRead): Promise<SessionSample[]>
  /** Stops the reader's thread; a read after it reopens the thread. */
  close(): Promise<void>
}

interface Waiting {
  resolve(samples: SessionSample[]): void
  reject(error: unknown): void
}

const stopped = () => new DomainError('internal', 'The session reader stopped before answering. Read the session again.')

/** `entry` is the built reader script; the thread starts on the first read and restarts after it stops. */
export function openSessionSamplesLane(entry: string): SessionSamplesLane {
  let worker: Worker | undefined
  let sequence = 0
  const waiting = new Map<number, Waiting>()
  function fail(error: unknown): void {
    worker = undefined
    for (const pending of waiting.values()) pending.reject(error)
    waiting.clear()
  }
  function start(): Worker {
    if (worker) return worker
    const thread = new Worker(entry)
    thread.on('message', (reply: SessionReadReply) => {
      const pending = waiting.get(reply.id)
      waiting.delete(reply.id)
      if (reply.ok) pending?.resolve(reply.samples)
      else pending?.reject(new DomainError(reply.error.code, reply.error.message, reply.error.details))
    })
    thread.on('error', error => { if (worker === thread) fail(error) })
    thread.on('exit', () => { if (worker === thread) fail(stopped()) })
    worker = thread
    return thread
  }
  return {
    read(session) {
      const thread = start()
      const id = ++sequence
      return new Promise<SessionSample[]>((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        thread.postMessage({ id, session })
      })
    },
    async close() {
      const thread = worker
      worker = undefined
      if (thread) await thread.terminate()
      fail(stopped())
    }
  }
}
