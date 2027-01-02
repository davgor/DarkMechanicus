/**
 * Captures private-details mode in a chat terminal and in an OS notification, from the built app (`npm run build`
 * first) in `e2e-agent-chat.mjs`'s isolated profile, with a made-up person (`sam`):
 *
 *   node scripts/capture-private-details.mjs --out <dir> [--show-notification]
 *
 * A custom agent runs the system's own shell (zsh, or PowerShell on Windows) as a chat. The shell prints its home folder, an
 * email, a key and the user name; the terminal is captured with the mode on, after a click revealed the email, after
 * Esc, and with the mode off. Then a chat named with an email asks for an approval, and what the app handed the
 * system's notification is written to `observations.json`.
 *
 * `--show-notification` also lets the system draw the notification and captures the whole screen: use it only where the
 * screen shows nothing private, such as a CI runner. Without it nothing leaves the app's window.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { desktopLiveHarness as harness, replyAfter, runStep, turnEnded, waitFor } from './e2e-agent-chat.mjs'

const WINDOWS = process.platform === 'win32'
const AGENT_ID = 'cu_01k00000000000000000000000'
const SHELL_CHAT = 'Shell'
const EMAIL_CHAT = 'Fix sam@ex.com login'
const KEY = `ghp_${'a1B2'.repeat(6)}`
const SHELL = WINDOWS
  ? { file: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo', '-NoProfile', '-NoExit', '-Command', 'function prompt { "> " }'] }
  : { file: '/bin/zsh', args: ['-f', '-i'] }
const SHELL_LINES = WINDOWS
  ? ['Clear-Host; "home $HOME"; "mail you@example.com"', `"key ${KEY}"; "by sam"`]
  : ["PROMPT='> '; clear; echo home $HOME; echo mail you@example.com", `echo key ${KEY}; echo by sam`]

/** Run in main before the app's own code: the made-up account, and a record of every notification shown. */
function prelude(log, show) {
  return [
    `const os = require('node:os'), userInfo = os.userInfo`,
    `os.userInfo = (options) => ({ ...userInfo(options), username: 'sam' })`,
    `const { Notification } = require('electron'), showNative = Notification.prototype.show`,
    `Notification.prototype.show = function () {`,
    `  require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ title: this.title, body: this.body }) + '\\n')`,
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

async function switchMode(_h, on) {
  const { data } = await window.dm.settings.getAppearance()
  const saved = await window.dm.settings.setAppearance({ ...data, privateDetails: on })
  return { ok: saved.ok, error: saved.error?.message }
}

/** The covers xterm drew, in page pixels. */
function covers(_h, count) {
  const shown = [...document.querySelectorAll('.xterm-decoration')].filter((element) => element.style.display !== 'none')
  const rects = shown.map((element) => element.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x, y, width, height })).sort((a, b) => a.y - b.y)
  return { ok: rects.length === count, rects }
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

async function shot(session, name) {
  await delay(400)
  const { data } = await session.page.call('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(session.out, name), Buffer.from(data, 'base64'))
  return name
}

/** Saves the switch and reloads the page, which reads it as it starts; the shell runs on in main. */
async function reloadWith(session, signal, on) {
  await harness.until(session, signal, switchMode, on)
  await session.page.call('Page.reload')
  await delay(1_000, undefined, { signal })
  await harness.until(session, signal, openChat, SHELL_CHAT)
}

async function terminal(session, signal) {
  await harness.until(session, signal, createShellChat, session.folderPath, AGENT_ID, SHELL_CHAT)
  await reloadWith(session, signal, true)
  await delay(WINDOWS ? 4_000 : 1_000, undefined, { signal })
  for (const line of SHELL_LINES) await typeLine(session, line)
  // The home folder, the email, the key and the name as printed; the second command line echoes the last two.
  const on = await waitFor(async () => {
    const found = await harness.page(session, covers, -1)
    session.lastProbe = found
    return found.rects.length >= 4 && found
  }, signal)
  const files = [await shot(session, 'terminal-on.png')]
  await click(session, on.rects[1])
  const revealed = await harness.until(session, signal, covers, on.rects.length - 1)
  files.push(await shot(session, 'terminal-revealed.png'))
  await key(session, 'Escape', 27)
  await harness.until(session, signal, covers, on.rects.length)
  files.push(await shot(session, 'terminal-hidden-again.png'))
  await reloadWith(session, signal, false)
  await delay(1_000, undefined, { signal })
  await harness.until(session, signal, covers, 0)
  files.push(await shot(session, 'terminal-off.png'))
  return { on: on.rects, revealed: revealed.rects, files }
}

async function rename(_h, folder, chatId, title) {
  const renamed = await window.dm.chats.rename({ folder, chatId, title })
  return { ok: renamed.ok, error: renamed.error?.message }
}

function captureScreen(file) {
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${file.replaceAll("'", "''")}')`
  const result = WINDOWS
    ? spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', windowsHide: true })
    : spawnSync('/usr/sbin/screencapture', ['-x', file], { encoding: 'utf8' })
  if (result.status !== 0 || !existsSync(file)) throw new Error(`The screen could not be captured: ${result.stderr}`)
}

const notificationsIn = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])

