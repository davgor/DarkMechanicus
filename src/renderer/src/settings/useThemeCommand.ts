import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { useCommand } from '../keyboard/KeyboardProvider'
import { useAppearance } from './appearance'
import { themeChoices } from './themeChoices'

/** Registers Next theme: Mechanicus, then Light, then each own theme, and round again. Saved like a pick in Settings. */
export function useThemeCommand(): void {
  const { load, save } = useAppearance()
  const toasts = useToasts()
  const next = async (): Promise<void> => {
    if (load.kind !== 'loaded') return
    const { settings } = load
    const choices = themeChoices(settings.ownThemes)
    const at = choices.findIndex(({ id }) => id === settings.theme)
    try {
      const result = await save({ ...settings, theme: choices[(at + 1) % choices.length].id })
      if (!result.ok) throw new CommandError(result.error)
    } catch (error) {
      toasts.reportError(error)
    }
  }
  useCommand('theme.next', () => void next(), { enabled: load.kind === 'loaded' })
}
