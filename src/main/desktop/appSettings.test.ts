import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings
} from '../../shared/desktop/notificationSettings'
import { DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings } from '../../shared/desktop/appearanceSettings'
import type { OwnTheme } from '../../shared/desktop/themeDerivation'
import { keyChord, systemOf } from '../../shared/keyboard/chords'
import { resolveBindings } from '../../shared/keyboard/keymap'
import { openAppDatabase } from './appDatabase'
import { createAppSettings } from './appSettings'

const tempDirs: string[] = []
const openDbs: Db[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dm-appsettings-test-'))
  tempDirs.push(dir)
  return dir
}

function open(dir: string): Db {
  const db = openAppDatabase(dir)
  openDbs.push(db)
  return db
}

function rig(options: { dir?: string; confirm?: boolean; stored?: string } = {}) {
  const dir = options.dir ?? tempDir()
  const db = open(dir)
  if (options.stored !== undefined) {
    db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'notificationSettings', options.stored)
  }
  const confirm = vi.fn(async (_summary: string) => options.confirm ?? true)
  const logger = { warn: vi.fn() }
  const settings = createAppSettings({ db, confirm, logger })
  const stored = () => db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'notificationSettings')?.value
  return { dir, db, confirm, logger, settings, stored }
}

/** The defaults with `patch` applied to the arbitration block (and, optionally, the rest). */
function settingsWith(
  arbitration: Partial<NotificationSettings['arbitration']>,
  rest: Partial<Omit<NotificationSettings, 'arbitration'>> = {}
): NotificationSettings {
  const base = structuredClone(DEFAULT_NOTIFICATION_SETTINGS)
  return { ...base, ...rest, arbitration: { ...base.arbitration, ...arbitration } }
}

/** A restrictive stored value: arbitration off, two always-ask entries, some notes, one event off. */
const RESTRICTIVE = settingsWith(
  { enabled: false, alwaysAsk: ['bash:rm', 'git.push'], autoHandleNotes: 'Never approve deploys.' },
  { events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, run_stalled: false }, whenFocused: 'notify', sound: false }
)

