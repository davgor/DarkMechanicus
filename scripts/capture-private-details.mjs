/**
 * Captures private-details mode in a chat terminal and in an OS notification, from the built app (`npm run build`
 * first) in `e2e-agent-chat.mjs`'s isolated profile, with a made-up person (`sam`):
 *
 *   node scripts/capture-private-details.mjs --out <dir> [--show-notification]
 *
 * A custom agent runs the system's own shell (zsh, or PowerShell on Windows) as a chat. The shell prints its home folder, an
 * email, a key and the user name; the terminal is captured with the mode on, after a click revealed the email, after
 * Esc, on the alternate screen after a partial redraw (ten email lines, the screen cleared from row 6 down, four more),
 * there again with a red block cursor put on a covered cell, which the cover must hide and a click on it must show,
 * and with the mode off. The covers must be exactly the six expected ones, each on its row, from its column and as wide
 * as its detail. Each image is read back: every cover must be exactly one color in it, since a difference of one level
 * in the shape of the letters can be amplified into text again, and the same cells must show
 * letters once the mode is off. The same is then captured in the Light theme, on the normal screen and on the alternate
 * one after the same redraw: there xterm lifts each cell's text to 4.5:1 against its background, which would make a
 * cover's text readable again where no element lies over it, so each cover must be one color on a light ground too.
 * Still in Light, the alternate screen is then changed as a full-screen program changes it: a line deleted and one
 * inserted, the screen and a region of it scrolled, the pane made smaller and larger again, the mode turned off and on
 * with its key, and the normal screen shown again. After each, the page must hold a cover element exactly over each
 * email and no other element, shown or hidden; with the mode off it must hold none.
 * Then a chat named with an email asks for an approval, and what the app handed the system's notification is written to
 * `observations.json`; the step fails if any notification still holds the email.
 *
 * `--show-notification` also lets the system draw the notification and captures the whole screen: use it only where the
 * screen shows nothing private, such as a CI runner. Without it nothing leaves the app's window. That step passes only
 * when Electron reports the notification shown and not failed, and its texts are found on the screen: through UI
 * Automation on Windows (`drawn-notification.ps1`), in the captured image on macOS (`screen-text.jxa`). Otherwise
 * every screen it took is kept in `notification-missing/`.
 *
 * Windows draws a notification only with do not disturb off, which it turns on by itself for the first hour after a first
 * sign-in. A banner stays 5 s by default, as the accessibility settings say; a longer time makes the capture surer.
 * The isolated app has an AppUserModelID of its own, which a `--show-notification` run on Windows registers for the
 * current user (a registry key) and removes at its end.
 *
 * macOS draws one only for an app that is signed and installed, and that the person allowed to notify. To run a signed
 * copy of Electron instead of the one in `node_modules`, set ELECTRON_OVERRIDE_DIST_PATH to the folder that holds it.
 */
