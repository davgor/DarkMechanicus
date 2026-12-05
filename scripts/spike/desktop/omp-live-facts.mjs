/**
 * DM-1154 (`dc-live-facts`) bounded live probe of three backend facts with the real omp, extending
 * `omp-computer-probe.mjs`, `omp-computer-off.mjs` and `omp-transcript.mjs`:
 *
 *   node scripts/spike/desktop/omp-live-facts.mjs --fact temp|resume|kill|all --out <dir> [--omp <omp.exe>]
 *     [--model <provider/id>] [--reps <n>]
 *
 * 1. `temp`: omp runs with `TEMP`/`TMP` set to a probe folder and `computer.enabled` in its overlay, takes one
 *    `computer.screenshot({ silent: true })` and then one silent screenshot of the probe's own fixture window, and the
 *    probe lists `omp-computer-*.png` in the probe folder and in the real `%TEMP%`. The verdict is the display
 *    capture's; the window capture is reported beside it. The session then ends by the product's forced stop, timed
 *    with its eval (computer) worker alive.
 * 2. `resume`: that session (or, alone, a one-turn session with the computer overlay) is relaunched with `--resume` and
 *    the default overlay; the probe sends `get_state` and `/computer status`.
 * 3. `kill`: a computer-overlay omp in rpc-ui mode under the product's owned job (`windowsAgentJob`) is ended three
 *    ways, each timed until every process of its tree is gone: TerminateProcess of the supervisor alone (the job's
 *    kill-on-close), the product's forced stop (`taskkill /pid <supervisor> /t /f`, `processTree.ts`), and
 *    TerminateProcess of the OMP root alone (design §6.2's narrowing).
 *
 * Every omp runs under the real `windowsAgentJob` supervisor with DM's GUI argv shape, a unique `%TEMP%\dmlive-*`
 * root, OMP's own `--max-time`/`--max-cost` caps and a cheap model. The whole run is bounded at 30 minutes and $1. The
 * global `~/.omp/agent/config.yml` is only hashed, before and after. Writes `omp-live-facts[.<fact>].json` (redacted)
 * to `--out`. Imported by no product code.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { windowsAgentJob } from '../../../src/main/agentChat/windowsAgentJob.ts'
import { cleanEnv, launchFixture } from './fixture.mjs'
import { redact } from './omp-transcript.mjs'

const flag = (name, fallback) => { const at = process.argv.indexOf(`--${name}`); return at === -1 ? fallback : process.argv[at + 1] }
const FACT = flag('fact', 'all')
const OUT = resolve(flag('out', '.'))
const OMP = flag('omp', join(homedir(), 'AppData', 'Local', 'omp', 'omp.exe'))
const MODEL = flag('model', 'anthropic/claude-haiku-4-5')
const REPS = Number(flag('reps', '3'))
const WALL_MS = 30 * 60_000
const COST_CAP_USD = 1
/** OMP's own cap per model session; two model sessions at most stay under COST_CAP_USD. */
const SESSION_MAX_COST = '0.4'
const TITLE = 'DM-1154 live-facts fixture'
const GLOBAL_CONFIG = join(homedir(), '.omp', 'agent', 'config.yml')
const MARKER = 'The `computer` eval prelude is enabled.'
const SHOT = /^omp-computer-.*\.png$/u
const DEFAULT_OVERLAY = ['setupVersion: 3', 'startup:', '  quiet: true', ''].join('\n')
const COMPUTER_OVERLAY = `${DEFAULT_OVERLAY}computer:\n  enabled: true\n`
const INSTRUCTIONS = `You are running a bounded probe (DM-1154) for Dark Mechanicus. Do exactly what the prompt says and
nothing more. Never send input to any window. Use only the eval tool (JavaScript).`
/**
 * The display capture the fact names, then the same silent capture of the probe's own fixture window; each is caught,
 * so a failed display capture (an undrawn desktop) still leaves the window capture's saved file to locate.
 */
