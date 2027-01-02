/**
 * DM-1388: drives an installed Windows release through Settings → Usage on a CI runner, with the repo's fake CLIs.
 *
 *   node scripts/usage-installed.mjs install --version 0.139.0 --out <dir>
 *   node scripts/usage-installed.mjs upgrade-before|upgrade-after --exe <exe> --profile <dir> --out <dir>
 *   node scripts/usage-installed.mjs usage [--exe <exe>] --out <dir>
 *
 * `install` downloads the published installer, checks its sha512 against the release's `latest.yml`, installs it
 * silently and records what Windows then reports. `upgrade-before` has the older release make its own database and save
 * one setting, and `upgrade-after` opens that profile with the newer one. `usage` runs the checks; without `--exe` it
 * rehearses them on the built sources. Every usage row comes from the app reading a fake's stream or session files.
 * Each step runs once under a fixed deadline. Writes `<out>/<command>.json`; exits 1 unless every step passed.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { pngSize, runStep, usageHarness as h, verdict, waitFor } from './e2e-agent-chat.mjs'

const RELEASES = 'https://github.com/davgor/DarkMechanicus/releases/download'
/** Taller than the runner's desktop, so the page is emulated at this size; one image then holds the whole section. */
const VIEW = { width: 1440, height: 1600 }
/** The fake `omp usage` report is this old, so its windows show an age. */
const REPORT_AGE_MS = 3 * 60 * 60_000
/** How long the restarted app is watched for a row its startup pass should not add. */
const STARTUP_WATCH_MS = 10_000
const CHAT = { codex: 'hello codex usage', claude: '[subagent] hello claude usage', omp: 'hello omp usage' }

const check = (ok, message, detail) => { if (!ok) throw new Error(`${message}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`) }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] ?? 0), 0)

// ---- install ----

/** Runs `script` in Windows PowerShell, without the module path of the PowerShell 7 a CI step runs in: its modules do not load here. */
function powershell(script, extra = {}) {
  const inherited = Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH')
  const env = { ...Object.fromEntries(inherited), ...extra }
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, env })
  check(run.status === 0, 'PowerShell failed', run.stderr)
  return run.stdout.trim()
}

