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
  /** Reads again now; replaces any read still in flight. */
  reread(): void
  /** Shows data that came another way, and drops any read still in flight, which is older. */
  show(data: T): void
}

/** What `read` answered, or why it failed; never rejects. */
export async function answerOf<T>(read: Read<T>): Promise<{ data: T; error: null } | { error: string }> {
  try {
    const result = await read()
    if (!result.ok) throw new CommandError(result.error)
    return { data: result.data, error: null }
  } catch (error) {
    return { error: errorMessage(error) }
  }
}

/** Reads once with `read`, and again whenever `read` itself changes. Only the newest read's answer is ever shown. */
export function useUsageRead<T>(read: Read<T>): UsageRead<T> {
  const [state, setState] = useState<Pick<UsageRead<T>, 'data' | 'error' | 'reading'>>({ data: null, error: null, reading: true })
  const ticket = useRef(0)
  const run = useCallback(async (): Promise<void> => {
    const own = ++ticket.current
    setState((shown) => ({ ...shown, reading: true }))
    const answer = await answerOf(read)
    if (own === ticket.current) setState((shown) => ({ ...shown, ...answer, reading: false }))
  }, [read])
  const reread = useCallback((): void => void run(), [run])
  useEffect(() => {
    reread()
    return () => {
      ticket.current += 1
    }
  }, [reread])
  const show = useCallback((data: T): void => {
    ticket.current += 1
    setState({ data, error: null, reading: false })
  }, [])
  return { ...state, reread, show }
}
