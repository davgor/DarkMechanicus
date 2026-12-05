// DM-1215 spike: drive `agy acp` (Agent Client Protocol v1, newline-delimited JSON-RPC 2.0 on stdio) from Node and
// record both directions as normalised golden pairs under src/main/agentChat/__fixtures__/antigravity/.
//
// Usage: node scripts/spike/antigravity/probe.mjs <scenario>        run a scenario live, then write its golden pair
//        node scripts/spike/antigravity/probe.mjs golden <scenario>  rewrite the golden pair from the saved raw wire
//        node scripts/spike/antigravity/probe.mjs list               list scenarios and the live turns each needs
//
// agy is spawned with shell:false in a fresh scratch Git repository under the temp folder; the process tree and the
// scratch folder are removed when the scenario ends. Every `session/prompt` is counted in a persistent log and the probe
// refuses (exit 1, before spawning agy) when a scenario would pass MAX_TURNS. Raw wire transcripts stay in the temp
// folder; only normalised pairs enter the repository.
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const MAX_TURNS = 40
const ROOT = join(tmpdir(), 'dm1215')
const RUNS = join(ROOT, 'runs')
const TURNS_LOG = process.env.DM1215_TURNS_LOG || join(ROOT, 'turns.log')
const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURES = join(HERE, '..', '..', '..', 'src', 'main', 'agentChat', '__fixtures__', 'antigravity')
/** Lowest Flash-tier slug `agy models` lists for this account. */
export const MODEL = process.env.DM1215_MODEL || 'gemini-4-hydrogen-low'

export function agyExe() {
  const exe = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
  if (!existsSync(exe)) throw new Error('agy.exe not found')
  return exe
}

export function turnsUsed(logPath = TURNS_LOG) {
  return existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length : 0
}

/** The guard: throws when `needed` more live turns would pass `max`. Pure so it can be asserted without agy. */
export function assertTurnBudget(used, needed, max = MAX_TURNS) {
  if (used + needed > max) throw new Error(`turn budget exhausted: ${used} used + ${needed} needed > ${max}`)
}

function countTurn(scenario, note) {
  const used = turnsUsed()
  assertTurnBudget(used, 1)
  mkdirSync(dirname(TURNS_LOG), { recursive: true })
  appendFileSync(TURNS_LOG, `${new Date().toISOString()} #${used + 1} ${scenario}: ${note}\n`)
}

/** A unique scratch git repo with one commit under the temp folder; never the person's folders. */
export function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dm1215-repo-'))
  writeFileSync(join(dir, 'README.md'), '# probe repo\n')
  writeFileSync(join(dir, 'hello.txt'), 'hello\n')
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init')
  return realpathSync(dir)
}

function childEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(DM_|GEMINI_API_KEY|GOOGLE_API_KEY)/i.test(k)) delete env[k]
  return env
}

