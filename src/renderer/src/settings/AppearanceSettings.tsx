import { useId, useState } from 'react'
import type { AppearanceSettings as Settings, Backdrop } from '../../../shared/desktop/appearanceSettings'
import { Button } from '../components/Button'
import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { useAppearance } from './appearance'
import { useSettled } from './useSettled'

const BACKDROP_CHOICES: readonly { value: Backdrop; label: string; help: string }[] = [
  {
    value: 'antics',
    label: 'Antics',
    help: 'Your agents as chibi tech-priests working behind the chat. Still when your system asks for reduced motion.'
  },
  { value: 'gradient', label: 'Gradient', help: 'A still brass and crimson glow, with nothing moving behind the chat.' }
]

/**
 * The "Appearance" section: the backdrop behind folder GUI chats and the epic Agent tab. A choice saves at once through
 * main and switches every open chat.
 */
export function AppearanceSettings({ onSettled }: { onSettled?(): void }): JSX.Element {
  const { load, retry, save } = useAppearance()
  const toasts = useToasts()
  const [saving, setSaving] = useState(false)
  useSettled(load.kind === 'loading', onSettled)
  if (load.kind === 'loading') return <p className="settings-empty">Loading…</p>
  if (load.kind === 'failed') {
    return (
      <div className="settings-load-failed">
        <p className="form-error" role="alert">
          Could not load the appearance settings. {load.message}
        </p>
        <Button size="sm" onClick={retry}>
          Retry
        </Button>
      </div>
    )
  }
  const choose = async (backdrop: Backdrop): Promise<void> => {
    setSaving(true)
    try {
      const result = await save({ ...load.settings, backdrop })
      if (!result.ok) toasts.reportError(new CommandError(result.error))
    } catch (error) {
      toasts.reportError(error)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="appearance-settings">
      <BackdropGroup settings={load.settings} saving={saving} choose={(backdrop) => void choose(backdrop)} />
    </div>
  )
}

function BackdropGroup({ settings, saving, choose }: { settings: Settings; saving: boolean; choose(backdrop: Backdrop): void }): JSX.Element {
  const id = useId()
  return (
    <fieldset className="settings-group" role="radiogroup" aria-labelledby={`${id}-legend`} aria-busy={saving}>
      <legend id={`${id}-legend`} className="settings-legend">
        Backdrop behind agent chats
      </legend>
      {BACKDROP_CHOICES.map(({ value, label, help }) => (
        <label key={value} className="settings-check">
          <input
            type="radio"
            name={`${id}-backdrop`}
            checked={settings.backdrop === value}
            disabled={saving}
            aria-describedby={`${id}-${value}-help`}
            onChange={() => choose(value)}
          />
          <span>
            {label}
            <span id={`${id}-${value}-help`} className="field-hint settings-help settings-choice-help">
              {help}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}
