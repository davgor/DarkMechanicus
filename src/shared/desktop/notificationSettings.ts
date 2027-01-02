/**
 * The "Notifications & approvals" settings. Main owns them: it stores them in the app database, reads them at every
 * decision and never trusts a renderer copy. The renderer reads and edits them only through the two
 * `settings:*Notifications` channels; loosening a security setting needs the person at a native dialog in main. The
 * same `window.dm.settings` bridge carries the Appearance settings (`appearanceSettings.ts`) on `settings:*Appearance`
 * and the details private-details mode hides on `settings:getPrivacyContext`.
 */
import { z } from 'zod'
import type { CommandResult } from './api'
import type { AppearanceSettings } from './appearanceSettings'
import type { SavedKeymap } from '../keyboard/keymap'
import type { PrivacyContext } from '../privacy/privateDetails'

/** The events that can raise an OS notification. `desktop_control`: desktop control ended without the person (D §5.4). */
export const NOTIFICATION_EVENTS = ['approval_needed', 'question', 'checkpoint_ready', 'run_failed', 'run_stalled', 'browser_site', 'desktop_control'] as const

type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number]

/** One always-ask pattern: a tool, command or approval kind the Magos arbiter never decides on its own. */
const alwaysAskEntrySchema = z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9_.:*-]+$/)

export const ALWAYS_ASK_LIMIT = 50

const arbitrationSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  alwaysAsk: z.array(alwaysAskEntrySchema).max(ALWAYS_ASK_LIMIT),
  autoHandleNotes: z.string().max(4000)
})

export const notificationSettingsSchema = z.strictObject({
  version: z.literal(1),
  events: z.strictObject({
    approval_needed: z.boolean(),
    question: z.boolean(),
    checkpoint_ready: z.boolean(),
    run_failed: z.boolean(),
    run_stalled: z.boolean(),
    browser_site: z.boolean(),
    desktop_control: z.boolean()
  }) satisfies z.ZodType<Record<NotificationEvent, boolean>>,
  sound: z.boolean(),
  whenFocused: z.enum(['skip', 'notify']),
  arbitration: arbitrationSettingsSchema
})

export type NotificationSettings = z.infer<typeof notificationSettingsSchema>

/** Every event on, with sound, skipped while the app is focused; the Magos arbiter on with nothing always asked. */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  version: 1,
  events: { approval_needed: true, question: true, checkpoint_ready: true, run_failed: true, run_stalled: true, browser_site: true, desktop_control: true },
  sound: true,
  whenFocused: 'skip',
  arbitration: { enabled: true, alwaysAsk: [], autoHandleNotes: '' }
}

/**
 * What `next` loosens compared with `current`, one line per change; empty when it loosens nothing. Main asks the person
 * to confirm these; the settings screen locks a loosening save while desktop control is on (D §5.6).
 */
export function looseningChanges(current: NotificationSettings, next: NotificationSettings): string[] {
  const changes: string[] = []
  if (!current.arbitration.enabled && next.arbitration.enabled) {
    changes.push('Turn on the Magos arbiter, which decides routine worker approvals without asking you.')
  }
  const kept = new Set(next.arbitration.alwaysAsk)
  const removed = current.arbitration.alwaysAsk.filter((entry) => !kept.has(entry))
  if (removed.length > 0) {
    changes.push(`Stop always asking you about: ${removed.join(', ')}.`)
  }
  if (current.arbitration.autoHandleNotes !== next.arbitration.autoHandleNotes) {
    changes.push('Change the notes that tell the Magos arbiter what it may handle on its own.')
  }
  return changes
}

export const SETTINGS_CHANNELS = {
  getNotifications: 'settings:getNotifications',
  setNotifications: 'settings:setNotifications',
  getAppearance: 'settings:getAppearance',
  setAppearance: 'settings:setAppearance',
  getKeymap: 'settings:getKeymap',
  setKeymap: 'settings:setKeymap',
  getPrivacyContext: 'settings:getPrivacyContext'
} as const

/**
 * `window.dm.settings`: one invoke per method, each answering `{ ok, data }` or `{ ok: false, error }`; main validates
 * `next` and may ask the person to confirm it.
 */
export interface SettingsApi {
  getNotifications(): Promise<CommandResult<NotificationSettings>>
  /**
   * Saves and returns the settings. An invalid shape is refused with `invalid_input`; a loosening change the person
   * declines at the native confirmation is refused with `cancelled` and changes nothing.
   */
  setNotifications(next: NotificationSettings): Promise<CommandResult<NotificationSettings>>
  getAppearance(): Promise<CommandResult<AppearanceSettings>>
  /** Saves and returns the Appearance settings; an invalid shape is refused with `invalid_input`. No confirmation. */
  setAppearance(next: AppearanceSettings): Promise<CommandResult<AppearanceSettings>>
  /** The saved keyboard keymap: the chord overrides per command, as stored; the catalog keys apply where none is saved. */
  getKeymap(): Promise<CommandResult<SavedKeymap>>
  /** Saves and returns the keymap; a reserved, modifier-less or already-used chord is refused with `invalid_input`. */
  setKeymap(next: SavedKeymap): Promise<CommandResult<SavedKeymap>>
  /** The person's home folder, account name and full name, which `findPrivateDetails` looks for. Read only. */
  getPrivacyContext(): Promise<CommandResult<PrivacyContext>>
}
