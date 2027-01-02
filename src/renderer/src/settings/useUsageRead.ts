import { useCallback, useEffect, useRef, useState } from 'react'
import type { CommandResult } from '../../../shared/desktop/api'
import { CommandError, errorMessage } from '../api/dm'

type Read<T> = () => Promise<CommandResult<T>>

export interface UsageRead<T> {
  /** The last answer, kept while a newer read runs and after one fails. */
  data: T | null
  /** Why the newest read failed; null once one succeeds. */
  error: string | null
  reading: boolean
  /** Reads now with `read`, which replaces any read still in flight. Settles when its own answer is in; never rejects. */
  run(read: Read<T>): Promise<void>
  /** Repeats the newest read. */
  retry(): void
}

/** Reads once with `read`, and again whenever `read` itself changes. Only the newest read's answer is ever shown. */
export function useUsageRead<T>(read: Read<T>): UsageRead<T> {
  const [state, setState] = useState<Pick<UsageRead<T>, 'data' | 'error' | 'reading'>>({ data: null, error: null, reading: true })
  const newest = useRef(read)
  const ticket = useRef(0)
  const run = useCallback(async (next: Read<T>): Promise<void> => {
    const own = ++ticket.current
    newest.current = next
    setState((shown) => ({ ...shown, reading: true }))
    let answer: { data: T; error: null } | { error: string }
    try {
      const result = await next()
      if (!result.ok) throw new CommandError(result.error)
      answer = { data: result.data, error: null }
    } catch (error) {
      answer = { error: errorMessage(error) }
    }
    if (own === ticket.current) setState((shown) => ({ ...shown, ...answer, reading: false }))
  }, [])
  useEffect(() => {
    void run(read)
    return () => {
      ticket.current += 1
    }
  }, [read, run])
  const retry = useCallback((): void => void run(newest.current), [run])
  return { ...state, run, retry }
}
