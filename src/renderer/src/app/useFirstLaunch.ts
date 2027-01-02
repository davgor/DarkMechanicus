import { useCallback, useEffect, useRef, useState } from 'react'
import { CommandError } from '../api/dm'
import { useLatest } from './useLatest'

interface FirstLaunchState {
  /** False until main has answered (or failed), so neither the wizard nor the welcome view flashes meanwhile. */
  loaded: boolean
  /** The profile's record is still `pending`. */
  pending: boolean
  /** The person opened the wizard again. */
  reopened: boolean
}

export interface FirstLaunchModel {
  loaded: boolean
  /** The wizard is due: the record is pending, or the person reopened it. */
  open: boolean
  /** Whether the wizard is open now, for an action that started in an earlier render. */
  isOpen(): boolean
  reopen(): void
  /** Ends an open wizard: records the state first when the record is pending; a reopened wizard changes no record. */
  finish(state: 'done' | 'skipped'): Promise<void>
}

const isDue = (state: FirstLaunchState): boolean => state.pending || state.reopened

/** The first-launch record as the window uses it. A record that cannot be read or saved is reported and never holds anyone in the wizard. */
export function useFirstLaunch(onError: (error: unknown) => void): FirstLaunchModel {
  const [state, setState] = useState<FirstLaunchState>({ loaded: false, pending: false, reopened: false })
  const latest = useLatest(state)
  const report = useLatest(onError)
  const finishing = useRef(false)

  useEffect(() => {
    let live = true
    const settle = (pending: boolean): void => setState((previous) => ({ ...previous, loaded: true, pending }))
    window.dm.firstLaunch.get().then(
      (result) => {
        if (!live) return
        settle(result.ok && result.data.state === 'pending')
        if (!result.ok) report.current(new CommandError(result.error))
      },
      (error: unknown) => {
        if (!live) return
        settle(false)
        report.current(error)
      }
    )
    return () => {
      live = false
    }
  }, [report])

  const isOpen = useCallback(() => isDue(latest.current), [latest])
  const reopen = useCallback(() => setState((previous) => ({ ...previous, reopened: true })), [])
  const finish = useCallback(async (result: 'done' | 'skipped') => {
    if (!isDue(latest.current) || finishing.current) return
    finishing.current = true
    try {
      if (latest.current.pending) {
        const answer = await window.dm.firstLaunch.finish(result)
        if (!answer.ok) report.current(new CommandError(answer.error))
      }
    } catch (error) {
      report.current(error)
    } finally {
      finishing.current = false
      setState({ loaded: true, pending: false, reopened: false })
    }
  }, [latest, report])

  return { loaded: state.loaded, open: isDue(state), isOpen, reopen, finish }
}