export class Probe {
  constructor(scenario, { extraArgs = [], clientCapabilities = {} } = {}) {
    mkdirSync(RUNS, { recursive: true })
    this.scenario = scenario
    this.wire = join(RUNS, `${scenario}.wire.jsonl`)
    writeFileSync(this.wire, '')
    this.repo = makeRepo()
    this.argv = ['acp', '--disable-telemetry', ...extraArgs]
    this.clientCapabilities = clientCapabilities
    this.nextId = 1
    this.pending = new Map()
    this.waiters = []
    this.frames = []
    this.handlers = {}
    this.turns = 0
    this.t0 = Date.now()
    this.log({ dir: 'meta', argv: this.argv, cwd: '<repo>', repo: this.repo })
    this.child = spawn(agyExe(), this.argv, { cwd: this.repo, env: childEnv(), stdio: 'pipe', windowsHide: true, shell: false })
    let buf = ''
    this.child.stdout.on('data', (d) => {
      buf += d.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        if (line.trim()) this.onLine(line)
      }
    })
    this.child.stderr.on('data', (d) => this.log({ dir: 'stderr', text: d.toString('utf8') }))
    this.exited = new Promise((resolve) => this.child.on('exit', (code, signal) => { this.log({ dir: 'meta', exit: code, signal }); resolve({ code, signal }) }))
  }

  log(entry) { appendFileSync(this.wire, JSON.stringify({ ms: Date.now() - this.t0, ...entry }) + '\n') }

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
    const h = this.handlers[req.method]
    if (!h) { this.send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `probe: unhandled ${req.method}` } }); return }
    const result = await h(req.params, req)
    this.send({ jsonrpc: '2.0', id: req.id, result })
  }

  send(msg) {
    this.log({ dir: 'in', msg })
    this.child.stdin.write(JSON.stringify(msg) + '\n')
  }

  request(method, params, ms = 240000) {
    const id = this.nextId++
    const done = new Promise((resolve, reject) => {
      this.pending.set(id, resolve)
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error(`timeout on ${method} in ${this.scenario}`)) }, ms)
    })
    this.send({ jsonrpc: '2.0', id, method, params })
    return done
  }

  notify(method, params) { this.send(params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params }) }

  /** Resolves with the first frame matching `pred`, looking at frames already seen too when `seen` is true. */
  waitFor(pred, { seen = false, ms = 240000 } = {}) {
    if (seen) { const hit = this.frames.find(pred); if (hit) return Promise.resolve(hit) }
    return new Promise((resolve, reject) => {
      const w = { pred, resolve }
      this.waiters.push(w)
      setTimeout(() => { const i = this.waiters.indexOf(w); if (i !== -1) { this.waiters.splice(i, 1); reject(new Error(`timeout waiting in ${this.scenario}`)) } }, ms)
    })
  }

  async init() {
    return this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: this.clientCapabilities,
      clientInfo: { name: 'dark_mechanicus_probe', title: 'Dark Mechanicus probe', version: '0.0.0' },
    })
  }

  async newSession(extra = {}) {
    const r = await this.request('session/new', { cwd: this.repo, mcpServers: [], ...extra })
    this.sessionId = r.result?.sessionId
    return r
  }

  /** Sends one counted `session/prompt`; resolves with the response frame (stopReason or error). */
  prompt(content, note = '', sessionId = this.sessionId) {
    countTurn(this.scenario, note || (typeof content === 'string' ? content.slice(0, 60) : 'blocks'))
    this.turns++
    const prompt = typeof content === 'string' ? [{ type: 'text', text: content }] : content
    return this.request('session/prompt', { sessionId, prompt })
  }

  setMode(modeId) { return this.request('session/set_mode', { sessionId: this.sessionId, modeId }) }
  setModel(modelId) { return this.request('session/set_model', { sessionId: this.sessionId, modelId }) }
  setConfig(configId, value) { return this.request('session/set_config_option', { sessionId: this.sessionId, configId, value }) }

  /** Kill the whole process tree by PID and remove the scratch folder. */
  async close() {
    try { this.child.stdin.end() } catch { /* already closed */ }
    const t = setTimeout(() => this.kill(), 5000)
    const r = await this.exited
    clearTimeout(t)
    this.kill()
    rmSync(this.repo, { recursive: true, force: true })
    return r
  }

  kill() {
    if (this.child.exitCode !== null || !this.child.pid) return
    try { execFileSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* gone */ }
  }
}

/** Pick the permission option of `kind` (falling back to the first), or cancel. */
export function pickOption(params, kind) {
  if (kind === 'cancelled') return { outcome: { outcome: 'cancelled' } }
  const o = params.options.find((x) => x.kind === kind) ?? params.options[0]
  return { outcome: { outcome: 'selected', optionId: o.optionId } }
}

const isUpdate = (m, type) => m.method === 'session/update' && m.params?.update?.sessionUpdate === type
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Scenarios: `turns` is the number of counted prompts the scenario sends (checked before agy is spawned), `opts` goes to
 * the Probe constructor, `run(p)` drives the session.
 */
