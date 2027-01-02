import type { ComponentType } from 'react'
import { AppearanceSettings } from './AppearanceSettings'
import { NotificationSettings } from './NotificationSettings'
import { UsageSettings, type UsageSettingsProps } from './UsageSettings'
import './settings.css'

/** One section of the Settings screen: its heading and what it shows; only Usage takes the navigation. */
interface SettingsSection {
  id: string
  title: string
  Component: ComponentType<UsageSettingsProps>
}

/** The sections, in screen order; each one reads and writes its settings through validated IPC. */
const sections: readonly SettingsSection[] = [
  { id: 'appearance', title: 'Appearance', Component: AppearanceSettings },
  { id: 'notifications', title: 'Notifications & approvals', Component: NotificationSettings },
  { id: 'usage', title: 'Usage', Component: UsageSettings }
]

/** The app-wide Settings screen, opened from the sidebar footer. */
export function SettingsView({ onOpenEpic }: UsageSettingsProps): JSX.Element {
  return (
    <section className="settings" aria-labelledby="settings-title">
      <h1 id="settings-title" className="settings-title">
        Settings
      </h1>
      {sections.map(({ id, title, Component }) => (
        <section key={id} className="settings-section" aria-labelledby={`settings-${id}`}>
          <h2 id={`settings-${id}`} className="settings-heading">
            {title}
          </h2>
          <Component onOpenEpic={onOpenEpic} />
        </section>
      ))}
    </section>
  )
}