/** Raises the approval notification of the chat named with an email, with the mode on. */
async function notification(session, signal, { log, show }) {
  await harness.until(session, signal, switchMode, true)
  await session.page.call('Page.reload')
  await delay(1_000, undefined, { signal })
  // The reload dropped the harness's page helpers.
  await harness.page(session, harness.installHelpers)
  await session.page.call('Runtime.evaluate', { expression: `Object.assign(window.__e2e, { turnEnded: ${turnEnded.toString()}, replyAfter: ${replyAfter.toString()} })` })
  const chat = await harness.openFolderChat(session, signal, 'hello first')
  await harness.until(session, signal, rename, session.folderPath, chat.id, EMAIL_CHAT)
  await harness.until(session, signal, harness.composeAndSend, chat.id, '[approval]')
  const [on] = await waitFor(() => { const shown = notificationsIn(log); return shown.length > 0 && shown }, signal)
  if (!show) return { on }
  await delay(1_500, undefined, { signal })
  captureScreen(join(session.out, 'notification-on.png'))
  return { on, files: ['notification-on.png'] }
}

async function main(argv) {
  if (!argv.includes('--out')) throw new Error('Usage: node scripts/capture-private-details.mjs --out <dir> [--show-notification]')
  const out = resolve(argv[argv.indexOf('--out') + 1])
  const show = argv.includes('--show-notification')
  mkdirSync(out, { recursive: true })
  const session = harness.createSession(out, null)
  const log = join(session.root, 'notifications.jsonl')
  const steps = []
  const step = async (name, run) => {
    if (steps.every(({ ok }) => ok)) steps.push(await runStep(name, run, { deadlineMs: 60_000, onFailure: async () => ({ lastProbe: session.lastProbe, stderr: session.stderr.slice(-2_000) }) }))
  }
  try {
    await step('setup', async () => {
      await harness.setup(session)
      addShellAgent(session)
      writeFileSync(session.wrapper, prelude(log, show) + readFileSync(session.wrapper, 'utf8'))
    })
    await step('app ready', (signal) => harness.appReady(session, signal))
    await step('terminal', (signal) => terminal(session, signal))
    await step('notification', (signal) => notification(session, signal, { log, show }))
    if (harness.isRunning(session.child)) steps.push(await runStep('quit', (signal) => harness.quit(session, signal), { deadlineMs: 30_000 }))
  } finally {
    harness.forceKill(session.child)
    harness.closeSocket(session)
    harness.stopDialogHelper(session)
    harness.removeIsolatedState(session)
  }
  writeFileSync(join(out, 'observations.json'), `${JSON.stringify({ platform: process.platform, steps }, null, 2)}\n`)
  console.log(JSON.stringify(steps, null, 2))
  process.exitCode = steps.every(({ ok }) => ok) ? 0 : 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main(process.argv.slice(2))
