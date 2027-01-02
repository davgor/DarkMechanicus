import type { BrowserWindow, Notification as ElectronNotification } from 'electron'
import { describe, expect, expectTypeOf, it, vi } from 'vitest'
import { DEFAULT_NOTIFICATION_SETTINGS, NOTIFICATION_EVENTS, type NotificationSettings } from '../../shared/desktop/notificationSettings'
import type { NavigateTarget } from '../../shared/desktop/notifications'
import { sendToWindows } from '../agents/chatIpc'
import { createNotifier, notificationDecision, type NotificationEvent, type NotifierDeps, type NotifierWindow } from './notifier'

class FakeNotification {
  static supported = true
  static instances: FakeNotification[] = []
  static isSupported(): boolean { return FakeNotification.supported }
  readonly listeners = new Map<string, Array<() => void>>()
  shown = false
  constructor(readonly options: { title: string; body: string; silent: boolean }) { FakeNotification.instances.push(this) }
  on(event: 'click' | 'close' | 'failed', listener: () => void): this {
    this.listeners.set(event, [...this.listeners.get(event) ?? [], listener])
    return this
  }
  show(): void { this.shown = true }
  emit(event: 'click' | 'close' | 'failed'): void { for (const listener of this.listeners.get(event) ?? []) listener() }
}

function fakeWindow(state: { focused?: boolean; minimized?: boolean; destroyed?: boolean } = {}) {
  const calls: string[] = []
  const window = {
    calls,
    send: vi.fn(),
    isDestroyed: () => state.destroyed ?? false,
    isFocused: () => state.focused ?? false,
    isMinimized: () => state.minimized ?? false,
    restore: () => { calls.push('restore') },
    show: () => { calls.push('show') },
    focus: () => { calls.push('focus') },
    webContents: { isDestroyed: () => false, send: (channel: string, ...args: unknown[]) => { calls.push('send'); window.send(channel, ...args) } }
  }
  return window
}

const target: NavigateTarget = { kind: 'chat', folder: 'C:\\work\\repo', chatId: 'chat-1', threadId: 'thread-1', promptId: 'prompt-1' }

function harness(options: { privateDetails?: ReturnType<NotifierDeps['privateDetails']>; settings?: Partial<NotificationSettings>; windows?: NotifierWindow[] } = {}) {
  FakeNotification.supported = true
  FakeNotification.instances = []
  let clock = 1_000_000
  const settings: NotificationSettings = { ...structuredClone(DEFAULT_NOTIFICATION_SETTINGS), ...options.settings }
  const windows = options.windows ?? [fakeWindow()]
  const deps: NotifierDeps = {
    Notification: FakeNotification,
    windows: () => windows,
    settings: () => settings,
    privateDetails: () => options.privateDetails ?? { on: false, context: null },
    push: vi.fn(sendToWindows),
    logger: { info: vi.fn() },
    now: () => clock
  }
  return { deps, settings, notifier: createNotifier(deps), advance: (ms: number) => { clock += ms } }
}

const event = (overrides: Partial<NotificationEvent> = {}): NotificationEvent =>
  ({ kind: 'approval_needed', key: 'prompt:prompt-1', title: 'Acolyte:DM-1 needs you', body: 'wants to run: npm test', target, ...overrides })

describe('notificationDecision', () => {
  it('gates each kind by its own event toggle', () => {
    for (const kind of NOTIFICATION_EVENTS) {
      const settings = structuredClone(DEFAULT_NOTIFICATION_SETTINGS)
      settings.events[kind] = false
      expect(notificationDecision({ kind }, settings, false)).toEqual({ action: 'skip', reason: 'event_off' })
      for (const other of NOTIFICATION_EVENTS.filter(candidate => candidate !== kind)) {
        expect(notificationDecision({ kind: other }, settings, false)).toEqual({ action: 'show' })
      }
    }
  })

  it('skips while focused only when whenFocused is skip', () => {
    const skip = { ...DEFAULT_NOTIFICATION_SETTINGS, whenFocused: 'skip' as const }
    const notify = { ...DEFAULT_NOTIFICATION_SETTINGS, whenFocused: 'notify' as const }
    expect(notificationDecision({ kind: 'question' }, skip, true)).toEqual({ action: 'skip', reason: 'focused' })
    expect(notificationDecision({ kind: 'question' }, skip, false)).toEqual({ action: 'show' })
    expect(notificationDecision({ kind: 'question' }, notify, true)).toEqual({ action: 'show' })
  })
})