const SHOT_PROMPT = `Run exactly one eval cell (JavaScript) with this code and nothing else, then reply with the word done:
const os = await import("node:os");
const out = { tmpdir: os.tmpdir(), TEMP: process.env.TEMP ?? null, TMP: process.env.TMP ?? null };
try { const shot = await computer.screenshot({ silent: true }); out.display = { path: shot.path, width: shot.width, height: shot.height }; } catch (e) { out.display = { error: String(e?.message ?? e) }; }
try { const win = await computer.window({ title: "${TITLE}" }); const shot = await win.screenshot({ silent: true }); out.window = { path: shot.path, width: shot.width, height: shot.height }; } catch (e) { out.window = { error: String(e?.message ?? e) }; }
print("SHOT_RESULT " + JSON.stringify(out));`
const TURN_PROMPT = 'Reply with the single word ok. Do not call any tool.'

const record = {
  ticket: 'DM-1154', fact: FACT, omp: null, model: MODEL, bounds: { wallMinutes: WALL_MS / 60_000, costUsd: COST_CAP_USD, sessionMaxCostUsd: Number(SESSION_MAX_COST) },
  clock: {}, globalConfig: {}, processes: {}, facts: {}, cost: { sessions: [] }, cleanup: {}
}
/** Every process the probe started or saw in its trees: a spawned child by its handle, others by pid and start time. */
const started = new Map()
const own = (pid, info) => { if (!started.has(pid)) started.set(pid, info) }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const sha256 = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null)
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }

/** Every process with its parent, from CIM (one PowerShell start, about a second on this host). */
function processTable() {
  const script = 'Get-CimInstance Win32_Process | ForEach-Object { "{0}`t{1}`t{2}`t{3}" -f $_.ProcessId,$_.ParentProcessId,$_.Name,$_.CreationDate.ToUniversalTime().ToString("o") }'
  const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true }).stdout
  return out.split(/\r?\n/u).filter(Boolean).map((line) => {
    const [pid, ppid, name, created] = line.split('\t')
    return { pid: Number(pid), ppid: Number(ppid), name, created }
  })
}

/** The process and its descendants; a recycled parent id is excluded by requiring the child to start after it. */
function treeOf(rootPid, table = processTable()) {
  const tree = table.filter((row) => row.pid === rootPid)
  for (let i = 0; i < tree.length; i++) {
    for (const row of table) if (row.ppid === tree[i].pid && row.created >= tree[i].created && !tree.includes(row)) tree.push(row)
  }
  for (const row of tree) own(row.pid, { name: row.name, created: row.created })
  return tree
}

/** Probe processes still running: a spawned child by its own handle, any other only if pid and start time still match. */
function stillRunning(table = processTable()) {
  return [...started].filter(([pid, info]) => (info.child
    ? info.child.exitCode === null && info.child.signalCode === null
    : table.some((row) => row.pid === pid && row.created === info.created))).map(([pid, info]) => ({ pid, name: info.name }))
}

function killLeftovers() {
  for (const { pid } of stillRunning()) spawnSync('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { windowsHide: true })
}

const WATCHED = /^(?:omp|electron|powershell|bun|taskkill)\.exe$/iu
const watchedProcesses = () => processTable().filter((row) => WATCHED.test(row.name))

function shotsIn(dir, recursive) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { recursive, withFileTypes: true })
    .filter((entry) => entry.isFile() && SHOT.test(entry.name))
    .map((entry) => {
      const path = join(entry.parentPath, entry.name)
      const { size, mtimeMs, birthtimeMs } = statSync(path)
      return { path, name: entry.name, size, mtime: new Date(mtimeMs).toISOString(), birthtime: new Date(birthtimeMs).toISOString() }
    })
}

function answerFor(request) {
  const base = { type: 'extension_ui_response', id: request.id }
  if (request.method === 'confirm') return { ...base, confirmed: true }
  if (request.method === 'select') return { ...base, value: request.options?.[0] ?? '' }
  if (request.method === 'input' || request.method === 'editor') return { ...base, value: '' }
  return null
}

/** Reassembles protocol-v2 `rpc_chunk` sequences into the logical frame. */
function chunker() {
  let parts = []
  return (frame) => {
    if (frame.type !== 'rpc_chunk') return frame
    parts[frame.index] = Buffer.from(frame.data, 'base64')
    if (frame.index + 1 < frame.count) return null
    const whole = JSON.parse(Buffer.concat(parts).toString('utf8'))
    parts = []
    return whole
  }
}

/**
 * A get_state answer without the system prompt's text (omp 18.20.2 sends it as an array of strings) or the tool
 * dump: their sizes, the tool names and whether the prompt carries the computer marker.
 */