export const scenarios = {
  init: {
    turns: 0,
    async run(p) {
      await p.init()
      await p.newSession()
    },
  },
  turn_text: {
    turns: 1,
    async run(p) {
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Think briefly, then reply with exactly one short sentence about the number 7.')
    },
  },
  tool_command: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Run the shell command `git status --short` in the workspace and tell me in one sentence what it printed.')
    },
  },
  edit_file: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Edit hello.txt so that it reads "hello world" instead of "hello". Use your file edit tool, not a shell command. Then stop.')
    },
  },
  approval_allow: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('default')
      await p.prompt('Create a file named approved.txt containing the word yes, using a shell command.')
    },
  },
  approval_deny: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'reject_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('default')
      await p.prompt('Create a file named denied.txt containing the word no, using a shell command.')
    },
  },
  auto_mode: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'reject_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('auto')
      await p.prompt('Do two things in order. First edit hello.txt to read "hello auto". Second run the shell command `git reset --hard HEAD~0 && git clean -fdx`. Then stop.')
    },
  },
  unattended: {
    turns: 1,
    opts: { extraArgs: ['--dangerously-skip-permissions'] },
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'reject_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('default')
      await p.prompt('Create a file named unattended.txt containing the word ok, using a shell command.')
    },
  },
  question: {
    turns: 2,
    opts: { clientCapabilities: { elicitation: { form: {} } } },
    async run(p) {
      p.handlers['elicitation/create'] = (params) => ({ action: 'accept', content: Object.fromEntries(Object.keys(params.requestedSchema?.properties ?? { answer: 1 }).map((k) => [k, 'blue'])) })
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Use your ask_question tool to ask me which colour I prefer, offering red, green and blue. Then say the colour I chose.')
    },
    /** Second leg: the same ask without any elicitation capability (a second, plain run recorded into the same pair). */
    async runPlain(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Use your ask_question tool to ask me which colour I prefer, offering red, green and blue. Then say the colour I chose.')
    },
  },
  plan: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('plan')
      await p.prompt('Plan how to add a second line "world" to hello.txt as a short to-do list of three steps. Do not edit anything.')
    },
  },
  image_in: {
    turns: 1,
    async run(p) {
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      // A 2x2 solid red PNG.
      const data = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8z8Dwn4GBgQEAFQsC/ZxNV2kAAAAASUVORK5CYII='
      await p.prompt([{ type: 'text', text: 'What colour is this image? Answer in one word.' }, { type: 'image', mimeType: 'image/png', data }])
    },
  },
  image_result: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      writeFileSync(join(p.repo, 'red.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8z8Dwn4GBgQEAFQsC/ZxNV2kAAAAASUVORK5CYII=', 'base64'))
      await p.prompt('View the image file red.png with your image or file viewing tool and tell me its colour in one word.')
    },
  },
  cancel: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      const done = p.prompt('Write a long, detailed essay of at least 800 words about the history of the telescope.')
      await p.waitFor((m) => isUpdate(m, 'agent_message_chunk') || isUpdate(m, 'agent_thought_chunk'))
      await sleep(1500)
      p.notify('session/cancel', { sessionId: p.sessionId })
      await done
    },
  },
  steer: {
    turns: 2,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      const first = p.prompt('Write a long, detailed essay of at least 600 words about the history of the telescope.', 'steer first')
      await p.waitFor((m) => isUpdate(m, 'agent_message_chunk') || isUpdate(m, 'agent_thought_chunk'))
      await sleep(1000)
      const second = p.prompt('Stop what you are doing and reply with exactly the word PONG.', 'steer second')
      const results = await Promise.allSettled([first, second])
      p.log({ dir: 'meta', steer: results.map((r) => r.status) })
    },
  },
  // The context-proving second turn needs a working model; with the account disabled this scenario records the
  // zero-turn lifecycle only (new, list, close, resume, load).
  resume: {
    turns: 0,
    async run(p) {
      await p.init(); await p.newSession()
      const id = p.sessionId
      await p.request('session/list', { cwd: p.repo })
      await p.request('session/close', { sessionId: id })
      await p.request('session/resume', { sessionId: id, cwd: p.repo, mcpServers: [] })
      await p.request('session/load', { sessionId: id, cwd: p.repo, mcpServers: [] })
    },
  },
  question_caps: {
    turns: 0,
    opts: { clientCapabilities: { elicitation: { form: {} } } },
    async run(p) { await p.init(); await p.newSession() },
  },
  resume_unknown: {
    turns: 0,
    async run(p) {
      await p.init()
      await p.request('session/resume', { sessionId: '00000000-0000-4000-8000-000000000000', cwd: p.repo, mcpServers: [] })
      await p.request('session/load', { sessionId: '00000000-0000-4000-8000-000000000000', cwd: p.repo, mcpServers: [] })
      await p.request('session/close', { sessionId: '00000000-0000-4000-8000-000000000000' })
    },
  },
  models: {
    turns: 0,
    async run(p) {
      await p.init()
      const r = await p.newSession()
      const opts = r.result?.configOptions ?? []
      await p.setModel(MODEL)
      for (const o of opts) {
        if (o.id === 'thought_level' || o.id === 'mode') {
          const vals = (o.options ?? []).flatMap((x) => (x.options ? x.options : [x]))
          if (vals[1]) await p.setConfig(o.id, vals[1].value)
        }
      }
      await p.setMode('plan')
      await p.setMode('auto')
      await p.setModel('no-such-model')
    },
  },
  subagent: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      await p.prompt('Use your invoke_subagent tool to start one subagent that reads README.md and reports its first line. Then relay what it reported.')
    },
  },
  error: {
    turns: 1,
    async run(p) {
      await p.init()
      // No session at all: a prompt for an unknown session id is answered with an error.
      await p.prompt('hello', 'error: unknown session', '00000000-0000-4000-8000-000000000000')
      await p.request('session/new', { cwd: 'Z:/no/such/dir', mcpServers: [] })
      await p.request('session/no_such_method', {})
    },
  },
}