describe('createNotifier gates', () => {
  it('shows nothing for a kind whose toggle is off and shows the others', () => {
    const h = harness({ settings: { events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, run_failed: false } } })
    h.notifier.notify(event({ kind: 'run_failed', key: 'run_failed:rn_1' }))
    expect(FakeNotification.instances).toEqual([])
    h.notifier.notify(event({ kind: 'checkpoint_ready', key: 'checkpoint_ready:rn_1' }))
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.shown).toBe(true)
  })

  it('shows nothing while a window is focused with skip, and shows with notify', () => {
    const focused = fakeWindow({ focused: true })
    const h = harness({ windows: [fakeWindow({ destroyed: true }), focused] })
    h.notifier.notify(event())
    expect(FakeNotification.instances).toEqual([])
    h.settings.whenFocused = 'notify'
    h.notifier.notify(event())
    expect(FakeNotification.instances).toHaveLength(1)
  })

  it('treats a destroyed focused window as unfocused', () => {
    harness({ windows: [fakeWindow({ focused: true, destroyed: true })] }).notifier.notify(event())
    expect(FakeNotification.instances).toHaveLength(1)
  })

  it('shows a key once within 10 minutes and again after', () => {
    const h = harness()
    h.notifier.notify(event())
    h.advance(10 * 60_000 - 1)
    h.notifier.notify(event())
    expect(FakeNotification.instances).toHaveLength(1)
    h.notifier.notify(event({ key: 'prompt:prompt-2' }))
    expect(FakeNotification.instances).toHaveLength(2)
    h.advance(1)
    h.notifier.notify(event())
    expect(FakeNotification.instances).toHaveLength(3)
  })
})

describe('createNotifier desktop_control (DM-1165)', () => {
  const ended = event({ kind: 'desktop_control', key: 'desktop-control:chat-1:1', title: 'Worker: desktop control ended',
    body: 'Desktop control ended: the Escape hook stopped answering', target: { kind: 'chat', folder: 'C:\\work\\repo', chatId: 'chat-1' } })

  it('is on by default and shows one notification per end key, under the focus rules', () => {
    expect(DEFAULT_NOTIFICATION_SETTINGS.events.desktop_control).toBe(true)
    const h = harness()
    h.notifier.notify(ended)
    h.notifier.notify(ended)
    expect(FakeNotification.instances.map(instance => instance.options)).toEqual([
      { title: 'Worker: desktop control ended', body: 'Desktop control ended: the Escape hook stopped answering', silent: false }
    ])
    harness({ windows: [fakeWindow({ focused: true })] }).notifier.notify(ended)
    expect(FakeNotification.instances).toEqual([])
  })

  it('shows nothing once the person turns desktop_control off', () => {
    harness({ settings: { events: { ...DEFAULT_NOTIFICATION_SETTINGS.events, desktop_control: false } } }).notifier.notify(ended)
    expect(FakeNotification.instances).toEqual([])
  })
})

