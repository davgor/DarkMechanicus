import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentDetection } from '../../../shared/desktop/api'
import { errorMessage } from '../api/dm'

export type Detection =
  | { status: 'looking' }
  | { status: 'ready'; found: readonly AgentDetection[] }
  | { status: 'failed'; message: string }

/** The agent CLIs on this computer that are not connected yet: looked for once on mount, and again when asked. */
export function useAgentDetection(): { detection: Detection; lookAgain(): void } {
  const [detection, setDetection] = useState<Detection>({ status: 'looking' })
  /** The newest search; an answer to an older one, or after unmount, is dropped. */
  const search = useRef(0)
  const lookAgain = useCallback(() => {
    const current = ++search.current
    const settle = (next: Detection): void => {
      if (search.current === current) setDetection(next)
    }
    setDetection({ status: 'looking' })
    window.dm.detectAgents().then(
      (found) => settle({ status: 'ready', found }),
      (error: unknown) => settle({ status: 'failed', message: errorMessage(error) })
    )
  }, [])
  useEffect(() => {
    lookAgain()
    return () => {
      search.current += 1
    }
  }, [lookAgain])
  return { detection, lookAgain }
}