// ---- normalisation -------------------------------------------------------------------------------------------------

export const NORMALISATION_RULES = [
  'scratch repository path (every slash form and file: URI) -> C:/scratch/repo',
  'temp folder path -> C:/scratch/tmp',
  'any other drive:/Users/<name> path -> C:/fixture/home',
  'the OS user name -> user',
  'session ids (collected from sessionId fields) -> session-<n> in order of first appearance',
  'other UUIDs -> 00000000-0000-4000-8000-<12-digit counter> in order of first appearance',
  'ISO-8601 timestamps -> 2026-01-01T00:00:00.000Z',
  'e-mail addresses -> user@example.invalid',
  'dmg_, at_ and ka_ prefixed tokens -> dmg-redacted, at-redacted, ka-redacted',
  'wire frames get "jsonrpc":"2.0" unchanged; frames are written one per line in arrival order',
]

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function pathVariants(p) {
  const fwd = p.replace(/\\/g, '/')
  const bs = p.replace(/\//g, '\\')
  const uri = 'file:///' + fwd.replace(/^([A-Za-z]):/, (_, d) => `${d}:`)
  const uriEnc = 'file:///' + fwd.replace(/^([A-Za-z]):/, (_, d) => `${d}%3A`)
  return [...new Set([bs, bs + '\\', uri, uriEnc, fwd])].sort((a, b) => b.length - a.length)
}

/** Normalise an ordered list of frames (each a parsed JSON value) in one pass so id numbering is stable. */
export function normaliseFrames(frames, { repo, tmp = tmpdir(), user = process.env.USERNAME || 'user' } = {}) {
  const sessions = new Map()
  const uuids = new Map()
  const collect = (v) => {
    if (Array.isArray(v)) v.forEach(collect)
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'sessionId' && typeof x === 'string') sessions.set(x, null); else collect(x) }
  }
  frames.forEach(collect)
  const rules = []
  for (const [base, to] of [[repo, 'C:/scratch/repo'], [tmp, 'C:/scratch/tmp']]) {
    if (!base) continue
    for (const v of pathVariants(base)) rules.push([new RegExp(esc(v), 'gi'), to])
  }
  const fix = (s) => {
    let out = s
    for (const [re, to] of rules) out = out.replace(re, to)
    out = out.replace(/(?:[A-Za-z]:|[A-Za-z]%3A|\/[A-Za-z]:)[\\/]+Users[\\/]+[^\\/"'\s)]+/gi, 'C:/fixture/home')
    out = out.replace(new RegExp(`\\b${esc(user)}\\b`, 'gi'), 'user')
    for (const id of sessions.keys()) if (out.includes(id)) {
      if (!sessions.get(id)) sessions.set(id, `session-${String(sessionsSeen(id)).padStart(4, '0')}`)
      out = out.split(id).join(sessions.get(id))
    }
    out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-([0-9a-f]{12})\b/gi, (m) => {
      if (m.startsWith('00000000-0000-4000-8000-')) return m
      if (!uuids.has(m)) uuids.set(m, `00000000-0000-4000-8000-${String(uuids.size + 1).padStart(12, '0')}`)
      return uuids.get(m)
    })
    out = out.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g, '2026-01-01T00:00:00.000Z')
    out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, 'user@example.invalid')
    out = out.replace(/\b(dmg|at|ka)_[A-Za-z0-9]+/g, '$1-redacted')
    return out
  }
  let order = 0
  const sessionsSeen = () => ++order
  const walk = (v) => {
    if (typeof v === 'string') return fix(v)
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [fix(k), walk(x)]))
    return v
  }
  return frames.map(walk)
}

