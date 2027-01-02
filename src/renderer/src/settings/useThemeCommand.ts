import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { useCommand } from '../keyboard/KeyboardProvider'
import { useAppearance } from './appearance'
import { themeChoices } from './themeChoices'

/**
 * Registers Next theme: Mechanicus, then Light, then each own theme, and round again. Saved like a pick in Settings, and
 * counted from the theme worn once the saves before it are done.
 */
export function useThemeCommand(): void {
  const { load, save } = useAppearance()
  const toasts = useToasts()
  const next = async (): Promise<void> => {
    try {
      const result = await save((current) => {
        const choices = themeChoices(current.ownThemes)
        const at = choices.findIndex(({ id }) => id === current.theme)
        return { ...current, theme: choices[(at + 1) % choices.length].id }
      })
      if (!result.ok) throw new CommandError(result.error)
    } catch (error) {
      toasts.reportError(error)
    }
  }
  useCommand('theme.next', () => void next(), { enabled: load.kind === 'loaded' })
}