function compactFrame(frame) {
  const data = frame?.data
  if (frame?.command !== 'get_state' || !data || data.systemPrompt === undefined) return frame
  const prompt = Array.isArray(data.systemPrompt) ? data.systemPrompt.join('\n') : String(data.systemPrompt)
  return {
    ...frame,
    data: {
      ...data,
      systemPrompt: { length: prompt.length, hasComputerMarker: prompt.includes(MARKER) },
      dumpTools: Array.isArray(data.dumpTools) ? data.dumpTools.map((tool) => tool?.name ?? null) : data.dumpTools
    }
  }
}

/** DM's GUI argv shape (`agentChatLaunch.ts` `ompArgs`) under the probe root, with OMP's own time and cost caps. */
function ompArgs(root, { overlay, resume, model }) {
  writeFileSync(join(root, 'instructions.md'), INSTRUCTIONS)
  const config = join(root, `config-${resume ? 'resume' : 'first'}-${Date.now()}.yml`)
  writeFileSync(config, overlay)
  mkdirSync(join(root, 'cwd'), { recursive: true })
  return [
    '--mode', 'rpc-ui', '--cwd', join(root, 'cwd'), '--append-system-prompt', join(root, 'instructions.md'),
    '--config', config, '--session-dir', join(root, 'sessions'), '--max-time', '5m', '--max-cost', model ? SESSION_MAX_COST : '0.01',
    ...(model ? ['--model', MODEL, '--thinking', 'minimal'] : []), ...(resume ? ['--resume', resume] : [])
  ]
}

let requestId = 0

/** The rpc verbs the probe uses on one session. */
function sessionVerbs(session) {
  const { child } = session
  return {
    send(frame) { child.stdin.write(`${JSON.stringify(frame)}\n`); session.frames.push({ at: new Date().toISOString(), dir: 'in', frame }) },
    waitFor(test, ms, what) {
      return new Promise((done, fail) => {
        const stop = () => { clearInterval(poll); clearTimeout(timer) }
        const check = () => {
          const hit = session.frames.find(({ dir, frame }) => dir === 'out' && test(frame))
          if (hit) { stop(); done(hit.frame) } else if (session.exit) { stop(); fail(new Error(`omp exited (${session.exit.code}) before ${what}: ${session.stderr.slice(-400)}`)) }
        }
        const poll = setInterval(check, 20)
        const timer = setTimeout(() => { clearInterval(poll); fail(new Error(`timed out after ${ms} ms waiting for ${what}`)) }, ms)
        check()
      })
    },
    async request(frame, ms = 60_000) {
      const id = `live-${++requestId}`
      session.send({ ...frame, id })
      return session.waitFor((out) => out.type === 'response' && out.id === id, ms, `${frame.type} response`)
    },
    /** `/computer status`: the command_output text and its response. */
    async computerStatus() {
      const before = session.frames.length
      const response = await session.request({ type: 'prompt', message: '/computer status' })
      const output = session.frames.slice(before).find(({ frame }) => frame.type === 'command_output')?.frame ?? null
      return { text: output?.text ?? null, commandOutput: output, response }
    },
    async end(ms = 20_000) {
      child.stdin.end()
      const deadline = Date.now() + ms
      while (!session.exit && Date.now() < deadline) await sleep(50)
      return session.exit
    }
  }
}

/** Records every stdout frame (protocol-v2 chunks reassembled) and answers UI dialogs as the GUI host would. */
function wireOutput(session) {
  const { child } = session
  const decode = chunker()
  let buffer = ''
  child.stderr.on('data', (chunk) => { session.stderr = (session.stderr + chunk).slice(-8000) })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines.filter((entry) => entry.trim())) {
      const frame = decode(JSON.parse(line))
      if (!frame) continue
      session.frames.push({ at: new Date().toISOString(), dir: 'out', frame })
      if (frame.type === 'ready') session.readyAt = performance.now()
      const answer = frame.type === 'extension_ui_request' ? answerFor(frame) : null
      if (answer) session.send(answer)
    }
  })
  child.on('exit', (code, signal) => { session.exit = { code, signal, at: performance.now() } })
}

/**
 * One omp in DM's GUI argv shape, launched through the product's `windowsAgentJob` supervisor exactly as
 * `startAgentProcess` does (launch frame first on stdin, then JSONL).
 */
