import type { OwnTheme } from '../../../shared/desktop/themeDerivation'

export interface ThemeChoice {
  /** What the saved `theme` names. */
  id: string
  name: string
  /** The person's own theme; undefined for a built-in one. */
  own: OwnTheme | undefined
}

/** Every theme the person can wear, in the order the picker shows them and Next theme walks them. */
export function themeChoices(ownThemes: readonly OwnTheme[]): ThemeChoice[] {
  return [
    { id: 'mechanicus', name: 'Mechanicus', own: undefined },
    { id: 'light', name: 'Light', own: undefined },
    ...ownThemes.map((own) => ({ id: own.id, name: own.name, own }))
  ]
}
