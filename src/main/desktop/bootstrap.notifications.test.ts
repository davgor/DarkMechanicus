import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { askHuman, humanAnswer, telegramAvailable } from '../../core/humanQuestions'
import type { SendConversationResult } from '../../shared/agents/chatApi'
import type { CommandResult } from '../../shared/desktop/api'
import { DEFAULT_NOTIFICATION_SETTINGS, SETTINGS_CHANNELS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import { NOTIFICATION_CHANNELS, type NotificationsApi } from '../../shared/desktop/notifications'
import type { KanbanMessageView } from '../../shared/domain/kanban'
import { bridgeFixture, cleanup, data, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'

async function savedRun(f: BridgeFixture) {
  const { path: folder } = await track(f, 'notification-project')
  await f.command(folder, 'initializeRepository', { name: 'Notification project' })
  const { id: epicId } = await f.command<{ id: string }>(folder, 'createEpic', { title: 'Release checklist' })
  const { draftRevision } = await f.command<{ draftRevision: number }>(folder, 'openDraft', { epicId })
  await f.command(folder, 'savePlan', { epicId, expectedDraftRevision: draftRevision })
  const { id: runId } = await f.command<{ id: string }>(folder, 'queueRun', { epicId })
  return { folder, epicId, runId }
}

function raise(f: BridgeFixture, request: Parameters<NotificationsApi['raise']>[0]) {
  return data(f.invoke<CommandResult<null>>(NOTIFICATION_CHANNELS.raise, request))
}

function notificationWindow(destroyed = false) {
  const state = { visible: false, minimized: true, focused: false }
  const received: unknown[][] = []
  const window = {
    isDestroyed: () => destroyed,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
    restore: () => { state.minimized = false },
    show: () => { state.visible = true },
    focus: () => { state.focused = true },
    webContents: { isDestroyed: () => destroyed, send: (channel: string, payload: unknown) => { received.push([channel, payload]) } }
  }
  return { window, state, received }
}

async function captureShownNotifications() {
  // Get the native test boundary from the module registry after bridgeFixture resets it.
  const { Notification } = await import('electron')
  const show = Notification.prototype.show
  const shown: Electron.Notification[] = []
  const spy = vi.spyOn(Notification.prototype, 'show').mockImplementation(function (this: Electron.Notification) {
    shown.push(this)
    show.call(this)
  })
  cleanup(() => { spy.mockRestore() })
  return shown
}

const checkpoint = {
  title: 'Checkpoint ready: Release checklist', body: 'A sprint checkpoint waits for your review.', silent: false
}
const failure = {
  title: 'Run failed: Release checklist', body: 'Open the epic to see what failed.', silent: false
}

it('uses the saved epic title, rejects untrusted notification content, and navigates only the first live window', async () => {
  const f = await bridgeFixture()
  const saved = await savedRun(f)
  const shown = await captureShownNotifications()
  const closed = notificationWindow(true)
  const live = notificationWindow()
  const other = notificationWindow()
  closed.state.focused = true
  desktop.getAllWindows.mockReturnValue([closed.window, live.window, other.window])
  desktop.notifySupported.mockReturnValue(true)

  const request = { ...saved, kind: 'checkpoint_ready' } as const
  await expect(f.invoke(NOTIFICATION_CHANNELS.raise, { ...request, title: 'Renderer text' }))
    .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  await expect(f.invoke(NOTIFICATION_CHANNELS.raise, { ...request, folder: join(f.root, 'untracked') }))
    .resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  await expect(f.invoke(NOTIFICATION_CHANNELS.raise, { ...request, epicId: 'ep_01j0000000000000000000000e' }))
    .resolves.toMatchObject({ ok: false, error: { code: 'not_found' } })
  expect(desktop.showNotification.mock.calls).toEqual([])

  await raise(f, request)
  await raise(f, request)
  await raise(f, { ...saved, kind: 'run_failed' })
  expect(desktop.showNotification.mock.calls).toEqual([[checkpoint], [failure]])
  const navigation = [[NOTIFICATION_CHANNELS.navigate, { kind: 'checkpoint', folder: saved.folder, epicId: saved.epicId }]]
  shown[0]!.emit('click')
  expect(live.state).toEqual({ visible: true, minimized: false, focused: true })
  expect(live.received).toEqual(navigation)
  expect(closed.received).toEqual([])
  expect(other.received).toEqual([])

  await f.finish()
  shown[1]!.emit('click')
  expect(live.received).toEqual(navigation)
})

it('applies saved notification settings immediately and after a restart without applying a declined change', async () => {
  const f = await bridgeFixture()
  const saved = await savedRun(f)
  const live = notificationWindow()
  desktop.getAllWindows.mockReturnValue([live.window])
  desktop.notifySupported.mockReturnValue(true)
  const disabledFailure = {
    ...DEFAULT_NOTIFICATION_SETTINGS, events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, run_failed: false },
    sound: false, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, enabled: false }
  }
  const checkpointRequest = { ...saved, kind: 'checkpoint_ready' } as const
  const failureRequest = { ...saved, kind: 'run_failed' } as const
  expect(await data(f.invoke<CommandResult<NotificationSettings>>(SETTINGS_CHANNELS.setNotifications, disabledFailure))).toEqual(disabledFailure)

  live.state.focused = true
  await raise(f, checkpointRequest)
  live.state.focused = false
  await raise(f, failureRequest)
  expect(desktop.showNotification.mock.calls).toEqual([])

  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  await expect(f.invoke(SETTINGS_CHANNELS.setNotifications, DEFAULT_NOTIFICATION_SETTINGS))
    .resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
  await raise(f, failureRequest)
  await raise(f, checkpointRequest)
  const silentCheckpoint = { ...checkpoint, silent: true }
  expect(desktop.showNotification.mock.calls).toEqual([[silentCheckpoint]])

  await f.finish()
  const restarted = await bridgeFixture({ home: f.root })
  expect(await data(restarted.invoke<CommandResult<NotificationSettings>>(SETTINGS_CHANNELS.getNotifications))).toEqual(disabledFailure)
  await raise(restarted, failureRequest)
  await raise(restarted, checkpointRequest)
  expect(desktop.showNotification.mock.calls).toEqual([[silentCheckpoint], [silentCheckpoint]])
})

