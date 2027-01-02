/**
 * The app-wide settings main owns, stored as JSON in the app database's `app_meta` table: the "Notifications &
 * approvals" settings under the key `notificationSettings`, where every consumer reads `notifications()` at decision
 * time and never a renderer copy, the "Appearance" settings under `appearanceSettings`, and the keyboard keymap under
 * `keymap`.
 *
 * A stored value is read leniently, section by section, so an older or partly damaged value keeps what is still
 * valid: a missing or invalid event, sound or focus setting takes its default, and an arbitration block that does
 * not parse reads as arbitration off with the valid always-ask entries kept, never as the looser default. Nothing
 * stored, or text that is not a JSON object, gives the defaults. Either fallback is logged once and never throws.
 *
 * A save that loosens a security setting (arbitration turned on, an always-ask entry removed, the auto-handle notes
 * changed) needs the person's yes at the injected native confirmation first; tightening saves without one.
 */
import { z } from 'zod'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import {
  ALWAYS_ASK_LIMIT,
  DEFAULT_NOTIFICATION_SETTINGS,
  looseningChanges,
  NOTIFICATION_EVENTS,
  notificationSettingsSchema,
  type NotificationSettings
} from '../../shared/desktop/notificationSettings'
import {
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  isKnownTheme,
  OWN_THEME_LIMIT,
  type AppearanceSettings
} from '../../shared/desktop/appearanceSettings'
import { deriveTheme, ownThemeSchema, type OwnTheme } from '../../shared/desktop/themeDerivation'
import {
  bindingProblem,
  readSavedKeymap,
  resolveBindings,
  savedKeymapSchema,
  toSavedKeymap,
  type SavedKeymap
} from '../../shared/keyboard/keymap'
import { KEYBOARD_COMMANDS } from '../../shared/keyboard/catalog'
import { systemOf } from '../../shared/keyboard/chords'

const arbitrationSettingsSchema = notificationSettingsSchema.shape.arbitration
const alwaysAskEntrySchema = arbitrationSettingsSchema.shape.alwaysAsk.element

const KEY = 'notificationSettings'
const APPEARANCE_KEY = 'appearanceSettings'
const KEYMAP_KEY = 'keymap'

export interface AppSettings {
  /** The current settings, read from the cache (loaded from the database on first use). Frozen. */
  notifications(): NotificationSettings
  /**
   * Validates `next` strictly (`invalid_input`), asks the person to confirm a loosening change (`cancelled` when
   * declined, nothing changed), saves it and tells the `onChange` listeners. Saves run one at a time.
   */
  setNotifications(next: unknown): Promise<NotificationSettings>
  /** Called with the new settings after every save; returns the unsubscribe function. */
  onChange(listener: (settings: NotificationSettings) => void): () => void
  /** The Appearance settings, read from the cache (loaded from the database on first use). Frozen. */
  appearance(): AppearanceSettings
  /**
   * Validates `next` strictly, refuses an own theme `deriveTheme` finds a fault in (`invalid_input` in the fault's
   * words) and saves it; no confirmation, as it loosens no security setting.
   */
  setAppearance(next: unknown): AppearanceSettings
  /** Called with the new Appearance settings after every save; returns the unsubscribe function. */
  onAppearanceChange(listener: (settings: AppearanceSettings) => void): () => void
  /** The saved keyboard keymap (command ids to their chords, or null for no keys; the overrides), from the cache. */
  keymap(): SavedKeymap
  /** Validates `next` strictly (`invalid_input`), refuses a binding `bindingProblem` rejects and saves it. */
  setKeymap(next: unknown): SavedKeymap
}

interface AppSettingsDeps {
  db: Db
  /** The native confirmation; true only when the person approved the change described by `summary`. */
  confirm(summary: string): Promise<boolean>
  logger: { warn(message: string, ...details: unknown[]): void }
}

