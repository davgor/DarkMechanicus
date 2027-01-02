import { app, BrowserWindow, ipcMain, Menu, nativeTheme, protocol, shell, type IpcMain } from 'electron'
import { join } from 'node:path'
import appIcon from '../../build/icon.png?asset'
import { resolveHomeDir } from '../core/repo/storageMode'
import { SKILLS } from '../mcp/skills'
import { wornTheme, type AppearanceSettings } from '../shared/desktop/appearanceSettings'
import { initAutoUpdate, registerAutoUpdateHandlers } from './autoUpdate'
import { registerShrineScheme } from './cults/shrineProtocol'
import { registerAttachmentScheme } from './desktop/attachmentProtocol'
import { startDesktopBridge } from './desktop/bootstrap'
import { hardenWebContents, resolveAppUrl } from './desktop/navigation'
import { guardLockVerdict, type GuardLock } from './desktopControl/lockClassification'
import { guardIpc } from './ipcGuard'
import { logger, setupGlobalErrorLogging } from './logger'
import { disposeBeforeQuit } from './quitDisposal'
import { applyAppUserModelId, applyColorProfile, loadRendererContent, mainWindowBackgrounds, onActivateCreateWindow, onLastWindowClosed, removeWindowMenuBar, routeAppLaunch, windowBackground } from './windowPolicy'

/** The dev server in development (electron-vite sets it); otherwise the packaged page beside this bundle. */
const rendererUrl = process.env['ELECTRON_RENDERER_URL']
const rendererFile = join(__dirname, '../renderer/index.html')
/** The one page this app trusts: the window may only navigate within it, and IPC answers only it. */
const appUrl = resolveAppUrl(rendererUrl, rendererFile)
/** The longest quitting waits for agent processes to be disposed. */
const QUIT_DISPOSE_TIMEOUT_MS = 5_000

function openLinkInBrowser(url: string): void {
  shell.openExternal(url).catch((error: unknown) => {
    logger.warn('Could not open external link:', error)
  })
}

/** The windows that wear the theme's background; the desktop-control overlay is never one of them. */
const mainWindows = mainWindowBackgrounds<BrowserWindow>()

/** Puts the theme on what the page does not paint: the native frame, dialogs and scrollbars, and each main window's background. */
function wearNatively(appearance: AppearanceSettings): void {
  nativeTheme.themeSource = wornTheme(appearance).base
  mainWindows.wear(appearance)
}

function createMainWindow(appearance: AppearanceSettings): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    // The saved theme's --bg, so nothing else shows before the page paints.
    backgroundColor: windowBackground(appearance),
    title: 'Dark Mechanicus',
    icon: appIcon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  mainWindows.opened(mainWindow)
  mainWindow.on('closed', () => {
    mainWindows.closed(mainWindow)
  })

  // Keep the configured title; otherwise the page's <title> replaces it on load.
  mainWindow.on('page-title-updated', (event) => {
    event.preventDefault()
  })

  hardenWebContents(mainWindow.webContents, {
    appUrl,
    openExternal: openLinkInBrowser
  })

  loadRendererContent(
    rendererUrl,
    (url) => {
      mainWindow.loadURL(url)
    },
    () => {
      mainWindow.loadFile(rendererFile)
    }
  )
  return mainWindow
}

/** Dresses the native side in the saved theme, now and after each save, and answers how to open a window in it. */
function followTheme({ appearance, onAppearanceChange }: ReturnType<typeof startDesktopBridge>['appearance']): () => void {
  wearNatively(appearance())
  onAppearanceChange(wearNatively)
  return () => {
    createMainWindow(appearance())
  }
}

/** Opens the first window once the desktop lock rests on the probe's first check, so no lock reader sees the unchecked moment. */
function openMainWindowOnceLockSettles(lockSettled: Promise<void>, open: () => void): void {
  void lockSettled.then(open)
}

function registerAppVersionHandler(ipc: Pick<IpcMain, 'handle'>): void {
  ipc.handle('app:getVersion', () => app.getVersion())
}

/** The app-owned schemes (stored images, cult Shrines) must be privileged before the app is ready; their handlers come later. */
function registerAppSchemes(): void {
  registerAttachmentScheme(protocol)
  registerShrineScheme(protocol)
}

/**
 * Windows shows a toast only for the installed shortcut's app id. An isolated profile (DARKMECHANICUS_HOME)
 * gets its own id, so its toasts never activate the installed app. Must run before the first window opens.
 */
function nameAppForNotifications(): void {
  const userHome = app.getPath('home')
  applyAppUserModelId(process.platform, id => {
    app.setAppUserModelId(id)
  }, { home: resolveHomeDir(process.env, userHome), defaultHome: resolveHomeDir({}, userHome) })
}

function startDesktop(): void {
  setupGlobalErrorLogging()
  // Theme colours must render as the exact sRGB values (see applyColorProfile).
  applyColorProfile(app.commandLine)
  // Must run before the app is ready; the protocol handler itself is registered in startDesktopBridge.
  registerAppSchemes()

  app.whenReady().then(() => {
    app.dock?.setIcon(appIcon)
    // Every handler goes through the guard: app page only; the person's decisions locked under desktop control (D §5.6).
    let desktopLock: GuardLock | undefined
    const ipc = guardIpc(ipcMain, {
      appUrl,
      onRefused: (channel, senderUrl) => {
        logger.warn(`Refused IPC call on ${channel} from ${senderUrl}`)
      },
      locked: (channel, args) => guardLockVerdict(desktopLock, channel, args)
    })
    registerAppVersionHandler(ipc)
    registerAutoUpdateHandlers(ipc)
    initAutoUpdate()
    const bridge = startDesktopBridge(SKILLS, ipc)
    desktopLock = { locked: bridge.locked, settled: bridge.lockSettled }
    // Agent chat processes and chat terminals are children of this app: dispose every one before it
    // exits, and only then close the workspaces and app.sqlite, exactly once.
    disposeBeforeQuit(app, {
      busy: () => bridge.chats.busy(),
      dispose: () => bridge.chats.dispose(),
      release: () => bridge.close(),
      waitForRelease: true,
      timeoutMs: QUIT_DISPOSE_TIMEOUT_MS,
      onError: (error) => {
        logger.error('Could not dispose agent chats or close the app stores on quit:', error)
      }
    })
    nameAppForNotifications()
    // No File/Edit/View/Window bar in the window; macOS keeps its system menu for the edit shortcuts.
    removeWindowMenuBar(process.platform, () => {
      Menu.setApplicationMenu(null)
    })
    const openMainWindow = followTheme(bridge.appearance)
    openMainWindowOnceLockSettles(bridge.lockSettled(), openMainWindow)

    app.on('activate', () => void onActivateCreateWindow(BrowserWindow.getAllWindows().length, openMainWindow))
  })

  app.on('window-all-closed', () => {
    onLastWindowClosed(process.platform, () => {
      app.quit()
    })
  })
}

const mcpEntry = join(__dirname, 'mcp.js')
routeAppLaunch(process.argv[1], mcpEntry, {
  serveMcp: () => require(mcpEntry),
  claimDesktop: () => app.requestSingleInstanceLock(),
  startDesktop,
  quit: () => app.quit()
})
