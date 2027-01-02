/**
 * Reads one Claude Code or OMP session's finished model requests from its files, as plain data. It imports nothing
 * from electron, so a worker thread can run it (`sessionSamplesWorker.ts`) and keep the parse off the main thread.
 */
import { claimAt } from '../../core/space/hostAttribution'
import { claudeSession, ompSession } from '../../core/space/hostSessionFiles'
import type { UsageBreakdown } from '../../core/space/hostUsage'

/** The model Claude Code names on a message it wrote itself (an error shown in the chat): no model was asked. */
const SYNTHETIC_MODEL = '<synthetic>'

export type SessionHost = 'claude' | 'omp'

export interface SessionRead {
  host: SessionHost
  /** The session's main file. */
  file: string
  /** The read time, in epoch milliseconds. */
  asOf: number
}

/** One finished model request of a session, as plain data. */
export interface SessionSample {
  host: SessionHost
  sessionId: string
  /** `main`, or the subagent's name. */
  thread: string
  /** The host's id for the request. */
  key: string
  /** When the request completed, in epoch milliseconds. */
  at: number
  model: string | null
  breakdown: UsageBreakdown
  /** The attempt whose claim token the subagent held then. */
  attemptId: string | null
}

/** Reads one session's finished requests from its files. */
export function readSessionSamples({ host, file, asOf }: SessionRead): SessionSample[] {
  const { sessionId, threads } = host === 'omp' ? ompSession(file) : claudeSession(file, asOf, true)
  const byName = new Map(threads.map((thread) => [thread.name, thread]))
  // The main thread comes first. A forked OMP session starts with a copy of the history it was forked from, which the first session's file records.
  const since = host === 'omp' ? threads[0].startedAt : 0
  return threads.flatMap((thread) =>
    thread.usage
      .filter(({ at, model }) => at >= since && model !== SYNTHETIC_MODEL)
      .map(({ key, at, model, breakdown }) => ({ host, sessionId, thread: thread.name, key, at, model, breakdown, attemptId: claimAt(thread, at, byName) }))
  )
}
