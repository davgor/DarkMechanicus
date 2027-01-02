/**
 * The desktop-control active signal (design D §5.1): while a chat controls the desktop, one transparent,
 * frameless, click-through, non-focusable window per display draws a light red border and, at the top centre, a note
 * naming the agent's host (`OVERLAY_NOTES`).
 *
 * The window options are exactly the probed ones (`scripts/spike/desktop/overlay/overlay.electron.cjs:69-75`), created
 * in DM's own main process so that a kill closes them with a direct call and a crash takes them down with the process.
 * Every 500 ms each window re-asserts the `screen-saver` level and `moveTop()` (which never activates it), so a topmost
 * window raised later cannot cover it. A display add, remove or metrics change rebuilds the set.
 *
 * It fails closed: on each tick, after any rebuild, a window that is destroyed, hidden, minimized or no longer covering
 * its display's bounds calls `onLost` (once), which the kill wires to `overlay-lost`.
 */
import { BrowserWindow, screen, type BrowserWindowConstructorOptions, type Rectangle } from 'electron'
import type { DesktopControlHost } from './desktopControl'

/**
 * Whether the overlay is excluded from screen capture (`WDA_EXCLUDEFROMCAPTURE`). The person's GO-time choice is off:
 * only the unprotected border is proven visible to them over RDP, and the model seeing a 4 px frame is cosmetic.
 */
export const OVERLAY_CONTENT_PROTECTION = false

/** The note by the controlling chat's host, in the person's exact words (GO-time choice 1: no Esc hint). */
export const OVERLAY_NOTES: Readonly<Record<DesktopControlHost, string>> = {
  omp: 'A Skitarii agent is controlling the desktop',
  antigravity: 'An Antigravity agent is controlling the desktop'
}

/** How often the overlay re-asserts its stacking and checks itself. */
export const OVERLAY_TICK_MS = 500

const BORDER = 'rgba(255,64,64,0.85)'

/** A static, script-free page under a CSP that loads nothing: the 4 px border and the top-centre note. */
export const overlayPage = (host: DesktopControlHost): string => [
  '<!doctype html><html><head><meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`,
  '<style>',
  'html,body{margin:0;height:100%;background:transparent;overflow:hidden;user-select:none;cursor:default}',
  `#frame{position:fixed;inset:0;border:4px solid ${BORDER};box-sizing:border-box}`,
  `#note{position:fixed;top:4px;left:50%;transform:translateX(-50%);background:${BORDER};color:#fff;`,
  "font:600 13px 'Segoe UI',sans-serif;padding:3px 12px;border-radius:0 0 8px 8px;white-space:nowrap}",
  '</style></head><body><div id="frame"></div>',
  `<div id="note">${OVERLAY_NOTES[host]}</div>`,
  '</body></html>'
].join('')

/** The pinned construction options of one overlay window at a display's bounds. */
export function overlayWindowOptions(bounds: Rectangle): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    alwaysOnTop: true,
    title: 'Dark Mechanicus desktop control',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'dm-desktop-overlay' }
  }
}

/** The part of a `BrowserWindow` the overlay uses. */
export interface OverlayWindow {
  setIgnoreMouseEvents(ignore: boolean): void
  setAlwaysOnTop(flag: boolean, level: 'screen-saver'): void
  setContentProtection(enable: boolean): void
  setBounds(bounds: Rectangle): void
  loadURL(url: string): Promise<void>
  showInactive(): void
  moveTop(): void
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized(): boolean
  getBounds(): Rectangle
  destroy(): void
}

export interface OverlayDisplay {
  id: number
  bounds: Rectangle
}

/** The displays, and a subscription to their changes that returns its unsubscribe. */
interface OverlayScreen {
  getAllDisplays(): OverlayDisplay[]
  onChange(listener: () => void): () => void
}