import { execFile, spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { inflateSync } from 'node:zlib'
import { desktopLiveHarness as harness, replyAfter, runStep, turnEnded, waitFor } from './e2e-agent-chat.mjs'

const run = promisify(execFile)
const WINDOWS = process.platform === 'win32'
const SCRIPTS = dirname(fileURLToPath(import.meta.url))
/** The app's smallest height on macOS, and the largest that fits a CI runner's 1024x768 display there. */
const WINDOW = { width: 1024, height: 648 }
const AGENT_ID = 'cu_01k00000000000000000000000'
const SHELL_CHAT = 'Shell'
const EMAIL = 'sam@ex.com'
const EMAIL_CHAT = `Fix ${EMAIL} login`
/** What the system must show for that chat's approval with the mode on. */
const SHOWN = { title: 'Fix [hidden email] login needs you', body: 'wants to run: Bash' }
/** The screens taken on macOS after the notification was asked for: a banner stays about 5 s. */
const MAC_SCREENS = 10
const KEY = `ghp_${'a1B2'.repeat(6)}`
const SHELL = WINDOWS
  ? { file: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', 'function prompt { "> " }'] }
  : { file: '/bin/zsh', args: ['-f', '-i'] }
const SHELL_LINES = WINDOWS
  ? ['Clear-Host; "home $HOME"; "mail you@example.com"', `"key ${KEY}"; "by sam"`]
  : ["PROMPT='> '; clear; echo home $HOME; echo mail you@example.com", `echo key ${KEY}; echo by sam`]
/** The numbers of the email lines left on the alternate screen, from its first row down: 5 to 9 were cleared. */
const REDRAWN = [0, 1, 2, 3, 4, 10, 11, 12, 13]
/** Ten email lines on the alternate screen; then, as its own write, the screen cleared from row 6 down and four more. */
const REDRAW = WINDOWS
  ? '$e=[char]27; [Console]::Write("${e}[?1049h${e}[H"); 0..9 | % { "$_ mail${_}@ex.com" }; Start-Sleep 2; [Console]::Write("${e}[6;1H${e}[J"); 10..13 | % { "$_ mail${_}@ex.com" }'
  : `printf '\\e[?1049h\\e[H'; for i in 0 1 2 3 4 5 6 7 8 9; do echo "$i mail$i@ex.com"; done; sleep 2; printf '\\e[6;1H\\e[J'; for i in 10 11 12 13; do echo "$i mail$i@ex.com"; done`
const LEAVE = WINDOWS ? '[Console]::Write("$([char]27)[?1049l")' : `printf '\\e[?1049l'`
/** The numbers of the email lines that `ENTER` prints on the alternate screen, from its first row down. */
const CHANGED = [0, 1, 2, 3, 4, 5, 6, 7]
const ENTER = WINDOWS
  ? '$e=[char]27; [Console]::Write("${e}[?1049h${e}[H"); 0..7 | % { "$_ mail${_}@ex.com" }'
  : `printf '\\e[?1049h\\e[H'; for i in 0 1 2 3 4 5 6 7; do echo "$i mail$i@ex.com"; done`
/** The shell line that writes `sequence` to the terminal. */
const written = (sequence) => WINDOWS
  ? `[Console]::Write("${sequence.replaceAll('\x1b', '$([char]27)').replaceAll('\x07', '$([char]7)').replaceAll('\n', '$([char]10)')}")`
  : `printf '${sequence.replaceAll('\x1b', '\\e').replaceAll('\x07', '\\a').replaceAll('\n', '\\n')}'`
/**
 * Has the CLI ask for a red cursor (OSC 12) and put it on the first letter of the second email of that screen, keeps
 * the shell from moving it for `ms`, and gives the cursor its own color back (OSC 112).
 */
const CURSOR_HOLD = { line: `${written('\x1b]12;#ff0000\x07\x1b[2;3H')}; ${WINDOWS ? 'Start-Sleep 10' : 'sleep 6'}; ${written('\x1b]112\x07')}`, ms: WINDOWS ? 10_000 : 6_000 }
/** Where the prompt goes after each change to the alternate screen: a row below every line it holds. */
const PARK = '\x1b[14;1H'
/**
 * What a full-screen program does to its screen, as what it writes and what becomes of the rows (each the number of its
 * email, or null): xterm moves a cover's marker with its row for some of these, and leaves or disposes it for others.
 */
const CHANGES = [
  ['line-deleted', '\x1b[1;1H\x1b[M', (rows) => rows.slice(1)],
  ['line-inserted', '\x1b[1;1H\x1b[L', (rows) => [null, ...rows]],
  ['scrolled', '\x1b[S', (rows) => rows.slice(1)],
  // Rows 2 to 5 as the scroll region, and a line feed on its last row.
  ['region-scrolled', '\x1b[2;5r\x1b[5;1H\n\x1b[r', (rows) => [rows[0], ...rows.slice(2, 5), null, ...rows.slice(5)]]
]

/**
 * Run in main before the app's own code: the made-up account, and a record of the app's AppUserModelID (Windows) and of
 * every notification: asked for, and what Electron then reported (`show`, or `failed` with its reason).
 */
function prelude(log, show) {
  return [
    `const os = require('node:os'), userInfo = os.userInfo`,
    `os.userInfo = (options) => ({ ...userInfo(options), username: 'sam' })`,
    `const electron = require('electron'), showNative = electron.Notification.prototype.show, setId = electron.app.setAppUserModelId`,
    `const note = (entry) => require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\\n')`,
    `electron.app.setAppUserModelId = (id) => { note({ event: 'appUserModelId', id }); setId.call(electron.app, id) }`,
    `let asked = 0`,
    `electron.Notification.prototype.show = function () {`,
    `  const notification = ++asked`,
    `  this.on('show', () => note({ event: 'show', notification }))`,
    `  this.on('failed', (_event, error) => note({ event: 'failed', notification, error }))`,
    `  note({ event: 'asked', notification, title: this.title, body: this.body })`,
    `  ${show ? 'showNative.call(this)' : ''}`,
    `}`,
    ''
  ].join('\n')
}

function addShellAgent(session) {
  const db = new DatabaseSync(join(session.userData, 'app.sqlite'))
  try {
    const now = new Date().toISOString()
    db.prepare(`INSERT INTO agents (id, kind, display_name, executable_path, args_json, version, needs_review, connected_via, connected_at, last_probed)
      VALUES (?, 'custom', 'Shell', ?, ?, NULL, 0, 'custom', ?, ?)`).run(AGENT_ID, SHELL.file, JSON.stringify(SHELL.args), now, now)
  } finally {
    db.close()
  }
}

async function createShellChat(_h, folder, agent, title) {
  const created = await window.dm.chats.create({ folder, agent, role: 'worker', title })
  return { ok: created.ok, error: created.error?.message, id: created.data?.id }
}

function openChat(_h, title) {
  const row = [...document.querySelectorAll('.chat-row button.chat-row-main')].find((button) => button.querySelector('.chat-row-title')?.textContent === title)
  if (row && row.getAttribute('aria-current') !== 'true') row.click()
  return { ok: !!document.querySelector('section.terminal-pane [data-testid="terminal-host"] .xterm-screen'), row: !!row }
}

/** Saves `change` over the saved Appearance settings. */
async function saveAppearance(_h, change) {
  const { data } = await window.dm.settings.getAppearance()
  const saved = await window.dm.settings.setAppearance({ ...data, ...change })
  return { ok: saved.ok, error: saved.error?.message }
}

function wears(_h, theme) {
  const worn = document.documentElement.dataset.theme ?? 'mechanicus'
  return { ok: worn === theme, worn }
}

/**
 * The covers xterm drew, in pixels from the terminal's own corner: the chat's header above it may change its height.
 * `elements` counts every cover element the page holds, shown or not.
 */
function covers(_h, count) {
  const origin = document.querySelector('section.terminal-pane [data-testid="terminal-host"] .xterm-screen')?.getBoundingClientRect()
  const all = [...document.querySelectorAll('.xterm-decoration')]
  const shown = all.filter((element) => element.style.display !== 'none')
  const rects = shown.map((element) => element.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x: x - origin.x, y: y - origin.y, width, height })).sort((a, b) => a.y - b.y || a.x - b.x)
  return { ok: rects.length === count && all.length === count, rects, elements: all.length }
}

