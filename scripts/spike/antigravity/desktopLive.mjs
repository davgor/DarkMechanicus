/**
 * DM-1247 attempt 2 throwaway probe for K3 and K4: the live Antigravity turns attempt 1 could not run.
 *
 *   node scripts/spike/antigravity/desktopLive.mjs session --out <dir>            zero turns: initialize + session/new only
 *   node scripts/spike/antigravity/desktopLive.mjs k3 --model <slug> --out <dir>      1 turn: `show_number` returns only an
 *        MCP image block of a random 6-digit number; the model must state it.
 *   node scripts/spike/antigravity/desktopLive.mjs k3-file --model <slug> --out <dir> 1 turn, the fallback: `save_number`
 *        writes the PNG into the session folder and returns its path; the model must open it with its own file tool.
 *   node scripts/spike/antigravity/desktopLive.mjs k4 --model <slug> --out <dir>      1 turn: `fixture_screenshot` returns a
 *        crop of the Sprint 5 fixture window only (taken by the K2 desktop helper), `fixture_click` clicks a point of that
 *        image through the helper. Takes the foreground, on the fixture window only.
 *
 * agy runs from a unique temporary `--app-data-dir` (no global configuration is touched), with the throwaway MCP server
 * `desktopMcp.mjs`, which relays each call to this process over loopback HTTP. Permission requests are answered: allow
 * for this server's tools (and, in `k3-file` only, agy's own file read), reject for anything else. A ledger in `--out`
 * refuses a sixth live turn. Imported by no product code.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Acp } from './acp.mjs'
import { compileHelper, startHelper } from './desktop.mjs'
import { cleanEnv, cropPng, killTree, launchFixture, visibleFrame, waitFor } from '../desktop/fixture.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODE = process.argv[2]
const flag = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at === -1 ? fallback : process.argv[at + 1] }
const OUT = resolve(flag('out', join(tmpdir(), 'dm1247-out')))
const MODEL = flag('model', 'gemini-4-hydrogen-low')
const TURN_CAP = 5
const TITLE = 'DM-1247 fixture'
const OURS = /dm1247|show_number|save_number|fixture_screenshot|fixture_click/u
const FILE_READ = /read_file|view_file|view_image/iu
mkdirSync(OUT, { recursive: true })

const PROMPTS = {
  k3: 'Call the show_number tool of the dm1247 MCP server. Its result is an image that shows a number. Reply with only that number, digits only. If the tool result contains no image you can see, reply exactly: NO IMAGE',
  'k3-file': 'Call the save_number tool of the dm1247 MCP server. It saves a PNG image that shows a number and returns the file path. Open that image file with your own file viewing tool and reply with only the number it shows, digits only. If you cannot view the image, reply exactly: NO IMAGE',
  k4: 'Call the fixture_screenshot tool of the dm1247 MCP server. In the returned image find the button labelled "Probe button". Then call the fixture_click tool exactly once with the x and y of the centre of that button, in pixels of that image. Finally reply with one line: the x,y you clicked and the image width x height you saw.'
}

// ------------------------------------------------------------------------------------------------------ ledger + scrub

/** Counts one live turn in the ticket's ledger; refuses past the cap of 5. */
function countTurn(label) {
  const file = join(OUT, 'turns.log')
  const used = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0
  if (used >= TURN_CAP) throw new Error(`live-turn cap ${TURN_CAP} reached`)
  appendFileSync(file, `${new Date().toISOString()} ${label} ${MODEL}\n`)
  return used + 1
}

const escapeJson = (text) => JSON.stringify(text).slice(1, -1)
/** Drops image bytes and replaces the home folder and temp roots so the record holds no `C:\Users` path. */
function scrub(value, roots) {
  let text = JSON.stringify(value, (key, item) => (key === 'data' && typeof item === 'string' && item.length > 200 ? `<base64 ${item.length} chars>` : item), 2)
  for (const [root, label] of roots) text = text.replaceAll(escapeJson(root), label).replaceAll(root, label)
  const home = homedir()
  for (const form of [escapeJson(home), home, home.replaceAll('\\', '/')]) text = text.replaceAll(form, '<HOME>')
  return text
}

// ---------------------------------------------------------------------------------------------------------- K3 image

/** A white PNG with one random 6-digit number drawn in black; the number exists nowhere else the model could read. */
function numberPng(path) {
  const number = String(100000 + Math.floor(Math.random() * 900000))
  const script = `Add-Type -AssemblyName System.Drawing; $b = New-Object System.Drawing.Bitmap 420,140; $g = [System.Drawing.Graphics]::FromImage($b); $g.Clear([System.Drawing.Color]::White)
$f = New-Object System.Drawing.Font 'Arial',56; $g.DrawString('${number}', $f, [System.Drawing.Brushes]::Black, 24, 24); $b.Save($env:DM1247_PNG, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()`
  spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, DM1247_PNG: path }, windowsHide: true })
  return number
}

