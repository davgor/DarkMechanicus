import { useCallback, useEffect, useRef, useState } from 'react'
import type { EpicCleanupPrompt } from '../../../shared/agents/chatApi'
import type { Scheduler } from './scheduler'
import { useLatest } from './useLatest'

/**
 * How often main is asked again regardless of the open lists, so an epic of a collapsed or unselected folder (whose
 * list the shell does not poll) is still asked about while the app is open.
 */
export const EPIC_CLEANUP_POLL_MS = 60_000

interface EpicCleanupQueue {
  /** The epic to ask about now; the rest wait their turn, one dialog at a time. */
  current: EpicCleanupPrompt | null
  /** The current epic is handled or kept: show the next. */
  done(): void
}

/**
 * The completed epics main still has to ask about (`chats.epicCleanups`), asked one at a time. Main is asked at
 * start (an epic that completed while the app was closed), whenever `completed` changes (the key of the completed
 * epics the open lists show, so an epic completing in a watched folder is asked about once it is listed), and every
 * `EPIC_CLEANUP_POLL_MS` on `scheduler` (every other folder). An epic already queued or handled in this window is
 * never queued again, whatever a late answer says.
 */
export function useEpicCleanup(completed: string, scheduler: Scheduler, onError: (error: unknown) => void): EpicCleanupQueue {
  const [queue, setQueue] = useState<EpicCleanupPrompt[]>([])
  const [tick, setTick] = useState(0)
  const seen = useRef(new Set<string>())
  const report = useLatest(onError)

  useEffect(() => scheduler.every(EPIC_CLEANUP_POLL_MS, () => setTick(value => value + 1)), [scheduler])

  useEffect(() => {
    let current = true
    void window.dm.chats.epicCleanups().then(result => {
      if (!current) return
      if (!result.ok) {
        report.current(new Error(result.error.message))
        return
      }
      const fresh = result.data.filter(prompt => !seen.current.has(prompt.epicId))
      for (const prompt of fresh) seen.current.add(prompt.epicId)
      if (fresh.length > 0) setQueue(previous => [...previous, ...fresh])
    }, (error: unknown) => { if (current) report.current(error) })
    return () => { current = false }
  }, [completed, tick, report])

  const done = useCallback(() => setQueue(previous => previous.slice(1)), [])
  return { current: queue[0] ?? null, done }
}
