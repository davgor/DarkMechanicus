import { Button } from '../components/Button'

interface UsageFailureProps {
  /** What could not be read, as in "Could not read the usage". */
  what: 'usage' | 'allowances'
  message: string
  /** What the screen still shows from the last read, such as its days; null when nothing was read yet. */
  keeps: string | null
  retry(): void
}

/** A read that failed, over whatever the last one left on screen. */
export function UsageFailure({ what, message, keeps, retry }: UsageFailureProps): JSX.Element {
  return (
    <div className="settings-load-failed">
      <p className="form-error" role="alert">
        Could not read the {what}. {message}
        {keeps === null ? null : ` Still showing ${keeps}.`}
      </p>
      <Button size="sm" aria-label={`Try again to read the ${what}`} onClick={retry}>
        Try again
      </Button>
    </div>
  )
}
