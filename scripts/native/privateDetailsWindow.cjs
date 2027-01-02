/** The Electron side of privateDetailsEvidence.mjs: drives the built app with real keys and clicks, checks the bars and captures them. */
const assert = require('node:assert/strict')
const { writeFileSync } = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')
const { app, safeStorage } = require('electron')
const { desktopActions } = require('./deliveryStandardsActions.cjs')

// At scale 1 an image has exactly the viewport's size on every host.
app.commandLine.appendSwitch('force-device-scale-factor', '1')
// The made-up account is encrypted without the person's macOS keychain.
app.commandLine.appendSwitch('use-mock-keychain')

const [root, output, repo] = process.argv.slice(2)
app.setAppPath(repo)
app.setVersion(require(join(repo, 'package.json')).version)
app.setPath('userData', join(root, 'desktop'))
app.setPath('home', root)
const realUserInfo = os.userInfo
os.userInfo = (...args) => ({ ...realUserInfo(...args), username: 'sam' })

const MAC = process.platform === 'darwin'
/** The CDP modifier bits of Option+Cmd on macOS and Ctrl+Alt elsewhere. */
const TOGGLE = MAC ? 1 | 4 : 1 | 2
const SIZE = { width: 1280, height: 800 }

/** In the page: the bars in view that nothing covers, with their words and box. A stand-in's own words are not drawn at all. */
const BARS = `(() => {
  const bars = []
  for (const { startContainer, startOffset, endContainer, endOffset } of CSS.highlights.get('dm-private') ?? []) {
    if (startContainer.parentElement.closest('[data-private-stand-in]') !== null) continue
    const range = document.createRange()
    range.setStart(startContainer, startOffset)
    range.setEnd(endContainer, endOffset)
    for (const { left, top, width, height } of range.getClientRects()) {
      if (width < 12 || height < 8) continue
      const shown = [[left + 2, top + height / 2], [left + width - 2, top + height / 2]].every(([x, y]) => {
        const hit = document.elementFromPoint(x, y)
        return hit !== null && (hit.contains(startContainer) || range.intersectsNode(hit))
      })
      if (shown) bars.push({ words: range.toString(), x: left, y: top, width, height })
    }
  }
  return bars
})()`

/** What the run has to show so far, written after each image so a run that stops early still says what it took. */
const record = { platform: process.platform, captures: [] }
function saveRecord() {
  writeFileSync(join(output, 'manifest.json'), `${JSON.stringify(record, null, 2)}\n`)
}

async function controls(win) {
  const wc = win.webContents
  const evaluate = (expression) => wc.executeJavaScript(expression)
  const { until, click } = desktopActions(evaluate)
  wc.debugger.attach('1.3')
  const send = (method, params) => wc.debugger.sendCommand(method, params)
  await send('Emulation.setFocusEmulationEnabled', { enabled: true })
  const settle = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  async function press(key, code, keyCode, modifiers = 0) {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers })
  }
  async function mouse(type, x, y) {
    const button = type === 'mouseMoved' ? 'none' : 'left'
    await send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: type === 'mouseMoved' ? 0 : 1 })
  }
  return {
    evaluate, until, click, press, mouse, settle,
    bars: () => evaluate(BARS),
    image: async () => { await settle(); return wc.capturePage() },
    insertCSS: (css) => wc.insertCSS(css), removeCSS: (key) => wc.removeInsertedCSS(key),
    async capture(name, state) {
      await settle()
      const image = await wc.capturePage()
      assert(!image.isEmpty(), `${name} is empty`)
      const { width, height } = image.getSize()
      const file = `${name}-${process.platform}-${width}x${height}.png`
      writeFileSync(join(output, file), image.toPNG())
      record.captures.push({ file, width, height, state })
      saveRecord()
    }
  }
}

/** The bars whose drawn pixels are not all of one color, so whose words could be read. */
async function readable({ image, bars }) {
  const boxes = await bars()
  const shot = await image()
  const { width, height } = shot.getSize()
  const pixels = shot.toBitmap()
  return boxes.filter((box) => {
    const colors = new Set()
    for (let y = Math.ceil(box.y) + 2; y < Math.min(height, Math.floor(box.y + box.height) - 2); y++) {
      for (let x = Math.ceil(box.x) + 2; x < Math.min(width, Math.floor(box.x + box.width) - 2); x++) colors.add(pixels.readUInt32LE((y * width + x) * 4))
    }
    return colors.size > 1
  })
}

