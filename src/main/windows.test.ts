import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {} }))

import { OVERLAY_CONTENT_PROTECTION, overlayWindowOptions } from './desktopControl/overlayWindows'

const MAIN_DIR = fileURLToPath(new URL('.', import.meta.url))
const NEW_WINDOW = /\bnew\s+BrowserWindow\b/

/** Every production source file of the main process, keyed by its path relative to src/main. */
function mainSources(): [string, string][] {
  return readdirSync(MAIN_DIR, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.test.ts'))
    .map((path): [string, string] => [path.split('\\').join('/'), readFileSync(join(MAIN_DIR, path), 'utf8')])
    .sort(([a], [b]) => a.localeCompare(b))
}

describe('app windows', () => {
  it('creates the main window and the desktop-control overlay only: a chat’s terminal is shown in the main window, never in a window of its own', () => {
    const sources = mainSources()
    // resumePdf.ts prints a resume through a hidden, sandboxed offscreen print window that is never shown (DM-1140).
    // desktopControl/overlayWindows.ts draws the desktop-control border on every display (DM-1158, design §5.1).
    expect(sources.filter(([, text]) => NEW_WINDOW.test(text)).map(([path]) => path)).toEqual([
      'cults/resumePdf.ts', 'desktopControl/overlayWindows.ts', 'index.ts'
    ])
    for (const path of ['index.ts', 'cults/resumePdf.ts', 'desktopControl/overlayWindows.ts']) {
      expect(sources.find(([file]) => file === path)?.[1].match(new RegExp(NEW_WINDOW, 'g'))).toHaveLength(1)
    }
    expect(sources.filter(([path, text]) => path.startsWith('terminals/') && text.includes('BrowserWindow')).map(([path]) => path)).toEqual([])
  })

  it('pins the overlay window: click-through, non-focusable, screen-saver level, content protection off', () => {
    const bounds = { x: 1920, y: 0, width: 1440, height: 900 }
    expect(OVERLAY_CONTENT_PROTECTION).toBe(false)
    expect(overlayWindowOptions(bounds)).toEqual({
      ...bounds, show: false, frame: false, transparent: true, backgroundColor: '#00000000', focusable: false,
      skipTaskbar: true, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      hasShadow: false, alwaysOnTop: true, title: 'Dark Mechanicus desktop control',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: 'dm-desktop-overlay' }
    })
    const overlay = mainSources().find(([path]) => path === 'desktopControl/overlayWindows.ts')?.[1] ?? ''
    expect(overlay).toContain('new BrowserWindow(options)')
    expect(overlay).toContain('deps.createWindow(overlayWindowOptions(display.bounds))')
    expect(overlay).toContain('win.setIgnoreMouseEvents(true)')
    expect(overlay).toContain("win.setAlwaysOnTop(true, 'screen-saver')")
    expect(overlay).toContain('win.setContentProtection(OVERLAY_CONTENT_PROTECTION)')
    expect(overlay).toContain('win.showInactive()')
    expect(overlay).not.toMatch(/\.focus\(|\.show\(\)/)
  })
})
