import { Icon } from '../components/Icon'
import './desktopLockNote.css'

/** The lock note (`useDesktopLock`) beside a human-only control that desktop control disables; nothing while unlocked. */
export function DesktopLockNote({ note }: { note: string | null }): JSX.Element | null {
  if (note === null) return null
  return (
    <p className="desktop-lock-note" role="note">
      <Icon name="lock" size={13} />
      <span>{note}</span>
    </p>
  )
}
