import { useId } from 'react'
import { usePrivateSwitch } from './usePrivateSwitch'

/** The "Private details" row of Settings → Appearance. */
export function PrivateDetailsSwitch(): JSX.Element {
  const id = useId()
  const { on, saving, flip } = usePrivateSwitch()
  return (
    <fieldset className="settings-group" aria-busy={saving}>
      <legend className="settings-legend">Private details</legend>
      <label className="settings-check">
        <input type="checkbox" role="switch" checked={on === true} disabled={saving || on === null} aria-describedby={`${id}-help`} onChange={flip} />
        <span>
          Hide private details
          <span id={`${id}-help`} className="field-hint settings-help settings-choice-help">
            Hide emails, keys, home paths and your user name for screen sharing. Text inside images and web pages in the Browser panel is
            not covered. Messages sent to Telegram are not hidden by this mode: choose Generic only under Notifications in the sidebar to
            keep their content out.
          </span>
        </span>
      </label>
    </fieldset>
  )
}