async function download(url) {
  const response = await fetch(url)
  check(response.ok, `GET ${url} answered ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

const UNINSTALL_ENTRIES = `
$roots = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
$found = @(Get-ItemProperty $roots -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'DarkMechanicus*' } | Select-Object DisplayName, DisplayVersion, Publisher, DisplayIcon, UninstallString, PSPath)
ConvertTo-Json -InputObject $found -Compress`
const EXE_FACTS = `
$item = Get-Item $env:CHECK_EXE
ConvertTo-Json -Compress @{ path = $item.FullName; bytes = $item.Length; fileVersion = $item.VersionInfo.FileVersion; productVersion = $item.VersionInfo.ProductVersion; signature = [string](Get-AuthenticodeSignature $item.FullName).Status }`

async function installRelease(version, out) {
  const name = `DarkMechanicus-Setup-${version}.exe`
  const manifest = (await download(`${RELEASES}/v${version}/latest.yml`)).toString('utf8')
  const expected = /^sha512: (\S+)$/m.exec(manifest)?.[1]
  const bytes = await download(`${RELEASES}/v${version}/${name}`)
  const sha512 = createHash('sha512').update(bytes).digest('base64')
  check(manifest.includes(`version: ${version}`) && sha512 === expected, `${name} does not match latest.yml`, { sha512, expected })
  const installer = join(mkdtempSync(join(process.env.RUNNER_TEMP, 'dm-setup-')), name)
  writeFileSync(installer, bytes)
  const started = Date.now()
  const run = spawnSync(installer, ['/S'], { windowsHide: true })
  check(run.status === 0, `${name} /S exited ${run.status}`)
  const entries = JSON.parse(powershell(UNINSTALL_ENTRIES))
  check(entries.length === 1 && entries[0].DisplayVersion === version, 'The uninstall registry entry is not the one expected', entries)
  const exe = entries[0].DisplayIcon.replace(/,\d+$/, '').replaceAll('"', '')
  const facts = JSON.parse(powershell(EXE_FACTS, { CHECK_EXE: exe }))
  check(facts.fileVersion.startsWith(version), 'The installed exe has another version', facts)
  writeFileSync(join(out, 'exe.txt'), exe)
  return { installer: name, bytes: bytes.length, sha512, sha512Matches: true, installMs: Date.now() - started, registry: entries[0], exe: facts }
}

// ---- the app's own database, read from a copy ----

/** Reads a copy of `app.sqlite` (and its write-ahead log) with `read`; the app's own files are only ever copied. */
function readCopy(session, read) {
  const folder = mkdtempSync(join(session.root, 'db-copy-'))
  for (const name of ['app.sqlite', 'app.sqlite-wal']) {
    const file = join(session.userData, name)
    if (existsSync(file)) copyFileSync(file, join(folder, name))
  }
  const db = new DatabaseSync(join(folder, 'app.sqlite'))
  try {
    return read(db)
  } finally {
    db.close()
  }
}

const usageRows = (session) => readCopy(session, (db) => db.prepare('SELECT * FROM usage_events ORDER BY id').all().map((row) => ({ ...row })))
const meta = (session, key) => readCopy(session, (db) => JSON.parse(db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)?.value ?? 'null'))
const schemaOf = (session) => readCopy(session, (db) => db.prepare('PRAGMA user_version').get().user_version)

function usageLog(session) {
  const file = session.env.FAKE_AGENT_USAGE_LOG
  return existsSync(file) ? readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)) : []
}

// ---- page functions: serialized, so each uses only its parameters ----

async function recordsAre(_h, count) {
  const result = await window.dm.usage.summary({ period: '30d' })
  return { ok: result.ok && result.data.total.records >= count, records: result.ok ? result.data.total.records : null, error: result.ok ? null : result.error }
}

function settingsShown(_h) {
  if (!document.querySelector('section.settings .usage-settings')) {
    [...document.querySelectorAll('button.footer-link')].find((button) => button.textContent.trim() === 'Settings')?.click()
    return { ok: false }
  }
  document.getElementById('settings-usage').scrollIntoView({ block: 'start' })
  return { ok: document.querySelector('.usage-settings .usage-cards') !== null && document.querySelector('.usage-settings .usage-summary') !== null }
}

function choosePeriod(_h, period) {
  const select = document.querySelector('.usage-period select')
  if (select.value !== period) {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, period)
    select.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: false }
  }
  return { ok: document.querySelector('.usage-summary')?.getAttribute('aria-busy') === 'false' }
}

/** Chooses the unit and, from before the click on, counts the summary's reads (`aria-busy`) and keeps the page's time origin. */
async function chooseUnit(_h, label, saved) {
  const input = [...document.querySelectorAll('label.usage-unit')].find((entry) => entry.textContent.trim() === label)?.querySelector('input')
  if (!input || input.disabled) return { ok: false, found: !!input }
  if (!input.checked) {
    window.__usageReads = 0
    window.__usageWatch?.disconnect()
    window.__usageWatch = new MutationObserver((records) => { window.__usageReads += records.length })
    window.__usageWatch.observe(document.querySelector('.usage-summary'), { attributes: true, attributeFilter: ['aria-busy'] })
    input.click()
    return { ok: false }
  }
  const settings = await window.dm.settings.getAppearance()
  return { ok: settings.ok && settings.data.usageUnit === saved, saved: settings.ok ? settings.data.usageUnit : null, timeOrigin: performance.timeOrigin, reads: window.__usageReads ?? null }
}

/** Everything the Usage section shows, as text. */
function usageShown(_h) {
  const words = (root, selector) => root.querySelector(selector)?.textContent.trim() ?? null
  const root = document.querySelector('.usage-settings')
  const rows = (selector) => [...root.querySelectorAll(selector)].map((row) => ({ name: words(row, '.usage-name, .usage-link'), amount: words(row, '.usage-amount') }))
  return {
    ok: true, unit: [...root.querySelectorAll('label.usage-unit')].find((entry) => entry.querySelector('input').checked)?.textContent.trim(),
    empty: words(root, '.usage-summary .settings-empty'), heading: words(root, '.usage-summary .usage-heading'), total: words(root, '.usage-total'),
    categories: Object.fromEntries([...root.querySelectorAll('.usage-categories > div')].map((row) => [words(row, 'dt'), words(row, 'dd')])),
    folders: rows('.usage-folder > summary'), epics: rows('.usage-epics > li'), models: rows('.usage-list > li.usage-row:not(.usage-epics li)'),
    unavailable: [...root.querySelectorAll('.usage-summary > .usage-note')].map((note) => note.textContent),
    cards: [...root.querySelectorAll('.usage-cards > section')].map((card) => ({
      provider: words(card, '.usage-provider'), notes: [...card.querySelectorAll(':scope > .usage-note, .usage-account > .usage-note')].map((note) => note.textContent),
      meters: [...card.querySelectorAll('[role="meter"]')].map((meter) => ({ label: meter.getAttribute('aria-label'), text: meter.getAttribute('aria-valuetext'), reset: words(meter, '.usage-reset'), age: words(meter, '.usage-age') }))
    }))
  }
}

function openFolder(_h) {
  const details = document.querySelector('.usage-folder')
  details.open = true
  details.scrollIntoView({ block: 'center' })
  return { ok: details.open }
}

function focusMeter(_h) {
  const meter = document.querySelector('.usage-cards [role="meter"]')
  meter.scrollIntoView({ block: 'center' })
  meter.focus()
  return { ok: document.activeElement === meter && getComputedStyle(meter.querySelector('.usage-reset')).opacity === '1' }
}

async function transcriptOf(_h, folder, chatId) {
  const result = await window.dm.agentChat.snapshot({ folder, chatId })
  const section = document.getElementById(`agent-message-${chatId}`)?.closest('section.agent-chat')
  return { ok: result.ok && !!section, items: result.ok ? result.data.items : [], shown: section?.querySelector('.chat-transcript')?.textContent ?? '' }
}

function approvalAllowed(_h) {
  const button = [...document.querySelectorAll('section.agent-chat section.agent-prompt .agent-prompt-options button')].find((entry) => entry.textContent.trim() === 'Allow')
  button?.click()
  return { ok: !!button }
}

function focusTerminal(_h) {
  const input = document.querySelector('.terminal-host .xterm-helper-textarea')
  input?.focus()
  return { ok: !!input && document.activeElement === input }
}

/** The folder's own page, which opens no chat at the next start. */
function folderHome(_h, name) {
  const main = [...document.querySelectorAll('button.folder-main')].find((button) => button.querySelector('.folder-name')?.textContent === name)
  main?.click()
  return { ok: !!main }
}

function epicShown(_h, title) {
  const epic = document.querySelector('section.ew[aria-label="Epic workspace"]')
  return { ok: !!epic && epic.textContent.includes(title) }
}

function chipShown(_h) {
  const label = document.querySelector('.app-version-label')
  return { ok: !!label, text: label?.textContent ?? null, label: label?.getAttribute('aria-label') ?? null }
}

// ---- steps ----

async function shot(session, name) {
  const taken = await h.capture(session, name, VIEW)
  const bytes = readFileSync(join(session.out, name))
  return { ...taken, realSize: pngSize(bytes), bytes: bytes.length }
}

async function usagePage(session, signal) {
  await h.until(session, signal, settingsShown)
  return h.until(session, signal, usageShown)
}

/** The app ready with every fake signed in, then the page at VIEW (`appReady` leaves it at the chat steps' size). */
async function ready(session, signal) {
  const detail = await h.appReady(session, signal)
  await h.resizeWindow(session, signal, VIEW)
  return detail
}

/** a: the header's version and the program Windows says is running. */
async function versionShown(session, signal) {
  const header = await h.until(session, signal, chipShown)
  check(header.label === `Application version ${session.version}`, 'The header shows another version', header)
  const running = session.exe === null ? null : {
    execPath: await h.evaluateMain(session, 'process.execPath'), packaged: await h.evaluateMain(session, 'app.isPackaged'),
    userData: await h.evaluateMain(session, `app.getPath('userData')`), windowsPath: powershell(`(Get-Process -Id ${session.child.pid}).Path`), pid: session.child.pid
  }
  if (running !== null) check(running.windowsPath.toLowerCase() === session.exe.toLowerCase(), 'Another program is running', running)
  return { header, appVersion: session.version, running, screenshot: await shot(session, 'header.png') }
}

/** b: no row, and the screen says so. */
async function emptyState(session, signal) {
  const shown = await usagePage(session, signal)
  check(shown.empty?.startsWith('No usage recorded for'), 'The empty state is not shown', shown)
  const rows = usageRows(session)
  check(rows.length === 0, 'The ledger is not empty', rows)
  return { shown, rows: 0, screenshot: await shot(session, 'empty.png') }
}

async function folderChat(session, signal, agent) {
  await h.until(session, signal, h.folderDefault, session.folderPath, agent)
  const chat = await h.openFolderChat(session, signal, CHAT[agent])
  check(chat.agent === agent, `The chat runs ${chat.agent}, not ${agent}`)
  return chat
}

/** The rows of one chat once the ledger holds `count` in all. */
async function chatRows(session, signal, chat, count) {
  await h.until(session, signal, recordsAre, count)
  const rows = usageRows(session)
  check(rows.length === count, `The ledger holds ${rows.length} rows, not ${count}`, rows)
  return rows.filter((row) => row.chat_id === chat.id)
}

const TOTALS = { input_tokens: 'inputTokens', cached_input_tokens: 'cachedInputTokens', cache_write_tokens: 'cacheWriteInputTokens', output_tokens: 'outputTokens', reasoning_tokens: 'reasoningOutputTokens', total_tokens: 'totalTokens' }

/** c: two Codex turns, the second with an approval and two totals: the rows add up to the last total the fake sent. */
async function codexTurns(session, signal) {
  const chat = await folderChat(session, signal, 'codex')
  const text = '[approval] and once more'
  await h.until(session, signal, h.composeAndSend, chat.id, text)
  await h.until(session, signal, approvalAllowed)
  await h.until(session, signal, h.turnDone, session.folderPath, chat.id, { text })
  const totals = usageLog(session).filter((entry) => entry.kind === 'codex_total')
  const rows = await chatRows(session, signal, chat, totals.length)
  const recorded = Object.fromEntries(Object.entries(TOTALS).map(([column, field]) => [field, sum(rows, column)]))
  const last = totals.at(-1).total
  check(Object.values(TOTALS).every((field) => recorded[field] === last[field]), 'The rows do not add up to the last total', { recorded, last })
  check(rows.every((row) => row.folder === session.folderPath && row.epic_id === null && row.source === 'chat_stream'), 'A Codex row has another folder, epic or source', rows)
  const transcript = await h.until(session, signal, transcriptOf, session.folderPath, chat.id)
  const kinds = [...new Set(transcript.items.map((item) => item.kind))]
  const figures = totals.flatMap(({ total }) => [String(total.totalTokens), total.totalTokens.toLocaleString('en-US')])
  check(!kinds.some((kind) => /usage|token/i.test(kind)) && !figures.some((figure) => transcript.shown.includes(figure)), 'The transcript holds a usage item', kinds)
  return {
    totalsSent: totals.map(({ total }) => total.totalTokens), lastTotal: last, recorded, rows: rows.length, itemKinds: kinds,
    msFromTotalToRow: rows.map((row, index) => Date.parse(row.recorded_at) - totals[index].at), screenshot: await shot(session, 'codex-chat.png')
  }
}

const REQUEST_FIELDS = {
  claude: (usage) => [usage.input_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.output_tokens, usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens + usage.output_tokens],
  omp: (usage) => [usage.input, usage.cacheRead, usage.cacheWrite, usage.output, usage.totalTokens, usage.cost.total]
}

/** The rows are exactly the requests the fake wrote for the session: key, model, counts, and OMP's own cost. */
function assertRequests(session, rows, { host, sessionId, epicId = null }) {
  const requests = usageLog(session).filter((entry) => entry.kind === 'request' && entry.host === host && entry.sessionId === sessionId)
  const expected = requests.map(({ thread, key, model, usage }) => [`${host}:${sessionId}:${thread}:${key}`, model, ...REQUEST_FIELDS[host](usage)])
  const stored = rows.map((row) => [row.dedupe_key, row.model, row.input_tokens, row.cached_input_tokens, row.cache_write_tokens, row.output_tokens, row.total_tokens, ...(host === 'omp' ? [row.cost_usd] : [])])
  const byKey = (list) => [...list].sort((a, b) => a[0].localeCompare(b[0]))
  check(expected.length > 0 && same(byKey(stored), byKey(expected)), 'The rows are not the requests written', { stored, expected })
  check(rows.every((row) => row.folder === session.folderPath && row.epic_id === epicId), 'A row has another folder or epic', rows)
  const threads = {}
  for (const { thread } of requests) threads[thread] = (threads[thread] ?? 0) + 1
  return { requests: requests.length, rows: rows.length, threads, tokens: sum(rows, 'total_tokens'), usd: sum(rows, 'cost_usd'), costSources: [...new Set(rows.map((row) => row.cost_source))] }
}

const turnEnds = (session, sessionId) => usageLog(session).filter((entry) => entry.kind === 'turn_end' && entry.sessionId === sessionId).map((entry) => entry.at)
const lastRecorded = (rows) => Math.max(...rows.map((row) => Date.parse(row.recorded_at)))

/** d: a Claude turn with a subagent, then a second turn, whose collection reads the whole session again. */
async function claudeTurns(session, signal) {
  const before = usageRows(session).length
  const chat = await folderChat(session, signal, 'claude')
  const firstRows = await chatRows(session, signal, chat, before + 5)
  const first = assertRequests(session, firstRows, { host: 'claude', sessionId: chat.sessionId })
  const firstMs = lastRecorded(firstRows) - turnEnds(session, chat.sessionId).at(-1)
  await h.until(session, signal, h.composeAndSend, chat.id, 'hello again')
  await h.until(session, signal, h.turnDone, session.folderPath, chat.id, { text: 'hello again' })
  const rows = await chatRows(session, signal, chat, before + 6)
  check(same(rows.slice(0, 5), firstRows), 'The second collection changed an earlier row')
  return { first: { ...first, msFromTurnEndToRows: firstMs }, second: { ...assertRequests(session, rows, { host: 'claude', sessionId: chat.sessionId }), added: 1, msFromTurnEndToRow: lastRecorded(rows) - turnEnds(session, chat.sessionId).at(-1) }, screenshot: await shot(session, 'claude-chat.png') }
}

/** d: the epic's Lexmechanic, which runs on OMP: its rows name the epic. */
async function epicTurn(session, signal) {
  const before = usageRows(session).length
  await h.until(session, signal, h.clickEpic, h.EPIC_TITLE)
  await h.until(session, signal, h.agentToggle)
  await h.until(session, signal, h.clickSelector, 'section.eap .eap-empty .arc[data-role="planner"]')
  const { chat } = await h.until(session, signal, h.chatRecord, session.folderPath, { role: 'planner', epicId: session.epicId })
  check(chat.agent === 'omp', `The Lexmechanic runs ${chat.agent}, not omp`)
  await h.until(session, signal, h.turnDone, session.folderPath, chat.id, { text: 'Plan this Dark Mechanicus epic', prefix: true })
  const rows = await chatRows(session, signal, chat, before + 3)
  return { epicId: session.epicId, ...assertRequests(session, rows, { host: 'omp', sessionId: chat.sessionId, epicId: session.epicId }), msFromTurnEndToRows: lastRecorded(rows) - turnEnds(session, chat.sessionId).at(-1) }
}

async function typeLine(session, signal, text) {
  await h.until(session, signal, focusTerminal)
  await h.cdp(session, 'Input.insertText', { text })
  const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
  await h.cdp(session, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...key })
  await h.cdp(session, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key })
}

const terminalEntry = (session, signal, kind) => waitFor(() => usageLog(session).find((entry) => entry.kind === kind && entry.surface === 'terminal'), signal)

/** d: an OMP chat moved to its terminal, one turn with a subagent typed there, then `/exit`: the exit collects it. */
async function terminalTurn(session, signal) {
  const before = usageRows(session).length
  const chat = await folderChat(session, signal, 'omp')
  await chatRows(session, signal, chat, before + 3)
  session.chat = { chatId: chat.id, sessionId: chat.sessionId }
  await h.until(session, signal, h.clickButton, 'section.agent-chat header.agent-chat-header', 'Terminal')
  const terminal = await h.terminalShown(session, signal)
  await typeLine(session, signal, '[subagent] terminal turn')
  const turn = await terminalEntry(session, signal, 'turn_end')
  const beforeExit = usageRows(session).length
  const screenshot = await shot(session, 'omp-terminal.png')
  await typeLine(session, signal, '/exit')
  const exit = await terminalEntry(session, signal, 'exit')
  const rows = await chatRows(session, signal, chat, before + 7)
  return {
    terminal, rowsWhileRunning: beforeExit - before - 3, ...assertRequests(session, rows, { host: 'omp', sessionId: chat.sessionId }),
    msFromExitToRows: lastRecorded(rows) - exit.at, msFromTurnEndToRows: lastRecorded(rows) - turn.at, screenshot
  }
}

const SUMS = ['input_tokens', 'cached_input_tokens', 'cache_write_tokens', 'output_tokens', 'reasoning_tokens', 'total_tokens', 'cost_usd']
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** The 30-day sums read by SQLite itself from a copy, in all and by folder and epic, and by model. */
function sqlSums(session, firstDay) {
  const since = new Date(`${firstDay}T00:00:00`).toISOString()
  const columns = `COUNT(*) AS records, ${SUMS.map((name) => `SUM(${name}) AS ${name}`).join(', ')}`
  return readCopy(session, (db) => {
    const all = (group) => db.prepare(`SELECT ${group === '' ? '' : `${group}, `}${columns} FROM usage_events WHERE at >= ? ${group === '' ? '' : `GROUP BY ${group}`}`).all(since).map((row) => ({ ...row }))
    return { since, total: all('')[0], epics: all('folder, epic_id'), models: all('host, model') }
  })
}

/** Whether an amount of the app's summary is the SQL row: the counts exactly, the dollars to a millionth. */
function amountIs(amount, row) {
  const { tokens } = amount
  const counts = [tokens.input, tokens.cachedInput, tokens.cacheWrite, tokens.output, tokens.reasoning, tokens.total].map(({ value }) => value)
  return amount.records === row.records && same(counts, SUMS.slice(0, 6).map((name) => row[name])) && Math.abs((amount.estimateUsd ?? 0) - (row.cost_usd ?? 0)) < 1e-6
}

/** e: the 30-day summary against SQLite, then both units on the same page. */
async function unitsAndSums(session, signal) {
  await usagePage(session, signal)
  await h.until(session, signal, choosePeriod, '30d')
  const { data } = await h.evaluate(session, `window.dm.usage.summary({ period: '30d' })`)
  const sql = sqlSums(session, data.firstDay)
  check(amountIs(data.total, sql.total), 'The 30-day total is not the SQLite sum', { summary: data.total, sql: sql.total })
  const epics = data.byFolder.flatMap(({ folder, byEpic }) => byEpic.map(({ epicId, amount }) => ({ folder, epicId, amount })))
  check(epics.length === sql.epics.length && epics.every((entry) => amountIs(entry.amount, sql.epics.find((row) => row.folder === entry.folder && row.epic_id === entry.epicId))), 'A folder or epic is not its SQLite sum')
  check(data.byModel.length === sql.models.length && data.byModel.every((entry) => amountIs(entry.amount, sql.models.find((row) => row.host === entry.host && row.model === entry.model))), 'A model is not its SQLite sum')
  const usd = await h.until(session, signal, usageShown)
  check(usd.unit === 'Estimated $' && usd.total === dollars.format(sql.total.cost_usd), 'The dollars shown are not the SQLite sum', { shown: usd.total, sql: sql.total.cost_usd })
  const usdShot = await shot(session, 'usage-dollars.png')
  const origin = await h.evaluate(session, 'performance.timeOrigin')
  const chosen = await h.until(session, signal, chooseUnit, 'Tokens', 'tokens')
  const tokens = await h.until(session, signal, usageShown)
  check(tokens.total === `${sql.total.total_tokens.toLocaleString('en-US')} tokens`, 'The tokens shown are not the SQLite sum', { shown: tokens.total, sql: sql.total.total_tokens })
  check(chosen.timeOrigin === origin && chosen.reads === 0, 'The switch reloaded or read again', chosen)
  return { sql, dollars: usd, tokens, switch: { reloaded: false, summaryReads: chosen.reads, savedUnit: chosen.saved }, screenshots: [usdShot, await shot(session, 'usage-tokens.png')] }
}

/** i: the folder opened to its epic, and the epic's link. */
async function folderToEpic(session, signal) {
  await usagePage(session, signal)
  await h.until(session, signal, openFolder)
  const shown = await h.until(session, signal, usageShown)
  check(same(shown.epics.map(({ name }) => name).sort(), ['Chats and cards', h.EPIC_TITLE].sort()), 'The folder does not open to its epic', shown.epics)
  const opened = await shot(session, 'folder-epic.png')
  await h.until(session, signal, h.clickSelector, '.usage-epics .usage-link')
  await h.until(session, signal, epicShown, h.EPIC_TITLE)
  return { epics: shown.epics, linkOpensEpic: true, screenshots: [opened, await shot(session, 'epic-from-usage.png')] }
}

const codexMeters = (shown) => shown.cards.flatMap((card) => card.meters).filter((meter) => meter.label.startsWith('Codex'))

/** f: before any chat, every window comes from the fake `omp usage` report, three hours old. */
async function reportMeters(session, signal) {
  const shown = await usagePage(session, signal)
  const meters = shown.cards.flatMap((card) => card.meters)
  check(meters.length === 3 && meters.every((meter) => meter.reset.startsWith('Resets ') && meter.age === 'as of 3h ago'), 'A meter lacks its reset or age', shown.cards)
  check(codexMeters(shown).length === 1, 'The Codex window does not show once', shown.cards)
  return { meters, screenshot: await shot(session, 'meters-report-only.png') }
}

/** f: after the Codex chat reported the same window live, it still shows once, now from the newer source; Refresh works. */
async function liveMeters(session, signal) {
  await usagePage(session, signal)
  await h.until(session, signal, h.clickSelector, 'button[aria-label="Refresh allowances"]')
  await h.until(session, signal, (_h) => ({ ok: document.querySelector('button[aria-label="Refresh allowances"]')?.disabled === false }))
  const stored = meta(session, 'usageAllowances').readings
  const shown = await h.until(session, signal, usageShown)
  const held = stored.flatMap(({ source, windows }) => windows.map(({ id }) => `${source} ${id}`))
  check(held.includes('omp_usage openai-codex:7d') && held.includes('codex_stream openai-codex:7d'), 'Two sources did not report the Codex window', held)
  check(codexMeters(shown).length === 1 && codexMeters(shown)[0].age === null, 'The Codex window does not show once from the live chat', shown.cards)
  await h.until(session, signal, focusMeter)
  return { held, cards: shown.cards, screenshot: await shot(session, 'meters.png') }
}

/** g: a quit and a start: the same rows, unit and readings, and the startup pass adds nothing. */
async function beforeRestart(session, signal) {
  await h.until(session, signal, h.folderDefault, session.folderPath, 'claude')
  await h.until(session, signal, folderHome, h.FOLDER_NAME)
  await usagePage(session, signal)
  const quit = await h.quit(session, signal)
  session.before = { rows: usageRows(session), readings: meta(session, 'usageAllowances').readings, appearance: meta(session, 'appearanceSettings') }
  return { ...quit, ...await h.fakeProcessesExited(session, signal), rows: session.before.rows.length, unit: session.before.appearance.usageUnit }
}

async function afterRestart(session, signal) {
  await usagePage(session, signal)
  await h.until(session, signal, choosePeriod, '30d')
  await delay(STARTUP_WATCH_MS, undefined, { signal })
  const shown = await h.until(session, signal, usageShown)
  const now = { rows: usageRows(session), readings: meta(session, 'usageAllowances').readings, appearance: meta(session, 'appearanceSettings') }
  check(same(now.rows, session.before.rows), 'The rows changed over the restart', { before: session.before.rows.length, after: now.rows.length })
  check(shown.unit === 'Tokens' && now.appearance.usageUnit === 'tokens', 'The unit was not kept', shown.unit)
  const bySource = (readings) => [...readings].sort((a, b) => `${a.source}${a.provider}`.localeCompare(`${b.source}${b.provider}`))
  check(same(bySource(now.readings), bySource(session.before.readings)), 'The readings changed over the restart', { before: session.before.readings, after: now.readings })
  check(shown.total === `${sum(now.rows, 'total_tokens').toLocaleString('en-US')} tokens`, 'The total shown changed', shown.total)
  return { rows: now.rows.length, watchedMs: STARTUP_WATCH_MS, unit: shown.unit, total: shown.total, cards: shown.cards, screenshot: await shot(session, 'after-restart.png') }
}

const USAGE_STEPS = [
  ['setup', h.setup, 60_000],
  ['a app ready', ready, 90_000],
  ['a version', versionShown, 20_000],
  ['b empty', emptyState, 20_000],
  ['f meters from the report', reportMeters, 20_000],
  ['c codex turns', codexTurns, 45_000],
  ['d claude turn with a subagent', claudeTurns, 45_000],
  ['d epic turn', epicTurn, 45_000],
  ['d omp terminal turn', terminalTurn, 60_000],
  ['e units and sums', unitsAndSums, 30_000],
  ['f live meters', liveMeters, 30_000],
  ['i folder to epic', folderToEpic, 30_000],
  ['g quit', beforeRestart, 30_000],
  ['g relaunch', ready, 60_000],
  ['g kept', afterRestart, 40_000],
  ['quit', h.quit, 20_000]
]

// ---- upgrade ----

async function plainLaunch(session, signal) {
  await h.launch(session, signal)
  await h.attach(session, signal)
  const header = await h.until(session, signal, chipShown)
  await h.page(session, h.installHelpers)
  await h.resizeWindow(session, signal, VIEW)
  return { header, version: session.version, execPath: await h.evaluateMain(session, 'process.execPath') }
}

/** h: the older release makes its database and saves one setting that is not the default. */
async function saveGradient(session, signal) {
  const { saved } = await h.until(session, signal, h.chooseBackdrop, 'Gradient', 'gradient')
  return { saved, screenshot: await shot(session, 'upgrade-before.png') }
}

async function readGradient(session, signal) {
  const settings = await h.evaluate(session, 'window.dm.settings.getAppearance()')
  check(settings.ok && settings.data.backdrop === 'gradient', 'The setting was not kept', settings)
  const shown = await usagePage(session, signal)
  return { settings: settings.data, empty: shown.empty, screenshot: await shot(session, 'upgrade-after.png') }
}

function schemaIs(expected) {
  return async (session) => {
    const schema = schemaOf(session)
    const appearance = meta(session, 'appearanceSettings')
    const ledger = readCopy(session, (db) => db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'usage_events'`).get().n) === 1
    check(schema === expected && appearance?.backdrop === 'gradient', `The database is not at schema ${expected} with the setting`, { schema, appearance })
    return { schema, appearance, usageTable: ledger }
  }
}

