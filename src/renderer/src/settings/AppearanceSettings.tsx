import { useId, useState } from 'react'
import type { AppearanceSettings as Settings, Backdrop } from '../../../shared/desktop/appearanceSettings'
import { Button } from '../components/Button'
import { errorMessage } from '../api/dm'
import { useToasts } from '../app/toasts'
import { useAppearance } from './appearance'
import { ThemePicker } from './ThemePicker'

const BACKDROP_CHOICES: readonly { value: Backdrop; label: string; help: string }[] = [
  {
    value: 'antics',
    label: 'Antics',
    help: 'Your agents as chibi tech-priests working behind the chat. Still when your system asks for reduced motion.'
  },
  { value: 'gradient', label: 'Gradient', help: 'A still brass and crimson glow, with nothing moving behind the chat.' }
]

/**
 * The "Appearance" section: the window's theme, and the backdrop behind folder GUI chats and the epic Agent tab. A
 * choice saves at once through main and switches every open chat.
 */
export function AppearanceSettings(): JSX.Element {
  const { load, retry, save } = useAppearance()
  const toasts = useToasts()
  const [saving, setSaving] = useState(false)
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
  const commit = async (next: Settings): Promise<string | null> => {
    setSaving(true)
    try {
      const result = await save(next)
      return result.ok ? null : result.error.message
    } catch (error) {
      return errorMessage(error)
    } finally {
      setSaving(false)
    }
  }
  const change = async (next: Settings): Promise<void> => {
    const refusal = await commit(next)
    if (refusal !== null) toasts.push('error', refusal)
  }
  return (
    <div className="appearance-settings">
      <ThemePicker settings={load.settings} saving={saving} change={change} save={commit} />
      <BackdropGroup settings={load.settings} saving={saving} choose={(backdrop) => void change({ ...load.settings, backdrop })} />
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
