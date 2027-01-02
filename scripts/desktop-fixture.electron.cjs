'use strict'
/**
 * The desktop-control fixture window (promoted from the DM-1041 spike), Electron side: run it with the repo's Electron
 * in a temporary profile (`--profile=<dir>`), as `scripts/spike/desktop/fixture.mjs` does. Desktop-control tests drive
 * only this window: the fake OMP computer-use persona (`src/main/agentChat/__fixtures__/fakeAgentCli.mjs`, `[computer]`)
 * clicks it, types into it and presses Escape after a foreground check that names its `--title`. It shows one small
 * always-on-top window with a "Probe button" and a "Probe input" text box, and records what reaches it: button
 * clicks, the input's text, every keydown (Escape included, with `isTrusted`), the wheel's total, every mouse button
 * going down or up and the last drag (in page pixels). Each change is written to `--state`
 * as JSON and printed as one `{"fixture":...}` line on stdout, together with the window's bounds in DIPs and in
 * physical screen pixels, so a test can check that its coordinates fall inside the window. Imported by no product
 * code. It sends no input of its own.
 */
const { app, BrowserWindow, ipcMain, screen } = require('electron')
const { writeFileSync } = require('node:fs')

const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3)
const STATE = arg('state')
const TITLE = arg('title') ?? 'DM desktop fixture'
const MODE = arg('mode') ?? 'normal'
const state = { title: TITLE, ready: false, clicks: 0, text: '', keys: [], wheel: { x: 0, y: 0 }, drag: null, mouse: [], bounds: null, hwnd: null, pid: process.pid }

app.setPath('userData', arg('profile'))
app.on('window-all-closed', () => app.quit())
// `--force-a11y` adds Chromium's --force-renderer-accessibility switch, which agent-desktop suggests for thin trees.
if (process.argv.includes('--force-a11y')) app.commandLine.appendSwitch('force-renderer-accessibility')

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>${TITLE}</title>
<style>body{font:16px Segoe UI,sans-serif;margin:24px;background:#fdf6e3;color:#222}
button{font-size:18px;padding:10px 24px}input{font-size:18px;width:320px;padding:6px}
#status{margin-top:14px;font-family:Consolas,monospace}</style></head><body>
<h2 style="margin-top:0">${TITLE}</h2>
<p><button id="probe-button" aria-label="Probe button">Probe button</button></p>
<p><label for="probe-input">Probe input </label><input id="probe-input" aria-label="Probe input" autocomplete="off"></p>
<div id="status" role="status" aria-label="Probe status">clicks=0 text="" keys=</div>
<script>
const { ipcRenderer } = require('electron')
let clicks = 0; const keys = []
const input = document.getElementById('probe-input')
const status = document.getElementById('status')
const show = () => { status.textContent = 'clicks=' + clicks + ' text="' + input.value + '" keys=' + keys.slice(-6).join(',') }
document.getElementById('probe-button').addEventListener('click', () => { clicks++; show(); ipcRenderer.send('fx', { clicks }); input.focus() })
input.addEventListener('input', () => { show(); ipcRenderer.send('fx', { text: input.value }) })
document.addEventListener('keydown', (event) => { keys.push(event.key); show(); ipcRenderer.send('fx', { key: { key: event.key, trusted: event.isTrusted, at: Date.now() } }) }, true)
const wheel = { x: 0, y: 0 }; let pressed = null
document.addEventListener('wheel', (event) => { wheel.x += event.deltaX; wheel.y += event.deltaY; ipcRenderer.send('fx', { wheel }) })
document.addEventListener('mousedown', (event) => { pressed = { x: event.clientX, y: event.clientY }; ipcRenderer.send('fx', { mouse: { type: 'down', button: event.button } }) })
document.addEventListener('mouseup', (event) => {
  const to = { x: event.clientX, y: event.clientY }
  ipcRenderer.send('fx', { mouse: { type: 'up', button: event.button } })
  if (pressed && (to.x !== pressed.x || to.y !== pressed.y)) ipcRenderer.send('fx', { drag: { from: pressed, to } })
  pressed = null
})
</script></body></html>`

function publish() {
  if (STATE) writeFileSync(STATE, JSON.stringify(state, null, 2))
  process.stdout.write(`${JSON.stringify({ fixture: state })}\n`)
}

function recordBounds(win) {
  const dip = win.getBounds()
  const content = win.getContentBounds()
  state.bounds = {
    dip,
    physical: screen.dipToScreenRect(win, dip),
    contentPhysical: screen.dipToScreenRect(win, content),
    scaleFactor: screen.getDisplayMatching(dip).scaleFactor
  }
  const handle = win.getNativeWindowHandle()
  state.hwnd = handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0)
  state.mode = MODE
  state.maximized = win.isMaximized()
  state.fullScreen = win.isFullScreen()
}

/** The "Probe button" centre in physical screen pixels, so a probe can click it through the DM-1042 overlay. */
async function recordButton(win) {
  const rect = await win.webContents.executeJavaScript('(() => { const r = document.getElementById("probe-button").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()')
  const content = win.getContentBounds()
  state.buttonPhysical = screen.dipToScreenPoint({ x: Math.round(content.x + rect.x + rect.width / 2), y: Math.round(content.y + rect.y + rect.height / 2) })
}

/** DM-1042 window states: `normal` (centred, the DM-1041 default), `top` (top-centre, touching the screen's top edge), `maximized`, `fullscreen` (borderless). */
async function applyMode(win) {
  if (MODE === 'top') {
    const area = screen.getPrimaryDisplay().bounds
    win.setBounds({ x: Math.round(area.x + (area.width - 760) / 2), y: area.y, width: 760, height: 340 })
  } else if (MODE === 'maximized') {
    win.maximize()
  } else if (MODE === 'fullscreen') {
    win.setFullScreen(true)
  } else {
    win.center()
  }
  await new Promise((done) => setTimeout(done, 600))
}

function raise(win) {
  win.setAlwaysOnTop(true, 'screen-saver')
  win.moveTop()
  win.show()
  win.focus()
}

ipcMain.on('fx', (_event, change) => {
  if (typeof change.clicks === 'number') state.clicks = change.clicks
  if (typeof change.text === 'string') state.text = change.text
  if (change.key) state.keys.push(change.key)
  if (change.wheel) state.wheel = change.wheel
  if (change.drag) state.drag = change.drag
  if (change.mouse) state.mouse.push(change.mouse)
  publish()
})

app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true)
  const win = new BrowserWindow({
    width: 560, height: 340, title: TITLE, show: false, autoHideMenuBar: true, backgroundColor: '#fdf6e3',
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
  })
  win.on('page-title-updated', (event) => event.preventDefault())
  win.on('move', () => { recordBounds(win); publish() })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`)
  raise(win)
  await applyMode(win)
  raise(win)
  recordBounds(win)
  await recordButton(win)
  state.ready = true
  publish()
  // Re-assert the stacking a few times: the person's own always-on-top window must not cover the fixture (DM-851).
  for (const ms of [500, 1500, 3000]) setTimeout(() => { if (!win.isDestroyed()) raise(win) }, ms)
})
