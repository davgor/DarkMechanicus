import { useCallback, useEffect, useRef, useState } from 'react'
import type { EpicCleanupPrompt } from '../../../shared/agents/chatApi'
import { useLatest } from './useLatest'

interface EpicCleanupQueue {
  /** The epic to ask about now; the rest wait their turn, one dialog at a time. */
  current: EpicCleanupPrompt | null
  /** The current epic is handled or kept: show the next. */
  done(): void
}

/**
 * The completed epics main still has to ask about (`chats.epicCleanups`), asked one at a time. Main is asked at
 * start (an epic that completed while the app was closed) and again whenever `completed` changes: the key of the
 * completed epics the open lists show, so an epic completing while the app is open is asked about once it is listed.
 * An epic already queued or handled in this window is never queued again, whatever a late answer says.
 */
export function useEpicCleanup(completed: string, onError: (error: unknown) => void): EpicCleanupQueue {
  const [queue, setQueue] = useState<EpicCleanupPrompt[]>([])
  const seen = useRef(new Set<string>())
  const report = useLatest(onError)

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
  }, [completed, report])

  const done = useCallback(() => setQueue(previous => previous.slice(1)), [])
  return { current: queue[0] ?? null, done }
}
