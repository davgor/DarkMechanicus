// DM-1094 spike: drive `codex app-server` over stdio from Node and record every frame.
//
// The containment list below is the exact argv the app will pass (DM-s7-launch copies
// it). Node passes each string literally. The plugin keys are deliberately UNQUOTED:
// codex's `-c` dotted-path parser splits on '.' and keeps TOML quotes as part of the
// key, so `plugins."computer-use@openai-bundled".enabled=false` creates a separate
// `"\"computer-use@openai-bundled\""` entry and leaves the real plugin enabled
// (observed in config/read and plugin/list; see docs/reports/codex-app-server.md).
//
// Usage: node scripts/spike/codex/probe.mjs <scenario> [threadId]
// Output: one wire transcript per scenario under %TEMP%/dm1094/runs (never in the repo).
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const CODEX_DISABLED_PLUGIN_IDS = [
  'computer-use@openai-bundled',
  'unified-computer-use@openai-bundled',
  'browser@openai-bundled',
  'chrome@openai-bundled',
]

export const CODEX_CONTAINMENT_ARGS = [
  ...CODEX_DISABLED_PLUGIN_IDS.flatMap((id) => ['-c', `plugins.${id}.enabled=false`]),
  '-c', 'mcp_servers.node_repl.enabled=false',
  '-c', 'computer_use.default_app_access="deny"',
  '-c', 'notify=[]',
]

const MAX_TURNS = 12
const ROOT = join(tmpdir(), 'dm1094')
const RUNS = join(ROOT, 'runs')
const TURNS_LOG = join(ROOT, 'turns.log')

/** The Codex Desktop MSIX's bundled CLI, resolved by hand (DM-s7-locate's locateCodex() is not merged yet). */
export function codexExe() {
  if (process.env.CODEX_EXE) return process.env.CODEX_EXE
  const loc = execFileSync('powershell', ['-NoProfile', '-Command', '(Get-AppxPackage OpenAI.Codex).InstallLocation'], { encoding: 'utf8' }).trim()
  return join(loc, 'app', 'resources', 'codex.exe')
}

/** A unique temp git repo with one commit; never the person's folders. */
export function makeRepo() {
  const repoFile = join(ROOT, 'repo.txt')
  if (existsSync(repoFile)) return readFileSync(repoFile, 'utf8').trim()
  mkdirSync(ROOT, { recursive: true })
  const dir = mkdtempSync(join(tmpdir(), 'dm1094-repo-'))
  writeFileSync(join(dir, 'README.md'), '# probe repo\n')
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init')
  writeFileSync(repoFile, dir)
  return dir
}

function childEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(OPENAI_API_KEY|CODEX_API_KEY)$/i.test(k)) delete env[k]
  env.DM_SESSION_TOKEN = 'dmg_probe'
  return env
}

function countTurn(scenario, note) {
  const used = existsSync(TURNS_LOG) ? readFileSync(TURNS_LOG, 'utf8').split('\n').filter(Boolean).length : 0
  if (used >= MAX_TURNS) throw new Error(`turn budget exhausted (${used}/${MAX_TURNS})`)
  appendFileSync(TURNS_LOG, `${new Date().toISOString()} #${used + 1} ${scenario}: ${note}\n`)
}