async function key(session, name, code) {
  for (const type of ['rawKeyDown', 'keyUp']) await session.page.call('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code })
}

async function typeLine(session, line) {
  await session.page.call('Input.insertText', { text: line })
  await session.page.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
  await session.page.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await delay(700)
}

async function click(session, { x, y, width, height }) {
  const at = { x: x + width / 2, y: y + height / 2, button: 'left', clickCount: 1 }
  for (const type of ['mousePressed', 'mouseReleased']) await session.page.call('Input.dispatchMouseEvent', { type, ...at })
}

/** The PNG predictor of a byte from its left, upper and upper-left neighbors. */
function paeth(left, up, corner) {
  const toLeft = Math.abs(up - corner)
  const toUp = Math.abs(left - corner)
  const toCorner = Math.abs(left + up - 2 * corner)
  if (toLeft <= toUp && toLeft <= toCorner) return left
  return toUp <= toCorner ? up : corner
}

/** Undoes the row filters of a PNG's inflated data: each row is a filter byte and `stride` bytes. */
function unfilter(raw, { height, stride, bytes }) {
  const data = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x
      const left = x >= bytes ? data[at - bytes] : 0
      const up = y > 0 ? data[at - stride] : 0
      const corner = x >= bytes && y > 0 ? data[at - stride - bytes] : 0
      data[at] = (raw[at + y + 1] + [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]) & 0xff
    }
  }
  return data
}

/** The pixels of a PNG as Chromium writes one: 8 bits a channel, RGB or RGBA, not interlaced. */
function decodePng(file) {
  const png = readFileSync(file)
  const header = { width: png.readUInt32BE(16), height: png.readUInt32BE(20), depth: png[24], color: png[25], interlace: png[28] }
  if (header.depth !== 8 || ![2, 6].includes(header.color) || header.interlace !== 0) throw new Error(`${file}: a PNG this script cannot read: ${JSON.stringify(header)}`)
  const parts = []
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)))
  }
  const bytes = header.color === 6 ? 4 : 3
  const stride = header.width * bytes
  return { width: header.width, bytes, stride, data: unfilter(inflateSync(Buffer.concat(parts)), { height: header.height, stride, bytes }) }
}

/** How far a channel must be from a rectangle's first pixel for the rectangle to show letters, not just an imprint of them. */
const LETTERS = 8

/**
 * Whether no pixel of the page rectangle, two pixels in from its edges, is more than `within` levels from its first
 * one in any channel: with 0, exactly one color, as a cover or empty cells are.
 */