describe('createNotifier dedupe bound, sound and text', () => {
  it('holds at most 500 keys, forgetting the oldest first', () => {
    const h = harness()
    for (let index = 0; index <= 500; index += 1) h.notifier.notify(event({ key: `key:${index}` }))
    expect(FakeNotification.instances).toHaveLength(501)
    h.notifier.notify(event({ key: 'key:500' }))
    expect(FakeNotification.instances).toHaveLength(501)
    h.notifier.notify(event({ key: 'key:0' }))
    expect(FakeNotification.instances).toHaveLength(502)
  })

  it('keeps its dedupe in memory only: after a restart the same key shows again', () => {
    const checkpoint = event({ kind: 'checkpoint_ready', key: 'checkpoint_ready:rn_1' })
    const before = harness()
    before.notifier.notify(checkpoint)
    before.notifier.notify(checkpoint)
    before.notifier.dispose()
    expect(FakeNotification.instances).toHaveLength(1)
    const after = harness()
    after.notifier.notify(checkpoint)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]?.shown).toBe(true)
  })

  it('sets silent from the sound setting', () => {
    const h = harness({ settings: { sound: true } })
    h.notifier.notify(event({ key: 'a' }))
    h.settings.sound = false
    h.notifier.notify(event({ key: 'b' }))
    expect(FakeNotification.instances.map(notification => notification.options.silent)).toEqual([false, true])
  })

  it('masks a planted grant token, drops control characters and clips title and body', () => {
    const grant = `dmg_${'a1'.repeat(16)}`
    harness().notifier.notify(event({ title: `${'T'.repeat(70)}\u0007`, body: `key\u0000 ${grant}\r\nnext ${'b'.repeat(300)}` }))
    const [shown] = FakeNotification.instances
    expect(shown?.options.title).toBe(`${'T'.repeat(63)}…`)
    expect(shown?.options.body).not.toContain('dmg_')
    expect(shown?.options.body).toContain('[grant token masked]')
    expect(shown?.options.body).not.toMatch(/\p{Cc}/u)
    expect(shown?.options.body.startsWith('key  [grant token masked] next bbb')).toBe(true)
    expect(Array.from(shown?.options.body ?? '')).toHaveLength(180)
    expect(shown?.options.body.endsWith('…')).toBe(true)
  })
})

describe('createNotifier private details', () => {
  const SAM = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }
  const GRANT = `dmg_${'a1'.repeat(16)}`
  const told = (overrides: Partial<NotificationEvent>, privateDetails: ReturnType<NotifierDeps['privateDetails']>) => {
    harness({ privateDetails }).notifier.notify(event(overrides))
    const { title, body } = FakeNotification.instances[0]!.options
    return { title, body }
  }

  it('names an email, a home path, a key and the user name by their kind while on', () => {
    expect(told({ title: 'Fix sam@ex.com login' }, { on: true, context: SAM }).title).toBe('Fix [hidden email] login')
    const body = `rm /Users/sam/notes for Sam Vimes with ghp_${'b2'.repeat(10)}`
    expect(told({ title: 'Tidy /Users/sam/code', body }, { on: true, context: SAM })).toEqual({
      title: 'Tidy [hidden path]', body: 'rm [hidden path] for [hidden user name] with [hidden key]'
    })
  })

  it('changes nothing while off, whether or not it is known whose details they are', () => {
    const text = { title: 'Fix sam@ex.com login', body: 'rm /Users/sam/notes' }
    expect(told(text, { on: false, context: SAM })).toEqual(text)
    expect(told(text, { on: false, context: null })).toEqual(text)
  })

  it('masks secrets either way', () => {
    for (const on of [true, false]) {
      expect(told({ body: `key ${GRANT}` }, { on, context: SAM }).body).toBe('key [grant token masked]')
    }
  })

  it('hides a detail the clip would have cut in half', () => {
    const { title } = told({ title: `${'T'.repeat(55)} sam.vimes@example.com` }, { on: true, context: SAM })
    expect(title).toBe(`${'T'.repeat(55)} [hidden…`)
  })

  it('tells nothing of the event while it is not known whose details to hide, or when the search gives up', () => {
    const generic = { title: 'Dark Mechanicus', body: 'Open the app to see what this is about.' }
    expect(told({ title: 'Fix sam@ex.com login' }, { on: true, context: null })).toEqual(generic)
    const unsearchable = { homeDir: '/Users/sam', get userName(): string { throw new RangeError('Maximum call stack size exceeded') } }
    expect(told({ title: 'Fix sam@ex.com login' }, { on: true, context: unsearchable })).toEqual(generic)
  })
})

