import type { BrowserWindowConstructorOptions } from 'electron'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  lockSettled: Promise.resolve()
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
    webContents = {}
    constructor(options: BrowserWindowConstructorOptions) { startup.options.push(options) }
    on(): void {}
    loadURL(url: string): void { startup.loadedUrls.push(url) }
    loadFile(file: string): void { startup.loadedFiles.push(file) }
  },
  Menu: {
    setApplicationMenu: (menu: unknown) => {
      startup.menus.push(menu)
    }
  },
  ipcMain: { handle: () => {} },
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
    lockSettled: () => startup.lockSettled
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
  vi.stubEnv('ELECTRON_RENDERER_URL', '')
  vi.stubEnv('DARKMECHANICUS_HOME', '')
})
afterEach(() => vi.unstubAllEnvs())

/** Electron is ready and the desktop lock has settled: the first window opens in the microtasks after. */
async function readyAndOpened(): Promise<void> {
  startup.ready!()
  await Promise.resolve()
  await Promise.resolve()
}

describe('desktop startup lock', () => {
  it('opens no window until the desktop lock has settled, then exactly one', async () => {
    let settle!: () => void
    startup.lockSettled = new Promise<void>((resolve) => { settle = resolve })
    await import('./index')
    await readyAndOpened()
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

describe('desktop startup background', () => {
  it('paints the window in the theme --bg, so no other color shows before the page loads', async () => {
    const styles = readFileSync(join(__dirname, '..', 'renderer', 'src', 'styles.css'), 'utf8')
    const themeBg = /--bg:\s*(#[0-9a-f]{6});/i.exec(styles)?.[1]
    expect(themeBg).toMatch(/^#[0-9a-f]{6}$/i)
    await import('./index')
    await readyAndOpened()
    expect(startup.options[0].backgroundColor?.toLowerCase()).toBe(themeBg?.toLowerCase())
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