function flat(image, scale, { x, y, width, height }, within) {
  const [left, top, right, bottom] = [x * scale + 2, y * scale + 2, (x + width) * scale - 2, (y + height) * scale - 2].map(Math.round)
  const first = top * image.stride + left * image.bytes
  for (let row = top; row < bottom; row++) {
    for (let column = left; column < right; column++) {
      const at = row * image.stride + column * image.bytes
      if ([0, 1, 2].some((channel) => Math.abs(image.data[at + channel] - image.data[first + channel]) > within)) return false
    }
  }
  return true
}

/** A rectangle of the terminal, in page pixels, by where the terminal was in the last image. */
const onPage = (session, rect) => ({ ...rect, x: rect.x + session.view.x, y: rect.y + session.view.y })

/**
 * Fails unless each rectangle of the terminal is covered in the saved image (exactly one color) or, with `covered`
 * false, shows letters.
 */
function assertDrawn(session, name, rects, covered) {
  const image = decodePng(join(session.out, name))
  const wrong = rects.filter((rect) => flat(image, image.width / session.view.width, onPage(session, rect), covered ? 0 : LETTERS) !== covered)
  if (wrong.length > 0) throw new Error(`${name}: ${wrong.length} of ${rects.length} places ${covered ? 'are not exactly one color' : 'show no letters'}: ${JSON.stringify({ view: session.view, wrong })}`)
}

/** The color of the image two pixels inside the corner of a page rectangle, as `#rrggbb`. */
function colorAt(image, scale, { x, y }) {
  const at = Math.round(y * scale + 2) * image.stride + Math.round(x * scale + 2) * image.bytes
  return `#${image.data.subarray(at, at + 3).toString('hex')}`
}

/** The colors the saved image shows at the corner of each rectangle of the terminal, each once. */
function colorsIn(session, name, rects) {
  const image = decodePng(join(session.out, name))
  return [...new Set(rects.map((rect) => colorAt(image, image.width / session.view.width, onPage(session, rect))))]
}

/** A row the shell leaves empty on both screens: the prompt is on row 5 of the normal one and on row 9 of the alternate one. */
const EMPTY_ROW = 10

/** Fails unless five empty cells of the terminal are its own ground in the saved image, a light one; answers its color. */
function assertLightGround(session, name, cell) {
  const ground = [{ x: 0, y: EMPTY_ROW * cell.height, width: 5 * cell.width, height: cell.height }]
  assertDrawn(session, name, ground, true)
  const [color] = colorsIn(session, name, ground)
  if (parseInt(color.slice(1, 3), 16) < 200) throw new Error(`${name}: the terminal's ground is ${color}, which is not Light's.`)
  return color
}

function view(_h) {
  const screen = document.querySelector('section.terminal-pane [data-testid="terminal-host"] .xterm-screen')?.getBoundingClientRect()
  return { ok: !!screen, width: innerWidth, x: screen?.x, y: screen?.y }
}

/**
 * Saves the page as `name`, and keeps where the terminal was in it as `session.view`: measured before and after the
 * image, and taken again after a wait if the terminal moved in between, as it does when the chat's header gains or
 * loses a line, or was not there. Ends with the step: `signal` aborts the wait.
 */
async function shot(session, signal, name) {
  await delay(400, undefined, { signal })
  return waitFor(async () => {
    const before = await harness.page(session, view)
    const { data } = await session.page.call('Page.captureScreenshot', { format: 'png' })
    const after = await harness.page(session, view)
    session.lastProbe = { shot: name, before, after }
    if (!before.ok || JSON.stringify(before) !== JSON.stringify(after)) return null
    writeFileSync(join(session.out, name), Buffer.from(data, 'base64'))
    session.view = after
    return name
  }, signal)
}

/**
 * Where the shell's lines put each detail, as the row, first column and number of cells of its cover: the home folder,
 * the email, the key and the name in the second command line as the shell echoes it, then the key and the name printed.
 */
function expectedPlaces(home) {
  const [command, between] = WINDOWS ? ['> "key ', '"; "by '] : ['> echo key ', '; echo by ']
  return [
    [0, 'home '.length, home.length],
    [1, 'mail '.length, 'you@example.com'.length],
    [2, command.length, KEY.length],
    [2, command.length + KEY.length + between.length, 'sam'.length],
    [3, 'key '.length, KEY.length],
    [4, 'by '.length, 'sam'.length]
  ]
}

/**
 * The covers once they are exactly the expected ones, each at its place, and the page holds no other cover element,
 * shown or hidden; null until then. The second is the email's, whose width gives a cell's: were it another's, the
 * places would not match.
 */
async function expectedCovers(session) {
  const found = await harness.page(session, covers, -1)
  const expected = expectedPlaces(session.env.HOME)
  const cell = { width: found.rects[1]?.width / 'you@example.com'.length, height: found.rects[1]?.height }
  const places = found.rects.map(({ x, y, width }) => [Math.round(y / cell.height), Math.round(x / cell.width), Math.round(width / cell.width)])
  session.lastProbe = { expected, places, rects: found.rects, elements: found.elements }
  return JSON.stringify(places) === JSON.stringify(expected) && found.elements === expected.length ? { rects: found.rects, places, cell } : null
}