async function launchOmp(root, { overlay, resume = null, model = false, env }) {
  const args = ompArgs(root, { overlay, resume, model })
  const owned = windowsAgentJob(OMP, args)
  const child = spawn(owned.file, owned.args, { cwd: root, env, stdio: 'pipe', windowsHide: true })
  own(child.pid, { name: 'powershell.exe (job supervisor)', child })
  child.stdin.write(owned.stdin)
  const session = {
    child, frames: [], stderr: '', exit: null, readyAt: null, launchedAt: performance.now(),
    argv: ['omp', ...args.map((value) => value.replaceAll(root, '<probe-root>'))]
  }
  Object.assign(session, sessionVerbs(session))
  wireOutput(session)
  await session.waitFor((frame) => frame.type === 'ready', 90_000, 'ready')
  for (const command of [
    { type: 'negotiate_protocol', protocolVersion: 2 }, { type: 'set_subagent_subscription', level: 'progress' },
    { type: 'set_event_filter', events: null, messageUpdates: 'delta' }
  ]) await session.request(command)
  return session
}

/** A get_state answer, compacted: session id and file, and whether the system prompt carries the computer marker. */
async function state(session) {
  const response = compactFrame(await session.request({ type: 'get_state' }))
  return { response, sessionId: response.data?.sessionId ?? null, marker: response.data?.systemPrompt?.hasComputerMarker ?? null }
}

async function stats(session, label) {
  const response = await session.request({ type: 'get_session_stats' })
  const data = response.data ?? {}
  const cost = typeof data.cost === 'number' ? data.cost : typeof data.cost?.total === 'number' ? data.cost.total : typeof data.totalCost === 'number' ? data.totalCost : null
  record.cost.sessions.push({ label, costUsd: cost, stats: redact(data) })
  return cost
}

/** Sends one prompt and waits for its settled result. */
async function turn(session, message) {
  const id = `live-${++requestId}`
  session.send({ type: 'prompt', id, message })
  const result = await session.waitFor((frame) => frame.type === 'prompt_result' && frame.id === id, 4 * 60_000, 'prompt_result')
  if (!result.sessionSettled) await session.waitFor((frame) => frame.type === 'session_settled', 60_000, 'session_settled')
  return { status: result.status, sessionSettled: result.sessionSettled, error: result.error ?? null }
}

const toolCalls = (session) => session.frames.filter(({ frame }) => frame.type === 'tool_execution_start' || frame.type === 'tool_execution_end')
  .map(({ at, frame }) => redact({ at, type: frame.type, tool: frame.toolName, args: frame.args, isError: frame.isError, result: frame.result?.content?.filter?.((part) => part.type === 'text') }))

/** The rpc lines of a no-model session (stdin and stdout), redacted, with get_state compacted. */
const rpcLines = (session) => session.frames.map(({ at, dir, frame }) => redact({ at, dir, frame: compactFrame(frame) }))

/** Fact 1, and the first turn of fact 2: one silent screenshot with TEMP/TMP pointed at the probe folder. */
async function factTemp(root, probeTemp, { screenshot }) {
  const env = cleanEnv({ TEMP: probeTemp, TMP: probeTemp })
  const realTemp = tmpdir()
  const before = { probeTemp: shotsIn(probeTemp, true), realTemp: shotsIn(realTemp, false) }
  const fixture = screenshot ? await launchFixture(TITLE) : null
  if (fixture) { own(fixture.child.pid, { name: 'electron.exe (fixture)', child: fixture.child }); treeOf(fixture.child.pid) }
  const since = Date.now()
  const session = await launchOmp(root, { overlay: COMPUTER_OVERLAY, model: true, env })
  try {
    const status = await session.computerStatus()
    const first = await state(session)
    const result = await turn(session, screenshot ? SHOT_PROMPT : TURN_PROMPT)
    await stats(session, screenshot ? 'temp (first turn)' : 'resume first turn')
    const ended = session.frames.filter(({ frame }) => frame.type === 'tool_execution_end')
    const line = ended.flatMap(({ frame }) => frame.result?.content ?? []).filter((part) => part?.type === 'text').map((part) => part.text)
      .join('\n').split('\n').find((text) => text.startsWith('SHOT_RESULT'))
    const shot = line ? JSON.parse(line.slice('SHOT_RESULT'.length).trim()) : null
    // The session ends as a controlling chat's does: the product's forced stop, with the eval (computer) worker alive.
    const tree = treeOf(session.child.pid)
    const forcedStop = await timeKill(session, tree, 'taskkill-tree')
    return { argv: session.argv, status: redact(status), state: first, result, tree: tree.map((row) => row.name), calls: toolCalls(session), shot: redact(shot), shotRaw: shot, since, before, forcedStop }
  } finally {
    if (!session.exit) await session.end()
    fixture?.close()
  }
}

