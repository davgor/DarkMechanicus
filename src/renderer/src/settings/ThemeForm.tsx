import { useId, useMemo, useState, type CSSProperties, type FormEvent } from 'react'
import type { AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { BASE_TOKENS, type ThemeBase } from '../../../shared/desktop/baseTokens'
import { deriveTheme, type DerivedTheme, type OwnTheme } from '../../../shared/desktop/themeDerivation'
import { Button } from '../components/Button'

type Colors = OwnTheme['colors']

const BASES: readonly { value: ThemeBase; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' }
]

const COLORS: readonly { seed: keyof Colors; label: string }[] = [
  { seed: 'background', label: 'Background' },
  { seed: 'text', label: 'Text' },
  { seed: 'accent', label: 'Accent' },
  { seed: 'primary', label: 'Primary' }
]

/** The four colors a built-in theme would give: where the form starts. */
function seedsOf(base: ThemeBase): Colors {
  const tokens = BASE_TOKENS[base]
  return { background: tokens['--bg'], text: tokens['--ink'], accent: tokens['--accent'], primary: tokens['--primary'] }
}

/** `own-<slug of the name>`, numbered from 2 when another own theme has it. */
function themeId(name: string, ownThemes: readonly OwnTheme[]): string {
  const words = name.normalize('NFKD').toLowerCase().match(/[a-z0-9]+/g) ?? ['theme']
  const slug = `own-${words.join('-')}`
  const taken = new Set(ownThemes.map(({ id }) => id))
  let id = slug
  for (let count = 2; taken.has(id); count++) id = `${slug}-${count}`
  return id
}

interface ThemeFormProps {
  settings: AppearanceSettings
  saving: boolean
  /** Saves and applies `next`; answers main's refusal in its words, or null once saved. */
  save(next: AppearanceSettings): Promise<string | null>
  close(): void
}

/** "Make your own": a name, a base and four colors, with the theme they give shown as they change. Saving wears it. */
export function ThemeForm({ settings, saving, save, close }: ThemeFormProps): JSX.Element {
  const id = useId()
  const [name, setName] = useState('')
  const [base, setBase] = useState<ThemeBase>('dark')
  const [colors, setColors] = useState(() => seedsOf('dark'))
  const [refusal, setRefusal] = useState<string | null>(null)
  const derived = useMemo(() => deriveTheme({ base, colors }), [base, colors])
  const chooseBase = (next: ThemeBase): void => {
    const [from, to] = [seedsOf(base), seedsOf(next)]
    // A color the person has not touched follows the base; a picked one stays.
    const follow = (seed: keyof Colors): string => (colors[seed] === from[seed] ? to[seed] : colors[seed])
    setBase(next)
    setColors({ background: follow('background'), text: follow('text'), accent: follow('accent'), primary: follow('primary') })
  }
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const theme: OwnTheme = { id: themeId(name, settings.ownThemes), name: name.trim(), base, colors }
    const fault = await save({ ...settings, theme: theme.id, ownThemes: [...settings.ownThemes, theme] })
    setRefusal(fault)
    if (fault === null) close()
  }
  return (
    <form className="theme-form" aria-label="Make your own theme" onSubmit={(event) => void submit(event)}>
      <label className="theme-field" htmlFor={`${id}-name`}>
        Name
        <input id={`${id}-name`} className="input" value={name} maxLength={40} autoFocus onChange={(event) => setName(event.target.value)} />
      </label>
      <fieldset className="theme-bases">
        <legend>Base</legend>
        {BASES.map(({ value, label }) => (
          <label key={value} className="settings-check">
            <input type="radio" name={`${id}-base`} checked={base === value} onChange={() => chooseBase(value)} />
            {label}
          </label>
        ))}
      </fieldset>
      <ColorFields colors={colors} change={setColors} />
      <ThemePreview derived={derived} />
      <MoveNotes moved={derived.moved} />
      {derived.faults.length > 0 && <p className="settings-notice" role="status">{derived.faults.join(' ')}</p>}
      {refusal !== null && <p className="form-error" role="alert">{refusal}</p>}
      <div className="settings-actions">
        <Button type="submit" size="sm" variant="primary" busy={saving} disabled={name.trim() === ''}>Save theme</Button>
        <Button size="sm" variant="ghost" onClick={close}>Cancel</Button>
      </div>
    </form>
  )
}

function ColorFields({ colors, change }: { colors: Colors; change(next: Colors): void }): JSX.Element {
  return (
    <div className="theme-colors">
      {COLORS.map(({ seed, label }) => (
        <label key={seed} className="theme-color">
          <input type="color" value={colors[seed]} onChange={(event) => change({ ...colors, [seed]: event.target.value })} />
          <span>{label} <code>{colors[seed]}</code></span>
        </label>
      ))}
    </div>
  )
}

/** What the theme makes of the app's parts: panel, text, button, states and terminal, in the derived tokens. */
function ThemePreview({ derived }: { derived: DerivedTheme }): JSX.Element {
  return (
    <div className="theme-preview" role="img" aria-label="Preview of the theme" style={derived.tokens as CSSProperties}>
      <div className="theme-preview-panel">
        <span className="theme-preview-title">Forge report</span>
        <span>Body text on a panel</span>
        <span className="theme-preview-muted">Quiet details</span>
        <span className="theme-preview-row">
          <span className="theme-preview-primary">Primary</span>
          <span className="theme-preview-link">A link</span>
        </span>
      </div>
      <div className="theme-preview-panel">
        <span className="theme-preview-running">Running</span>
        <span className="theme-preview-accepted">Accepted</span>
        <span className="theme-preview-failed">Failed</span>
      </div>
      <div className="theme-preview-terminal">
        <span>$ npm test</span>
        <span className="theme-preview-green">12 passed</span>
        <span className="theme-preview-red">1 failed</span>
      </div>
    </div>
  )
}

/** Each color the contrast floors moved, from what it was to what it became. */
function MoveNotes({ moved }: { moved: DerivedTheme['moved'] }): JSX.Element | null {
  if (moved.length === 0) return null
  return (
    <div>
      <p className="field-hint settings-help">Moved lighter or darker so text stays readable:</p>
      <ul className="theme-moves" aria-label="Moved colors">
        {moved.map(({ token, from, to }) => (
          <li key={token}>
            <code>{token.slice(2)}</code>
            <span className="theme-move-chip" style={{ background: from }} aria-hidden="true" /> {from} becomes{' '}
            <span className="theme-move-chip" style={{ background: to }} aria-hidden="true" /> {to}
          </li>
        ))}
      </ul>
    </div>
  )
}