/** The cells of the emails on the alternate screen, as row, first column and number of cells: `rows` holds each row's number, or null. */
const emailPlaces = (rows) => rows.flatMap((number, row) => (number === null ? [] : [[row, `${number} `.length, `mail${number}@ex.com`.length]]))

const rectOf = ([row, column, width], cell) => ({ x: column * cell.width, y: row * cell.height, width: width * cell.width, height: cell.height })

/**
 * The rectangles of `places` once the page holds a cover element for each and no other, every one shown and within a
 * pixel of its cells; null until then.
 */
async function coversAt(session, cell, places) {
  const found = await harness.page(session, covers, places.length)
  const expected = places.map((place) => rectOf(place, cell))
  session.lastProbe = { expected, ...found }
  const within = (rect, index) => ['x', 'y', 'width', 'height'].every((side) => Math.abs(rect[side] - expected[index][side]) <= 1)
  return found.ok && found.rects.every(within) ? expected : null
}

/**
 * Saves the alternate screen as `name` once its covers lie exactly over the emails of `rows`: each must be exactly one
 * color in the image, and the number before each must show as letters, which shows the cells are the right ones.
 */
async function shotOfEmails(session, signal, cell, { name, rows }) {
  const emails = await waitFor(() => coversAt(session, cell, emailPlaces(rows)), signal)
  await shot(session, signal, name)
  assertDrawn(session, name, emails, true)
  assertDrawn(session, name, emailPlaces(rows).map(([row, column]) => rectOf([row, 0, column - 1], cell)), false)
  return emails
}

/**
 * The cursor on a covered cell of the alternate screen, as a red block: the page is told it has the focus, as xterm
 * draws an outline in a window without it. The cover's element lies over the cell, so the cell must be exactly the
 * cover's color. A click on the cover then reveals the email, and the cell shows the cursor; Esc covers it again.
 * Answers the image's name, and the cell's color under the cover and revealed.
 */
async function cursorOnCover(session, signal, cell, file) {
  const [cursor, rest] = [rectOf([1, '1 '.length, 1], cell), rectOf([1, '1 m'.length, 'ail1@ex.com'.length], cell)]
  await session.page.call('Emulation.setFocusEmulationEnabled', { enabled: true })
  const started = Date.now()
  await typeLine(session, CURSOR_HOLD.line)
  const name = await shot(session, signal, `${file}-cursor.png`)
  assertDrawn(session, name, [cursor, rest], true)
  const colors = { covered: colorsIn(session, name, [cursor])[0], cover: colorsIn(session, name, [rest])[0] }
  if (colors.covered !== colors.cover) throw new Error(`${name}: the cursor's cell is ${colors.covered} under a cover of ${colors.cover}.`)
  await click(session, onPage(session, rest))
  await harness.until(session, signal, covers, REDRAWN.length - 1)
  const revealed = await shot(session, signal, `${file}-cursor-revealed.png`)
  assertDrawn(session, revealed, [rest], false)
  colors.revealed = colorsIn(session, revealed, [cursor])[0]
  if (colors.revealed === colors.cover) throw new Error(`${revealed}: the revealed cell shows no cursor: it is ${colors.revealed}, as the cover was.`)
  await key(session, 'Escape', 27)
  await harness.until(session, signal, covers, REDRAWN.length)
  await session.page.call('Emulation.setFocusEmulationEnabled', { enabled: false })
  // The shell reads the next line once its wait is over.
  await delay(Math.max(CURSOR_HOLD.ms - (Date.now() - started), 0) + 500, undefined, { signal })
  return { files: [name, revealed], colors }
}

/** Has the shell draw the alternate screen again in part, and waits out the pause in the middle of it. */
async function redraw(session, signal) {
  await typeLine(session, REDRAW)
  await delay(WINDOWS ? 6_000 : 4_000, undefined, { signal })
}

/**
 * The alternate screen after a partial redraw: xterm hides a cover's element on this screen, and the covers show it
 * again. Then the cursor is put on a covered cell. Answers the images' names, the colors of the covers and of the
 * cursor's cell; `file` names the images, and `inLight` says the ground must be Light's.
 */
async function redrawn(session, signal, cell, { file, inLight }) {
  await redraw(session, signal)
  const name = `${file}-redrawn.png`
  const emails = await shotOfEmails(session, signal, cell, { name, rows: REDRAWN })
  if (inLight) assertLightGround(session, name, cell)
  const cursor = await cursorOnCover(session, signal, cell, file)
  await typeLine(session, LEAVE)
  return { files: [name, ...cursor.files], colors: colorsIn(session, name, emails), cursorCell: cursor.colors }
}

