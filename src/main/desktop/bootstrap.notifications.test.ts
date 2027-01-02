import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { askHuman, humanAnswer, noticesAvailable, telegramAvailable } from '../../core/humanQuestions'
import { enqueueNotice, noticeStore } from '../../core/notices'
import type { SendConversationResult } from '../../shared/agents/chatApi'
import type { CommandResult } from '../../shared/desktop/api'
import { DEFAULT_NOTIFICATION_SETTINGS, SETTINGS_CHANNELS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import { NOTIFICATION_CHANNELS } from '../../shared/desktop/notifications'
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

/** Queues a notice as the attention feed does, then lets the OS channel take it. */
async function deliver(f: BridgeFixture, saved: Awaited<ReturnType<typeof savedRun>>, category: 'checkpoint_ready' | 'run_failed') {
  const db = noticeStore(join(f.root, 'state'))
  try {
    enqueueNotice(db, { repo: saved.folder, source: 'workflow', category, title: titles[category], body: 'notification-project', epicId: saved.epicId })
  } finally { db.close() }
  await vi.advanceTimersByTimeAsync(5_000)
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

const titles = { checkpoint_ready: 'Checkpoint ready: Release checklist', run_failed: 'Run failed: Release checklist' }
const checkpoint = { title: titles.checkpoint_ready, body: 'notification-project', silent: false }
const failure = { title: titles.run_failed, body: 'notification-project', silent: false }

it('shows queued notices with only the OS channel up, navigates the first live window, and withdraws the channel on close', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  desktop.notifySupported.mockReturnValue(true)
  const f = await bridgeFixture()
  const saved = await savedRun(f)
  const shown = await captureShownNotifications()
  const closed = notificationWindow(true)
  const live = notificationWindow()
  const other = notificationWindow()
  closed.state.focused = true
  desktop.getAllWindows.mockReturnValue([closed.window, live.window, other.window])
  const home = join(f.root, 'state')
  expect(noticesAvailable(home)).toBe(true)
  expect(telegramAvailable(home)).toBe(false)

  await deliver(f, saved, 'checkpoint_ready')
  await deliver(f, saved, 'run_failed')
  expect(desktop.showNotification.mock.calls).toEqual([[checkpoint], [failure]])
  const navigation = [[NOTIFICATION_CHANNELS.navigate, { kind: 'checkpoint', folder: saved.folder, epicId: saved.epicId }]]
  shown[0]!.emit('click')
  expect(live.state).toEqual({ visible: true, minimized: false, focused: true })
  expect(live.received).toEqual(navigation)
  expect(closed.received).toEqual([])
  expect(other.received).toEqual([])

  await f.finish()
  expect(noticesAvailable(home)).toBe(false)
  shown[1]!.emit('click')
  expect(live.received).toEqual(navigation)
})

it('applies saved notification settings immediately and after a restart without applying a declined change', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  desktop.notifySupported.mockReturnValue(true)
  const f = await bridgeFixture()
  const saved = await savedRun(f)
  const live = notificationWindow()
  desktop.getAllWindows.mockReturnValue([live.window])
  const disabledFailure = {
    ...DEFAULT_NOTIFICATION_SETTINGS, events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, run_failed: false },
    sound: false, arbitration: { ...DEFAULT_NOTIFICATION_SETTINGS.arbitration, enabled: false }
  }
  expect(await data(f.invoke<CommandResult<NotificationSettings>>(SETTINGS_CHANNELS.setNotifications, disabledFailure))).toEqual(disabledFailure)

  live.state.focused = true
  await deliver(f, saved, 'checkpoint_ready')
  live.state.focused = false
  await deliver(f, saved, 'run_failed')
  expect(desktop.showNotification.mock.calls).toEqual([])

  desktop.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false })
  await expect(f.invoke(SETTINGS_CHANNELS.setNotifications, DEFAULT_NOTIFICATION_SETTINGS))
    .resolves.toMatchObject({ ok: false, error: { code: 'cancelled' } })
  await deliver(f, saved, 'run_failed')
  await deliver(f, saved, 'checkpoint_ready')
  const silentCheckpoint = { ...checkpoint, silent: true }
  expect(desktop.showNotification.mock.calls).toEqual([[silentCheckpoint]])

  await f.finish()
  const restarted = await bridgeFixture({ home: f.root })
  expect(await data(restarted.invoke<CommandResult<NotificationSettings>>(SETTINGS_CHANNELS.getNotifications))).toEqual(disabledFailure)
  await deliver(restarted, saved, 'run_failed')
  await deliver(restarted, saved, 'checkpoint_ready')
  expect(desktop.showNotification.mock.calls).toEqual([[silentCheckpoint], [silentCheckpoint]])
})

it('leaves Telegram unavailable and writes no credentials when enabling without pairing is refused', async () => {
  const f = await bridgeFixture()
  const status = { configured: false, paired: false, enabled: false, issue: '', preview: 'masked', events: { blocking: true, agent: true } }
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

it('preserves Telegram configuration on a storage refusal, ignores replies to a legacy card route, and withdraws availability on close', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const updates = stubTelegramUpdates()
  const first = await bridgeFixture()
  const route = await legacyTelegramRoute(first)
  await first.finish()
  const config = { token: fixtureToken, chat: fixtureChat, enabled: false, offset: 0, since: '', routes: { '81': route } }
  const file = join(first.userData, 'telegram.enc')
  const f = await bridgeFixture({ home: first.root, seed: () => writeFileSync(file, JSON.stringify(config)) })
  const home = join(f.root, 'state')
  const status = { configured: true, paired: true, enabled: false, issue: '', preview: 'masked', events: { blocking: true, agent: true } }
  expect(await f.invoke('telegram:status')).toEqual(status)
  await expect(f.invoke('telegram:setEnabled', true)).rejects.toThrow('A protected OS credential store is required.')
  expect(await f.invoke('telegram:status')).toEqual(status)
  expect(readFileSync(file, 'utf8')).toBe(JSON.stringify(config))
  expect(telegramAvailable(home)).toBe(false)

  desktop.encryption.mockReturnValue(true)
  await f.invoke('telegram:setEnabled', true)
  expect(telegramAvailable(home)).toBe(true)
  updates.push(telegramReply(1, fixtureChat, 'Blue'))
  await vi.advanceTimersByTimeAsync(5_000)
  await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ enabled: true, offset: 2 }))
  expect(await f.command<KanbanMessageView[]>(route.folder, 'listKanbanMessages', { cardId: route.cardId }))
    .toMatchObject([{ id: route.question, body: questionBody }])
  expect(await f.invoke('telegram:status')).toEqual({ ...status, enabled: true })

  const { questionId } = askHuman(home, route.folder, 'Undelivered fixture question')
  await f.finish()
  expect(telegramAvailable(home)).toBe(false)
  expect(humanAnswer(home, route.folder, questionId)).toEqual({ state: 'cancelled', answer: null })
})
