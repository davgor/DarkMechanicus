import type { BrowserWindowConstructorOptions, NativeTheme } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPEARANCE_SETTINGS, type AppearanceSettings } from '../shared/desktop/appearanceSettings'
import type { startDesktopBridge } from './desktop/bootstrap'

/** A main window as the app drives it. */
interface OpenedWindow {
  /** Each background it was given after it opened. */
  backgrounds: string[]
  close(): void
}

const startup = vi.hoisted(() => ({
  ownsLock: true,
  ready: undefined as (() => void) | undefined,
  options: [] as BrowserWindowConstructorOptions[],
  dockIcons: [] as string[],
  loadedUrls: [] as string[],
  loadedFiles: [] as string[],
  hasDock: true,
  listeners: new Map<string, ((event: { preventDefault(): void }) => void)[]>(),
  quits: 0,
  liveChats: 0,
  events: [] as string[],
  storeRelease: undefined as Promise<void> | undefined,
  menus: [] as unknown[],
  switches: [] as [string, string][],
  /** Each app id set, with how many windows existed when it was set. */
  appIds: [] as Array<{ id: string; windows: number }>,
  /** What app.getPath('home') answers. */
  userHome: '',
  /** What the bridge's `lockSettled()` answers: when the desktop lock's first check settles. */
  lockSettled: Promise.resolve(),
  /** The saved Appearance settings, and who the bridge tells of each save. */
  appearance: undefined as AppearanceSettings | undefined,
  appearanceListeners: new Set<(settings: AppearanceSettings) => void>(),
  nativeTheme: { themeSource: 'system' as NativeTheme['themeSource'] },
  windows: [] as OpenedWindow[]
}))

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: () => startup.ownsLock,
    commandLine: { appendSwitch: (name: string, value: string) => startup.switches.push([name, value]) },
    whenReady: () => new Promise<void>((resolve) => { startup.ready = resolve }),
    get dock() {
      return startup.hasDock ? { setIcon: (icon: string) => startup.dockIcons.push(icon) } : undefined
    },
    on: (name: string, listener: (event: { preventDefault(): void }) => void) => {
      startup.listeners.set(name, [...(startup.listeners.get(name) ?? []), listener])
    },
    quit: () => {
      startup.quits += 1
    },
    setAppUserModelId: (id: string) => {
      startup.appIds.push({ id, windows: startup.options.length })
    },
    getPath: (name: string) => (name === 'home' ? startup.userHome : ''),
    getVersion: () => '0.6.0'
  },
  BrowserWindow: class {
    static getAllWindows(): OpenedWindow[] { return startup.windows }
    webContents = {}
    backgrounds: string[] = []
    private readonly closed: (() => void)[] = []
    constructor(options: BrowserWindowConstructorOptions) {
      startup.options.push(options)
      startup.windows.push(this)
    }
    on(name: string, listener: () => void): void { if (name === 'closed') this.closed.push(listener) }
    close(): void {
      startup.windows = startup.windows.filter((window) => window !== this)
      for (const listener of this.closed) listener()
    }
    setBackgroundColor(color: string): void { this.backgrounds.push(color) }
    loadURL(url: string): void { startup.loadedUrls.push(url) }
    loadFile(file: string): void { startup.loadedFiles.push(file) }
  },
  Menu: {
    setApplicationMenu: (menu: unknown) => {
      startup.menus.push(menu)
    }
  },
  ipcMain: { handle: () => {} },
  nativeTheme: startup.nativeTheme,
  protocol: { registerSchemesAsPrivileged: () => {} },
  shell: {}
}))
vi.mock('./autoUpdate', () => ({ initAutoUpdate: () => {}, registerAutoUpdateHandlers: () => {} }))
vi.mock('./desktop/bootstrap', () => ({
  startDesktopBridge: () => ({
    chats: {
      busy: () => startup.liveChats > 0,
      dispose: async () => {
        startup.events.push('dispose chats')
      }
    },
    close: async () => {
      startup.events.push('close stores')
      await startup.storeRelease
    },
    lockSettled: () => startup.lockSettled,
    appearance: {
      appearance: () => startup.appearance!,
      onAppearanceChange: (listener) => {
        startup.appearanceListeners.add(listener)
        return () => void startup.appearanceListeners.delete(listener)
      }
    } satisfies ReturnType<typeof startDesktopBridge>['appearance']
  })
}))
vi.mock('./desktop/navigation', () => ({ resolveAppUrl: () => 'file:///app/index.html', hardenWebContents: () => {} }))
vi.mock('./ipcGuard', () => ({ guardIpc: () => ({ handle: () => {} }) }))
vi.mock('./logger', () => ({ setupGlobalErrorLogging: () => {}, logger: { warn: () => {}, error: () => {} } }))