/** Saves `change` to the Appearance settings and reloads the page, which reads them as it starts; the shell runs on in main. */
async function reloadWith(session, signal, change) {
  await harness.until(session, signal, saveAppearance, change)
  await session.page.call('Page.reload')
  await delay(1_000, undefined, { signal })
  await harness.until(session, signal, wears, change.theme ?? 'mechanicus')
  await harness.until(session, signal, openChat, SHELL_CHAT)
}

/** Has the shell print its lines on a cleared screen; answers the covers once they are exactly the six expected ones. */
async function printed(session, signal) {
  for (const line of SHELL_LINES) await typeLine(session, line)
  // Each at its place: one that is missing, or one too many, fails the step at its deadline.
  return waitFor(() => expectedCovers(session), signal)
}

async function terminal(session, signal) {
  await harness.until(session, signal, createShellChat, session.folderPath, AGENT_ID, SHELL_CHAT)
  await reloadWith(session, signal, { privateDetails: true })
  await delay(WINDOWS ? 4_000 : 1_000, undefined, { signal })
  const on = await printed(session, signal)
  const files = [await shot(session, signal, 'terminal-on.png')]
  assertDrawn(session, 'terminal-on.png', on.rects, true)
  await click(session, onPage(session, on.rects[1]))
  const revealed = await harness.until(session, signal, covers, on.rects.length - 1)
  files.push(await shot(session, signal, 'terminal-revealed.png'))
  assertDrawn(session, 'terminal-revealed.png', [on.rects[1]], false)
  assertDrawn(session, 'terminal-revealed.png', revealed.rects, true)
  await key(session, 'Escape', 27)
  await harness.until(session, signal, covers, on.rects.length)
  files.push(await shot(session, signal, 'terminal-hidden-again.png'))
  assertDrawn(session, 'terminal-hidden-again.png', on.rects, true)
  files.push(...(await redrawn(session, signal, on.cell, { file: 'terminal-alternate', inLight: false })).files)
  await reloadWith(session, signal, { privateDetails: false })
  await delay(1_000, undefined, { signal })
  await harness.until(session, signal, covers, 0)
  files.push(await shot(session, signal, 'terminal-off.png'))
  assertDrawn(session, 'terminal-off.png', on.rects, false)
  return { on: on.rects, places: on.places, revealed: revealed.rects, files }
}

/**
 * The same shell in Light with the mode on: the six covers on the normal screen, the emails on the alternate screen
 * after the redraw, and the same cells readable once the mode is off. Answers the colors each image shows.
 */
async function terminalInLight(session, signal) {
  await reloadWith(session, signal, { privateDetails: true, theme: 'light' })
  const on = await printed(session, signal)
  const files = [await shot(session, signal, 'terminal-light-on.png')]
  assertDrawn(session, 'terminal-light-on.png', on.rects, true)
  const ground = assertLightGround(session, 'terminal-light-on.png', on.cell)
  const covered = colorsIn(session, 'terminal-light-on.png', on.rects)
  const alternate = await redrawn(session, signal, on.cell, { file: 'terminal-light-alternate', inLight: true })
  files.push(...alternate.files)
  await reloadWith(session, signal, { privateDetails: false, theme: 'light' })
  await delay(1_000, undefined, { signal })
  await harness.until(session, signal, covers, 0)
  files.push(await shot(session, signal, 'terminal-light-off.png'))
  assertDrawn(session, 'terminal-light-off.png', on.rects, false)
  return { places: on.places, colors: { ground, covers: covered, alternateCovers: alternate.colors, cursorCell: alternate.cursorCell }, files }
}

function screenWidth(_h, other) {
  const width = document.querySelector('section.terminal-pane [data-testid="terminal-host"] .xterm-screen')?.getBoundingClientRect().width
  return { ok: width !== undefined && width !== other, width }
}

/** Presses the key of "Toggle private details" as the app ships it: Alt and Cmd with P on macOS, Ctrl and Alt with P elsewhere. */
async function toggleMode(session) {
  const [alt, ctrl, cmd] = [1, 2, 4]
  const modifiers = process.platform === 'darwin' ? alt | cmd : ctrl | alt
  for (const type of ['rawKeyDown', 'keyUp']) await session.page.call('Input.dispatchKeyEvent', { type, key: 'p', code: 'KeyP', windowsVirtualKeyCode: 80, modifiers })
}

