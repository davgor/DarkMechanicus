/**
 * The `settings:*` channels, the only way the renderer reads or edits the app-wide settings: `*Notifications` for the
 * notification and approval settings, `*Appearance` for the Appearance settings, and `getPrivacyContext` for whose
 * details private-details mode hides. `ipc` is the sender-guarded
 * registrar; `next` arrives untrusted and each setter validates it strictly (`setNotifications` before main decides
 * whether the person must confirm it). All answer `{ ok, data }` or `{ ok: false, error }` like `chats:*`, so the
 * renderer sees `cancelled` and `invalid_input` by their codes.
 */
import type { IpcMain } from 'electron'
import type { CommandResult } from '../../shared/desktop/api'
import { SETTINGS_CHANNELS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import type { AppearanceSettings } from '../../shared/desktop/appearanceSettings'
import type { SavedKeymap } from '../../shared/keyboard/keymap'
import type { PrivacyContext } from '../../shared/privacy/privateDetails'
import { answer } from '../agents/chatHandlers'
import type { AppSettings } from './appSettings'

/** Arguments are `unknown` because they come straight from IPC. */
export interface SettingsHandlers {
  getNotifications(): Promise<CommandResult<NotificationSettings>>
  setNotifications(next: unknown): Promise<CommandResult<NotificationSettings>>
  getAppearance(): Promise<CommandResult<AppearanceSettings>>
  setAppearance(next: unknown): Promise<CommandResult<AppearanceSettings>>
  getKeymap(): Promise<CommandResult<SavedKeymap>>
  setKeymap(next: unknown): Promise<CommandResult<SavedKeymap>>
  getPrivacyContext(): Promise<CommandResult<PrivacyContext>>
}

interface SettingsHandlerDeps {
  settings: AppSettings
  privacyContext: () => Promise<PrivacyContext>
  /** Told about every failure that is not a `DomainError`, which the renderer sees as `internal`. */
  onUnexpectedError?: (error: unknown) => void
}

export function createSettingsHandlers(deps: SettingsHandlerDeps): SettingsHandlers {
  return {
    getNotifications: () => answer(deps, () => deps.settings.notifications()),
    setNotifications: (next) => answer(deps, () => deps.settings.setNotifications(next)),
    getAppearance: () => answer(deps, () => deps.settings.appearance()),
    setAppearance: (next) => answer(deps, () => deps.settings.setAppearance(next)),
    getKeymap: () => answer(deps, () => deps.settings.keymap()),
    setKeymap: (next) => answer(deps, () => deps.settings.setKeymap(next)),
    getPrivacyContext: () => answer(deps, deps.privacyContext)
  }
}

export function registerSettingsIpc(ipc: Pick<IpcMain, 'handle'>, handlers: SettingsHandlers): void {
  ipc.handle(SETTINGS_CHANNELS.getNotifications, () => handlers.getNotifications())
  ipc.handle(SETTINGS_CHANNELS.setNotifications, (_event, next: unknown) => handlers.setNotifications(next))
  ipc.handle(SETTINGS_CHANNELS.getAppearance, () => handlers.getAppearance())
  ipc.handle(SETTINGS_CHANNELS.setAppearance, (_event, next: unknown) => handlers.setAppearance(next))
  ipc.handle(SETTINGS_CHANNELS.getKeymap, () => handlers.getKeymap())
  ipc.handle(SETTINGS_CHANNELS.setKeymap, (_event, next: unknown) => handlers.setKeymap(next))
  ipc.handle(SETTINGS_CHANNELS.getPrivacyContext, () => handlers.getPrivacyContext())
}