it('leaves Telegram unavailable and writes no credentials when enabling without pairing is refused', async () => {
  const f = await bridgeFixture()
  const status = { configured: false, paired: false, enabled: false, issue: '' }
  expect(await f.invoke('telegram:status')).toEqual(status)
  await expect(f.invoke('telegram:setEnabled', true)).rejects.toThrow('Pair Telegram first.')
  expect(await f.invoke('telegram:status')).toEqual(status)
  expect(telegramAvailable(join(f.root, 'state'))).toBe(false)
  expect(existsSync(join(f.userData, 'telegram.enc'))).toBe(false)
})

const fixtureToken = 'desktop-test-only'
const fixtureChat = 17
const questionBody = 'Which fixture color should we use?'

interface TelegramUpdate {
  update_id: number
  message: {
    chat: { id: number; type: 'private' }
    from: { id: number }
    text: string
    reply_to_message: { message_id: number }
  }
}

function telegramReply(updateId: number, sender: number, text: string): TelegramUpdate {
  return {
    update_id: updateId,
    message: { chat: { id: sender, type: 'private' }, from: { id: sender }, text, reply_to_message: { message_id: 81 } }
  }
}

function stubTelegramUpdates() {
  const updates: TelegramUpdate[] = []
  // Telegram uses global fetch, not the Electron net.fetch covered by the fixture.
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (url !== `https://api.telegram.org/bot${fixtureToken}/getUpdates` || options.method !== 'POST') {
      throw new Error('Unexpected request in Telegram fixture')
    }
    return Response.json({ ok: true, result: updates.splice(0) })
  })
  return updates
}

async function legacyTelegramRoute(f: BridgeFixture) {
  const { path: folder } = await track(f, 'telegram-project')
  await f.command(folder, 'initializeRepository', { name: 'Telegram project' })
  const { id: cardId } = await f.command<{ id: string }>(folder, 'createKanbanCard', { title: 'Choose a fixture color' })
  const { messageId: question } = await data(f.invoke<CommandResult<SendConversationResult>>('chats:sendConversationMessage', {
    folder, target: { cardId }, body: questionBody
  }))
  return { folder, cardId, question }
}

it('preserves Telegram configuration on a storage refusal, routes replies only to a tracked board, and withdraws availability on close', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const updates = stubTelegramUpdates()
  const first = await bridgeFixture()
  const route = await legacyTelegramRoute(first)
  await first.finish()
  const config = { token: fixtureToken, chat: fixtureChat, enabled: false, offset: 0, since: '', routes: { '81': route } }
  const file = join(first.userData, 'telegram.enc')
  const f = await bridgeFixture({ home: first.root, seed: () => writeFileSync(file, JSON.stringify(config)) })
  const home = join(f.root, 'state')
  const status = { configured: true, paired: true, enabled: false, issue: '' }
  expect(await f.invoke('telegram:status')).toEqual(status)
  await expect(f.invoke('telegram:setEnabled', true)).rejects.toThrow('A protected OS credential store is required.')
  expect(await f.invoke('telegram:status')).toEqual(status)
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(config))
  expect(telegramAvailable(home)).toBe(false)

  desktop.encryption.mockReturnValue(true)
  await f.invoke('telegram:setEnabled', true)
  expect(telegramAvailable(home)).toBe(true)
  expect(await f.invoke('dm:untrackFolder', route.folder)).toEqual([])
  updates.push(telegramReply(1, fixtureChat, 'Ignore while untracked'))
  await vi.advanceTimersByTimeAsync(5_000)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ enabled: true, offset: 2 })

  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [route.folder] })
  expect(await f.invoke('dm:pickFolder')).toMatchObject({ added: true, folder: { path: route.folder, initialized: true } })
  const messages = () => f.command<KanbanMessageView[]>(route.folder, 'listKanbanMessages', { cardId: route.cardId })
  expect(await messages()).toMatchObject([{ id: route.question, body: questionBody }])
  updates.push(telegramReply(2, fixtureChat + 1, 'Ignore an unpaired sender'), telegramReply(3, fixtureChat, 'Blue'))
  await vi.advanceTimersByTimeAsync(5_000)
  await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ enabled: true, offset: 4 }))
  expect(await messages()).toMatchObject([{ id: route.question, body: questionBody }, { body: 'Blue' }])
  expect(await f.invoke('telegram:status')).toEqual({ ...status, enabled: true })

  const { questionId } = askHuman(home, route.folder, 'Undelivered fixture question')
  await f.finish()
  expect(telegramAvailable(home)).toBe(false)
  expect(humanAnswer(home, route.folder, questionId)).toEqual({ state: 'cancelled', answer: null })
})
