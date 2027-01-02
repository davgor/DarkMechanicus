import { useId, useState } from 'react'
import type { AppearanceSettings as Settings, Backdrop } from '../../../shared/desktop/appearanceSettings'
import { Button } from '../components/Button'
import { errorMessage } from '../api/dm'
import { useToasts } from '../app/toasts'
import { PrivateDetailsSwitch } from '../privacy/PrivateDetailsSwitch'
import { useAppearance, type AppearanceUpdate } from './appearance'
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
  const [pending, setPending] = useState(0)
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
  const commit = async (update: AppearanceUpdate): Promise<string | null> => {
    setPending((count) => count + 1)
    try {
      const result = await save(update)
      return result.ok ? null : result.error.message
    } catch (error) {
      return errorMessage(error)
    } finally {
      setPending((count) => count - 1)
    }
  }
  const change = async (update: AppearanceUpdate): Promise<boolean> => {
    const refusal = await commit(update)
    if (refusal !== null) toasts.push('error', refusal)
    return refusal === null
  }
  const saving = pending > 0
  return (
    <div className="appearance-settings">
      <ThemePicker settings={load.settings} saving={saving} change={change} save={commit} />
      <BackdropGroup settings={load.settings} saving={saving}
        choose={(backdrop) => void change((current) => (current.backdrop === backdrop ? current : { ...current, backdrop }))} />
      <PrivateDetailsSwitch />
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
