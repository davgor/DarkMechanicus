/** The Electron side of commandPaletteEvidence.mjs: drives the built app with real key events and captures the palette. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { app } = require('electron')
const { desktopActions } = require('./deliveryStandardsActions.cjs')

// At scale 1 an image has exactly the viewport's size on every host.
app.commandLine.appendSwitch('force-device-scale-factor', '1')

const [root, output, repo] = process.argv.slice(2)
app.setAppPath(repo)
app.setVersion(require(join(repo, 'package.json')).version)
app.setPath('userData', join(root, 'desktop'))
app.setPath('home', root)

const MAC = process.platform === 'darwin'
/** The CDP modifier bits of the palette's key: Cmd on macOS, Ctrl elsewhere. */
const COMMAND = MAC ? 4 : 2
const OPEN = 'document.querySelector(".palette-field") === document.activeElement'
const CLOSED = 'document.querySelector(".palette-field") === null'
const ACTIVE = 'document.querySelector(".palette-row[aria-selected=true]")?.textContent ?? ""'

async function paletteControls(win) {
  const wc = win.webContents
  const evaluate = (expression) => wc.executeJavaScript(expression)
  const { until } = desktopActions(evaluate)
  const captures = []
  wc.debugger.attach('1.3')
  const send = (method, params) => wc.debugger.sendCommand(method, params)
  // Keys reach the page, and the field shows its caret, whether or not the host gives this window the focus.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  async function press(key, code, keyCode, modifiers = 0) {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }
  return {
    evaluate, until, captures, press,
    type: (text) => send('Input.insertText', { text }),
    async openPalette() {
      await press('k', 'KeyK', 75, COMMAND)
      await until(OPEN)
    },
    async resize(width, height) {
      win.setContentSize(width, height)
      await until(`innerWidth === ${width} && innerHeight === ${height}`)
    },
    async capture(name) {
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      const image = await wc.capturePage()
      assert(!image.isEmpty(), `${name} is empty`)
      const { width, height } = image.getSize()
      const file = `${name}-${process.platform}-${width}x${height}.png`
      writeFileSync(join(output, file), image.toPNG())
      captures.push({ file, width, height })
    }
  }
}

async function exercise(win) {
  const { evaluate, until, press, type, openPalette, resize, capture, captures } = await paletteControls(win)
  await resize(1280, 800)
  await until('document.body.innerText.includes("Mars")')
  await evaluate('document.querySelector("[aria-label=\'Expand Mars\']")?.click()')

  await openPalette()
  await until('document.querySelector(".palette-rows").textContent.includes("Window UX — Mars")')
  await capture('palette-empty')
  await type('set')
  await until(`(${ACTIVE}).startsWith("Settings")`)
  await capture('palette-filtered-set')
  await press('Escape', 'Escape', 27)
  await until(CLOSED)

  await openPalette()
  await type('private details')
  await until(`(${ACTIVE}).includes("Toggle private details")`)
  await capture('palette-private-details')
  await press('Escape', 'Escape', 27)
  await until(CLOSED)

  await openPalette()
  await type('winux')
  await until(`(${ACTIVE}).includes("Window UX — Mars")`)
  await press('Enter', 'Enter', 13)
  await until(CLOSED)
  await until('Array.from(document.querySelectorAll("main h1")).some(heading => heading.textContent.includes("Window UX"))')
  await capture('epic-opened-by-enter')

  await resize(1024, 680)
  await openPalette()
  await until(`(${ACTIVE}).includes("Window UX — Mars")`)
  await capture('palette-recent-first-small')
  writeFileSync(join(output, 'manifest.json'), `${JSON.stringify({ platform: process.platform, captures }, null, 2)}\n`)
}

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => {
    exercise(win).then(() => process.send({ ok: true }), (error) => process.send({ ok: false, error: error.stack }))
  })
})
require(join(repo, 'out/main/index.js'))
