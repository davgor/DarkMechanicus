/**
 * The "Appearance" settings: what the Agent surfaces (folder GUI chats, the epic Agent tab) draw behind their glass, and
 * the unit Settings → Usage shows its amounts in.
 * Main owns them like the notification settings: it stores them in the app database under their own key, and the
 * renderer reads and edits them only through the `settings:*Appearance` channels, which validate strictly.
 */
import { z } from 'zod'

/** `antics`: the Antics scene and its dooders (the default); `gradient`: the brass and crimson `--agent-backdrop` glow. */
const BACKDROPS = ['antics', 'gradient'] as const

export type Backdrop = (typeof BACKDROPS)[number]

/** `usd`: estimated dollars (the default). A value stored before the Usage screen has no unit and reads as the default. */
const USAGE_UNITS = ['usd', 'tokens'] as const

export const appearanceSettingsSchema = z.strictObject({
  version: z.literal(1),
  backdrop: z.enum(BACKDROPS),
  usageUnit: z.enum(USAGE_UNITS).default('usd')
})

export type AppearanceSettings = z.infer<typeof appearanceSettingsSchema>

/** Antics on, usage in estimated dollars. */
export const DEFAULT_APPEARANCE_SETTINGS: AppearanceSettings = { version: 1, backdrop: 'antics', usageUnit: 'usd' }
