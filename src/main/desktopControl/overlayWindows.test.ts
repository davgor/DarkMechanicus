import type { BrowserWindowConstructorOptions, Rectangle } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {} }))

import {
  DesktopOverlay, OVERLAY_CONTENT_PROTECTION, OVERLAY_NOTES, OVERLAY_TICK_MS, overlayPage, type OverlayDeps,
  type OverlayDisplay, type OverlayWindow
} from './overlayWindows'

class FakeWindow implements OverlayWindow {
  readonly calls: string[] = []
  destroyed = false
  visible = false
  minimized = false
  bounds: Rectangle
  url = ''
  ignoreMouse: boolean | undefined
  level: string | undefined
  protection: boolean | undefined
  loadResult: Promise<void> = Promise.resolve()

  constructor(readonly options: BrowserWindowConstructorOptions) {
    this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 0, height: options.height ?? 0 }
  }

  setIgnoreMouseEvents(ignore: boolean): void { this.calls.push('setIgnoreMouseEvents'); this.ignoreMouse = ignore }
  setAlwaysOnTop(flag: boolean, level: 'screen-saver'): void { this.calls.push(`setAlwaysOnTop:${flag}:${level}`); this.level = level }
  setContentProtection(enable: boolean): void { this.calls.push('setContentProtection'); this.protection = enable }
  setBounds(bounds: Rectangle): void { this.calls.push('setBounds'); this.bounds = { ...bounds } }
  loadURL(url: string): Promise<void> { this.calls.push('loadURL'); this.url = url; return this.loadResult }
  showInactive(): void { this.calls.push('showInactive'); this.visible = true }
  moveTop(): void { this.calls.push('moveTop') }
  focus(): void { this.calls.push('focus') }
  isDestroyed(): boolean { return this.destroyed }
  isVisible(): boolean { return this.visible && !this.destroyed }
  isMinimized(): boolean { return this.minimized }
  getBounds(): Rectangle { return { ...this.bounds } }
  destroy(): void { this.calls.push('destroy'); this.destroyed = true }
}

const DISPLAY_1: OverlayDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }
const DISPLAY_2: OverlayDisplay = { id: 2, bounds: { x: 1920, y: 0, width: 1440, height: 900 } }
const DISPLAY_3: OverlayDisplay = { id: 3, bounds: { x: -1280, y: 0, width: 1280, height: 1024 } }

function harness(initial: OverlayDisplay[] = [DISPLAY_1, DISPLAY_2]) {
  const state = {
    displays: initial,
    windows: [] as FakeWindow[],
    listeners: new Set<() => void>(),
    tick: undefined as (() => void) | undefined,
    tickMs: 0,
    cleared: 0,
    loadError: undefined as Error | undefined
  }
  const deps: OverlayDeps = {
    screen: {
      getAllDisplays: () => state.displays,
      onChange(listener) {
        state.listeners.add(listener)
        return () => { state.listeners.delete(listener) }
      }
    },
    createWindow(options) {
      const win = new FakeWindow(options)
      if (state.loadError) win.loadResult = Promise.reject(state.loadError)
      state.windows.push(win)
      return win
    },
    setInterval(tick, ms) {
      state.tick = tick
      state.tickMs = ms
      return 'timer'
    },
    clearInterval(handle) {
      expect(handle).toBe('timer')
      state.cleared += 1
      state.tick = undefined
    }
  }
  const onLost = vi.fn()
  const overlay = new DesktopOverlay(deps)
  const alive = (): FakeWindow[] => state.windows.filter((win) => !win.destroyed)
  const emit = (): void => { for (const listener of state.listeners) listener() }
  const tick = (): void => { state.tick?.() }
  return { state, overlay, onLost, alive, emit, tick }
}