export function createAppSettings(deps: AppSettingsDeps): AppSettings {
  let cached: NotificationSettings | undefined
  let saving: Promise<unknown> = Promise.resolve()
  const listeners = new Set<(settings: NotificationSettings) => void>()

  const notifications = (): NotificationSettings => {
    cached ??= frozen(readStored(deps))
    return cached
  }

  const save = async (next: unknown): Promise<NotificationSettings> => {
    const parsed = parseInput(notificationSettingsSchema, next, 'notification settings')
    const loosening = looseningChanges(notifications(), parsed)
    if (loosening.length > 0 && !(await deps.confirm(loosening.join('\n')))) {
      throw new DomainError('cancelled', 'The change was not confirmed.')
    }
    deps.db.run(
      'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      KEY,
      JSON.stringify(parsed)
    )
    const saved = frozen(parsed)
    cached = saved
    for (const listener of listeners) {
      try {
        listener(saved)
      } catch (error: unknown) {
        deps.logger.warn('A notification settings listener failed:', error)
      }
    }
    return saved
  }

  return {
    notifications,
    setNotifications: (next) => {
      const run = saving.then(() => save(next))
      saving = run.catch(() => undefined)
      return run
    },
    onChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    ...appearanceStore(deps),
    ...keymapStore(deps)
  }
}

