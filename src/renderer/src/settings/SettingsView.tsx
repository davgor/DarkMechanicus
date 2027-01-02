import { useEffect } from 'react'
import type { ComponentType } from 'react'
import { AppearanceSettings } from './AppearanceSettings'
import { NotificationSettings } from './NotificationSettings'
import './settings.css'

/** One section of the Settings screen: its heading and the form that edits it. */
interface SettingsSection {
  id: string
  title: string
  Component: ComponentType
}

/** The sections, in screen order; each one reads and writes its settings through validated IPC. */
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: 'appearance', title: 'Appearance', Component: AppearanceSettings },
  { id: 'notifications', title: 'Notifications & approvals', Component: NotificationSettings }
]

interface SettingsViewProps {
  /** The section to scroll to and focus, until `onSectionShown` says it was. */
  section?: string | null
  onSectionShown?(): void
}

/** The app-wide Settings screen, opened from the sidebar footer, or at one section from the command palette. */
export function SettingsView({ section = null, onSectionShown }: SettingsViewProps): JSX.Element {
  useEffect(() => {
    if (section === null) return
    const heading = document.getElementById(`settings-${section}`)
    heading?.scrollIntoView?.({ block: 'start' })
    heading?.focus({ preventScroll: true })
    onSectionShown?.()
  }, [section, onSectionShown])
  return (
    <section className="settings" aria-labelledby="settings-title">
      <h1 id="settings-title" className="settings-title">
        Settings
      </h1>
      {SETTINGS_SECTIONS.map(({ id, title, Component }) => (
        <section key={id} className="settings-section" aria-labelledby={`settings-${id}`}>
          <h2 id={`settings-${id}`} className="settings-heading" tabIndex={-1}>
            {title}
          </h2>
          <Component />
        </section>
      ))}
    </section>
  )
}
