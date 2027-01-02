import { useEffect, useRef, type ComponentType } from 'react'
import type { SettingsLanding } from '../app/landing'
import { AppearanceSettings } from './AppearanceSettings'
import { KeyboardSettings } from './KeyboardSettings'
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
export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: 'appearance', title: 'Appearance', Component: AppearanceSettings },
  { id: 'notifications', title: 'Notifications & approvals', Component: NotificationSettings },
  { id: 'keyboard', title: 'Keyboard', Component: KeyboardSettings },
  { id: 'usage', title: 'Usage', Component: UsageSettings }
]

const headingId = (section: string): string => `settings-${section}`

/**
 * Scrolls a section to the top and moves the focus to its heading. The sections above still load and would push it
 * away, so it is held there until the person scrolls, points or types; the returned function lets go earlier.
 */
function holdSection(screen: HTMLElement, section: string): () => void {
  const heading = document.getElementById(headingId(section))
  // jsdom has no scrollIntoView.
  const show = (): void => heading?.scrollIntoView?.({ block: 'start' })
  const observer = new MutationObserver(show)
  const release = (): void => {
    observer.disconnect()
    for (const type of ['wheel', 'pointerdown', 'keydown']) window.removeEventListener(type, release, true)
  }
  heading?.focus({ preventScroll: true })
  show()
  observer.observe(screen, { childList: true, subtree: true })
  for (const type of ['wheel', 'pointerdown', 'keydown']) window.addEventListener(type, release, { capture: true, passive: true })
  return release
}

interface SettingsViewProps extends UsageSettingsProps {
  /** The section a command or link asked for; `onLanded` tells the shell it was taken. */
  landing?: SettingsLanding | null
  onLanded?(): void
}

/** The app-wide Settings screen, opened from the sidebar footer. */
export function SettingsView({ landing = null, onLanded, onOpenEpic }: SettingsViewProps): JSX.Element {
  const screen = useRef<HTMLElement>(null)
  const release = useRef<() => void>()
  useEffect(() => {
    if (landing === null || screen.current === null) return
    release.current?.()
    release.current = holdSection(screen.current, landing.section)
    onLanded?.()
  }, [landing, onLanded])
  useEffect(() => () => release.current?.(), [])
  return (
    <section ref={screen} className="settings" aria-labelledby="settings-title">
      <h1 id="settings-title" className="settings-title">
        Settings
      </h1>
      {SETTINGS_SECTIONS.map(({ id, title, Component }) => (
        <section key={id} className="settings-section" aria-labelledby={headingId(id)}>
          <h2 id={headingId(id)} className="settings-heading" tabIndex={-1}>
            {title}
          </h2>
          <Component onOpenEpic={onOpenEpic} />
        </section>
      ))}
    </section>
  )
}