function judgeTemp(run, probeTemp) {
  const realTemp = tmpdir()
  const after = { probeTemp: shotsIn(probeTemp, true), realTemp: shotsIn(realTemp, false) }
  const known = new Set(run.before.realTemp.map((file) => file.path))
  const newInReal = after.realTemp.filter((file) => !known.has(file.path))
  const inProbe = after.probeTemp
  const underProbe = (path) => typeof path === 'string' && resolve(path).toLowerCase().startsWith(resolve(probeTemp).toLowerCase())
  const names = new Set(inProbe.map((file) => file.name.toLowerCase()))
  /** Per capture: PROVEN when its saved file is in the probe TEMP and nothing new reached the real one. */
  const route = (shot) => {
    if (!shot?.path) return 'UNPROVEN'
    const saved = names.has(shot.path.split(/[\\/]/u).pop().toLowerCase())
    if (underProbe(shot.path) && saved && newInReal.length === 0) return 'PROVEN'
    return newInReal.length > 0 && !saved ? 'DISPROVEN' : 'UNPROVEN'
  }
  const routes = { display: route(run.shotRaw?.display), window: route(run.shotRaw?.window) }
  // The fact names the display capture; the window capture only shows where the same saver puts its file.
  const verdict = routes.display
  const list = (files) => files.map((file) => redact({ ...file, path: file.path.replace(probeTemp, '<probe-temp>') }))
  return {
    verdict,
    fallback: verdict === 'DISPROVEN' ? 'collect %TEMP%\\omp-computer-*.png created inside the owner session and move them into the chat folder (design §5.7)' : null,
    routes, agentReported: run.shot, ompTreeAfterTurn: run.tree, computerStatusText: run.status.text, stateMarker: run.state.marker, prompt: run.result,
    listings: { before: { probeTemp: list(run.before.probeTemp), realTemp: list(run.before.realTemp) }, after: { probeTemp: list(inProbe), realTemp: list(after.realTemp) }, newInRealTemp: list(newInReal) },
    evalCalls: run.calls
  }
}

/** Fact 2's verdict: the resumed session must be the same one, report disabled, and lack the prompt marker. */
function judgeResume(sameSession, statusText, marker) {
  if (!sameSession) return 'UNPROVEN'
  if (statusText?.startsWith('Computer use: disabled') && marker === false) return 'PROVEN'
  return statusText?.startsWith('Computer use: enabled') || marker === true ? 'DISPROVEN' : 'UNPROVEN'
}

const messageCount = (data) => (Array.isArray(data?.messages) ? data.messages.length : Array.isArray(data) ? data.length : null)

/** Fact 2: the same session relaunched with `--resume` and the default overlay; no model request. */
async function factResume(root, probeTemp, first) {
  const env = cleanEnv({ TEMP: probeTemp, TMP: probeTemp })
  const session = await launchOmp(root, { overlay: DEFAULT_OVERLAY, resume: first.state.sessionId, env })
  try {
    const resumed = await state(session)
    const status = await session.computerStatus()
    const messages = await session.request({ type: 'get_messages' })
    treeOf(session.child.pid)
    const sameSession = resumed.sessionId !== null && resumed.sessionId === first.state.sessionId
    const verdict = judgeResume(sameSession, status.text, resumed.marker)
    return {
      verdict,
      fallback: verdict === 'DISPROVEN' ? 'never resume a session that ran with control: a control-off launch starts a fresh session (forget the stored session id)' : null,
      firstSession: { sessionId: first.state.sessionId, computerStatusText: first.status.text, stateMarker: first.state.marker },
      resumed: { argv: session.argv, sessionId: resumed.sessionId, sameSession, computerStatusText: status.text, stateMarker: resumed.marker, messagesInResumedSession: messageCount(messages.data) },
      rpcLines: rpcLines(session).filter(({ frame }) => frame.type !== 'response' || frame.command !== 'get_messages')
    }
  } finally {
    await session.end()
  }
}

