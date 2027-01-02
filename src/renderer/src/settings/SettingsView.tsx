import { useCallback, useEffect, useRef, useState, type ComponentType, type RefObject } from 'react'
import type { Landing } from '../app/landing'
import { AppearanceSettings } from './AppearanceSettings'
import { NotificationSettings } from './NotificationSettings'
import './settings.css'

/** One section of the Settings screen: its heading and the form that edits it. */
interface SettingsSection {
  id: string
  title: string
  Component: ComponentType<{ onSettled?(): void }>
}

/** The sections, in screen order; each one reads and writes its settings through validated IPC. */
const sections: readonly SettingsSection[] = [
  { id: 'appearance', title: 'Appearance', Component: AppearanceSettings },
  { id: 'notifications', title: 'Notifications & approvals', Component: NotificationSettings }
]

/**
 * Focuses and scrolls to the section a link asked for, once both sections have loaded: one still loading above it would
 * push it away again.
 */
function useSectionLanding(landing: Landing | null, onLanded: (() => void) | undefined): {
  heading: RefObject<HTMLHeadingElement>
  settled(id: string): void
} {
  const heading = useRef<HTMLHeadingElement>(null)
  const [loaded, setLoaded] = useState<readonly string[]>([])
  const settled = useCallback((id: string) => setLoaded((ids) => (ids.includes(id) ? ids : [...ids, id])), [])
  const ready = loaded.length === sections.length
  useEffect(() => {
    if (!ready || landing?.kind !== 'notificationSettings') return
    heading.current?.focus({ preventScroll: true })
    // jsdom has no scrollIntoView.
    heading.current?.scrollIntoView?.({ block: 'start' })
    onLanded?.()
  }, [ready, landing, onLanded])
  return { heading, settled }
}

interface SettingsViewProps {
  /** What the link that opened the screen asked for, until the screen took it (`onLanded`). */
  landing?: Landing | null
  onLanded?(): void
}

/** The app-wide Settings screen, opened from the sidebar footer. */
export function SettingsView({ landing = null, onLanded }: SettingsViewProps): JSX.Element {
  const { heading, settled } = useSectionLanding(landing, onLanded)
  return (
    <section className="settings" aria-labelledby="settings-title">
      <h1 id="settings-title" className="settings-title">
        Settings
      </h1>
      {sections.map((section) => (
        <Section key={section.id} section={section} headingRef={section.id === 'notifications' ? heading : undefined} settled={settled} />
      ))}
    </section>
  )
}

interface SectionProps {
  section: SettingsSection
  headingRef: RefObject<HTMLHeadingElement> | undefined
  settled(id: string): void
}

function Section({ section: { id, title, Component }, headingRef, settled }: SectionProps): JSX.Element {
  const onSettled = useCallback(() => settled(id), [settled, id])
  return (
    <section className="settings-section" aria-labelledby={`settings-${id}`}>
      <h2 id={`settings-${id}`} ref={headingRef} tabIndex={-1} className="settings-heading">
        {title}
      </h2>
      <Component onSettled={onSettled} />
    </section>
  )
}