beforeEach(() => {
  vi.resetModules()
  startup.ownsLock = true
  startup.ready = undefined
  startup.options = []
  startup.dockIcons = []
  startup.loadedUrls = []
  startup.loadedFiles = []
  startup.hasDock = true
  startup.listeners = new Map()
  startup.quits = 0
  startup.liveChats = 0
  startup.events = []
  startup.storeRelease = undefined
  startup.menus = []
  startup.switches = []
  startup.appIds = []
  startup.userHome = resolve('/users/ada')
  startup.lockSettled = Promise.resolve()
  startup.appearance = DEFAULT_APPEARANCE_SETTINGS
  startup.appearanceListeners = new Set()
  startup.nativeTheme.themeSource = 'system'
  startup.windows = []
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
  vi.stubEnv('DARKMECHANICUS_HOME', '')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** Electron is ready and the desktop lock has settled: the first window opens in the microtasks after. */
async function readyAndOpened(): Promise<void> {
  startup.ready!()
  await Promise.resolve()
  await Promise.resolve()
}

describe('desktop startup lock', () => {
  it('opens no window until the desktop lock has settled, then exactly one', async () => {
    vi.useFakeTimers()
    let settle!: () => void
    startup.lockSettled = new Promise<void>((resolve) => { settle = resolve })
    await import('./index')
    await readyAndOpened()
    // Runs every timer a day would, such as one that opens the window when the lock takes too long.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    expect(startup.options).toHaveLength(0)
    settle()
    await startup.lockSettled
    await Promise.resolve()
    expect(startup.options).toHaveLength(1)
  })
})

describe('desktop startup icon', () => {
  it('waits for Electron readiness and uses the bundled icon for the window and macOS Dock', async () => {
    await import('./index')
    expect(startup.options).toHaveLength(0)
    expect(startup.dockIcons).toHaveLength(0)
    expect(startup.ready).toBeTypeOf('function')
    await readyAndOpened()
    expect(startup.options).toHaveLength(1)
    const options = startup.options[0]
    expect(options.icon).toEqual(expect.stringContaining('/build/icon.png'))
    expect(startup.dockIcons).toEqual([options.icon])
    expect(options.title).toBe('Dark Mechanicus')
    expect(options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false, sandbox: true })
    expect(startup.loadedFiles).toEqual([expect.stringContaining(join('renderer', 'index.html'))])
    expect(startup.loadedUrls).toHaveLength(0)
  })

  it('starts with the same window icon when the platform has no Dock', async () => {
    startup.hasDock = false
    vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173')
    await import('./index')
    await readyAndOpened()
    expect(startup.options).toHaveLength(1)
    expect(startup.options[0].icon).toEqual(expect.stringContaining('/build/icon.png'))
    expect(startup.dockIcons).toHaveLength(0)
    expect(startup.loadedUrls).toEqual(['http://localhost:5173'])
    expect(startup.loadedFiles).toHaveLength(0)
  })
})

/** The `--bg` the page paints in a built-in theme, as `styles.css` writes it. */
function pageBackground(theme: 'mechanicus' | 'light'): string {
  const styles = readFileSync(join(__dirname, '..', 'renderer', 'src', 'styles.css'), 'utf8')
  const block = theme === 'light' ? /:root\[data-theme='light'\]\s*\{[^}]*\}/ : /:root\s*\{[^}]*\}/
  const background = /--bg:\s*(#[0-9a-f]{6});/i.exec(block.exec(styles)?.[0] ?? '')?.[1]
  if (background === undefined) throw new Error(`styles.css has no --bg for ${theme}`)
  return background.toLowerCase()
}

/** Saves `theme` as Settings does: the bridge answers it from now on and tells its listeners. */
function saveTheme(theme: 'mechanicus' | 'light'): void {
  startup.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, theme }
  for (const listener of startup.appearanceListeners) listener(startup.appearance)
}