describe('desktop overlay windows: open', () => {
  it('opens one click-through, non-focusable, screen-saver window per display at its bounds', () => {
    const { state, overlay, onLost, alive } = harness()
    overlay.open(onLost, 'omp')

    expect(alive()).toHaveLength(2)
    expect(overlay.windowCount()).toBe(2)
    expect(alive().map((win) => win.getBounds())).toEqual([DISPLAY_1.bounds, DISPLAY_2.bounds])
    for (const win of alive()) {
      expect(win.options).toMatchObject({
        transparent: true, frame: false, focusable: false, skipTaskbar: true, resizable: false, movable: false,
        fullscreenable: false, hasShadow: false, show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
      })
      expect(win.ignoreMouse).toBe(true)
      expect(win.level).toBe('screen-saver')
      expect(win.protection).toBe(OVERLAY_CONTENT_PROTECTION)
      expect(win.calls).toEqual([
        'setIgnoreMouseEvents', 'setAlwaysOnTop:true:screen-saver', 'setContentProtection', 'loadURL', 'setBounds', 'showInactive'
      ])
      expect(decodeURIComponent(win.url.slice(win.url.indexOf(',') + 1))).toBe(overlayPage('omp'))
    }
    expect(OVERLAY_CONTENT_PROTECTION).toBe(false)
    expect(state.tickMs).toBe(OVERLAY_TICK_MS)
    expect(OVERLAY_TICK_MS).toBe(500)
    expect(onLost).not.toHaveBeenCalled()
  })

  it.each([['omp', 'A Skitarii agent is controlling the desktop'], ['antigravity', 'An Antigravity agent is controlling the desktop']] as const)(
    'draws the border and the exact note for %s on a static, script-free page that loads nothing', (host, note) => {
      expect(OVERLAY_NOTES[host]).toBe(note)
      const page = overlayPage(host)
      expect(page).toContain(`<div id="note">${note}</div>`)
      expect(page).not.toMatch(/Esc/)
      expect(page).toContain('border:4px solid rgba(255,64,64,0.85)')
      expect(page).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`)
      expect(page).not.toMatch(/<script|\son\w+=|\ssrc=|\shref=|url\(/i)
    })

  it('shows the note of the host it opens for, and the next one\'s after a close', () => {
    const { state, overlay, onLost, alive, emit } = harness()
    const pages = () => alive().map((win) => decodeURIComponent(win.url.slice(win.url.indexOf(',') + 1)))
    overlay.open(onLost, 'antigravity')
    state.displays = [DISPLAY_1, DISPLAY_2, DISPLAY_3]
    emit()
    expect(pages()).toEqual(Array(3).fill(overlayPage('antigravity')))
    overlay.close()
    overlay.open(onLost, 'omp')
    expect(pages()).toEqual(Array(3).fill(overlayPage('omp')))
  })
})

describe('desktop overlay windows: the 500 ms tick', () => {
  it('re-asserts screen-saver and moveTop on each window every tick and never focuses', () => {
    const { overlay, onLost, alive, tick } = harness()
    overlay.open(onLost, 'omp')
    for (const win of alive()) win.calls.length = 0

    tick()
    tick()

    for (const win of alive()) {
      expect(win.calls).toEqual(['setAlwaysOnTop:true:screen-saver', 'moveTop', 'setAlwaysOnTop:true:screen-saver', 'moveTop'])
      expect(win.calls).not.toContain('focus')
    }
    expect(onLost).not.toHaveBeenCalled()
  })
})

describe('desktop overlay windows: display rebuild', () => {
  it('rebuilds on a display event, so a display-added gives a third window, and close() leaves zero', () => {
    const { state, overlay, onLost, alive, emit, tick } = harness()
    overlay.open(onLost, 'omp')
    const first = alive()

    state.displays = [DISPLAY_1, DISPLAY_2, DISPLAY_3]
    emit()

    expect(first.every((win) => win.destroyed)).toBe(true)
    expect(alive().map((win) => win.getBounds())).toEqual([DISPLAY_1.bounds, DISPLAY_2.bounds, DISPLAY_3.bounds])
    expect(overlay.windowCount()).toBe(3)
    tick()
    expect(onLost).not.toHaveBeenCalled()

    overlay.close()
    expect(alive()).toHaveLength(0)
    expect(overlay.windowCount()).toBe(0)
    expect(state.cleared).toBe(1)
    expect(state.listeners.size).toBe(0)
  })

  it('treats a display change seen first by the tick as a rebuild, not a lost overlay', () => {
    const { state, overlay, onLost, alive, tick } = harness()
    overlay.open(onLost, 'omp')
    const [, second] = alive()
    // Windows' DPI scaling moved the window with its display before the change event arrived.
    const moved = { ...DISPLAY_2, bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }
    second!.bounds = { ...moved.bounds }
    state.displays = [DISPLAY_1, moved]

    tick()

    expect(onLost).not.toHaveBeenCalled()
    expect(alive().map((win) => win.getBounds())).toEqual([DISPLAY_1.bounds, moved.bounds])
    expect(state.windows).toHaveLength(4)
  })
})

describe('desktop overlay windows: fail closed', () => {
  it.each([
    ['made invisible', (win: FakeWindow) => { win.visible = false }],
    ['minimized', (win: FakeWindow) => { win.minimized = true }],
    ['moved off its display', (win: FakeWindow) => { win.bounds = { ...win.bounds, x: win.bounds.x + 10 } }],
    ['shrunk inside its display', (win: FakeWindow) => { win.bounds = { ...win.bounds, height: win.bounds.height - 1 } }],
    ['destroyed', (win: FakeWindow) => { win.destroyed = true }]
  ])('calls onLost once on the next tick when a window is %s', (_name, lose) => {
    const { overlay, onLost, alive, tick } = harness()
    overlay.open(onLost, 'omp')
    lose(alive()[1]!)

    expect(onLost).not.toHaveBeenCalled()
    tick()
    expect(onLost).toHaveBeenCalledTimes(1)
    tick()
    expect(onLost).toHaveBeenCalledTimes(1)
    overlay.close()
  })

  it('calls onLost when the page fails to load, but not for a window that close() replaced', async () => {
    const failing = harness([DISPLAY_1])
    failing.state.loadError = new Error('ERR_FAILED')
    failing.overlay.open(failing.onLost, 'omp')
    await failing.alive()[0]!.loadResult.catch(() => undefined)
    expect(failing.onLost).toHaveBeenCalledTimes(1)
    failing.overlay.close()

    const closing = harness([DISPLAY_1])
    closing.state.loadError = new Error('ERR_ABORTED')
    closing.overlay.open(closing.onLost, 'omp')
    const [win] = closing.alive()
    closing.overlay.close()
    await win!.loadResult.catch(() => undefined)
    expect(closing.onLost).not.toHaveBeenCalled()
  })
})

describe('desktop overlay windows: open and close', () => {
  it('opens once while open and can open again after close', () => {
    const { state, overlay, onLost, alive } = harness()
    overlay.open(onLost, 'omp')
    overlay.open(onLost, 'omp')
    expect(state.windows).toHaveLength(2)
    overlay.close()
    overlay.close()
    expect(state.cleared).toBe(1)
    overlay.open(onLost, 'omp')
    expect(alive()).toHaveLength(2)
    overlay.close()
  })
})
