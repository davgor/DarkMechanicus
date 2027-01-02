/** The usage collector's side of the session reader: one `worker_threads` Worker that parses sessions off the main thread. */
import { Worker } from 'node:worker_threads'
import { DomainError } from '../../core/errors'
import type { DomainErrorShape } from '../../shared/domain/errors'
import type { SessionRead, SessionSample } from './sessionSamples'

export type SessionReadReply = { id: number } & ({ ok: true; samples: SessionSample[] } | { ok: false; error: DomainErrorShape })

export interface SessionSamplesLane {
  read(session: SessionRead): Promise<SessionSample[]>
  /** Ends the reader: a read in flight rejects at once and every later read is refused. Resolves once its thread has stopped. */
  close(): Promise<void>
}

interface Waiting {
  resolve(samples: SessionSample[]): void
  reject(error: unknown): void
}

const stopped = () => new DomainError('internal', 'The session reader stopped before answering. Read the session again.')

/** `entry` is the built reader script; the thread starts on the first read and, until `close`, restarts after it stops. */
export function openSessionSamplesLane(entry: string): SessionSamplesLane {
  let worker: Worker | undefined
  let sequence = 0
  let closed = false
  const waiting = new Map<number, Waiting>()
  /** Rejects every waiting read because `thread` ended, unless the lane has let that thread go already. */
  function ended(thread: Worker | undefined, error: unknown): void {
    if (worker !== thread) return
    worker = undefined
    for (const pending of waiting.values()) pending.reject(error)
    waiting.clear()
  }
  function start(): Worker {
    if (worker) return worker
    const thread = new Worker(entry)
    thread.on('message', (reply: SessionReadReply) => {
      const pending = waiting.get(reply.id)
      if (pending === undefined) return
      waiting.delete(reply.id)
      if (reply.ok) pending.resolve(reply.samples)
      else pending.reject(new DomainError(reply.error.code, reply.error.message, reply.error.details))
    })
    thread.on('error', error => ended(thread, error))
    thread.on('exit', () => ended(thread, stopped()))
    worker = thread
    return thread
  }
  return {
    async read(session) {
      if (closed) throw new DomainError('internal', 'The session reader is closed.')
      const thread = start()
      const id = ++sequence
      return await new Promise<SessionSample[]>((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        thread.postMessage({ id, session })
      })
    },
    async close() {
      closed = true
      const thread = worker
      ended(thread, stopped())
      await thread?.terminate()
    }
  }
}
