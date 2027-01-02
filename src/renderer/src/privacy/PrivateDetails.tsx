/**
 * Private-details mode for the whole window, mounted once by the app: keeps the covers (`privateOnScreen.ts`) as the
 * Appearance settings say, and runs `privacy.toggle`. Until both the settings and whose details to hide are read, all
 * text stays covered; when one cannot be read, a notice says so and offers a way on.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { CommandError } from '../api/dm'
import { useLatest } from '../app/useLatest'
import { Button } from '../components/Button'
import { useCommand } from '../keyboard/KeyboardProvider'
import { useAppearance } from '../settings/appearance'
import { setPrivateMode } from './privateOnScreen'
import { coversFailed, privateState, usePrivateVersion, type PrivateMode } from './privateState'
import { usePrivateSwitch } from './usePrivateSwitch'

const OFF: PrivateMode = { state: 'off' }
const UNREAD: PrivateMode = { state: 'unread' }

/**
 * Whose details to hide, read when the app starts so the switch acts at once. It is read again when the mode turns on
 * without it, or without the full name, which main leaves empty when the system did not tell it in time.
 */
function usePrivacyContext(on: boolean): { context: PrivacyContext | null; failed: boolean; retry(): void } {
  const [context, setContext] = useState<PrivacyContext | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const held = useLatest(context)
  useEffect(() => {
    if (held.current !== null && (!on || held.current.fullName)) return undefined
    let live = true
    setFailed(false)
    window.dm.settings
      .getPrivacyContext()
      .then((result) => {
        if (!result.ok) throw new CommandError(result.error)
        if (live) setContext(result.data)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [held, on, attempt])
  return { context, failed, retry: useCallback(() => setAttempt((count) => count + 1), []) }
}

interface NoticeProps {
  words: string
  onRetry(): void
  /** What the person can do instead of trying again. */
  other: string
  onOther(): void
}

/** Drawn over the covered window; its own words hold no detail, so they are not covered. */
function Notice({ words, onRetry, other, onOther }: NoticeProps): JSX.Element {
  return (
    <div className="private-notice" role="alert" data-private-own="">
      <p>{words}</p>
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
      <Button size="sm" onClick={onOther}>
        {other}
      </Button>
    </div>
  )
}

export function PrivateDetails(): JSX.Element | null {
  const { load, retry } = useAppearance()
  const { on, flip } = usePrivateSwitch()
  const person = usePrivacyContext(on === true)
  /** The person chose to see the window though the settings could not be read. */
  const [shown, setShown] = useState(false)
  // With the settings unread, the key covers the window again rather than do nothing.
  useCommand('privacy.toggle', on === null ? () => setShown(false) : flip, {
    enabled: on !== null || shown, refusal: 'The Appearance settings are not read yet.'
  })
  const { context } = person
  usePrivateVersion()
  const mode = useMemo<PrivateMode>(() => {
    if (on === false || (on === null && shown)) return OFF
    return on === null || context === null ? UNREAD : { state: 'on', context }
  }, [on, shown, context])
  // Before the browser paints, so nothing is drawn uncovered first.
  useLayoutEffect(() => setPrivateMode(mode), [mode])
  useLayoutEffect(() => () => setPrivateMode(OFF), [])
  if (load.kind === 'failed' && !shown) {
    return <Notice words="Dark Mechanicus could not read whether to hide private details, so all text is hidden." onRetry={retry}
      other="Show all text" onOther={() => setShown(true)} />
  }
  if (on === true && coversFailed()) {
    return <Notice words="Private details could not be covered, so all text is hidden." onRetry={() => setPrivateMode(mode)}
      other="Turn off Private details" onOther={flip} />
  }
  if (on !== true || context !== null) return null
  if (person.failed) {
    return <Notice words="Private details are hidden, but your home folder and user name could not be read, so all text is hidden."
      onRetry={person.retry} other="Turn off Private details" onOther={flip} />
  }
  return <p className="private-notice" role="status" data-private-own="">Reading what to hide…</p>
}

/** The sidebar's sign that details are hidden now. */
export function PrivateBadge(): JSX.Element | null {
  usePrivateVersion()
  return privateState() === 'on' ? <span className="private-badge" title="Private details are hidden">Private</span> : null
}