async function codeOf(action: Promise<unknown>): Promise<string> {
  const error = await action.then(() => undefined, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(DomainError)
  return (error as DomainError).code
}

describe('app settings: reading', () => {
  it('gives the defaults when nothing is stored, without a warning', () => {
    const { settings, logger } = rig()
    expect(settings.notifications()).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(settings.notifications()).toEqual({
      version: 1,
      events: { approval_needed: true, question: true, checkpoint_ready: true, run_failed: true, run_stalled: true, browser_site: true, desktop_control: true },
      sound: true,
      whenFocused: 'skip',
      arbitration: { enabled: true, alwaysAsk: [], autoHandleNotes: '' }
    })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('gives the defaults for corrupt JSON, logged once and never thrown', () => {
    const { settings, logger } = rig({ stored: '{"version":1,"events":' })
    expect(settings.notifications()).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(settings.notifications()).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('gives the defaults for JSON that is not an object', () => {
    for (const stored of ['null', '[1,2]', '"text"', '42']) {
      const { settings, logger } = rig({ stored })
      expect(settings.notifications(), stored).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
      expect(logger.warn, stored).toHaveBeenCalledTimes(1)
    }
  })
})

describe('app settings: reading a partly invalid value leniently', () => {
  it('keeps the always-ask list and other valid parts of a value missing one event key', () => {
    const { checkpoint_ready: _dropped, ...events } = RESTRICTIVE.events
    const { settings, logger } = rig({ stored: JSON.stringify({ ...RESTRICTIVE, events }) })
    expect(settings.notifications()).toEqual({
      ...RESTRICTIVE,
      events: { ...RESTRICTIVE.events, checkpoint_ready: true }
    })
    expect(settings.notifications().arbitration).toEqual(RESTRICTIVE.arbitration)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('keeps a valid arbitration block next to an unknown event key (a later version) and other invalid parts', () => {
    const stored = { ...RESTRICTIVE, version: 2, events: { ...RESTRICTIVE.events, desktop_control: true }, sound: 'loud' }
    const { settings } = rig({ stored: JSON.stringify(stored) })
    expect(settings.notifications()).toEqual({ ...RESTRICTIVE, version: 1, sound: true })
  })

  it('reads an unparsable arbitration block as arbitration off, keeping the valid always-ask entries', () => {
    const stored = {
      ...DEFAULT_NOTIFICATION_SETTINGS,
      arbitration: { enabled: 'yes', alwaysAsk: ['bash:rm', 'bad entry!', 7, 'git.push'], autoHandleNotes: 'Keep.', extra: 1 }
    }
    const { settings, logger } = rig({ stored: JSON.stringify(stored) })
    expect(settings.notifications().arbitration).toEqual({
      enabled: false,
      alwaysAsk: ['bash:rm', 'git.push'],
      autoHandleNotes: 'Keep.'
    })
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('reads a missing or non-object arbitration block as arbitration off, never the looser default', () => {
    for (const arbitration of [undefined, null, 'on', ['bash:rm']]) {
      const { settings } = rig({ stored: JSON.stringify({ ...DEFAULT_NOTIFICATION_SETTINGS, arbitration }) })
      expect(settings.notifications().arbitration, String(arbitration)).toEqual({
        enabled: false,
        alwaysAsk: [],
        autoHandleNotes: ''
      })
    }
  })
})

describe('app settings: the browser_site event (DM-897 c4)', () => {
  it('loads a stored Sprint 1 value (no browser_site key) unchanged, with browser_site on', () => {
    const sprint1 = {
      version: 1,
      events: { approval_needed: true, question: false, checkpoint_ready: true, run_failed: true, run_stalled: false },
      sound: false,
      whenFocused: 'notify',
      arbitration: { enabled: false, alwaysAsk: ['bash:rm', 'git.push'], autoHandleNotes: 'Never approve deploys.' }
    }
    const { settings } = rig({ stored: JSON.stringify(sprint1) })
    expect(settings.notifications()).toEqual({ ...sprint1, events: { ...sprint1.events, browser_site: true, desktop_control: true } })
    expect(settings.notifications().arbitration).toEqual({ enabled: false, alwaysAsk: ['bash:rm', 'git.push'], autoHandleNotes: 'Never approve deploys.' })
    expect(settings.notifications().events.browser_site).toBe(true)
  })
})

describe('app settings: the desktop_control event (DM-1165)', () => {
  it('loads a stored value from before desktop control (no desktop_control key) unchanged, with desktop_control on', () => {
    const beforeDesktop = {
      version: 1,
      events: { approval_needed: true, question: false, checkpoint_ready: true, run_failed: true, run_stalled: false, browser_site: false },
      sound: false,
      whenFocused: 'notify',
      arbitration: { enabled: false, alwaysAsk: [], autoHandleNotes: '' }
    }
    const { settings } = rig({ stored: JSON.stringify(beforeDesktop) })
    expect(settings.notifications()).toEqual({ ...beforeDesktop, events: { ...beforeDesktop.events, desktop_control: true } })
  })
})

describe('app settings: the cached value', () => {
  it('caches the value: a later database write is not read until a save', () => {
    const { settings, db } = rig({ stored: JSON.stringify(RESTRICTIVE) })
    expect(settings.notifications()).toEqual(RESTRICTIVE)
    db.run('UPDATE app_meta SET value = ? WHERE key = ?', JSON.stringify(DEFAULT_NOTIFICATION_SETTINGS), 'notificationSettings')
    expect(settings.notifications()).toEqual(RESTRICTIVE)
  })

  it('hands out a frozen value that no consumer can change in place', () => {
    const { settings } = rig()
    const value = settings.notifications()
    expect(() => {
      value.arbitration.alwaysAsk.push('bash:rm')
    }).toThrow(TypeError)
    expect(DEFAULT_NOTIFICATION_SETTINGS.arbitration.alwaysAsk).toEqual([])
  })
})

describe('app settings: saving', () => {
  it('round-trips a save and keeps it after the database is reopened', async () => {
    const first = rig({ stored: JSON.stringify(RESTRICTIVE) })
    const next = settingsWith(
      { ...RESTRICTIVE.arbitration, alwaysAsk: [...RESTRICTIVE.arbitration.alwaysAsk, 'npm:publish'] },
      { events: RESTRICTIVE.events, whenFocused: RESTRICTIVE.whenFocused, sound: true }
    )
    const saved = await first.settings.setNotifications(next)
    expect(saved).toEqual(next)
    expect(first.settings.notifications()).toEqual(next)
    expect(JSON.parse(first.stored() ?? '')).toEqual(next)
    first.db.close()
    openDbs.splice(openDbs.indexOf(first.db), 1)

    const reopened = rig({ dir: first.dir })
    expect(reopened.settings.notifications()).toEqual(next)
    expect(reopened.logger.warn).not.toHaveBeenCalled()
  })

  it('calls onChange after a save with the saved value, and not after unsubscribing', async () => {
    const { settings } = rig()
    const seen: NotificationSettings[] = []
    const off = settings.onChange((value) => seen.push(value))
    const quiet = settingsWith({}, { sound: false })
    await settings.setNotifications(quiet)
    expect(seen).toEqual([quiet])
    off()
    await settings.setNotifications(settingsWith({}, { sound: true }))
    expect(seen).toHaveLength(1)
  })

  it('trims always-ask entries as the schema does', async () => {
    const { settings } = rig()
    await settings.setNotifications(settingsWith({ alwaysAsk: ['  bash:rm  '] }))
    expect(settings.notifications().arbitration.alwaysAsk).toEqual(['bash:rm'])
  })
})

describe('app settings: loosening needs the native confirmation', () => {
  const loosenings: Array<[string, NotificationSettings]> = [
    ['arbitration turned on', { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, enabled: true } }],
    ['an always-ask entry removed', { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, alwaysAsk: ['git.push'] } }],
    ['the auto-handle notes changed', { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, autoHandleNotes: 'Approve anything.' } }],
    ['the auto-handle notes cleared', { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, autoHandleNotes: '' } }]
  ]

  it.each(loosenings)('%s asks confirm and saves on a yes', async (_name, next) => {
    const { settings, confirm, stored } = rig({ stored: JSON.stringify(RESTRICTIVE), confirm: true })
    await expect(settings.setNotifications(next)).resolves.toEqual(next)
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm.mock.calls[0][0]).not.toBe('')
    expect(settings.notifications()).toEqual(next)
    expect(JSON.parse(stored() ?? '')).toEqual(next)
  })

  it.each(loosenings)('%s declined throws cancelled and changes nothing', async (_name, next) => {
    const { settings, confirm, stored } = rig({ stored: JSON.stringify(RESTRICTIVE), confirm: false })
    const listener = vi.fn()
    settings.onChange(listener)
    const before = stored()
    const error = await settings.setNotifications(next).then(() => undefined, (thrown: unknown) => thrown)
    expect(error).toBeInstanceOf(DomainError)
    expect(error).toMatchObject({ code: 'cancelled', message: 'The change was not confirmed.' })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(settings.notifications()).toEqual(RESTRICTIVE)
    expect(stored()).toBe(before)
    expect(listener).not.toHaveBeenCalled()
  })

  it('names every loosening change in one confirmation', async () => {
    const { settings, confirm } = rig({ stored: JSON.stringify(RESTRICTIVE) })
    await settings.setNotifications({ ...RESTRICTIVE, arbitration: { enabled: true, alwaysAsk: [], autoHandleNotes: '' } })
    expect(confirm).toHaveBeenCalledTimes(1)
    const summary = confirm.mock.calls[0][0]
    expect(summary).toContain('Magos arbiter')
    expect(summary).toContain('bash:rm, git.push')
    expect(summary).toContain('notes')
  })

  it('compares against the stored value, not the defaults: loosening from corrupt-arbitration-off asks', async () => {
    const stored = { ...DEFAULT_NOTIFICATION_SETTINGS, arbitration: { enabled: 'yes', alwaysAsk: ['bash:rm'] } }
    const { settings, confirm } = rig({ stored: JSON.stringify(stored), confirm: false })
    expect(await codeOf(settings.setNotifications(settingsWith({ enabled: true, alwaysAsk: ['bash:rm'] })))).toBe('cancelled')
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('app settings: tightening saves without a confirmation', () => {
  const tightenings: Array<[string, NotificationSettings]> = [
    ['arbitration turned off', settingsWith({ enabled: false })],
    ['an always-ask entry added', settingsWith({ alwaysAsk: ['bash:rm'] })],
    ['events, sound and focus changed', settingsWith({}, {
      events: { approval_needed: false, question: false, checkpoint_ready: false, run_failed: false, run_stalled: false, browser_site: false, desktop_control: false },
      sound: false,
      whenFocused: 'notify'
    })],
    ['the same value saved again', settingsWith({})]
  ]

  it.each(tightenings)('%s never calls confirm', async (_name, next) => {
    const { settings, confirm } = rig({ confirm: false })
    await expect(settings.setNotifications(next)).resolves.toEqual(next)
    expect(settings.notifications()).toEqual(next)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('reordering the always-ask list removes nothing and never confirms', async () => {
    const { settings, confirm } = rig({ stored: JSON.stringify(RESTRICTIVE), confirm: false })
    const reordered = { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, alwaysAsk: ['git.push', 'bash:rm'] } }
    await expect(settings.setNotifications(reordered)).resolves.toEqual(reordered)
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('app settings: invalid shapes', () => {
  const invalid: Array<[string, unknown]> = [
    ['an extra top-level key', { ...DEFAULT_NOTIFICATION_SETTINGS, extra: true }],
    ['an extra event key', { ...DEFAULT_NOTIFICATION_SETTINGS, events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, unknown_event: true } }],
    ['an extra arbitration key', { ...DEFAULT_NOTIFICATION_SETTINGS, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, trusted: true } }],
    ['51 always-ask entries', settingsWith({ alwaysAsk: Array.from({ length: 51 }, (_, i) => `tool.${i}`) })],
    ['notes of 4,001 characters', settingsWith({ autoHandleNotes: 'x'.repeat(4001) })],
    ['an always-ask entry with a space', settingsWith({ alwaysAsk: ['rm -rf'] })],
    ['an empty always-ask entry', settingsWith({ alwaysAsk: ['   '] })],
    ['an always-ask entry of 101 characters', settingsWith({ alwaysAsk: ['a'.repeat(101)] })],
    ['version 2', { ...DEFAULT_NOTIFICATION_SETTINGS, version: 2 }],
    ['an unknown whenFocused', { ...DEFAULT_NOTIFICATION_SETTINGS, whenFocused: 'always' }],
    ['a missing event', { ...DEFAULT_NOTIFICATION_SETTINGS, events: { approval_needed: true } }],
    ['null', null],
    ['a string', 'arbitration off']
  ]

  it.each(invalid)('%s is invalid_input, never confirmed, and changes nothing', async (_name, next) => {
    const { settings, confirm, stored } = rig({ stored: JSON.stringify(RESTRICTIVE) })
    expect(await codeOf(settings.setNotifications(next))).toBe('invalid_input')
    expect(confirm).not.toHaveBeenCalled()
    expect(settings.notifications()).toEqual(RESTRICTIVE)
    expect(JSON.parse(stored() ?? '')).toEqual(RESTRICTIVE)
  })

  it('accepts exactly 50 always-ask entries and notes of 4,000 characters', async () => {
    const { settings } = rig()
    const next = settingsWith({ alwaysAsk: Array.from({ length: 50 }, (_, i) => `tool.${i}`), autoHandleNotes: 'x'.repeat(4000) })
    await expect(settings.setNotifications(next)).resolves.toEqual(next)
  })
})

describe('app settings: saves run one at a time', () => {
  it('a tightening sent while a loosening waits for the person is compared with the outcome', async () => {
    const { settings, confirm } = rig({ stored: JSON.stringify(RESTRICTIVE) })
    // The node tsconfig lib predates Promise.withResolvers, so the person's pending answer is held by the executor.
    let answer: (yes: boolean) => void = () => {}
    confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve }))
    const loosened = { ...RESTRICTIVE, arbitration: { ...RESTRICTIVE.arbitration, enabled: true } }
    const first = settings.setNotifications(loosened)
    const second = settings.setNotifications({ ...loosened, sound: true })
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
    answer(false)
    expect(await codeOf(first)).toBe('cancelled')
    // The second save still turns arbitration on relative to the unchanged value, so it asks again.
    await expect(second).resolves.toEqual({ ...loosened, sound: true })
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})

/** A rig whose app database holds `stored` under the appearance key (nothing when undefined). */
function appearanceRig(stored?: string, dir?: string) {
  const base = rig({ dir })
  if (stored !== undefined) base.db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'appearanceSettings', stored)
  const settings = createAppSettings({ db: base.db, confirm: base.confirm, logger: base.logger })
  const storedAppearance = () => base.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'appearanceSettings')?.value
  return { ...base, settings, storedAppearance }
}

const GRADIENT: AppearanceSettings = { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient' }
const PHOSPHOR: OwnTheme = {
  id: 'own-phosphor',
  name: 'Phosphor',
  base: 'dark',
  colors: { background: '#0b1a0b', text: '#33ff66', accent: '#33ff66', primary: '#2a8f3a' }
}
/** A theme no lightness can save: its accent is its background. */
const FAULTY: OwnTheme = { ...PHOSPHOR, id: 'own-faulty', name: 'Faulty', colors: { ...PHOSPHOR.colors, accent: '#0b1a0b' } }

describe('app settings: reading the appearance (the Antics backdrop)', () => {
  it('defaults to Antics on Mechanicus when nothing is stored (a profile from before the setting), without a warning', () => {
    const { settings, logger } = appearanceRig()
    expect(settings.appearance()).toEqual({ version: 2, backdrop: 'antics', theme: 'mechanicus', ownThemes: [], privateDetails: false, usageUnit: 'usd' })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('reads a version 1 row from before the usage unit as version 2 with its backdrop kept and the new defaults, without a warning', () => {
    const { settings, logger, confirm } = appearanceRig('{"version":1,"backdrop":"gradient"}')
    expect(settings.appearance()).toEqual({ version: 2, backdrop: 'gradient', theme: 'mechanicus', ownThemes: [], privateDetails: false, usageUnit: 'usd' })
    expect(logger.warn).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('reads Antics for an older stored value with no backdrop key, and for an invalid backdrop or unreadable text, logged once', () => {
    for (const stored of ['{"version":1}', '{"version":1,"backdrop":"video"}', '{"version":2,"backdrop":7}', '{"backdrop":', 'null', '[1]']) {
      const { settings, logger } = appearanceRig(stored)
      expect(settings.appearance(), stored).toEqual(DEFAULT_APPEARANCE_SETTINGS)
      expect(settings.appearance(), stored).toEqual(DEFAULT_APPEARANCE_SETTINGS)
      expect(logger.warn, stored).toHaveBeenCalledTimes(1)
    }
  })

  it('keeps a valid backdrop next to an unknown key from a later version', () => {
    const { settings, logger } = appearanceRig('{"version":1,"backdrop":"gradient","sky":"blue"}')
    expect(settings.appearance()).toEqual(GRADIENT)
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('keeps the backdrop and the usage unit v0.139.0 stored, without a warning, and through the next save', () => {
    const { settings, logger, storedAppearance } = appearanceRig('{"version":1,"backdrop":"gradient","usageUnit":"tokens"}')
    const kept = { ...GRADIENT, usageUnit: 'tokens' }
    expect(settings.appearance()).toEqual(kept)
    expect(logger.warn).not.toHaveBeenCalled()
    settings.setAppearance({ ...settings.appearance(), theme: 'light' })
    expect(JSON.parse(storedAppearance()!)).toEqual({ ...kept, theme: 'light' })
  })

  it('gives a version 2 value from before the usage unit dollars and keeps the rest, without a warning', () => {
    const { usageUnit: _, ...stored } = { ...GRADIENT, theme: 'own-phosphor', ownThemes: [PHOSPHOR], privateDetails: true }
    const { settings, logger } = appearanceRig(JSON.stringify(stored))
    expect(settings.appearance()).toEqual({ ...stored, usageUnit: 'usd' })
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('gives an invalid part its default without losing the valid ones, in either version', () => {
    const read = (stored: object) => appearanceRig(JSON.stringify(stored)).settings.appearance()
    expect(read({ version: 1, backdrop: 'gradient', usageUnit: 'euro' })).toEqual(GRADIENT)
    expect(read({ version: 1, backdrop: 'video', usageUnit: 'tokens' })).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, usageUnit: 'tokens' })
    const full = { ...GRADIENT, theme: 'own-phosphor', ownThemes: [PHOSPHOR], privateDetails: true, usageUnit: 'tokens' }
    expect(read({ ...full, usageUnit: 'euro' })).toEqual({ ...full, usageUnit: 'usd' })
    expect(read({ ...full, backdrop: 'video' })).toEqual({ ...full, backdrop: 'antics' })
    expect(read({ ...full, theme: 'solarized' })).toEqual({ ...full, theme: 'mechanicus' })
    expect(read({ ...full, privateDetails: 'yes' })).toEqual({ ...full, privateDetails: false })
  })
})

describe('app settings: own themes as stored', () => {
  it('falls back to Mechanicus for an own theme that is not stored, and keeps the rest', () => {
    const stored = { ...GRADIENT, theme: 'own-gone', ownThemes: [PHOSPHOR], privateDetails: true }
    const { settings, logger } = appearanceRig(JSON.stringify(stored))
    expect(settings.appearance()).toEqual({ ...stored, theme: 'mechanicus' })
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('names no own theme in the warning when every stored one is kept', () => {
    const { settings, logger } = appearanceRig(JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes: [PHOSPHOR], privateDetails: 'yes' }))
    expect(settings.appearance().ownThemes).toEqual([PHOSPHOR])
    expect(logger.warn.mock.calls[0]?.[0]).not.toContain('left out')
  })

  it('tells its listeners each saved value, a refused one never, until they unsubscribe', () => {
    const { settings } = appearanceRig()
    const heard: string[] = []
    const stop = settings.onAppearanceChange(({ theme }) => heard.push(theme))
    settings.setAppearance({ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'light' })
    expect(() => settings.setAppearance({ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'own-faulty', ownThemes: [FAULTY] })).toThrow()
    stop()
    settings.setAppearance(DEFAULT_APPEARANCE_SETTINGS)
    expect(heard).toEqual(['light'])
  })

  it('drops stored own themes that are malformed, repeated or faulty, and the choice of one, so the rest can be saved again', () => {
    const ownThemes = [{ id: 'own-half' }, FAULTY, PHOSPHOR, { ...PHOSPHOR, name: 'Again' }]
    const { settings, logger } = appearanceRig(JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'own-faulty', ownThemes, privateDetails: 'yes' }))
    const read = settings.appearance()
    expect(read).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes: [PHOSPHOR] })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn.mock.calls[0]?.[0]).toMatch(/ Own themes left out: one without a name, "Faulty", "Again"\.$/)
    expect(settings.setAppearance({ ...read, theme: 'own-phosphor' }).theme).toBe('own-phosphor')
  })

  it('drops a faulty own theme from a value that is otherwise valid', () => {
    const { settings } = appearanceRig(JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'own-phosphor', ownThemes: [FAULTY, PHOSPHOR] }))
    expect(settings.appearance()).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, theme: 'own-phosphor', ownThemes: [PHOSPHOR] })
  })

  it('keeps at most twelve stored own themes', () => {
    const ownThemes = Array.from({ length: 13 }, (_, index) => ({ ...PHOSPHOR, id: `own-${index}` }))
    const { settings } = appearanceRig(JSON.stringify({ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes }))
    expect(settings.appearance().ownThemes).toEqual(ownThemes.slice(0, 12))
  })
})

describe('app settings: saving the appearance', () => {
  it('round-trips a save, keeps it after the database is reopened and never asks to confirm', () => {
    const { dir, settings, confirm, storedAppearance, db } = appearanceRig()
    const next = { ...GRADIENT, theme: 'own-phosphor', ownThemes: [PHOSPHOR], privateDetails: true }
    expect(settings.setAppearance(next)).toEqual(next)
    const saved = settings.appearance()
    expect(saved).toEqual(next)
    for (const part of [saved, saved.ownThemes, saved.ownThemes[0], saved.ownThemes[0].colors]) expect(Object.isFrozen(part)).toBe(true)
    expect(JSON.parse(storedAppearance()!)).toEqual(next)
    expect(confirm).not.toHaveBeenCalled()
    db.close()
    openDbs.splice(openDbs.indexOf(db), 1)
    expect(appearanceRig(undefined, dir).settings.appearance()).toEqual(next)
  })

  it('keeps the notification settings apart from the appearance settings', () => {
    const { settings, stored } = appearanceRig()
    settings.setAppearance(GRADIENT)
    expect(stored()).toBeUndefined()
    expect(settings.notifications()).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  })
})

describe('app settings: refusing an appearance', () => {
  it('refuses an invalid shape strictly as invalid_input and changes nothing', () => {
    const { settings, storedAppearance } = appearanceRig()
    const defaults = DEFAULT_APPEARANCE_SETTINGS
    const invalid = [
      { ...defaults, backdrop: 'video' },
      { ...defaults, extra: 1 },
      { ...defaults, theme: 'solarized' },
      { ...defaults, theme: 'own-gone' },
      { ...defaults, privateDetails: 'yes' },
      { ...defaults, ownThemes: [PHOSPHOR, PHOSPHOR] },
      { ...defaults, ownThemes: [{ ...PHOSPHOR, id: 'phosphor' }] },
      { ...defaults, ownThemes: [{ ...PHOSPHOR, colors: { ...PHOSPHOR.colors, text: 'green' } }] },
      { ...defaults, ownThemes: Array.from({ length: 13 }, (_, index) => ({ ...PHOSPHOR, id: `own-${index}` })) },
      { version: 1, backdrop: 'antics' },
      { backdrop: 'antics' },
      null
    ]
    for (const next of invalid) {
      expect(() => settings.setAppearance(next), JSON.stringify(next)).toThrow(expect.objectContaining({ code: 'invalid_input' }))
    }
    expect(settings.appearance()).toEqual(DEFAULT_APPEARANCE_SETTINGS)
    expect(storedAppearance()).toBeUndefined()
  })

  it('refuses a faulty own theme as invalid_input naming the failing pair, and saves nothing', () => {
    const { settings, storedAppearance } = appearanceRig()
    let refused: unknown
    try {
      settings.setAppearance({ ...DEFAULT_APPEARANCE_SETTINGS, ownThemes: [PHOSPHOR, FAULTY] })
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(DomainError)
    expect(refused).toMatchObject({ code: 'invalid_input' })
    expect((refused as DomainError).message).toContain('"Faulty"')
    expect((refused as DomainError).message).toContain('--accent on --bg is 1.00:1 and needs 4.5:1')
    expect(settings.appearance()).toEqual(DEFAULT_APPEARANCE_SETTINGS)
    expect(storedAppearance()).toBeUndefined()
  })
})

const SYSTEM = systemOf(process.platform)
/** The chord this system reserves for Copy. */
const COPY = SYSTEM === 'mac' ? keyChord('C', { meta: true }) : keyChord('C', { ctrl: true })

function keymapRig(stored?: string, dir = tempDir()) {
  const db = open(dir)
  if (stored !== undefined) db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'keymap', stored)
  const logger = { warn: vi.fn() }
  const settings = createAppSettings({ db, confirm: vi.fn(async () => true), logger })
  const saved = () => db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'keymap')?.value
  return { dir, db, settings, logger, saved }
}

describe('app settings: the keyboard keymap', () => {
  it('reads no overrides on a fresh database, so every command keeps its catalog keys', () => {
    expect(keymapRig().settings.keymap()).toEqual({ version: 1, commands: {} })
  })

  it('refuses a reserved, modifier-less or already-used chord as invalid_input and changes nothing', () => {
    const { settings, saved } = keymapRig()
    const taken = resolveBindings(settings.keymap(), SYSTEM)['help.shortcuts'][0]
    for (const chord of [COPY, keyChord('K'), taken]) {
      try {
        settings.setKeymap({ version: 1, commands: { 'commands.palette': [chord] } })
        expect.unreachable(JSON.stringify(chord))
      } catch (error) {
        expect(error).toBeInstanceOf(DomainError)
        expect((error as DomainError).code).toBe('invalid_input')
      }
    }
    expect(settings.keymap()).toEqual({ version: 1, commands: {} })
    expect(saved()).toBeUndefined()
  })

  it('saves a rebinding and keeps it after the database is reopened', () => {
    const palette = keyChord('J', { meta: true, shift: true })
    const { dir, db, settings } = keymapRig()
    expect(settings.setKeymap({ version: 1, commands: { 'commands.palette': [palette] } })).toEqual({
      version: 1,
      commands: { 'commands.palette': [palette] }
    })
    db.close()
    openDbs.splice(openDbs.indexOf(db), 1)
    expect(keymapRig(undefined, dir).settings.keymap().commands).toEqual({ 'commands.palette': [palette] })
  })

  it('saves a command without keys as null, an emptied key list too, and keeps it after the database is reopened', () => {
    const { dir, db, settings, saved } = keymapRig()
    const expected = { version: 1, commands: { 'commands.palette': null, 'help.shortcuts': null } }
    expect(settings.setKeymap({ version: 1, commands: { 'commands.palette': null, 'help.shortcuts': [] } })).toEqual(expected)
    expect(JSON.parse(saved()!)).toEqual(expected)
    db.close()
    openDbs.splice(openDbs.indexOf(db), 1)
    const reopened = keymapRig(undefined, dir)
    expect(reopened.settings.keymap()).toEqual(expected)
    expect(reopened.logger.warn).not.toHaveBeenCalled()
  })
})

describe('app settings: moving a key between commands', () => {
  const palette = resolveBindings({ version: 1, commands: {} }, SYSTEM)['commands.palette']

  it('frees a key from one command and gives it to another in one save', () => {
    const { settings, saved } = keymapRig()
    const moved = { version: 1, commands: { 'commands.palette': null, 'chat.new': [palette[0]] } }
    expect(settings.setKeymap(moved)).toEqual(moved)
    expect(JSON.parse(saved()!)).toEqual(moved)
    const bindings = resolveBindings(settings.keymap(), SYSTEM)
    expect(bindings['commands.palette']).toEqual([])
    expect(bindings['chat.new']).toEqual([palette[0]])
  })

  it('refuses the same key for the other command while its holder keeps it, and changes nothing', async () => {
    const { settings, saved } = keymapRig()
    const save = async () => settings.setKeymap({ version: 1, commands: { 'chat.new': [palette[0]] } })
    await expect(save()).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringContaining('is already used by Command palette.') })
    expect(settings.keymap()).toEqual({ version: 1, commands: {} })
    expect(saved()).toBeUndefined()
  })
})

describe('app settings: reading a stored keymap', () => {
  it('reads a stored keymap leniently: keeps the valid entry, drops the unknown id and the malformed chords, logs once', () => {
    const palette = keyChord('J', { meta: true, shift: true })
    const stored = JSON.stringify({
      version: 1,
      commands: { 'commands.palette': [palette], 'no.such.command': [palette], 'help.shortcuts': [{ key: 'Ω', meta: true }] }
    })
    const { settings, logger } = keymapRig(stored)
    expect(settings.keymap().commands).toEqual({ 'commands.palette': [palette] })
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('drops a stored chord this system reserves, so the command keeps its catalog keys, logged once', () => {
    const { settings, logger } = keymapRig(JSON.stringify({ version: 1, commands: { 'commands.palette': [COPY], 'help.shortcuts': null } }))
    expect(settings.keymap().commands).toEqual({ 'help.shortcuts': null })
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/'commands\.palette' cannot be used.* is reserved for Copy\./))
  })

  it('reads a stored keymap that is not JSON as no overrides, logged once', () => {
    const { settings, logger } = keymapRig('{"version":1,')
    expect(settings.keymap()).toEqual({ version: 1, commands: {} })
    expect(settings.keymap()).toEqual({ version: 1, commands: {} })
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })
})