const COMMANDS = {
  usage: USAGE_STEPS,
  'upgrade-before': [['h launch', plainLaunch, 90_000], ['h save a setting', saveGradient, 20_000], ['quit', h.quit, 20_000], ['h schema', schemaIs(11), 10_000]],
  'upgrade-after': [['h schema before', schemaIs(11), 10_000], ['h launch', plainLaunch, 90_000], ['h setting kept', readGradient, 30_000], ['quit', h.quit, 20_000], ['h schema after', schemaIs(12), 10_000]]
}

function openSession(out, exe, profile) {
  const session = h.createSession(out, exe, 'claude')
  Object.assign(session, { omp: true, everyAgent: true, emulated: true }, profile === null ? {} : { userData: profile })
  Object.assign(session.env, {
    FAKE_AGENT_USAGE: '1', FAKE_AGENT_USAGE_LOG: join(session.root, 'fake-usage.jsonl'), FAKE_AGENT_USAGE_REPORTED_AT: String(Date.now() - REPORT_AGE_MS)
  })
  for (const folder of [session.userData, session.env.APPDATA, session.env.LOCALAPPDATA]) mkdirSync(folder, { recursive: true })
  return session
}

async function runCommand(command, { out, exe, profile }) {
  const session = openSession(out, exe, profile)
  const steps = []
  try {
    for (const [name, run, deadlineMs] of COMMANDS[command]) {
      steps.push(await runStep(name, (signal) => run(session, signal), { deadlineMs, onFailure: (step) => h.captureFailure(session, step) }))
      if (!steps.at(-1).ok) break
    }
  } finally {
    h.forceKill(session.child)
    h.closeSocket(session)
    session.main?.socket.close()
    h.stopDialogHelper(session)
    h.preserveLogs(session)
    if (existsSync(session.env.FAKE_AGENT_USAGE_LOG)) copyFileSync(session.env.FAKE_AGENT_USAGE_LOG, join(out, 'fake-usage.jsonl'))
  }
  steps.push(await runStep('isolated state removed', async () => h.removeIsolatedState(session)))
  return verdict(steps)
}

function options(argv) {
  const value = (flag) => (argv.includes(flag) ? resolve(argv[argv.indexOf(flag) + 1]) : null)
  check(value('--out') !== null, '--out is needed')
  return { out: value('--out'), exe: value('--exe'), profile: value('--profile'), version: argv[argv.indexOf('--version') + 1] }
}

const [command, ...rest] = process.argv.slice(2)
const given = options(rest)
mkdirSync(given.out, { recursive: true })
const result = command === 'install'
  ? verdict([await runStep(`install v${given.version}`, () => installRelease(given.version, given.out), { deadlineMs: 300_000 })])
  : await runCommand(command, given)
writeFileSync(join(given.out, `${command}.json`), `${JSON.stringify(result, null, 2)}\n`)
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