/**
 * Makes the page narrower, which narrows the pane and its terminal, checks the covers with `check`, and makes it as
 * wide as it was. The page's size is set through DevTools: the window cannot be narrower than it is here.
 */
async function narrowed(session, signal, check) {
  const { width } = await harness.until(session, signal, screenWidth, -1)
  await session.page.call('Emulation.setDeviceMetricsOverride', { width: WINDOW.width - 140, height: WINDOW.height, deviceScaleFactor: 0, mobile: false })
  const narrow = await harness.until(session, signal, screenWidth, width)
  if (narrow.width >= width) throw new Error(`The terminal is ${narrow.width} px wide in a narrower page, and was ${width}.`)
  await check('narrowed')
  await session.page.call('Emulation.clearDeviceMetricsOverride')
  await harness.until(session, signal, screenWidth, narrow.width)
  await check('widened')
}

/**
 * The alternate screen in Light as a full-screen program changes it, with the mode on: after each change the page must
 * hold a cover element exactly over each email, shown, and no other. Then the mode is turned off with its key, which
 * must leave no element at all and the emails readable, and on again; and the normal screen is shown again, which
 * must hold exactly its own six covers.
 */
async function alternateChanges(session, signal) {
  await reloadWith(session, signal, { privateDetails: true, theme: 'light' })
  const { cell } = await printed(session, signal)
  let rows = CHANGED
  const files = []
  const check = async (state) => {
    files.push(`alternate-${state}.png`)
    return shotOfEmails(session, signal, cell, { name: files.at(-1), rows })
  }
  await typeLine(session, ENTER)
  await check('entered')
  for (const [state, sequence, change] of CHANGES) {
    await typeLine(session, written(sequence + PARK))
    rows = change(rows)
    await check(state)
  }
  await narrowed(session, signal, check)
  await toggleMode(session)
  await harness.until(session, signal, covers, 0)
  files.push(await shot(session, signal, 'alternate-mode-off.png'))
  assertDrawn(session, 'alternate-mode-off.png', emailPlaces(rows).map((place) => rectOf(place, cell)), false)
  await toggleMode(session)
  await check('mode-on-again')
  await typeLine(session, LEAVE)
  await printed(session, signal)
  return { rows, files }
}

async function rename(_h, folder, chatId, title) {
  const renamed = await window.dm.chats.rename({ folder, chatId, title })
  return { ok: renamed.ok, error: renamed.error?.message }
}

const eventsIn = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])

/** The registry keys of the isolated app's id: the one that makes it known to Windows, and the settings Windows then keeps. */
const appIdKeys = (id) => [`HKCU\\Software\\Classes\\AppUserModelId\\${id}`, `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings\\${id}`]

/** Makes the isolated app's id known to Windows, as the installer's shortcut does for the installed app's. */
async function registerAppId(log) {
  const { id } = eventsIn(log).find(({ event }) => event === 'appUserModelId')
  await run('reg.exe', ['add', appIdKeys(id)[0], '/v', 'DisplayName', '/d', 'Dark Mechanicus', '/f'])
  return id
}

async function unregisterAppId(id) {
  // Windows keeps settings only for an id that notified, so that key may not exist.
  for (const key of appIdKeys(id)) await run('reg.exe', ['delete', key, '/f']).catch(() => {})
}

/** Starts watching for the notification before it is asked for (PowerShell starts slowly), and answers once it watches. */
async function watchWindows(session, screens, signal) {
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(SCRIPTS, 'drawn-notification.ps1')]
  const programs = join(session.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  const child = spawn('powershell.exe', [...args, '-AppPid', session.child.pid, '-Title', SHOWN.title, '-Body', SHOWN.body, '-Screens', screens, '-IsolatedPrograms', programs], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal })
  let stderr = ''
  // The step's end stops a watch that still runs, which reports it as an error.
  child.on('error', (error) => { stderr += error.message })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async () => {
    const { value, done } = await lines.next()
    if (done) throw new Error(`The notification watch ended early: ${stderr.trim()}`)
    return JSON.parse(value)
  }
  await next()
  return next
}

const letters = (text) => text.toLowerCase().replace(/[^a-z]/g, '')

/** Takes the screens first, since reading them outlasts the banner, then looks for the first that shows the notification. */
async function watchMac(screens, signal) {
  const names = Array.from({ length: MAC_SCREENS }, (_, index) => `${String(index).padStart(2, '0')}.png`)
  for (const name of names) {
    await run('/usr/sbin/screencapture', ['-x', join(screens, name)], { signal })
    await delay(500, undefined, { signal })
  }
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', join(SCRIPTS, 'screen-text.jxa'), ...names.map((name) => join(screens, name))], { signal })
  const read = JSON.parse(stdout)
  const shown = read.findIndex((lines) => Object.values(SHOWN).every((text) => letters(lines.join('')).includes(letters(text))))
  return shown >= 0 ? { drawn: true, screen: names[shown], lines: read[shown] } : { drawn: false, lines: read }
}

