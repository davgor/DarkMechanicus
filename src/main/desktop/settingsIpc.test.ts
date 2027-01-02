/**
 * The `settings:*` channels: exactly seven (`*Notifications`, `*Appearance`, `*Keymap`, `getPrivacyContext`), all registered
 * through the sender guard, each forwarding only its payload to the real settings store on a temp app database and answering `{ ok, data }` or
 * `{ ok: false, error }`, so a declined confirmation reaches the renderer as `cancelled` and a refused shape as
 * `invalid_input`. An untrusted sender never reaches the store.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import type { CommandResult } from '../../shared/desktop/api'
import { DEFAULT_NOTIFICATION_SETTINGS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import { DEFAULT_APPEARANCE_SETTINGS } from '../../shared/desktop/appearanceSettings'
import { keyChord } from '../../shared/keyboard/chords'
import { guardIpc } from '../ipcGuard'
import { confirmUnlessLocked } from '../desktopControl/lockClassification'
import { openAppDatabase } from './appDatabase'
import { createAppSettings, type AppSettings } from './appSettings'
import { createSettingsHandlers, registerSettingsIpc } from './settingsIpc'

type Listener = Parameters<IpcMain['handle']>[1]
const APP_URL = 'http://localhost:5173'
const frame = (url: string, parent: object | null = null) => ({ url, parent, detached: false, isDestroyed: () => false })
const TRUSTED = { sender: {}, senderFrame: frame(`${APP_URL}/`) } as unknown as IpcMainInvokeEvent
const FOREIGN = { sender: {}, senderFrame: frame('https://example.com/') } as unknown as IpcMainInvokeEvent
const CHANNELS = [
  'settings:getAppearance', 'settings:getKeymap', 'settings:getNotifications', 'settings:getPrivacyContext',
  'settings:setAppearance', 'settings:setKeymap', 'settings:setNotifications'
]

/** Arbitration off with one always-ask entry, so turning it on or removing the entry is a loosening change. */
const RESTRICTIVE: NotificationSettings = {
  ...DEFAULT_NOTIFICATION_SETTINGS,
  arbitration: { enabled: false, alwaysAsk: ['bash:rm'], autoHandleNotes: '' }
}

const PERSON = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function openDb(): Db {
  const dir = mkdtempSync(join(tmpdir(), 'dm-settingsipc-test-'))
  const db = openAppDatabase(dir)
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'notificationSettings', JSON.stringify(RESTRICTIVE))
  return db
}