export interface OverlayDeps {
  screen: OverlayScreen
  createWindow(options: BrowserWindowConstructorOptions): OverlayWindow
  setInterval(tick: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const electronScreen: OverlayScreen = {
  getAllDisplays: () => screen.getAllDisplays(),
  onChange(listener) {
    screen.on('display-added', listener)
    screen.on('display-removed', listener)
    screen.on('display-metrics-changed', listener)
    return () => {
      screen.removeListener('display-added', listener)
      screen.removeListener('display-removed', listener)
      screen.removeListener('display-metrics-changed', listener)
    }
  }
}

const electronDeps: OverlayDeps = {
  screen: electronScreen,
  createWindow: (options) => new BrowserWindow(options),
  setInterval: (tick, ms) => setInterval(tick, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout)
}

function covers(outer: Rectangle, inner: Rectangle): boolean {
  return outer.x <= inner.x && outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height
}

function sameDisplays(a: OverlayDisplay[], b: OverlayDisplay[]): boolean {
  return a.length === b.length && a.every((display, i) => {
    const other = b[i]
    return other !== undefined && display.id === other.id && display.bounds.x === other.bounds.x &&
      display.bounds.y === other.bounds.y && display.bounds.width === other.bounds.width && display.bounds.height === other.bounds.height
  })
}

interface Shown {
  win: OverlayWindow
  display: OverlayDisplay
}

/** The border on every display. `open` shows it (once), `close` destroys every window synchronously. */
export class DesktopOverlay {
  private shown: Shown[] = []
  private displays: OverlayDisplay[] = []
  private timer: unknown
  private unsubscribe: (() => void) | undefined
  private lost: (() => void) | undefined
  private url = ''

  constructor(private readonly deps: OverlayDeps = electronDeps) {}

  /** Shows the border with `host`'s note on every display, if it is not shown already. `onLost` is called at most once per open. */
  open(onLost: () => void, host: DesktopControlHost): void {
    if (this.timer !== undefined) return
    this.lost = onLost
    this.url = `data:text/html;charset=utf-8,${encodeURIComponent(overlayPage(host))}`
    this.build()
    this.unsubscribe = this.deps.screen.onChange(() => this.build())
    this.timer = this.deps.setInterval(() => this.tick(), OVERLAY_TICK_MS)
  }

  /** Destroys every overlay window synchronously and stops the tick. */
  close(): void {
    if (this.timer !== undefined) this.deps.clearInterval(this.timer)
    this.timer = undefined
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.lost = undefined
    this.destroyAll()
    this.displays = []
  }

  /** The overlay windows currently alive. */
  windowCount(): number {
    return this.shown.filter(({ win }) => !win.isDestroyed()).length
  }

  private reportLost(): void {
    const callback = this.lost
    this.lost = undefined
    callback?.()
  }

  private show(display: OverlayDisplay): Shown {
    const win = this.deps.createWindow(overlayWindowOptions(display.bounds))
    win.setIgnoreMouseEvents(true)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setContentProtection(OVERLAY_CONTENT_PROTECTION)
    // A page that fails to load draws no border; a window replaced by a rebuild or closed is not a failure.
    win.loadURL(this.url).catch(() => {
      if (this.shown.some((entry) => entry.win === win) && !win.isDestroyed()) this.reportLost()
    })
    win.setBounds(display.bounds)
    win.showInactive()
    return { win, display }
  }

  private destroyAll(): void {
    const previous = this.shown
    this.shown = []
    for (const { win } of previous) if (!win.isDestroyed()) win.destroy()
  }

  private build(): void {
    this.destroyAll()
    this.displays = this.deps.screen.getAllDisplays().map((display) => ({ id: display.id, bounds: { ...display.bounds } }))
    this.shown = this.displays.map((display) => this.show(display))
  }

  private tick(): void {
    // A display change the event has not yet delivered is a rebuild too, never a lost overlay.
    if (!sameDisplays(this.displays, this.deps.screen.getAllDisplays())) this.build()
    for (const { win, display } of this.shown) {
      if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || !covers(win.getBounds(), display.bounds)) {
        this.reportLost()
        continue
      }
      win.setAlwaysOnTop(true, 'screen-saver')
      win.moveTop()
    }
  }
}
