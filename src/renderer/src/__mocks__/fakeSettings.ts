/**
 * `window.dm.settings` for renderer tests: starts at the defaults, keeps what was last set and records every value
 * passed to `setNotifications` and `setAppearance`. It confirms nothing (the native confirmation lives in main): queue
 * a failure in `failures` (`cancelled` for a declined confirmation, `invalid_input` for a refused shape) to have the
 * next save answer it and change nothing.
 */
import type { CommandResult } from '../../../shared/desktop/api'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  type NotificationSettings,
  type SettingsApi
} from '../../../shared/desktop/notificationSettings'
import type { DomainErrorShape } from '../../../shared/domain/errors'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings } from '../../../shared/desktop/appearanceSettings'
import { toSavedKeymap, type SavedKeymap } from '../../../shared/keyboard/keymap'

export class FakeSettings implements SettingsApi {
  notifications: NotificationSettings = structuredClone(DEFAULT_NOTIFICATION_SETTINGS)
  /** Every value passed to `setNotifications`, oldest first, including refused ones. */
  readonly saved: NotificationSettings[] = []
  /** Failures the next saves answer, one per call, oldest first. */
  readonly failures: DomainErrorShape[] = []

  getNotifications(): Promise<CommandResult<NotificationSettings>> {
    return Promise.resolve({ ok: true, data: structuredClone(this.notifications) })
  }

  setNotifications(next: NotificationSettings): Promise<CommandResult<NotificationSettings>> {
    this.saved.push(structuredClone(next))
    const error = this.failures.shift()
    if (error !== undefined) return Promise.resolve({ ok: false, error })
    this.notifications = structuredClone(next)
    return this.getNotifications()
  }

  appearance: AppearanceSettings = structuredClone(DEFAULT_APPEARANCE_SETTINGS)
  /** Every value passed to `setAppearance`, oldest first, including refused ones. */
  readonly savedAppearance: AppearanceSettings[] = []

  getAppearance(): Promise<CommandResult<AppearanceSettings>> {
    return Promise.resolve({ ok: true, data: structuredClone(this.appearance) })
  }

  setAppearance(next: AppearanceSettings): Promise<CommandResult<AppearanceSettings>> {
    this.savedAppearance.push(structuredClone(next))
    const error = this.failures.shift()
    if (error !== undefined) return Promise.resolve({ ok: false, error })
    this.appearance = structuredClone(next)
    return this.getAppearance()
  }

  keymap: SavedKeymap = toSavedKeymap({})
  /** Every value passed to `setKeymap`, oldest first, including refused ones; `keymap` holds it in main's stored form. */
  readonly savedKeymap: SavedKeymap[] = []

  getKeymap(): Promise<CommandResult<SavedKeymap>> {
    return Promise.resolve({ ok: true, data: structuredClone(this.keymap) })
  }

  setKeymap(next: SavedKeymap): Promise<CommandResult<SavedKeymap>> {
    this.savedKeymap.push(structuredClone(next))
    const error = this.failures.shift()
    if (error !== undefined) return Promise.resolve({ ok: false, error })
    this.keymap = toSavedKeymap(next.commands)
    return this.getKeymap()
  }

  privacyContext: PrivacyContext = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }

  getPrivacyContext(): Promise<CommandResult<PrivacyContext>> {
    return Promise.resolve({ ok: true, data: { ...this.privacyContext } })
  }
}