/** With `locked`, the confirmation is main's: it answers "not confirmed" without its dialog while desktop control is on. */
function rig(options: { confirm?: boolean; settings?: AppSettings; locked?: () => boolean } = {}) {
  const confirm = vi.fn(async (_summary: string) => options.confirm ?? false)
  const locked = options.locked
  const settings = options.settings ?? createAppSettings({ db: openDb(), confirm: locked === undefined ? confirm : confirmUnlessLocked(locked, confirm), logger: { warn: vi.fn() } })
  const onUnexpectedError = vi.fn()
  const privacyContext = vi.fn(async () => PERSON)
  const listeners = new Map<string, Listener>()
  const unguarded: string[] = []
  const refused: string[] = []
  const guarded = guardIpc({
    handle: (channel, listener) => {
      if (listeners.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
      listeners.set(channel, listener)
    }
  }, { appUrl: APP_URL, onRefused: (channel) => { refused.push(channel) } })
  const stub: Pick<IpcMain, 'handle'> = {
    handle: (channel, listener) => {
      unguarded.push(channel)
      guarded.handle(channel, listener)
    }
  }
  registerSettingsIpc(stub, createSettingsHandlers({ settings, privacyContext, onUnexpectedError }))
  const invoke = async (channel: string, event: IpcMainInvokeEvent, ...args: unknown[]) =>
    (await listeners.get(channel)!(event, ...args)) as CommandResult<NotificationSettings>
  return { settings, confirm, privacyContext, onUnexpectedError, listeners, unguarded, refused, invoke }
}

describe('settings IPC registration', () => {
  it('registers exactly the seven settings channels, each once, through the guard', () => {
    const { listeners, unguarded } = rig()
    expect([...listeners.keys()].sort()).toEqual(CHANNELS)
    expect(unguarded.sort()).toEqual(CHANNELS)
  })

  it('refuses an untrusted sender on every channel before the settings are reached', async () => {
    const { settings, confirm, privacyContext, invoke, refused } = rig({ confirm: true })
    const read = vi.spyOn(settings, 'notifications')
    const readAppearance = vi.spyOn(settings, 'appearance')
    const saveAppearance = vi.spyOn(settings, 'setAppearance')
    for (const channel of CHANNELS) {
      expect(await invoke(channel, FOREIGN, DEFAULT_NOTIFICATION_SETTINGS)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    }
    expect(refused).toEqual(CHANNELS)
    expect(read).not.toHaveBeenCalled()
    expect(readAppearance).not.toHaveBeenCalled()
    expect(saveAppearance).not.toHaveBeenCalled()
    expect(privacyContext).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('settings IPC while desktop control is active (D §5.6 rule 3)', () => {
  it('refuses a loosening change as cancelled without the dialog and saves nothing; a tightening change still saves', async () => {
    let locked = true
    const { settings, confirm, invoke } = rig({ confirm: true, locked: () => locked })
    expect(await invoke('settings:setNotifications', TRUSTED, DEFAULT_NOTIFICATION_SETTINGS)).toEqual({ ok: false, error: { code: 'cancelled', message: 'The change was not confirmed.' } })
    expect(confirm).not.toHaveBeenCalled()
    expect(settings.notifications()).toEqual(RESTRICTIVE)

    const tighter = { ...RESTRICTIVE, sound: false }
    expect(await invoke('settings:setNotifications', TRUSTED, tighter)).toEqual({ ok: true, data: tighter })
    expect(confirm).not.toHaveBeenCalled()

    locked = false
    expect(await invoke('settings:setNotifications', TRUSTED, DEFAULT_NOTIFICATION_SETTINGS)).toEqual({ ok: true, data: DEFAULT_NOTIFICATION_SETTINGS })
    expect(confirm).toHaveBeenCalledTimes(1)
  })
})

describe('settings IPC answers', () => {
  it('reads the settings main holds as ok, ignoring any payload', async () => {
    const { invoke } = rig()
    expect(await invoke('settings:getNotifications', TRUSTED, DEFAULT_NOTIFICATION_SETTINGS)).toEqual({ ok: true, data: RESTRICTIVE })
  })

  it('answers a saved value as ok with the saved settings, forwarding only the first payload', async () => {
    const { settings, confirm, invoke } = rig()
    const next = { ...RESTRICTIVE, sound: false }
    expect(await invoke('settings:setNotifications', TRUSTED, next, DEFAULT_NOTIFICATION_SETTINGS)).toEqual({ ok: true, data: next })
    expect(settings.notifications()).toEqual(next)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('answers a declined loosening change as error.code cancelled, with nothing changed', async () => {
    const { settings, confirm, invoke, onUnexpectedError } = rig({ confirm: false })
    const result = await invoke('settings:setNotifications', TRUSTED, DEFAULT_NOTIFICATION_SETTINGS)
    expect(result).toEqual({ ok: false, error: { code: 'cancelled', message: 'The change was not confirmed.' } })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(settings.notifications()).toEqual(RESTRICTIVE)
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })

  it('answers an invalid shape as error.code invalid_input, never confirmed', async () => {
    const { settings, confirm, invoke, onUnexpectedError } = rig({ confirm: true })
    const result = await invoke('settings:setNotifications', TRUSTED, { ...RESTRICTIVE, extra: true })
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(confirm).not.toHaveBeenCalled()
    expect(settings.notifications()).toEqual(RESTRICTIVE)
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })

  it('answers an unexpected failure as internal and reports it', async () => {
    const failure = new Error('disk gone')
    const broken: AppSettings = {
      notifications: () => { throw failure },
      setNotifications: async () => { throw failure },
      onChange: () => () => {},
      appearance: () => { throw failure },
      setAppearance: () => { throw failure },
      onAppearanceChange: () => () => {},
      keymap: () => { throw failure },
      setKeymap: () => { throw failure }
    }
    const { invoke, onUnexpectedError } = rig({ settings: broken })
    expect(await invoke('settings:getNotifications', TRUSTED)).toEqual({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    expect(await invoke('settings:setNotifications', TRUSTED, RESTRICTIVE)).toEqual({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    expect(await invoke('settings:getAppearance', TRUSTED)).toEqual({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    expect(await invoke('settings:setAppearance', TRUSTED, DEFAULT_APPEARANCE_SETTINGS)).toEqual({ ok: false, error: { code: 'internal', message: 'disk gone' } })
    expect(onUnexpectedError.mock.calls).toEqual([[failure], [failure], [failure], [failure]])
  })
})

describe('settings IPC appearance', () => {
  it('reads Antics on by default, saves a valid choice and answers it, never asking to confirm', async () => {
    const { settings, confirm, invoke } = rig()
    const gradient = { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'gradient', usageUnit: 'tokens' }
    expect(await invoke('settings:getAppearance', TRUSTED, gradient)).toEqual({ ok: true, data: DEFAULT_APPEARANCE_SETTINGS })
    expect(await invoke('settings:setAppearance', TRUSTED, gradient, DEFAULT_APPEARANCE_SETTINGS)).toEqual({ ok: true, data: gradient })
    expect(settings.appearance()).toEqual(gradient)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('refuses an invalid shape as invalid_input and keeps the setting', async () => {
    const { settings, invoke, onUnexpectedError } = rig()
    for (const next of [
      { ...DEFAULT_APPEARANCE_SETTINGS, backdrop: 'video' },
      { ...DEFAULT_APPEARANCE_SETTINGS, extra: true },
      { version: 1, backdrop: 'gradient' },
      { backdrop: 'gradient' },
      'gradient'
    ]) {
      expect(await invoke('settings:setAppearance', TRUSTED, next)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    }
    expect(settings.appearance()).toEqual(DEFAULT_APPEARANCE_SETTINGS)
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })
})

describe('settings IPC keymap', () => {
  const empty = { version: 1, commands: {} }

  it('answers no overrides on a fresh database, then saves a keymap and answers it, never asking to confirm', async () => {
    const { settings, confirm, invoke } = rig()
    expect(await invoke('settings:getKeymap', TRUSTED)).toEqual({ ok: true, data: empty })
    const next = { version: 1, commands: { 'commands.palette': [keyChord('J', { ctrl: true, alt: true })], 'help.shortcuts': null } }
    expect(await invoke('settings:setKeymap', TRUSTED, next, empty)).toEqual({ ok: true, data: next })
    expect(await invoke('settings:getKeymap', TRUSTED)).toEqual({ ok: true, data: next })
    expect(settings.keymap()).toEqual(next)
    expect(confirm).not.toHaveBeenCalled()
  })

  it('refuses a chord without a modifier as invalid_input with the reason and keeps the keymap', async () => {
    const { settings, invoke, onUnexpectedError } = rig()
    const result = await invoke('settings:setKeymap', TRUSTED, { version: 1, commands: { 'commands.palette': [keyChord('F5')] } })
    expect(result).toEqual({ ok: false, error: { code: 'invalid_input', message: 'F5 needs a modifier key (⌘, Ctrl or Alt).' } })
    expect(settings.keymap()).toEqual(empty)
    expect(onUnexpectedError).not.toHaveBeenCalled()
  })
})

describe('settings IPC privacy context', () => {
  it('answers the home folder, user name and full name, and a failed read as internal', async () => {
    const { privacyContext, invoke, onUnexpectedError } = rig()
    expect(await invoke('settings:getPrivacyContext', TRUSTED, { userName: 'other' })).toEqual({ ok: true, data: PERSON })
    const failure = new Error('no account')
    privacyContext.mockRejectedValueOnce(failure)
    expect(await invoke('settings:getPrivacyContext', TRUSTED)).toEqual({ ok: false, error: { code: 'internal', message: 'no account' } })
    expect(onUnexpectedError.mock.calls).toEqual([[failure]])
  })
})
