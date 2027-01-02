import { type RefObject, useLayoutEffect, useRef } from 'react'
import { Button } from '../components/Button'

interface UsageFailureProps {
  /** What could not be read, as in "Could not read the usage". */
  what: 'usage' | 'allowances'
  message: string
  /** What the screen still shows from the last read, such as its days; null when nothing was read yet. */
  keeps: string | null
  /** Whether a read runs now: Try again then says so and does nothing, but keeps the focus. */
  reading: boolean
  retry(): void
  /** The controls beside the failure. The first takes the focus when a read succeeds and the focused Try again goes. */
  controls: RefObject<HTMLElement>
}

/** A read that failed, over whatever the last one left on screen. */
export function UsageFailure({ what, message, keeps, reading, retry, controls }: UsageFailureProps): JSX.Element {
  const shown = useRef<HTMLDivElement>(null)
  // A layout effect is undone before the button leaves the page, while it still has the focus.
  useLayoutEffect(() => {
    const own = shown.current
    return () => {
      if (!own?.contains(document.activeElement)) return
      // Once the whole update is on the page: Refresh is still disabled here when the read was its own.
      queueMicrotask(() => controls.current?.querySelector<HTMLElement>('select, button')?.focus())
    }
  }, [controls])
  return (
    <div ref={shown} className="settings-load-failed">
      <p className="form-error" role="alert">
        Could not read the {what}. {message}
        {keeps === null ? null : ` Still showing ${keeps}.`}
      </p>
      <Button
        size="sm"
        aria-label={reading ? `Reading the ${what} again…` : `Try again to read the ${what}`}
        aria-disabled={reading || undefined}
        onClick={reading ? undefined : retry}
      >
        {reading ? 'Reading…' : 'Try again'}
      </Button>
    </div>
  )
}