/** The Appearance half of the settings: read once (leniently), then the cached value; a save validates strictly. */
function appearanceStore(deps: AppSettingsDeps): Pick<AppSettings, 'appearance' | 'setAppearance' | 'onAppearanceChange'> {
  let appearance: AppearanceSettings | undefined
  const listeners = new Set<(settings: AppearanceSettings) => void>()
  return {
    appearance: () => {
      appearance ??= frozenAppearance(readStoredAppearance(deps))
      return appearance
    },
    setAppearance: (next) => {
      const parsed = parseInput(appearanceSettingsSchema, next, 'appearance settings')
      for (const theme of parsed.ownThemes) {
        const { faults } = deriveTheme(theme)
        if (faults.length > 0) throw new DomainError('invalid_input', `The theme "${theme.name}" cannot be used. ${faults.join(' ')}`)
      }
      deps.db.run(
        'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        APPEARANCE_KEY,
        JSON.stringify(parsed)
      )
      const saved = frozenAppearance(parsed)
      appearance = saved
      for (const listener of listeners) listener(saved)
      return saved
    },
    onAppearanceChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/**
 * The keyboard keymap: read once (leniently; the dropped entries are logged as one warning), then cached. A save
 * validates strictly and refuses a binding `bindingProblem` rejects on the running platform.
 */
function keymapStore(deps: AppSettingsDeps): Pick<AppSettings, 'keymap' | 'setKeymap'> {
  let keymap: SavedKeymap | undefined
  return {
    keymap: () => {
      keymap ??= readStoredKeymap(deps)
      return keymap
    },
    setKeymap: (next) => {
      const saved = toSavedKeymap(parseInput(savedKeymapSchema, next, 'keyboard keymap').commands)
      checkBindings(saved)
      deps.db.run(
        'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        KEYMAP_KEY,
        JSON.stringify(saved)
      )
      keymap = saved
      return keymap
    }
  }
}

/** Refuses the first saved chord that `bindingProblem` rejects on the running platform (`invalid_input`). */
function checkBindings(saved: SavedKeymap): void {
  const system = systemOf(process.platform)
  const bindings = resolveBindings(saved, system)
  for (const command of KEYBOARD_COMMANDS) {
    for (const chord of saved.commands[command.id] ?? []) {
      const problem = bindingProblem(chord, command.id, bindings, system)
      if (problem !== undefined) throw new DomainError('invalid_input', problem)
    }
  }
}

function readStoredKeymap(deps: AppSettingsDeps): SavedKeymap {
  const row = deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', KEYMAP_KEY)
  if (row === undefined) return toSavedKeymap({})
  let stored: unknown
  try {
    stored = JSON.parse(row.value)
  } catch (error: unknown) {
    deps.logger.warn('The stored keymap is unreadable; using the default keys.', error)
    return toSavedKeymap({})
  }
  const { keymap, problems } = readSavedKeymap(stored, systemOf(process.platform))
  if (problems.length > 0) deps.logger.warn(problems.join(' '))
  return keymap
}

const storedObjectSchema = z.record(z.string(), z.unknown())

function readStored(deps: AppSettingsDeps): NotificationSettings {
  const row = deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', KEY)
  if (row === undefined) return DEFAULT_NOTIFICATION_SETTINGS
  let stored: Record<string, unknown>
  try {
    stored = storedObjectSchema.parse(JSON.parse(row.value))
  } catch (error: unknown) {
    deps.logger.warn('The stored notification settings are unreadable; using the defaults.', error)
    return DEFAULT_NOTIFICATION_SETTINGS
  }
  const strict = notificationSettingsSchema.safeParse(stored)
  if (strict.success) return strict.data
  const settings = lenientSettings(stored)
  deps.logger.warn(
    settings.arbitration.enabled
      ? 'Parts of the stored notification settings were invalid or missing and took their defaults.'
      : 'The stored notification settings were partly invalid; invalid parts took their defaults and arbitration is off.'
  )
  return settings
}

/** Each section of `stored` that parses on its own, the default for every other one; see the module comment. */
function lenientSettings(stored: Record<string, unknown>): NotificationSettings {
  const defaults = DEFAULT_NOTIFICATION_SETTINGS
  const events = storedObjectSchema.safeParse(stored.events).data ?? {}
  const sound = z.boolean().safeParse(stored.sound)
  const whenFocused = notificationSettingsSchema.shape.whenFocused.safeParse(stored.whenFocused)
  return {
    version: 1,
    events: Object.fromEntries(
      NOTIFICATION_EVENTS.map((event) => [event, z.boolean().safeParse(events[event]).data ?? defaults.events[event]])
    ) as NotificationSettings['events'],
    sound: sound.success ? sound.data : defaults.sound,
    whenFocused: whenFocused.success ? whenFocused.data : defaults.whenFocused,
    arbitration: lenientArbitration(stored.arbitration)
  }
}

function lenientArbitration(stored: unknown): NotificationSettings['arbitration'] {
  const strict = arbitrationSettingsSchema.safeParse(stored)
  if (strict.success) return strict.data
  const block = storedObjectSchema.safeParse(stored).data ?? {}
  const entries = Array.isArray(block.alwaysAsk) ? block.alwaysAsk : []
  const alwaysAsk = [
    ...new Set(entries.flatMap((entry: unknown) => alwaysAskEntrySchema.safeParse(entry).data ?? []))
  ].slice(0, ALWAYS_ASK_LIMIT)
  const notes = arbitrationSettingsSchema.shape.autoHandleNotes.safeParse(block.autoHandleNotes)
  return { enabled: false, alwaysAsk, autoHandleNotes: notes.success ? notes.data : '' }
}

/** The Appearance settings before themes, with or without the usage unit: read as version 2 with the new defaults. */
const appearanceV1Schema = z.strictObject({
  version: z.literal(1),
  backdrop: appearanceSettingsSchema.shape.backdrop,
  usageUnit: appearanceSettingsSchema.shape.usageUnit
})

/**
 * The stored Appearance settings, read leniently like the notification settings: nothing stored (a profile from before
 * the Appearance settings) or text that is not a JSON object gives the defaults, a version 1 value keeps its backdrop and
 * its usage unit, and each missing or invalid part of any other value takes its default. An own theme that no longer
 * derives without a fault is left out and named in the warning, so every theme read here can be painted and saved again.
 */
function readStoredAppearance(deps: AppSettingsDeps): AppearanceSettings {
  const row = deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', APPEARANCE_KEY)
  if (row === undefined) return DEFAULT_APPEARANCE_SETTINGS
  let stored: Record<string, unknown>
  try {
    stored = storedObjectSchema.parse(JSON.parse(row.value))
  } catch (error: unknown) {
    deps.logger.warn('The stored appearance settings are unreadable; using the defaults.', error)
    return DEFAULT_APPEARANCE_SETTINGS
  }
  const v1 = appearanceV1Schema.safeParse(stored)
  if (v1.success) return { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: v1.data.backdrop, usageUnit: v1.data.usageUnit }
  const strict = appearanceSettingsSchema.safeParse(stored)
  if (strict.success && strict.data.ownThemes.every(isUsable)) return strict.data
  const read = lenientAppearance(stored)
  const dropped = droppedThemeNames(stored.ownThemes, read.ownThemes)
  const named = dropped.length === 0 ? '' : ` Own themes left out: ${dropped.join(', ')}.`
  deps.logger.warn(`Parts of the stored appearance settings were invalid or missing and took their defaults.${named}`)
  return read
}

const storedThemeNameSchema = z.object({ name: z.string() })

/** The stored own themes that were not kept, each by its quoted name, or as nameless when it has none to read. */
function droppedThemeNames(stored: unknown, kept: readonly OwnTheme[]): string[] {
  const left = [...kept]
  return (Array.isArray(stored) ? stored : []).flatMap((entry: unknown) => {
    const theme = ownThemeSchema.safeParse(entry).data
    const at = theme === undefined ? -1 : left.findIndex(({ id, name }) => id === theme.id && name === theme.name)
    if (at >= 0) {
      left.splice(at, 1)
      return []
    }
    const name = storedThemeNameSchema.safeParse(entry).data?.name
    return [name === undefined ? 'one without a name' : JSON.stringify(name)]
  })
}

function isUsable(theme: OwnTheme): boolean {
  return deriveTheme(theme).faults.length === 0
}

function lenientAppearance(stored: Record<string, unknown>): AppearanceSettings {
  const defaults = DEFAULT_APPEARANCE_SETTINGS
  const { backdrop, theme, privateDetails, usageUnit } = appearanceSettingsSchema.shape
  const ownThemes = lenientOwnThemes(stored.ownThemes)
  const chosen = theme.safeParse(stored.theme).data ?? defaults.theme
  return {
    version: 2,
    backdrop: backdrop.safeParse(stored.backdrop).data ?? defaults.backdrop,
    theme: isKnownTheme(chosen, ownThemes) ? chosen : defaults.theme,
    ownThemes,
    privateDetails: privateDetails.safeParse(stored.privateDetails).data ?? defaults.privateDetails,
    usageUnit: usageUnit.safeParse(stored.usageUnit).data ?? defaults.usageUnit
  }
}

/** The stored own themes that parse and derive without a fault, the first of each id, up to the limit. */
function lenientOwnThemes(stored: unknown): OwnTheme[] {
  const byId = new Map<string, OwnTheme>()
  for (const entry of Array.isArray(stored) ? stored : []) {
    if (byId.size === OWN_THEME_LIMIT) break
    const theme = ownThemeSchema.safeParse(entry).data
    if (theme !== undefined && !byId.has(theme.id) && isUsable(theme)) byId.set(theme.id, theme)
  }
  return [...byId.values()]
}

/** A deeply frozen copy, like `frozen` below. */
function frozenAppearance(settings: AppearanceSettings): AppearanceSettings {
  const copy = structuredClone(settings)
  for (const theme of copy.ownThemes) {
    Object.freeze(theme.colors)
    Object.freeze(theme)
  }
  Object.freeze(copy.ownThemes)
  return Object.freeze(copy)
}

/** A deeply frozen copy, so no consumer can change the cache (or the shared defaults) in place. */
function frozen(settings: NotificationSettings): NotificationSettings {
  const copy = structuredClone(settings)
  Object.freeze(copy.events)
  Object.freeze(copy.arbitration.alwaysAsk)
  Object.freeze(copy.arbitration)
  return Object.freeze(copy)
}