/** Polls every pid of a tree until all are gone (or `limitMs`); returns each pid's gone time in ms after t0. */
async function untilGone(tree, t0, limitMs = 5_000) {
  const gone = new Map()
  while (gone.size < tree.length && performance.now() - t0 < limitMs) {
    for (const row of tree) if (!gone.has(row.pid) && !alive(row.pid)) gone.set(row.pid, performance.now() - t0)
    await new Promise((done) => setImmediate(done))
  }
  return gone
}

const round = (ms) => (ms === undefined || ms === null ? null : Math.round(ms * 10) / 10)

/** Fact 3, one repetition of one route on a fresh computer-overlay omp (no model request, so no eval worker yet). */
async function killOnce(root, route, env) {
  const session = await launchOmp(root, { overlay: COMPUTER_OVERLAY, env })
  await state(session)
  return { route, readyAfterLaunchMs: round(session.readyAt - session.launchedAt), ...(await timeKill(session, treeOf(session.child.pid), route)) }
}

/** Starts one kill route; resolves the taskkill exit (code and ms after t0) for that route, null for the others. */
function startKill(route, session, omp, t0) {
  if (route === 'supervisor-terminate') process.kill(session.child.pid)
  if (route === 'omp-root-terminate') process.kill(omp.pid)
  if (route !== 'taskkill-tree') return Promise.resolve(null)
  const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(session.child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true })
  own(killer.pid, { name: 'taskkill.exe', child: killer })
  return new Promise((done) => killer.on('exit', (code) => done({ code, ms: round(performance.now() - t0) })))
}

/** Ends a live session's tree by one route and times, from the kill call, each of its processes' end. */
async function timeKill(session, tree, route) {
  const omp = tree.find((row) => /^omp\.exe$/iu.test(row.name))
  const t0 = performance.now()
  const taskkill = startKill(route, session, omp, t0)
  const gone = await untilGone(tree, t0)
  while (!session.exit && performance.now() - t0 < 5_000) await sleep(5)
  const taskkillExit = await Promise.race([taskkill, sleep(5_000).then(() => ({ timedOut: true }))])
  return {
    route,
    tree: tree.map((row) => ({ name: row.name, pid: row.pid, goneMs: round(gone.get(row.pid)) })),
    ompGoneMs: round(gone.get(omp?.pid)), treeGoneMs: gone.size === tree.length ? round(Math.max(...gone.values())) : null,
    supervisorExitSeenMs: session.exit ? round(session.exit.at - t0) : null, taskkillExit,
    survivors: tree.filter((row) => !gone.has(row.pid)).map((row) => row.pid)
  }
}

async function factKill(root, probeTemp, withWorker) {
  const env = cleanEnv({ TEMP: probeTemp, TMP: probeTemp })
  const runs = []
  for (let rep = 0; rep < REPS; rep++) {
    for (const route of ['supervisor-terminate', 'taskkill-tree', 'omp-root-terminate']) runs.push({ rep, ...(await killOnce(root, route, env)) })
  }
  const summary = {}
  for (const route of new Set(runs.map((run) => run.route))) {
    const mine = runs.filter((run) => run.route === route)
    const values = (key) => mine.map((run) => run[key]).filter((value) => value !== null)
    summary[route] = { ompGoneMs: values('ompGoneMs'), treeGoneMs: values('treeGoneMs'), allEnded: mine.every((run) => run.survivors.length === 0), maxTreeGoneMs: Math.max(...values('treeGoneMs')) }
  }
  const allEnded = runs.every((run) => run.survivors.length === 0)
  const product = summary['taskkill-tree']
  return {
    verdict: allEnded && product.treeGoneMs.length === REPS ? 'PROVEN' : 'UNPROVEN',
    question: 'How long does the GUI job forced stop take to end the real OMP tree, against O:167 (135 ms)?',
    baselineMs: 135, summary, runs,
    /** The first session's own end: the product route after a computer eval, with its eval worker alive. */
    productStopWithEvalWorker: withWorker ?? null
  }
}

function removeProbeShots(probeTemp, since, knownReal) {
  const removed = []
  const targets = [...shotsIn(probeTemp, true), ...shotsIn(tmpdir(), false).filter((file) => !knownReal.has(file.path) && Date.parse(file.birthtime) >= since - 1000)]
  for (const file of targets) {
    rmSync(file.path, { force: true })
    removed.push({ name: file.name, size: file.size, folder: file.path.startsWith(probeTemp) ? 'probe-temp' : 'real-temp' })
  }
  return removed
}