/** Captures one screen with the mode off and on, and checks the page for both before each image. */
async function offAndOn(page, name, words) {
  const { evaluate, until, press, bars, capture } = page
  assert.equal(await evaluate('CSS.highlights.has("dm-private")'), false, `${name}: covered while off`)
  const text = await evaluate('document.querySelector("main").textContent')
  for (const word of words) assert(text.includes(word), `${name} does not show ${word}`)
  await capture(`${name}-off`, 'off')
  await press(MAC ? 'π' : 'p', 'KeyP', 80, TOGGLE)
  await until('CSS.highlights.has("dm-private") && document.querySelector(".private-badge") !== null')
  const covered = (await bars()).map((bar) => bar.words)
  for (const word of words) assert(covered.includes(word), `${name}: no bar over ${word}; bars: ${covered.join(' | ')}`)
  assert.deepEqual(await readable(page), [], `${name}: words readable under a bar`)
  const unclipped = await evaluate(`Array.from(document.querySelectorAll('[data-private-stand-in] > *'))
    .filter(each => each.offsetWidth > 1 || each.offsetHeight > 1 || getComputedStyle(each).clip !== 'rect(0px, 0px, 0px, 0px)').length`)
  assert.equal(unclipped, 0, `${name}: a stand-in draws its real words`)
  assert.equal(await evaluate('document.querySelector("main").textContent'), text, `${name}: the page text changed`)
  await capture(`${name}-on`, 'on')
  console.log(`${name}: ${covered.length} bars in view`)
}

async function turnOff({ until, press }) {
  await press(MAC ? 'π' : 'p', 'KeyP', 80, TOGGLE)
  await until('!CSS.highlights.has("dm-private") && document.querySelector(".private-badge") === null')
}

/** The same screen with the bars' style taken away: what would be read if a bar failed. Selected text stays covered. */
async function proveBars(page) {
  const key = await page.insertCSS('::highlight(dm-private) { background-color: transparent !important; color: var(--ink) !important; -webkit-text-fill-color: var(--ink) !important }')
  assert((await readable(page)).length > 0, 'The check reads no words without the bars')
  await page.capture('history-bars-disabled', 'on, with the bar style removed')
  await page.removeCSS(key)
  await page.evaluate('getSelection().selectAllChildren(document.querySelector("main"))')
  assert.deepEqual(await readable(page), [], 'Selected words are readable under a bar')
  await page.capture('history-selected', 'on, all text selected')
  await page.evaluate('getSelection().removeAllRanges()')
}

/** Points at a bar, clicks it and presses Esc, with real input. */
async function reveal(page, words) {
  const { bars, mouse, until, press, capture } = page
  const count = async () => (await bars()).filter((bar) => bar.words === words).length
  const before = await count()
  const bar = (await bars()).find((each) => each.words === words)
  const at = [bar.x + bar.width / 2, bar.y + bar.height / 2]
  await mouse('mouseMoved', ...at)
  await until('document.querySelector(".private-tip")?.textContent.includes("Click to show it.")')
  await capture('chat-tooltip', 'on, pointing at a bar')
  await mouse('mousePressed', ...at)
  await mouse('mouseReleased', ...at)
  await page.settle()
  assert.equal(await count(), 0, 'The click did not show the words')
  await capture('chat-revealed', 'on, one email shown')
  await press('Escape', 'Escape', 27)
  await page.settle()
  assert.equal(await count(), before, 'Esc did not hide the words')
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]

/** What the mode costs on a long chat: turning it on, and each change to the last message. */
async function measure({ evaluate, until, press }) {
  const grow = `(async () => {
    const texts = document.createTreeWalker(document.querySelector('.agent-chat-scroll'), NodeFilter.SHOW_TEXT)
    let last
    while (texts.nextNode()) if (texts.currentNode.data.includes('nothing else here')) last = texts.currentNode
    const scripts = []
    const frames = []
    for (let index = 0; index < 100; index++) {
      const start = performance.now()
      last.data += ' word'
      await Promise.resolve()
      scripts.push(performance.now() - start)
      document.body.getBoundingClientRect()
      await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
      frames.push(performance.now() - start)
    }
    return { scripts, frames }
  })()`
  const off = await evaluate(grow)
  const before = Date.now()
  await press(MAC ? 'π' : 'p', 'KeyP', 80, TOGGLE)
  await until('CSS.highlights.has("dm-private")')
  const turnedOnMs = Date.now() - before
  const on = await evaluate(grow)
  const [elements, characters, bars] = await evaluate(`[document.querySelectorAll('*').length, document.body.textContent.length, CSS.highlights.get('dm-private').size]`)
  const round = (value) => Math.round(value * 100) / 100
  return {
    elements, characters, bars, turnedOnMs,
    readPerChangeMs: { off: round(median(off.scripts)), on: round(median(on.scripts)) },
    framePerChangeMs: { off: round(median(off.frames)), on: round(median(on.frames)) }
  }
}

