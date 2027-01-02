/**
 * Whose details the page's terminals cover: nobody's while private-details mode is off. While it is on, or not yet known
 * to be off, and main has not told whose they are (or could not), `unknown`, which covers every line.
 */
import { useEffect, useState, type MutableRefObject, type RefObject } from 'react'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { useLatest } from '../app/useLatest'
import { useHidesPrivateDetails } from '../settings/appearance'
import type { TerminalPrivacy, TerminalView } from './terminalView'

/** Keeps the shown `view` at the current privacy; the ref holds it for a view about to be mounted. */
export function useTerminalPrivacy(view: RefObject<TerminalView | null>): MutableRefObject<TerminalPrivacy> {
  const on = useHidesPrivateDetails()
  const [context, setContext] = useState<PrivacyContext | 'unknown'>('unknown')
  useEffect(() => {
    if (!on) return
    let live = true
    window.dm.settings.getPrivacyContext().then(
      (result) => {
        if (live && result.ok) setContext(result.data)
      },
      // Main logs why; the lines stay covered.
      () => undefined
    )
    return () => {
      live = false
    }
  }, [on])
  const privacy = on ? context : null
  useEffect(() => view.current?.setPrivate(privacy), [view, privacy])
  return useLatest(privacy)
}