/** Raises the approval notification of the chat named with an email, with the mode on. */
async function notification(session, signal, { log, show }) {
  await harness.until(session, signal, saveAppearance, { privateDetails: true, theme: 'mechanicus' })
  await session.page.call('Page.reload')
  await delay(1_000, undefined, { signal })
  // The reload dropped the harness's page helpers.
  await harness.page(session, harness.installHelpers)
  await session.page.call('Runtime.evaluate', { expression: `Object.assign(window.__e2e, { turnEnded: ${turnEnded.toString()}, replyAfter: ${replyAfter.toString()} })` })
  const chat = await harness.openFolderChat(session, signal, 'hello first')
  await harness.until(session, signal, rename, session.folderPath, chat.id, EMAIL_CHAT)
  const screens = join(session.root, 'screens')
  mkdirSync(screens)
  const watch = show && WINDOWS ? await watchWindows(session, screens, signal) : () => watchMac(screens, signal)
  await harness.until(session, signal, harness.composeAndSend, chat.id, '[approval]')
  const on = await waitFor(() => {
    const events = eventsIn(log)
    session.lastProbe = { events }
    const leaked = events.find(({ title, body }) => `${title}\n${body}`.includes(EMAIL))
    if (leaked) throw new Error(`A notification still holds the email: ${JSON.stringify({ title: leaked.title, body: leaked.body })}`)
    return events.find(({ title, body }) => title === SHOWN.title && body === SHOWN.body)
  }, signal)
  if (!show) return { on }
  const screen = await watch()
  const events = eventsIn(log)
  session.lastProbe = { events, screen }
  if (JSON.stringify(screen).includes(EMAIL)) throw new Error(`The screen still shows the email: ${JSON.stringify(screen)}`)
  const reported = events.filter((entry) => entry.notification === on.notification).map(({ event }) => event)
  if (!screen.drawn || !reported.includes('show') || reported.includes('failed')) {
    cpSync(screens, join(session.out, 'notification-missing'), { recursive: true })
    throw new Error(`The system did not draw the notification: Electron reported ${reported.slice(1).join(', ') || 'nothing'}, and it was ${screen.drawn ? '' : 'not '}found on the screen.`)
  }
  copyFileSync(join(screens, screen.screen), join(session.out, 'notification-on.png'))
  return { on, events, screen, files: ['notification-on.png'] }
}

async function main(argv) {
  if (!argv.includes('--out')) throw new Error('Usage: node scripts/capture-private-details.mjs --out <dir> [--show-notification]')
  const out = resolve(argv[argv.indexOf('--out') + 1])
  const show = argv.includes('--show-notification')
  mkdirSync(out, { recursive: true })
  const session = harness.createSession(out, null)
  const log = join(session.root, 'notifications.jsonl')
  const steps = []
  let appId = null
  const step = async (name, task, deadlineMs = 60_000) => {
    if (steps.every(({ ok }) => ok)) steps.push(await runStep(name, task, { deadlineMs, onFailure: async () => ({ lastProbe: session.lastProbe, stderr: session.stderr.slice(-2_000) }) }))
  }
  try {
    await step('setup', async () => {
      await harness.setup(session)
      addShellAgent(session)
      writeFileSync(session.wrapper, prelude(log, show) + readFileSync(session.wrapper, 'utf8'))
    })
    await step('app ready', (signal) => harness.appReady(session, signal, WINDOW))
    if (show && WINDOWS) await step('register the app id', async () => { appId = await registerAppId(log); return { appId } })
    await step('terminal', (signal) => terminal(session, signal))
    await step('terminal in Light', (signal) => terminalInLight(session, signal))
    await step('alternate screen changes', (signal) => alternateChanges(session, signal))
    await step('notification', (signal) => notification(session, signal, { log, show }), 240_000)
    if (harness.isRunning(session.child)) steps.push(await runStep('quit', (signal) => harness.quit(session, signal), { deadlineMs: 30_000 }))
  } finally {
    harness.forceKill(session.child)
    harness.closeSocket(session)
    harness.stopDialogHelper(session)
    if (appId !== null) await unregisterAppId(appId)
    harness.removeIsolatedState(session)
  }
  writeFileSync(join(out, 'observations.json'), `${JSON.stringify({ platform: process.platform, steps }, null, 2)}\n`)
  console.log(JSON.stringify(steps, null, 2))
  process.exitCode = steps.every(({ ok }) => ok) ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main(process.argv.slice(2))
