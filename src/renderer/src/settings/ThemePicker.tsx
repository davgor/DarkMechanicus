import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { OWN_THEME_LIMIT, type AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { BASE_TOKENS } from '../../../shared/desktop/baseTokens'
import { deriveTheme } from '../../../shared/desktop/themeDerivation'
import { Button } from '../components/Button'
import type { AppearanceUpdate } from './appearance'
import { themeChoices, type ThemeChoice } from './themeChoices'
import { ThemeForm } from './ThemeForm'
import './themePicker.css'

interface ThemePickerProps {
  settings: AppearanceSettings
  saving: boolean
  /** Saves and applies `update` of the latest settings, reporting a refusal itself. */
  change(update: AppearanceUpdate): Promise<void>
  /** Saves and applies `update` of the latest settings; answers main's refusal in its words, or null once saved. */
  save(update: AppearanceUpdate): Promise<string | null>
}

/** How far each key moves the pick through the tiles. */
const STEPS: Partial<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }

/**
 * The themes as tiles, each drawn in its own colors: a radio group where the arrows move the pick and a pick applies at
 * once. Picks made faster than main saves them all apply, in order. An own theme can be removed; the worn one gives way
 * to Mechanicus in the same save.
 */
export function ThemePicker({ settings, saving, change, save }: ThemePickerProps): JSX.Element {
  const id = useId()
  const tiles = useRef(new Map<string, HTMLButtonElement>())
  const [making, setMaking] = useState(false)
  const choices = themeChoices(settings.ownThemes)
  const pick = (theme: string): void => {
    void change((current) => (current.theme === theme ? current : { ...current, theme }))
  }
  const move = (event: KeyboardEvent, from: number): void => {
    const step = STEPS[event.key]
    if (step === undefined) return
    event.preventDefault()
    const { id: theme } = choices[(from + step + choices.length) % choices.length]
    tiles.current.get(theme)?.focus()
    pick(theme)
  }
  const remove = async (theme: string): Promise<void> => {
    let worn = 'mechanicus'
    await change((current) => {
      if (!current.ownThemes.some((own) => own.id === theme)) return current
      if (current.theme !== theme) worn = current.theme
      return { ...current, theme: worn, ownThemes: current.ownThemes.filter((own) => own.id !== theme) }
    })
    // The Remove button went with its tile, so the keyboard goes on from the worn one.
    tiles.current.get(worn)?.focus()
  }
  const full = settings.ownThemes.length >= OWN_THEME_LIMIT
  return (
    <div className="settings-group">
      <h3 id={id} className="settings-legend theme-legend">Theme</h3>
      <div className="theme-tiles" role="radiogroup" aria-labelledby={id} aria-busy={saving}>
        {choices.map((choice, index) => (
          <div key={choice.id} className="theme-slot" role="presentation">
            <button type="button" role="radio" className="theme-tile" aria-checked={choice.id === settings.theme}
              tabIndex={choice.id === settings.theme ? 0 : -1} onClick={() => pick(choice.id)} onKeyDown={(event) => move(event, index)}
              ref={(tile) => { if (tile === null) tiles.current.delete(choice.id); else tiles.current.set(choice.id, tile) }}>
              <TileArt choice={choice} />
              <span className="theme-tile-name">{choice.name}</span>
            </button>
            {choice.own && <Button size="sm" variant="ghost" aria-label={`Remove ${choice.name}`}
              onClick={() => void remove(choice.id)}>Remove</Button>}
          </div>
        ))}
      </div>
      {making
        ? <ThemeForm saving={saving} save={save} close={() => setMaking(false)} />
        : <div><Button size="sm" disabled={full} onClick={() => setMaking(true)}>Make your own</Button></div>}
      {full && !making && <p className="field-hint settings-help">You have {OWN_THEME_LIMIT} own themes, the most there can be. Remove one to make another.</p>}
    </div>
  )
}

/** The tokens a tile's art reads (themePicker.css). */
const ART_TOKENS = ['--bg', '--sidebar', '--line', '--ink', '--muted', '--primary', '--accent'] as const

/** A small window in the theme's own colors; its tokens are set on the element, so the sheet's `var()`s read them. */
function TileArt({ choice: { id, own } }: { choice: ThemeChoice }): JSX.Element {
  const colors = useMemo(() => {
    const tokens = own === undefined ? BASE_TOKENS[id === 'light' ? 'light' : 'dark'] : deriveTheme(own).tokens
    return Object.fromEntries(ART_TOKENS.map((token) => [token, tokens[token]])) as CSSProperties
  }, [id, own])
  return (
    <span className="theme-art" style={colors} aria-hidden="true">
      <span className="theme-art-side" />
      <span className="theme-art-main">
        <span className="theme-art-text">Aa</span>
        <span className="theme-art-line" />
        <span className="theme-art-dots"><span className="theme-art-primary" /><span className="theme-art-accent" /></span>
      </span>
    </span>
  )
}
