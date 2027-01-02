/**
 * The "Appearance" settings: the app's theme and the person's own themes, what the Agent surfaces (folder GUI chats, the
 * epic Agent tab) draw behind their glass, whether private details are hidden, and the unit Settings → Usage shows its
 * amounts in. Main owns them like the notification settings: it stores them in the app database under their own key, and
 * the renderer reads and edits them only through the `settings:*Appearance` channels, which validate strictly.
 */
import { z } from 'zod'
import type { ThemeBase } from './baseTokens'
import { ownThemeSchema, type OwnTheme } from './themeDerivation'

/** `antics`: the Antics scene and its dooders (the default); `gradient`: the brass and crimson `--agent-backdrop` glow. */
const BACKDROPS = ['antics', 'gradient'] as const

export type Backdrop = (typeof BACKDROPS)[number]

/** `usd`: estimated dollars (the default). A value stored before the Usage screen has no unit and reads as the default. */
const USAGE_UNITS = ['usd', 'tokens'] as const

/** The most own themes a person can keep. */
export const OWN_THEME_LIMIT = 12

/** `mechanicus` (dark, the default), `light`, or the id of one of the person's own themes. */
const themeChoiceSchema = z.union([z.enum(['mechanicus', 'light']), ownThemeSchema.shape.id])

/** Whether `theme` is built in or one of `ownThemes`. */
export function isKnownTheme(theme: string, ownThemes: readonly OwnTheme[]): boolean {
  return theme === 'mechanicus' || theme === 'light' || ownThemes.some(({ id }) => id === theme)
}

export const appearanceSettingsSchema = z
  .strictObject({
    version: z.literal(2),
    backdrop: z.enum(BACKDROPS),
    theme: themeChoiceSchema,
    ownThemes: z
      .array(ownThemeSchema)
      .max(OWN_THEME_LIMIT)
      .refine((themes) => new Set(themes.map(({ id }) => id)).size === themes.length, 'Two own themes have the same id'),
    /** Hides emails, keys, home paths and the person's name until they are revealed. */
    privateDetails: z.boolean(),
    usageUnit: z.enum(USAGE_UNITS).default('usd')
  })
  .refine(({ theme, ownThemes }) => isKnownTheme(theme, ownThemes), { path: ['theme'], message: 'There is no own theme with this id' })

export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>

/** Mechanicus with Antics on, nothing hidden, and usage in estimated dollars. */
export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = {
  version: 2,
  backdrop: 'antics',
  theme: 'mechanicus',
  ownThemes: [],
  privateDetails: false,
  usageUnit: 'usd'
}

/** The own theme the settings wear, if any, and the base it or the built-in theme paints on. */
export function wornTheme({ theme, ownThemes }: Pick<AppearanceSettings, 'theme' | 'ownThemes'>): { base: ThemeBase; own: OwnTheme | undefined } {
  const own = ownThemes.find(({ id }) => id === theme)
  return { base: own?.base ?? (theme === 'light' ? 'light' : 'dark'), own }
}