describe('desktop startup background', () => {
  it.each([
    ['mechanicus', 'dark'],
    ['light', 'light']
  ] as const)('paints the window in the theme --bg of the saved %s theme and the native frame %s, so no other color shows before the page loads', async (theme, base) => {
    startup.appearance = { ...DEFAULT_APPEARANCE_SETTINGS, theme }
    await import('./index')
    await readyAndOpened()
    expect(startup.options[0].backgroundColor?.toLowerCase()).toBe(pageBackground(theme))
    expect(startup.nativeTheme.themeSource).toBe(base)
  })

  it('recolors the open main window and the native frame when another theme is saved', async () => {
    await import('./index')
    await readyAndOpened()
    const [window] = startup.windows
    expect(window.backgrounds).toEqual([])
    saveTheme('light')
    expect(window.backgrounds).toEqual([pageBackground('light')])
    expect(startup.nativeTheme.themeSource).toBe('light')
    saveTheme('mechanicus')
    expect(window.backgrounds).toEqual([pageBackground('light'), pageBackground('mechanicus')])
    expect(startup.nativeTheme.themeSource).toBe('dark')
  })

  it('leaves a closed window alone, and opens the next one in the theme saved meanwhile', async () => {
    await import('./index')
    await readyAndOpened()
    const [window] = startup.windows
    window.close()
    saveTheme('light')
    expect(window.backgrounds).toEqual([])
    for (const listener of startup.listeners.get('activate') ?? []) listener({ preventDefault: () => {} })
    expect(startup.options).toHaveLength(2)
    expect(startup.options[1].backgroundColor?.toLowerCase()).toBe(pageBackground('light'))
  })
})

describe('desktop startup color profile', () => {
  it('forces the sRGB color profile at module load, before Electron is ready and the window exists', async () => {
    await import('./index')
    expect(startup.switches).toEqual([['force-color-profile', 'srgb']])
    expect(startup.options).toHaveLength(0)
  })
})

describe('desktop startup menu', () => {
  it('removes the window menu bar off macOS once Electron is ready', async () => {
    await import('./index')
    expect(startup.menus).toHaveLength(0)
    await readyAndOpened()
    expect(startup.options).toHaveLength(1)
    expect(startup.menus).toEqual(process.platform === 'darwin' ? [] : [null])
  })
})

describe('desktop startup app id', () => {
  it("names the process with the installer's AppUserModelId before the first window opens, on Windows only", async () => {
    await import('./index')
    expect(startup.appIds).toEqual([])
    await readyAndOpened()
    expect(startup.options).toHaveLength(1)
    expect(startup.appIds).toEqual(process.platform === 'win32' ? [{ id: 'com.davgor.darkmechanicus', windows: 0 }] : [])
  })

  it('names an isolated DARKMECHANICUS_HOME profile with its own id, from the resolved home path', async () => {
    vi.stubEnv('DARKMECHANICUS_HOME', 'e2e-profile')
    await import('./index')
    startup.ready!()
    await Promise.resolve()
    const home = resolve(startup.userHome, 'e2e-profile').toLowerCase()
    const digest = createHash('sha256').update(home).digest('hex').slice(0, 12)
    expect(startup.appIds).toEqual(process.platform === 'win32' ? [{ id: `com.davgor.darkmechanicus.isolated.${digest}`, windows: 0 }] : [])
  })
})

function emitBeforeQuit(): boolean {
  let prevented = false
  for (const listener of startup.listeners.get('before-quit') ?? []) {
    listener({ preventDefault: () => (prevented = true) })
  }
  return prevented
}

describe('desktop quit', () => {
  it('holds the quit until every agent chat is disposed, then closes the stores once and quits', async () => {
    startup.liveChats = 2
    await import('./index')
    startup.ready!()
    await Promise.resolve()

    const prevented = emitBeforeQuit()
    await new Promise((resolve) => setImmediate(resolve))
    emitBeforeQuit()

    expect([prevented, startup.events, startup.quits]).toEqual([true, ['dispose chats', 'close stores'], 1])
  })

  it('waits for the stores to close once before quitting with no live chat', async () => {
    let finishClose!: () => void
    startup.storeRelease = new Promise<void>(resolve => { finishClose = resolve })
    await import('./index')
    startup.ready!()
    await Promise.resolve()

    expect(emitBeforeQuit()).toBe(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(emitBeforeQuit()).toBe(true)
    expect(startup.events).toEqual(['dispose chats', 'close stores'])
    expect(startup.quits).toBe(0)

    finishClose()
    await new Promise(resolve => setImmediate(resolve))
    expect(emitBeforeQuit()).toBe(false)
    expect(startup.events).toEqual(['dispose chats', 'close stores'])
    expect(startup.quits).toBe(1)
  })
})

it('exits a duplicate desktop launch before registering handlers or creating a window', async () => {
  startup.ownsLock = false
  await import('./index')
  expect(startup.quits).toBe(1)
  expect(startup.ready).toBeUndefined()
  expect(startup.listeners.size).toBe(0)
  expect(startup.options).toHaveLength(0)
})