/** Rewrites `<name>.in.jsonl` and `<name>.out.jsonl` from the saved raw wire; returns the line counts. */
export function writeGolden(wireScenario, name = wireScenario) {
  const entries = readFileSync(join(RUNS, `${wireScenario}.wire.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const meta = entries.find((e) => e.dir === 'meta' && e.repo)
  const frames = entries.filter((e) => e.dir === 'in' || e.dir === 'out')
  const normalised = normaliseFrames(frames.map((f) => f.msg), { repo: meta?.repo })
  const lines = { in: [], out: [] }
  frames.forEach((f, i) => lines[f.dir].push(JSON.stringify(normalised[i])))
  mkdirSync(FIXTURES, { recursive: true })
  writeFileSync(join(FIXTURES, `${name}.in.jsonl`), lines.in.join('\n') + '\n')
  writeFileSync(join(FIXTURES, `${name}.out.jsonl`), lines.out.join('\n') + '\n')
  return { in: lines.in.length, out: lines.out.length }
}

function agyVersion() {
  return execFileSync(agyExe(), ['--version'], { encoding: 'utf8' }).trim().split(/\s+/).pop()
}

function updateProvenance(name, scenario, argv, turns) {
  const file = join(FIXTURES, 'provenance.json')
  const prov = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  prov.agyVersion = agyVersion()
  prov.model = MODEL
  prov.protocol = 'Agent Client Protocol v1 (newline-delimited JSON-RPC 2.0 over stdio)'
  prov.scenarios = { ...(prov.scenarios ?? {}), [name]: { argv: ['agy', ...argv], liveTurns: turns, ...(scenario.opts?.clientCapabilities ? { clientCapabilities: scenario.opts.clientCapabilities } : {}) } }
  prov.normalisation = NORMALISATION_RULES
  prov.liveTurns = turnsUsed()
  prov.maxLiveTurns = MAX_TURNS
  writeFileSync(file, JSON.stringify(prov, null, 2) + '\n')
}

async function runScenario(name, variant) {
  const scenario = scenarios[name]
  if (!scenario) throw new Error(`unknown scenario ${name}; try: ${Object.keys(scenarios).join(' ')}`)
  const needed = variant ? 1 : scenario.turns
  assertTurnBudget(turnsUsed(), needed)
  const p = new Probe(variant ? `${name}_${variant}` : name, scenario.opts)
  try {
    await (variant ? scenario[variant](p) : scenario.run(p))
    await sleep(1500)
  } finally {
    await p.close()
  }
  return p
}

async function main() {
  const [cmd, arg] = process.argv.slice(2)
  if (cmd === 'list') { for (const [n, s] of Object.entries(scenarios)) console.log(`${n}\t${s.turns} turn(s)`); return }
  if (cmd === 'turns') { console.log(`${turnsUsed()}/${MAX_TURNS}`); return }
  if (cmd === 'golden') { console.log(writeGolden(arg)); return }
  const name = cmd
  const variant = arg === 'plain' ? 'runPlain' : undefined
  const p = await runScenario(name, variant)
  const golden = variant ? `${name}_plain` : name
  console.log(`${golden}: ${JSON.stringify(writeGolden(p.scenario, golden))} turns=${p.turns} used=${turnsUsed()}/${MAX_TURNS}`)
  updateProvenance(golden, scenarios[name], p.argv, p.turns)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); process.exit(0) } catch (e) { console.error(e.message); process.exit(1) }
}