export class Probe {
  constructor(scenario, extraArgs = []) {
    mkdirSync(RUNS, { recursive: true })
    this.scenario = scenario
    this.wire = join(RUNS, `${scenario}.wire.jsonl`)
    this.raw = join(RUNS, `${scenario}.stdout.raw`)
    writeFileSync(this.wire, '')
    writeFileSync(this.raw, '')
    this.repo = makeRepo()
    this.argv = ['app-server', ...CODEX_CONTAINMENT_ARGS, ...extraArgs]
    this.nextId = 1
    this.pending = new Map()
    this.waiters = []
    this.frames = []
    this.handlers = {}
    this.t0 = Date.now()
    this.log({ dir: 'meta', exe: codexExe(), argv: this.argv, cwd: '<repo>' })
    this.child = spawn(codexExe(), this.argv, { cwd: this.repo, env: childEnv(), stdio: 'pipe', windowsHide: true })
    let buf = ''
    this.child.stdout.on('data', (d) => {
      appendFileSync(this.raw, d)
      buf += d.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (line.trim()) this.onLine(line)
      }
    })
    this.child.stderr.on('data', (d) => this.log({ dir: 'stderr', text: d.toString('utf8') }))
    this.exited = new Promise((resolve) => this.child.on('exit', (code, signal) => {
      this.log({ dir: 'meta', exit: code, signal })
      resolve({ code, signal })
    }))
  }

  log(entry) {
    appendFileSync(this.wire, JSON.stringify({ ms: Date.now() - this.t0, ...entry }) + '\n')
  }

  onLine(line) {
    let msg
    try { msg = JSON.parse(line) } catch { this.log({ dir: 'out-unparsed', line }); return }
    this.log({ dir: 'out', msg })
    this.frames.push(msg)
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id)
      if (p) { this.pending.delete(msg.id); p(msg) }
    } else if (msg.id !== undefined && msg.method) {
      void this.answer(msg)
    }
    for (const w of this.waiters.filter((x) => x.pred(msg))) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(msg) }
  }

  async answer(req) {
    const h = this.handlers[req.method] ?? DEFAULT_ANSWERS[req.method]
    if (!h) { this.send({ id: req.id, error: { code: -32601, message: `probe: unhandled ${req.method}` } }); return }
    const result = await h(req.params, req)
    this.send({ id: req.id, result })
  }

  send(msg) {
    this.log({ dir: 'in', msg })
    this.child.stdin.write(JSON.stringify(msg) + '\n')
  }

  request(method, params) {
    const id = this.nextId++
    const done = new Promise((resolve) => this.pending.set(id, resolve))
    this.send({ id, method, params })
    return done
  }

  notify(method, params) { this.send(params === undefined ? { method } : { method, params }) }

  waitFor(pred, ms = 180000) {
    const hit = this.frames.find(pred)
    if (hit) return Promise.resolve(hit)
    return new Promise((resolve, reject) => {
      const w = { pred, resolve }
      this.waiters.push(w)
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i !== -1) { this.waiters.splice(i, 1); reject(new Error(`timeout waiting in ${this.scenario}`)) } }, ms)
    })
  }

  /** Only frames that arrive after this call count (frames.find would match old ones). */
  next(pred, ms = 180000) {
    return new Promise((resolve, reject) => {
      const w = { pred, resolve }
      this.waiters.push(w)
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i !== -1) { this.waiters.splice(i, 1); reject(new Error(`timeout waiting in ${this.scenario}`)) } }, ms)
    })
  }

  async init(capabilities = { experimentalApi: true }) {
    const r = await this.request('initialize', { clientInfo: { name: 'dark_mechanicus_probe', title: 'Dark Mechanicus probe', version: '0.0.0' }, capabilities })
    this.notify('initialized')
    return r
  }

  async startThread(extra = {}) {
    const r = await this.request('thread/start', {
      cwd: this.repo,
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      developerInstructions: 'You are being driven by an automated protocol probe. Keep replies short. Follow the user instructions literally.',
      disabledPluginIds: CODEX_DISABLED_PLUGIN_IDS,
      ...extra,
    })
    this.threadId = r.result?.thread?.id
    return r
  }

  async turn(text, extra = {}, note = text) {
    countTurn(this.scenario, note)
    const done = this.next((m) => m.method === 'turn/completed')
    const r = await this.request('turn/start', { threadId: this.threadId, input: [{ type: 'text', text }], disabledPluginIds: CODEX_DISABLED_PLUGIN_IDS, approvalsReviewer: 'user', ...extra })
    this.turnId = r.result?.turn?.id
    return { started: r, done }
  }

  async close() {
    this.child.stdin.end()
    const t = setTimeout(() => this.child.kill(), 10000)
    const r = await this.exited
    clearTimeout(t)
    return r
  }
}