describe('createNotifier click', () => {
  it('on click restores the minimized window, shows and focuses it, then pushes the exact target to it', () => {
    const closed = fakeWindow({ destroyed: true })
    const window = fakeWindow({ minimized: true })
    const other = fakeWindow()
    const h = harness({ windows: [closed, window, other] })
    h.notifier.notify(event())
    FakeNotification.instances[0]?.emit('click')
    expect(window.calls).toEqual(['restore', 'show', 'focus', 'send'])
    expect(window.send).toHaveBeenCalledExactlyOnceWith('notifications:navigate', target)
    expect(closed.calls).toEqual([])
    expect(other.calls).toEqual([])
  })

  it('does not restore a window that is not minimized', () => {
    const window = fakeWindow()
    harness({ windows: [window] }).notifier.notify(event())
    FakeNotification.instances[0]?.emit('click')
    expect(window.calls).toEqual(['show', 'focus', 'send'])
  })
})

describe('createNotifier lifetime', () => {
  it('holds each live notification until its click, close or failure', () => {
    const h = harness()
    h.notifier.notify(event({ key: 'a' }))
    h.notifier.notify(event({ key: 'b' }))
    h.notifier.notify(event({ key: 'c' }))
    expect(h.notifier.held()).toBe(3)
    const [a, b, c] = FakeNotification.instances
    a?.emit('close')
    expect(h.notifier.held()).toBe(2)
    b?.emit('click')
    expect(h.notifier.held()).toBe(1)
    c?.emit('failed')
    expect(h.notifier.held()).toBe(0)
  })

  it('shows nothing on an unsupported platform and logs it once', () => {
    const h = harness()
    FakeNotification.supported = false
    h.notifier.notify(event({ key: 'a' }))
    h.notifier.notify(event({ key: 'b' }))
    expect(FakeNotification.instances).toEqual([])
    expect(h.deps.logger.info).toHaveBeenCalledOnce()
  })

  it('after dispose shows nothing, releases everything and ignores a late click', () => {
    const window = fakeWindow()
    const h = harness({ windows: [window] })
    h.notifier.notify(event())
    h.notifier.dispose()
    expect(h.notifier.held()).toBe(0)
    FakeNotification.instances[0]?.emit('click')
    h.notifier.notify(event({ key: 'other' }))
    expect(window.calls).toEqual([])
    expect(FakeNotification.instances).toHaveLength(1)
  })
})

describe('Electron seams', () => {
  it("accepts Electron's Notification class and BrowserWindow", () => {
    expectTypeOf<typeof ElectronNotification>().toExtend<NotifierDeps['Notification']>()
    expectTypeOf<BrowserWindow>().toExtend<NotifierWindow>()
    // At runtime the notifier needs nothing beyond the seam: objects with only its members drive a show and a click.
    const calls: string[] = []
    const listeners: Partial<Record<'click' | 'close' | 'failed', () => void>> = {}
    const seamWindow: NotifierWindow = {
      isDestroyed: () => false, isFocused: () => false, isMinimized: () => true,
      restore: () => { calls.push('restore') }, show: () => { calls.push('show') }, focus: () => { calls.push('focus') },
      webContents: { isDestroyed: () => false, send: (channel: string) => { calls.push(channel) } }
    }
    class SeamNotification {
      static isSupported(): boolean { return true }
      constructor(readonly options: { title: string; body: string; silent: boolean }) { calls.push(`new:${options.title}`) }
      on(name: 'click' | 'close' | 'failed', listener: () => void): this { listeners[name] = listener; return this }
      show(): void { calls.push('shown') }
    }
    const notifier = createNotifier({
      Notification: SeamNotification, windows: () => [seamWindow], settings: () => DEFAULT_NOTIFICATION_SETTINGS,
      privateDetails: () => ({ on: false, context: null }), push: sendToWindows, logger: { info: () => undefined }, now: () => 0
    })
    notifier.notify(event())
    listeners.click?.()
    notifier.dispose()
    expect(calls).toEqual(['new:Acolyte:DM-1 needs you', 'shown', 'restore', 'show', 'focus', 'notifications:navigate'])
  })
})