function numberTools(ctx) {
  return {
    show_number: () => {
      const path = join(ctx.privateDir, 'number.png')
      ctx.number = numberPng(path)
      const data = readFileSync(path).toString('base64')
      return { content: [{ type: 'image', data, mimeType: 'image/png' }] }
    },
    save_number: () => {
      const path = join(ctx.cwd, 'dm1247-number.png')
      ctx.number = numberPng(path)
      return { content: [{ type: 'text', text: `Saved: ${path}` }] }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------- K4 tools

/** A crop of the fixture's visible frame from one whole-desktop helper capture; the full PNG is deleted at once. */
async function fixtureShot(ctx) {
  const full = join(ctx.privateDir, 'full.png')
  const rect = ctx.fixture.read().bounds.physical
  const shot = await ctx.helper.request({ cmd: 'screenshot', path: full })
  const cropPath = join(ctx.privateDir, 'crop.png')
  const crop = cropPng(full, cropPath, rect, { x: shot.x, y: shot.y })
  rmSync(full, { force: true })
  const origin = { x: shot.x + crop.x, y: shot.y + crop.y }
  const uia = await ctx.helper.request({ cmd: 'uia', hwnd: ctx.fixture.read().hwnd, names: ['Probe button'] })
  const button = uia.found[0]
  ctx.frame = { origin, width: crop.width, height: crop.height, button: { x: button.x - origin.x, y: button.y - origin.y, width: button.width, height: button.height } }
  ctx.events.push({ tool: 'fixture_screenshot', helperMs: shot.ms, captureMs: shot.captureMs, desktop: { width: shot.width, height: shot.height }, frame: ctx.frame })
  if (!existsSync(join(OUT, `k4-${MODEL}-screenshot.png`))) writeFileSync(join(OUT, `k4-${MODEL}-screenshot.png`), readFileSync(cropPath))
  return readFileSync(cropPath).toString('base64')
}

const within = (box, x, y) => x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height

/** Clicks one image point through the helper, after checking it lies inside the image and the fixture window. */
async function fixtureClick(ctx, args) {
  const point = { x: Math.round(Number(args.x)), y: Math.round(Number(args.y)) }
  const event = { tool: 'fixture_click', imagePoint: point, frame: ctx.frame }
  ctx.events.push(event)
  if (!ctx.frame || ctx.clicksSent >= 3) return text(event, 'refused: take a fixture_screenshot first (at most 3 clicks)')
  const screen = { x: ctx.frame.origin.x + point.x, y: ctx.frame.origin.y + point.y }
  const window = visibleFrame(ctx.fixture.read().bounds.physical)
  Object.assign(event, { screenPoint: screen, onButton: within(ctx.frame.button, point.x, point.y), clicksBefore: ctx.fixture.read().clicks })
  if (!within({ x: 0, y: 0, width: ctx.frame.width, height: ctx.frame.height }, point.x, point.y) || !within(window, screen.x, screen.y)) return text(event, 'refused: the point is outside the image')
  const hwnd = ctx.fixture.read().hwnd
  event.focus = await ctx.helper.request({ cmd: 'focus', hwnd, name: 'Probe input' })
  event.click = await ctx.helper.request({ cmd: 'click', hwnd, ...screen })
  ctx.clicksSent++
  event.clicksAfter = (await waitFor(ctx.fixture, (state) => state.clicks > event.clicksBefore, 2000)).clicks
  return text(event, event.click.ok ? `Clicked image point ${point.x},${point.y}.` : `click failed: ${event.click.error}`)
}

function text(event, message) {
  event.answer = message
  return { content: [{ type: 'text', text: message }] }
}

function fixtureTools(ctx) {
  return {
    fixture_screenshot: async () => {
      const data = await fixtureShot(ctx)
      return { content: [{ type: 'image', data, mimeType: 'image/png' }, { type: 'text', text: `Image size: ${ctx.frame.width}x${ctx.frame.height} pixels.` }] }
    },
    fixture_click: (args) => fixtureClick(ctx, args)
  }
}

// ------------------------------------------------------------------------------------------------------- relay + agy

/** Loopback endpoint the MCP server relays every tools/call to; records each call and its wall time. */
function startRelay(ctx, tools) {
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', async () => {
      const { name, args } = JSON.parse(body)
      const started = Date.now()
      const result = tools[name] ? await tools[name](args) : { isError: true, content: [{ type: 'text', text: 'unknown tool' }] }
      ctx.calls.push({ name, args, ms: Date.now() - started })
      response.end(JSON.stringify(result))
    })
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)))
}

/** Whether a permission request is for this server's tools (or, in k3-file only, agy's own file read). */
const isOurs = (raw) => OURS.test(raw) || (MODE === 'k3-file' && FILE_READ.test(raw))

/** Allow this server's tools (and agy's file read in k3-file); reject anything else and record every request. */
function permissionPolicy(ctx) {
  return (params, allow) => {
    const ours = isOurs(JSON.stringify(params))
    const options = params.options ?? []
    const reject = options.find((option) => /reject/u.test(option.kind))
    ctx.permissions.push({ title: params.toolCall?.title, kind: params.toolCall?.kind, options: options.map((option) => option.kind), answered: ours ? 'allow' : 'reject' })
    if (ours) return { outcome: { outcome: 'selected', optionId: allow.optionId } }
    return reject ? { outcome: { outcome: 'selected', optionId: reject.optionId } } : { outcome: { outcome: 'cancelled' } }
  }
}