const DEFAULT_ANSWERS = {
  'item/commandExecution/requestApproval': () => ({ decision: 'decline' }),
  'item/fileChange/requestApproval': () => ({ decision: 'decline' }),
  'item/tool/requestUserInput': (p) => ({ answers: Object.fromEntries(p.questions.map((q) => [q.id, { answers: [q.options?.[0]?.label ?? 'yes'] }])) }),
  'mcpServer/elicitation/request': () => ({ action: 'decline' }),
  'item/permissions/requestApproval': () => ({ permissions: {}, scope: 'turn' }),
  applyPatchApproval: () => ({ decision: 'denied' }),
  execCommandApproval: () => ({ decision: 'denied' }),
}

// Codex runs commands through Windows PowerShell; node is not on the person's PATH, so the check stays in PowerShell.
const ENV_CMD = "if ($env:DM_SESSION_TOKEN) { 'set' } else { 'unset' }"

const scenarios = {
  // No model turns: framing, initialize, containment proof, models.
  async containment(p) {
    await p.init({ experimentalApi: true, requiredHumanApproval: true })
    await p.request('config/read', { includeLayers: true, cwd: p.repo })
    await p.request('plugin/list', { cwds: [p.repo], marketplaceKinds: ['local'] })
    await p.request('mcpServerStatus/list', { detail: 'toolsAndAuthOnly' })
    await p.request('model/list', { includeHidden: false })
    await p.startThread()
    await p.request('mcpServerStatus/list', { threadId: p.threadId, detail: 'toolsAndAuthOnly' })
  },
  async turn_text(p) {
    await p.init()
    await p.startThread()
    const t = await p.turn('Reply with exactly the word: pong')
    await t.done
  },
  async approval_command(p) {
    await p.init()
    await p.startThread()
    p.handlers['item/commandExecution/requestApproval'] = () => ({ decision: 'accept' })
    const t = await p.turn(`Run this exact shell command once and report its output: ${ENV_CMD}`, { approvalPolicy: 'untrusted' }, 'command approval accept + DM_SESSION_TOKEN reachability')
    await t.done
  },
  async approval_decline(p) {
    await p.init()
    await p.startThread()
    const t = await p.turn('Run this exact shell command once: node -e "require(\'fs\').writeFileSync(\'declined.txt\',\'x\')". If it is declined, do not retry; just say declined.', { approvalPolicy: 'untrusted' }, 'command approval decline')
    await t.done
  },
  async approval_file(p) {
    await p.init()
    // read-only + untrusted (attempt 1) made the model refuse without calling apply_patch; attempt 2 keeps
    // workspace-write and asks for every action with `untrusted`.
    await p.startThread({ approvalPolicy: 'untrusted' })
    p.handlers['item/fileChange/requestApproval'] = () => ({ decision: 'accept' })
    const t = await p.turn('If you have an update_plan tool, first call it with a two-step plan (create the file; report). Then call your apply_patch tool to add a file named hello.txt containing the single line hello. Do not use a shell command. Then stop.', { approvalPolicy: 'untrusted' }, 'file change approval + plan + diff (attempt 2, workspace-write + untrusted)')
    await t.done
  },
  async question(p) {
    await p.init()
    await p.startThread()
    const model = (await p.request('model/list', {})).result?.data?.find((m) => m.isDefault)?.model
    const t = await p.turn('Before doing anything else, use your request_user_input tool to ask me one multiple-choice question: which colour do I prefer (red or blue). After my answer, reply with just the colour.', { collaborationMode: { mode: 'plan', settings: { model, reasoning_effort: 'low', developer_instructions: null } } }, 'requestUserInput in plan mode')
    await t.done
  },
  async interrupt(p) {
    await p.init()
    await p.startThread()
    const t = await p.turn('Write a 600 word essay about lighthouses. Do not use any tools.', {}, 'interrupt mid-turn')
    await p.next((m) => m.method === 'item/agentMessage/delta' || m.method === 'item/reasoning/summaryTextDelta' || m.method === 'item/started' && m.params?.item?.type !== 'userMessage')
    const sent = Date.now()
    p.log({ dir: 'meta', note: 'sending turn/interrupt' })
    await p.request('turn/interrupt', { threadId: p.threadId, turnId: p.turnId })
    await t.done
    p.log({ dir: 'meta', interruptToCompletedMs: Date.now() - sent })
  },
  async steer(p) {
    await p.init()
    await p.startThread()
    const t = await p.turn('Count from 1 to 40, one number per line, slowly. Do not use any tools.', {}, 'steer while running')
    await p.next((m) => m.method === 'item/agentMessage/delta')
    p.log({ dir: 'meta', note: 'sending turn/steer' })
    await p.request('turn/steer', { threadId: p.threadId, expectedTurnId: p.turnId, input: [{ type: 'text', text: 'Stop counting now and reply only with the word STEERED.' }] })
    await t.done
  },
  async models(p) {
    await p.init()
    const list = await p.request('model/list', {})
    await p.startThread()
    const models = list.result?.data ?? []
    const def = models.find((m) => m.isDefault) ?? models[0]
    const other = models.find((m) => m !== def) ?? def
    const effort = other.supportedReasoningEfforts?.at(0)?.reasoningEffort ?? 'low'
    const t = await p.turn('Reply with exactly: ok', { model: other.model, effort }, `model/effort override ${other.model}/${effort}`)
    await t.done
    await p.request('thread/read', { threadId: p.threadId, includeTurns: false })
  },
  async resume(p, threadId) {
    await p.init()
    const r = await p.request('thread/resume', { threadId, cwd: p.repo, approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' })
    p.threadId = r.result?.thread?.id
    const t = await p.turn('What single word did you reply with in your previous turn? Reply with just that word.', {}, 'turn after resume in new process')
    await t.done
  },
  async resume_light(p, threadId) {
    await p.init()
    const light = await p.request('thread/resume', { threadId, cwd: p.repo, excludeTurns: true })
    p.log({ dir: 'meta', excludeTurnsResponseBytes: JSON.stringify(light).length })
    await p.request('thread/resume', { threadId: '00000000-0000-7000-8000-000000000000', cwd: p.repo })
    await p.request('thread/resume', { threadId: 'not-a-thread-id', cwd: p.repo })
  },
  async lock_holder(p, threadId) {
    await p.init()
    await p.request('thread/resume', { threadId, cwd: p.repo, excludeTurns: true })
    p.log({ dir: 'meta', note: 'holding thread' })
    await new Promise((r) => setTimeout(r, Number(process.env.HOLD_MS ?? 45000)))
  },
  async env_override(p) {
    await p.init()
    await p.startThread({ config: JSON.parse(process.env.ENV_OVERRIDE ?? '{}') })
    p.handlers['item/commandExecution/requestApproval'] = () => ({ decision: 'accept' })
    const t = await p.turn(`Run this exact shell command once and report its output: ${ENV_CMD}`, { approvalPolicy: 'untrusted' }, `DM_SESSION_TOKEN with override ${process.env.ENV_OVERRIDE ?? ''}`)
    await t.done
  },
  async permissions(p) {
    await p.init()
    await p.startThread({ sandbox: 'read-only', approvalPolicy: { granular: { mcp_elicitations: true, rules: true, sandbox_approval: true, request_permissions: true, skill_approval: true } } })
    const t = await p.turn('Use your request_permissions tool to request write access to the current working directory, then stop. Do not run any shell command.', {}, 'permissions request')
    await t.done
  },
}

/** Codex processes with parents and command lines (Windows), for the TUI daemon check. */
function codexProcesses() {
  const ps = "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'codex*' } | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine }"
  return execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim().split(/\r?\n/)
}

/**
 * Observation 12: `codex resume --no-daemon <threadId>` in a real console. node-pty is built for Electron's ABI, so run
 * this one with `ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron.exe scripts/spike/codex/probe.mjs tui_resume <id>`.
 * No input is typed, so it spends no model turn.
 */
async function tuiResume(threadId) {
  const { createRequire } = await import('node:module')
  const pty = createRequire(import.meta.url)('node-pty')
  mkdirSync(RUNS, { recursive: true })
  const out = join(RUNS, 'tui_resume.log')
  const note = (k, v) => appendFileSync(out, `## ${k}\n${Array.isArray(v) ? v.join('\n') : v}\n`)
  writeFileSync(out, '')
  note('processes before', codexProcesses())
  const args = ['resume', '--no-daemon', ...CODEX_CONTAINMENT_ARGS, threadId]
  note('argv', JSON.stringify(args))
  const term = pty.spawn(codexExe(), args, { cols: 160, rows: 50, cwd: makeRepo(), env: childEnv() })
  let screen = ''
  term.onData((d) => { screen += d })
  let exit = null
  term.onExit((e) => { exit = e })
  await new Promise((r) => setTimeout(r, 20000))
  note('processes during', codexProcesses())
  const esc = String.fromCharCode(27)
  const bel = String.fromCharCode(7)
  const ansi = new RegExp(`${esc}\\[[0-9;?]*[ -/]*[@-~]|${esc}\\][^${bel}]*${bel}|${esc}[=>()][0-9A-Za-z]?`, 'g')
  const plain = screen.replace(ansi, '')
  note('screen (ANSI stripped)', plain)
  note('history visible', `pong=${plain.includes('pong')} prompt=${plain.includes('Reply with exactly the word')}`)
  note('exit before kill', JSON.stringify(exit))
  if (!exit) execFileSync('taskkill', ['/pid', String(term.pid), '/t', '/f'], { stdio: 'ignore' })
  await new Promise((r) => setTimeout(r, 3000))
  note('processes after', codexProcesses())
  console.log(out)
}

/** Replace every absolute user path with C:/fixture and mask anything token-shaped, recursively. */
function redact(value) {
  if (typeof value === 'string') {
    return value
      .replace(/C:(\\\\|\\|\/)Users(\\\\|\\|\/)[^\\/\s"'`]+((\\\\|\\|\/)AppData(\\\\|\\|\/)Local(\\\\|\\|\/)Temp(\\\\|\\|\/)dm1094-repo-[A-Za-z0-9]+)?/gi, 'C:/fixture')
      .replace(/\b(dmg|at|ka)_[A-Za-z0-9]+/g, '<masked>')
  }
  if (Array.isArray(value)) return value.map(redact)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]))
  return value
}

/**
 * Writes the redacted golden pair `<name>.in.jsonl` (what the client wrote to stdin) and `<name>.out.jsonl` (what
 * codex wrote to stdout) from a recorded wire transcript: `node probe.mjs golden <wireScenario> <goldenName>`.
 */
function writeGolden(wireScenario, name) {
  const dir = join(import.meta.dirname, '..', '..', '..', 'src', 'main', 'agentChat', '__fixtures__', 'codex')
  const entries = readFileSync(join(RUNS, `${wireScenario}.wire.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  for (const dirName of ['in', 'out']) {
    const lines = entries.filter((e) => e.dir === dirName).map((e) => JSON.stringify(redact(e.msg)))
    writeFileSync(join(dir, `${name}.${dirName}.jsonl`), lines.join('\n') + '\n')
  }
}

async function main() {
  const [scenario, arg] = process.argv.slice(2)
  if (scenario === 'tui_resume') { await tuiResume(arg); process.exit(0) }
  if (scenario === 'golden') { writeGolden(arg, process.argv[4] ?? arg); return }
  const fn = scenarios[scenario]
  if (!fn) throw new Error(`unknown scenario ${scenario}; one of tui_resume, ${Object.keys(scenarios).join(', ')}`)
  const extra = process.env.PROBE_EXTRA_ARGS ? JSON.parse(process.env.PROBE_EXTRA_ARGS) : []
  const p = new Probe(scenario, extra)
  try {
    await fn(p, arg)
  } catch (e) {
    p.log({ dir: 'meta', error: String(e) })
    console.error(e)
  }
  const exit = await p.close()
  console.log(JSON.stringify({ scenario, threadId: p.threadId, turnId: p.turnId, exit, wire: p.wire }))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main()