/** The facts the `--fact` flag asks for; `all` uses fact 1's session as fact 2's first turn and fact 3's product stop. */
async function runFacts(root, probeTemp) {
  const first = FACT === 'kill' ? null : await factTemp(root, probeTemp, { screenshot: FACT !== 'resume' })
  if (FACT === 'temp' || FACT === 'all') record.facts.temp = judgeTemp(first, probeTemp)
  if (FACT === 'resume' || FACT === 'all') record.facts.resume = await factResume(root, probeTemp, first)
  if (FACT === 'kill' || FACT === 'all') record.facts.kill = await factKill(root, probeTemp, first?.forcedStop)
}

/** Cleanup and the after-state: probe screenshots, leftover processes, the probe root, the config hash, cost and clock. */
async function finish({ root, probeTemp, t0, knownReal }) {
  record.cleanup.removedProbeScreenshots = removeProbeShots(probeTemp, t0, knownReal)
  killLeftovers()
  await sleep(500)
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  record.cleanup.probeRootRemoved = !existsSync(root)
  record.cleanup.shotsLeft = { probeTemp: shotsIn(probeTemp, true).length, realTempNew: shotsIn(tmpdir(), false).filter((file) => !knownReal.has(file.path)).length }
  record.processes.after = watchedProcesses()
  record.processes.probeStarted = [...started].map(([pid, info]) => ({ pid, name: info.name, created: info.created ?? null }))
  record.processes.probeStillAlive = stillRunning()
  const beforePids = new Set(record.processes.before.map((row) => row.pid))
  record.processes.newOmpAfter = record.processes.after.filter((row) => /^omp\.exe$/iu.test(row.name) && !beforePids.has(row.pid))
  record.globalConfig.after = sha256(GLOBAL_CONFIG)
  record.globalConfig.unchanged = record.globalConfig.before === record.globalConfig.after
  const costs = record.cost.sessions.map((entry) => entry.costUsd)
  record.cost.totalUsd = costs.every((cost) => typeof cost === 'number') ? costs.reduce((sum, cost) => sum + cost, 0) : null
  record.cost.withinBound = record.cost.totalUsd !== null && record.cost.totalUsd <= COST_CAP_USD
  record.clock.endedAt = new Date().toISOString()
  record.clock.elapsedMs = Date.now() - t0
  record.clock.withinBound = record.clock.elapsedMs <= WALL_MS
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const t0 = Date.now()
  record.clock.startedAt = new Date(t0).toISOString()
  record.omp = spawnSync(OMP, ['--version'], { encoding: 'utf8', windowsHide: true }).stdout.trim()
  record.globalConfig.before = sha256(GLOBAL_CONFIG)
  record.processes.before = watchedProcesses()
  const knownReal = new Set(shotsIn(tmpdir(), false).map((file) => file.path))
  const root = mkdtempSync(join(tmpdir(), 'dmlive-'))
  const probeTemp = join(root, 'temp')
  mkdirSync(probeTemp)
  record.probeRoot = `<TMP>\\${root.slice(tmpdir().length + 1)}`
  const wall = setTimeout(() => { record.wallLimitHit = true; killLeftovers() }, WALL_MS)
  try {
    await runFacts(root, probeTemp)
  } catch (error) {
    record.error = String(error?.stack ?? error).replaceAll(tmpdir(), '<TMP>').replaceAll(homedir(), '<HOME>')
  } finally {
    clearTimeout(wall)
    await finish({ root, probeTemp, t0, knownReal })
  }
  const name = FACT === 'all' ? 'omp-live-facts.json' : `omp-live-facts.${FACT}.json`
  writeFileSync(join(OUT, name), `${JSON.stringify(redact(record), null, 2)}\n`)
  const verdicts = Object.fromEntries(Object.entries(record.facts).map(([key, fact]) => [key, fact.verdict]))
  process.stdout.write(`${JSON.stringify({ wrote: name, error: record.error ?? null, verdicts, costUsd: record.cost.totalUsd, elapsedMs: record.clock.elapsedMs, configUnchanged: record.globalConfig.unchanged, stillAlive: record.processes.probeStillAlive })}\n`)
}

await main()