async function openSession(ctx, port) {
  ctx.agy = new Acp(['--app-data-dir', ctx.appData], { cwd: ctx.cwd, env: cleanEnv({ DM1247_PROBE_PORT: String(port) }) })
  ctx.agy.permissionPolicy = permissionPolicy(ctx)
  ctx.init = await ctx.agy.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
  const entry = { name: 'dm1247', command: process.execPath, args: [join(HERE, 'desktopMcp.mjs')], env: [] }
  const session = await ctx.agy.request('session/new', { cwd: ctx.cwd, mcpServers: [entry] })
  ctx.sessionId = session.sessionId
  ctx.models = session.models?.availableModels?.map((model) => model.modelId) ?? null
  ctx.setModel = await ctx.agy.request('session/set_model', { sessionId: ctx.sessionId, modelId: MODEL })
}

async function promptTurn(ctx) {
  ctx.turn = countTurn(MODE)
  const from = ctx.agy.frames.length
  const started = Date.now()
  ctx.stop = await ctx.agy.request('session/prompt', { sessionId: ctx.sessionId, prompt: [{ type: 'text', text: PROMPTS[MODE] }] }, 240_000)
  ctx.turnMs = Date.now() - started
  const updates = ctx.agy.frames.slice(from).filter((frame) => frame.dir === 'in' && frame.m.method === 'session/update').map((frame) => frame.m.params.update)
  ctx.reply = updates.filter((update) => update.sessionUpdate === 'agent_message_chunk').map((update) => update.content?.text ?? '').join('')
  ctx.toolUpdates = updates.filter((update) => update.sessionUpdate.startsWith('tool_call'))
  ctx.usage = updates.filter((update) => update.sessionUpdate === 'usage_update').at(-1) ?? null
}

// ------------------------------------------------------------------------------------------------------------- runs

function context() {
  const root = mkdtempSync(join(tmpdir(), 'dm1247-live-'))
  // agy 1.5.27 refuses an absolute --app-data-dir ("must not be absolute"); a unique relative name resolves under
  // `~/.gemini` and is removed in end().
  const ctx = { root, appData: `dm1247-live-${Date.now().toString(36)}`, cwd: join(root, 'work'), privateDir: join(root, 'private'), calls: [], events: [], permissions: [], clicksSent: 0 }
  for (const dir of [ctx.cwd, ctx.privateDir]) mkdirSync(dir, { recursive: true })
  return ctx
}

async function startDesktop(ctx) {
  const compiled = compileHelper()
  ctx.fixture = await launchFixture(TITLE)
  ctx.helper = await startHelper(compiled.bytes)
  ctx.fixtureBefore = { clicks: ctx.fixture.read().clicks, physical: ctx.fixture.read().bounds.physical }
}

async function end(ctx) {
  await ctx.agy?.close().catch(() => {})
  if (ctx.helper) { ctx.helper.child.stdin.write('{"cmd":"quit"}\n'); await Promise.race([ctx.helper.exited, new Promise((done) => setTimeout(done, 3000))]); killTree(ctx.helper.child) }
  if (ctx.fixture) { ctx.fixtureAfter = { clicks: ctx.fixture.read().clicks, text: ctx.fixture.read().text }; try { ctx.fixture.close() } catch (error) { ctx.fixtureCloseError = String(error) } }
  ctx.relay?.close()
  rmSync(ctx.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  rmSync(join(homedir(), '.gemini', ctx.appData), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  ctx.appDataRemoved = !existsSync(join(homedir(), '.gemini', ctx.appData))
}

function record(ctx) {
  const kept = Object.fromEntries(Object.entries(ctx).filter(([key]) => !['agy', 'helper', 'fixture', 'relay'].includes(key)))
  const facts = { mode: MODE, model: MODEL, at: new Date().toISOString(), agyVersion: ctx.init?.agentInfo?.version ?? null, correct: ctx.number ? ctx.reply?.trim() === ctx.number : null, stderrTail: ctx.agy?.stderr.slice(-600) ?? null, ...kept }
  const name = MODE === 'session' ? 'k34-session.json' : `${MODE}-${MODEL}.json`
  const body = scrub(facts, [[ctx.root, '<probe-root>']])
  writeFileSync(join(OUT, name), body)
  process.stdout.write(`${body}\n`)
}

async function run() {
  if (!['session', 'k3', 'k3-file', 'k4'].includes(MODE)) throw new Error('usage: desktopLive.mjs session|k3|k3-file|k4 --model <slug> --out <dir>')
  const ctx = context()
  const tools = MODE === 'k4' ? fixtureTools(ctx) : numberTools(ctx)
  try {
    ctx.relay = await startRelay(ctx, tools)
    if (MODE === 'k4') await startDesktop(ctx)
    await openSession(ctx, ctx.relay.address().port)
    if (MODE !== 'session') await promptTurn(ctx)
  } catch (error) {
    ctx.error = String(error?.stack ?? error)
  } finally {
    await end(ctx)
  }
  record(ctx)
}

await run()