async function exercise(win) {
  const page = await controls(win)
  const { evaluate, until, click, capture } = page
  win.setContentSize(SIZE.width, SIZE.height)
  await until(`innerWidth === ${SIZE.width} && innerHeight === ${SIZE.height}`)
  const openInSidebar = async (words) => {
    const button = `Array.from(document.querySelectorAll('.sidebar button')).find(each => each.textContent.trim().startsWith(${JSON.stringify(words)}))`
    await until(`Boolean(${button})`)
    await evaluate(`${button}.click()`)
  }
  await openInSidebar('Mars')
  await click('[role="tab"]', 'Epics')
  await until('document.querySelector("main").textContent.includes("orders@rivers.example")')
  await offAndOn(page, 'folder', ['orders@rivers.example', '/Users/sam/molds'])
  await turnOff(page)

  await click('[role="tab"]', 'Source control')
  await click('button', 'History')
  await until('document.querySelector(".history-commit") !== null')
  await evaluate('document.querySelector(".history-commit").click()')
  await until('document.querySelector(".history-files")?.textContent.includes("gear.txt")')
  await offAndOn(page, 'history', ['/Users/sam/forge/gear', 'orders@rivers.example', '192.168.4.20'])
  await proveBars(page)
  await turnOff(page)

  await evaluate('document.querySelector("[aria-label=\'Expand Mars\']")?.click()')
  await openInSidebar('Ask about the gear')
  await until('document.querySelector("main").textContent.includes("Sam signed the order.")')
  await offAndOn(page, 'chat', ['orders@rivers.example', 'ada@ironworks.example', '/Users/sam/molds/gear.stl', '%2FUsers%2Fsam%2Fmolds'])
  await reveal(page, 'orders@rivers.example')
  await turnOff(page)

  const cost = {}
  for (const length of [200, 2000]) {
    if (length !== 200) await turnOff(page)
    await openInSidebar(`${length} castings`)
    await until(`document.querySelector("main").textContent.includes("Step ${length - 1}:")`)
    const messages = await evaluate(`document.querySelector('main').textContent.match(/Step \\d+:/g).length`)
    assert.equal(messages, length, 'The wrong chat is open')
    cost[length] = await measure(page)
  }
  await click('button', 'Settings')
  await until('document.querySelector("input[role=switch]")?.checked === true')
  await evaluate('document.querySelector("input[role=switch]").scrollIntoView({ block: "center" })')
  record.cost = cost
  await capture('settings-switch', 'on')
}

/** Reports why the run failed, with an image of the window as it then was when there is one. */
async function fail(error, win) {
  record.error = error.stack
  saveRecord()
  try {
    const image = await win?.webContents.capturePage()
    if (image !== undefined) writeFileSync(join(output, `failure-${process.platform}.png`), image.toPNG())
  } catch (imageError) {
    console.warn('The failed window could not be captured:', imageError)
  }
  process.send({ ok: false, error: error.stack })
}

// Electron would show a dialog and wait for a click no one makes.
process.on('uncaughtException', (error) => void fail(error))

// Before the app reads its account: its own ready handler is registered later.
app.whenReady().then(() => {
  const token = safeStorage.encryptString('made-up-token').toString('base64')
  writeFileSync(join(root, 'desktop', 'github-account.json'), JSON.stringify({ version: 1, login: 'samvimes-example', name: 'Sam Vimes', scopes: 'repo', token }))
}).catch((error) => fail(error))

app.once('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => {
    exercise(win).then(() => process.send({ ok: true }), (error) => fail(error, win))
  })
})
require(join(repo, 'out/main/index.js'))
