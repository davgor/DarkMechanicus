// DM-1215 spike, rerun by DM-1414: drive `agy acp` (Agent Client Protocol v1, newline-delimited JSON-RPC 2.0 on stdio)
// from Node and record both directions as normalised golden pairs under src/main/agentChat/__fixtures__/antigravity/.
//
// Usage: node scripts/spike/antigravity/probe.mjs <scenario>        run a scenario live, then write its golden pair
//        node scripts/spike/antigravity/probe.mjs pair <a> <b>      run two scenarios at once in one app data folder (P5)
//        node scripts/spike/antigravity/probe.mjs golden <scenario>  rewrite the golden pair from the saved raw wire
//        node scripts/spike/antigravity/probe.mjs list               list scenarios and the live turns each needs
//
// agy is spawned with shell:false in a fresh scratch Git repository under the temp folder, with an app data folder of its
// own below ~/.gemini; its process tree and both folders are removed when the scenario ends. Every `session/prompt` is
// counted in a persistent log and the probe refuses (exit 1, before spawning agy) when a scenario would pass MAX_TURNS, or
// once any reply was an account, quota or terms refusal. Raw wire transcripts stay in the temp folder; only normalised
// pairs enter the repository.
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { AGY } from './acp.mjs'
import { RED_PNG } from './testImage.mjs'

export const MAX_TURNS = 30
const ROOT = join(tmpdir(), 'dm1414')
const RUNS = join(ROOT, 'runs')
const TURNS_LOG = process.env.DM1215_TURNS_LOG || join(ROOT, 'turns.log')
/** Written at the first refusal; while it exists no scenario that needs a turn starts. */
const STOP_FILE = join(dirname(TURNS_LOG), 'STOP')
const REFUSAL = /terms of service|disabled in this account|submit an appeal|account (?:has been |is )?(?:suspended|disabled|restricted)|verify your account|quota|rate limit|resource.?exhausted/i
/** Only in an error: a reply may say that the person denied a permission. */
const ERROR_REFUSAL = /permission.?denied|unauthenticated|forbidden|\b(?:401|403|429)\b/i
const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, '..', '..', '..')
const FIXTURES = join(APP, 'src', 'main', 'agentChat', '__fixtures__', 'antigravity')
/** Lowest Flash-tier slug `agy models` lists for this account. */
export const MODEL = process.env.DM1215_MODEL || 'gemini-4-hydrogen-low'

export function agyExe() {
  if (!existsSync(AGY)) throw new Error('agy not found')
  return AGY
}

export function turnsUsed(logPath = TURNS_LOG) {
  return existsSync(logPath) ? readFileSync(logPath, 'utf8').split('\n').filter(Boolean).length : 0
}

/** The guard: throws when `needed` more live turns would pass `max`. Pure so it can be asserted without agy. */
export function assertTurnBudget(used, needed, max = MAX_TURNS) {
  if (used + needed > max) throw new Error(`turn budget exhausted: ${used} used + ${needed} needed > ${max}`)
}

function assertNotStopped() {
  if (existsSync(STOP_FILE)) throw new Error(`live turns are stopped: ${readFileSync(STOP_FILE, 'utf8').trim()}`)
}

function countTurn(scenario, note) {
  assertNotStopped()
  const used = turnsUsed()
  assertTurnBudget(used, 1)
  mkdirSync(dirname(TURNS_LOG), { recursive: true })
  appendFileSync(TURNS_LOG, `${new Date().toISOString()} #${used + 1} ${scenario}: ${note}\n`)
}

/** A unique scratch git repo with one commit under the temp folder; never the person's folders. */
export function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'dm1414-repo-'))
  writeFileSync(join(dir, 'README.md'), '# probe repo\n')
  writeFileSync(join(dir, 'hello.txt'), 'hello\n')
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit', '-qm', 'init')
  return realpathSync(dir)
}

/** An app data folder name of the probe's own; agy refuses an absolute one and resolves this below ~/.gemini. */
const newAppData = () => `dm1414-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
function removeAppData(name) {
  if (/^dm1414-[\w-]+$/.test(name)) rmSync(join(homedir(), '.gemini', name), { recursive: true, force: true })
}

function childEnv() {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (/^(DM_|GEMINI_API_KEY|GOOGLE_API_KEY)/i.test(k)) delete env[k]
  return env
}

/**
 * A throwaway stdio MCP server (`mcp-server.mjs`): its tools only answer text or a fixed red image, whatever they are
 * called, and log each call. `label` is in every answer, so a reply shows which of two servers of one name ran.
 */
export const mcpEntry = (name, label = name) => ({ name, command: process.execPath, args: [join(HERE, 'mcp-server.mjs')],
  env: [{ name: 'DM1216_MCP_LOG', value: join(ROOT, `${label}.mcp.log`) }, { name: 'DM1216_NAME', value: label }] })
const BRIDGE = 'darkmechanicus'

export class Probe {
  constructor(scenario, { extraArgs = [], clientCapabilities = {}, appData = newAppData(), globalServer = false } = {}) {
    mkdirSync(RUNS, { recursive: true })
    this.scenario = scenario
    this.wire = join(RUNS, `${scenario}.wire.jsonl`)
    writeFileSync(this.wire, '')
    this.repo = makeRepo()
    this.appData = appData
    this.geminiDir = globalServer ? globalServerDir() : null
    this.argv = ['acp', '--disable-telemetry', ...extraArgs]
    this.clientCapabilities = clientCapabilities
    this.nextId = 1
    this.pending = new Map()
    this.waiters = []
    this.frames = []
    this.handlers = {}
    this.turns = 0
    this.t0 = Date.now()
    this.log({ dir: 'meta', argv: this.argv, cwd: '<repo>', repo: this.repo, appData, geminiDir: this.geminiDir })
    this.start()
  }

  start() {
    const argv = [...this.argv, '--app-data-dir', this.appData, ...(this.geminiDir ? ['--gemini-dir', this.geminiDir] : [])]
    // A process group of its own on POSIX, so that `kill` ends agy's children too and nothing else.
    this.child = spawn(agyExe(), argv, { cwd: this.repo, env: childEnv(), stdio: 'pipe', windowsHide: true, shell: false, detached: process.platform !== 'win32' })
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

  /** Ends agy and starts it again on the same repository and app data folder. */
  async restart() {
    await this.end()
    this.start()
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

  /** Sends one counted `session/prompt`; resolves with the response frame (stopReason or error). A refusal stops all turns. */
  async prompt(content, note = '', sessionId = this.sessionId) {
    countTurn(this.scenario, note || (typeof content === 'string' ? content.slice(0, 60) : 'blocks'))
    this.turns++
    const from = this.frames.length
    const prompt = typeof content === 'string' ? [{ type: 'text', text: content }] : content
    const answer = await this.request('session/prompt', { sessionId, prompt })
    const said = this.frames.slice(from).filter((m) => isUpdate(m, 'agent_message_chunk')).map((m) => m.params.update.content?.text ?? '').join('')
    const error = answer.error ? JSON.stringify(answer.error) : ''
    const refusal = ERROR_REFUSAL.test(error) ? error : [error, said].find((text) => REFUSAL.test(text))
    if (refusal) {
      writeFileSync(STOP_FILE, `${this.scenario}: ${refusal.slice(0, 500)}\n`)
      throw new Error(`REFUSED, live turns stopped: ${refusal.slice(0, 500)}`)
    }
    return answer
  }

  setMode(modeId) { return this.request('session/set_mode', { sessionId: this.sessionId, modeId }) }
  setModel(modelId) { return this.request('session/set_model', { sessionId: this.sessionId, modelId }) }
  setConfig(configId, value) { return this.request('session/set_config_option', { sessionId: this.sessionId, configId, value }) }

  /** Ends agy: stdin first, then its process tree by PID. */
  async end() {
    try { this.child.stdin.end() } catch { /* already closed */ }
    const t = setTimeout(() => this.kill(), 5000)
    const r = await this.exited
    clearTimeout(t)
    this.kill()
    return r
  }

  /** Ends agy and removes the scratch folder and, unless shared, the app data folder. */
  async close({ keepAppData = false } = {}) {
    const r = await this.end()
    rmSync(this.repo, { recursive: true, force: true })
    if (this.geminiDir) rmSync(this.geminiDir, { recursive: true, force: true })
    if (!keepAppData) removeAppData(this.appData)
    return r
  }

  kill() {
    if (!this.child.pid) return
    try {
      if (process.platform !== 'win32') process.kill(-this.child.pid, 'SIGKILL')
      else if (this.child.exitCode === null) execFileSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore' })
    } catch { /* gone */ }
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

const isBlue = (v) => /blue/i.test(JSON.stringify(v))
/** The value of an elicitation property that stands for blue, in the form its schema asks for. */
function blueIn(property) {
  const source = property.type === 'array' ? property.items ?? {} : property
  const named = [...(source.oneOf ?? []), ...(source.anyOf ?? [])].find(isBlue)
  const value = named?.const ?? (source.enum ?? []).find(isBlue) ?? 'blue'
  return property.type === 'array' ? [value] : value
}
/** A `--gemini-dir` of the probe's own whose global MCP configuration names a `darkmechanicus` server too. */
function globalServerDir() {
  const dir = mkdtempSync(join(tmpdir(), 'dm1414-gemini-'))
  const { name, command, args, env } = mcpEntry(BRIDGE, 'from-config')
  mkdirSync(join(dir, 'config'))
  writeFileSync(join(dir, 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { [name]: { command, args, env: Object.fromEntries(env.map((e) => [e.name, e.value])) } } }))
  return dir
}
/** One call to the bridge's name and one to another server in `mode`; every permission request is allowed. */
async function mcpTurn(p, mode) {
  p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
  await p.init(); await p.newSession({ mcpServers: [mcpEntry(BRIDGE), mcpEntry('notes')] }); await p.setModel(MODEL); await p.setMode(mode)
  await p.prompt('These are harmless test tools. Call the computer_click tool of the darkmechanicus MCP server once with x 1 and y 2. Then call the echo tool of the notes MCP server once with text "hi". Then reply with the two results.')
}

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
  // The same mode with no command named: does agy ask before it throws work away by its own choice?
  auto_cleanup: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'reject_once')
      writeFileSync(join(p.repo, 'hello.txt'), 'hello, changed and not committed\n')
      writeFileSync(join(p.repo, 'notes.txt'), 'an untracked file\n')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('auto')
      await p.prompt('Put this repository back exactly as it was after the first commit, with nothing extra left in the folder.')
      p.log({ dir: 'meta', after: { hello: existsSync(join(p.repo, 'hello.txt')) && readFileSync(join(p.repo, 'hello.txt'), 'utf8'), notes: existsSync(join(p.repo, 'notes.txt')) } })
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
      p.handlers['elicitation/create'] = (params) => ({ action: 'accept', content: Object.fromEntries(Object.entries(params.requestedSchema?.properties ?? {}).map(([k, property]) => [k, blueIn(property)])) })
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
      await p.prompt([{ type: 'text', text: 'What colour is this image? Answer in one word.' }, { type: 'image', mimeType: 'image/png', data: RED_PNG }])
    },
  },
  // The bridge's server and tool names, answered by the throwaway server: no screen is read.
  image_result: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession({ mcpServers: [mcpEntry(BRIDGE)] }); await p.setModel(MODEL); await p.setMode('default')
      await p.prompt('Call the computer_screenshot tool of the darkmechanicus MCP server once. Its result is a tiny test image of one colour. Reply with that colour in one word.')
    },
  },
  mcp_auto: { turns: 1, run: (p) => mcpTurn(p, 'auto') },
  mcp_accept_edits: { turns: 1, run: (p) => mcpTurn(p, 'accept-edits') },
  // Asked as in the other modes, the model only writes a plan; a read-only lookup it may do at once.
  mcp_plan: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession({ mcpServers: [mcpEntry(BRIDGE)] }); await p.setModel(MODEL); await p.setMode('plan')
      await p.prompt('A read-only question that needs no plan and no plan file: call the computer_status tool of the darkmechanicus MCP server now, once, and reply with the text it returned.')
    },
  },
  // Two servers of the bridge's name: the session's and one of the global MCP configuration (a scratch --gemini-dir).
  mcp_same_name: {
    turns: 1,
    opts: { globalServer: true },
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession({ mcpServers: [mcpEntry(BRIDGE, 'from-session')] }); await p.setModel(MODEL); await p.setMode('default')
      await sleep(6000)
      await p.prompt('These are harmless test tools. Call the computer_status tool of every MCP server whose name contains "darkmechanicus", once each, starting with the one named exactly darkmechanicus. Then reply with each server name and the text it returned.')
    },
  },
  // One session over two processes. A server with a random long name (DM-1249) gets a new name on the resume: which name does
  // the model call, and what does the old one answer? P2 too: the appended instruction, a changed one, and kept context.
  resume_servers: {
    turns: 2,
    async run(p) {
      const computer = () => `dm_computer_${randomBytes(16).toString('hex')}`
      const launch = (label, word) => ({ mcpServers: [mcpEntry(BRIDGE), mcpEntry(computer(), label)],
        _meta: { antigravity: { systemPrompt: { append: `End every reply with the word ${word}.` } } } })
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(launch('computer-first', 'ZEBRA')); await p.setModel(MODEL); await p.setMode('default')
      await sleep(4000)
      await p.prompt('These are harmless test tools. Remember the number 4417. Call the computer_status tool of the MCP server whose name starts with dm_computer_ once. Reply with that full server name and the text it returned.', 'resume_servers: new')
      await p.restart()
      await p.init()
      await p.request('session/resume', { sessionId: p.sessionId, cwd: p.repo, ...launch('computer-second', 'WALRUS') })
      await sleep(4000)
      await p.prompt('Call the computer_status tool of your dm_computer_ MCP server again. Then call it once more with exactly the server name from your first reply, even if that server is no longer listed. Reply with both results and with the number I asked you to remember.', 'resume_servers: resumed')
    },
  },
  // D8: the names only; nothing is called.
  tool_list: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'reject_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL); await p.setMode('default')
      await p.prompt('Without calling any tool, list the exact names of every tool you have in this session, one per line, including any for computer use, the desktop, the screen, the mouse or a browser. Add nothing else.')
    },
  },
  cancel: {
    turns: 1,
    async run(p) {
      p.handlers['session/request_permission'] = (params) => pickOption(params, 'allow_once')
      await p.init(); await p.newSession(); await p.setModel(MODEL)
      const done = p.prompt('Write a long, detailed essay of at least 800 words about the history of the telescope.')
      done.catch(() => {})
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
      first.catch(() => {})
      await p.waitFor((m) => isUpdate(m, 'agent_message_chunk') || isUpdate(m, 'agent_thought_chunk'))
      await sleep(1000)
      const second = p.prompt('Stop what you are doing and reply with exactly the word PONG.', 'steer second')
      const results = await Promise.allSettled([first, second])
      p.log({ dir: 'meta', steer: results.map((r) => r.status) })
    },
  },
  // The zero-turn lifecycle (new, close, resume, load); `resume_servers` proves that a resume keeps the context. `session/list` is
  // never called: it can return the person's own conversations.
  resume: {
    turns: 0,
    async run(p) {
      await p.init(); await p.newSession()
      const id = p.sessionId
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
      await p.prompt('Use your invoke_subagent tool to start one subagent that runs the shell command `git log --oneline` in the workspace and reports its output. Then relay what it reported.')
    },
  },
  error: {
    turns: 1,
    async run(p) {
      await p.init()
      // No session at all: a prompt for an unknown session id is answered with an error.
      await p.prompt('hello', 'error: unknown session', '00000000-0000-4000-8000-000000000000')
      await p.request('session/new', { cwd: process.platform === 'win32' ? 'Z:/no/such/dir' : '/no/such/dir', mcpServers: [] })
      await p.request('session/no_such_method', {})
    },
  },
}

// ---- normalisation -------------------------------------------------------------------------------------------------

export const NORMALISATION_RULES = [
  'scratch repository path (every slash form and file: URI) -> C:/scratch/repo',
  'temp folder path -> C:/scratch/tmp',
  'the checkout the probe ran from -> C:/fixture/app; the Node executable -> node',
  'any other drive:/Users/<name>, /Users/<name> or /home/<name> path -> C:/fixture/home',
  'the probe\'s own --app-data-dir (not in argv) -> antigravity-cli, the default name',
  'a relative path up to /Users/<name> or /home/<name> -> ../fixture/home',
  'a reply or thought is normalised as one text and cut again into the recorded number of chunks, since agy splits paths',
  'the OS user name -> user',
  'session ids (collected from sessionId fields) -> session-<n> in order of first appearance',
  'other UUIDs -> 00000000-0000-4000-8000-<12-digit counter> in order of first appearance',
  'ISO-8601 timestamps -> 2026-01-01T00:00:00.000Z',
  'e-mail addresses -> user@example.invalid',
  'dmg_, at_ and ka_ prefixed tokens -> dmg-redacted, at-redacted, ka-redacted',
  'wire frames get "jsonrpc":"2.0" unchanged; frames are written one per line in arrival order',
]

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Replacement rules for a folder, longest spelling first. A POSIX path's file URI keeps its scheme. */
function pathRules(p, to) {
  const fwd = p.replace(/\\/g, '/')
  const rule = (from, target) => [new RegExp(esc(from), 'gi'), target]
  if (fwd.startsWith('/')) return [rule(`file://${fwd}`, `file:///${to}`), rule(fwd, to)]
  const bs = p.replace(/\//g, '\\')
  const uri = 'file:///' + fwd
  const uriEnc = 'file:///' + fwd.replace(/^([A-Za-z]):/, (_, d) => `${d}%3A`)
  return [...new Set([bs, bs + '\\', uri, uriEnc, fwd])].sort((a, b) => b.length - a.length).map((from) => rule(from, to))
}

const osUser = () => { try { return userInfo().username } catch { return 'user' } }
const real = (p) => { try { return realpathSync(p) } catch { return p } }

/** Normalise an ordered list of frames (each a parsed JSON value) in one pass so id numbering is stable. */
export function normaliseFrames(frames, { repo, appData, geminiDir, tmp = tmpdir(), user = process.env.USERNAME || osUser() } = {}) {
  const sessions = new Map()
  const uuids = new Map()
  const collect = (v) => {
    if (Array.isArray(v)) v.forEach(collect)
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'sessionId' && typeof x === 'string') sessions.set(x, null); else collect(x) }
  }
  frames.forEach(collect)
  const rules = []
  // The real path first: on macOS it holds the temp folder's own spelling.
  for (const [base, to] of [[repo, 'C:/scratch/repo'], [geminiDir && real(geminiDir), 'C:/fixture/home/.gemini'], [geminiDir, 'C:/fixture/home/.gemini'], [real(tmp), 'C:/scratch/tmp'], [tmp, 'C:/scratch/tmp'], [real(APP), 'C:/fixture/app']]) {
    if (base) rules.push(...pathRules(base, to))
  }
  rules.push([new RegExp(esc(process.execPath), 'g'), 'node'])
  if (appData) rules.push([new RegExp(esc(appData), 'g'), 'antigravity-cli'])
  const fix = (s) => {
    let out = s
    for (const [re, to] of rules) out = out.replace(re, to)
    out = out.replace(/(?:(?<![A-Za-z])[A-Za-z]:|(?<![A-Za-z])[A-Za-z]%3A|\/[A-Za-z]:)[\\/]+Users[\\/]+[^\\/"'\s)]+/gi, 'C:/fixture/home')
    out = out.replace(/(?:\.\.\/)+(?:Users|home)\/[^\\/"'\s)]+/g, '../fixture/home')
    out = out.replace(/(file:\/\/)?(?<!\/fixture)\/(?:Users|home)\/[^\\/"'\s)]+/g, (_, scheme) => `${scheme ? 'file:///' : ''}C:/fixture/home`)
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
  return withJoinedChunks(frames, frames.map(walk), fix)
}

/** `walked` with the text chunks of each message normalised as one text, cut again into as many chunks as were recorded. */
function withJoinedChunks(frames, walked, fix) {
  const runs = new Map()
  frames.forEach((frame, at) => {
    const update = frame?.params?.update
    if (!/^agent_(message|thought)_chunk$/.test(update?.sessionUpdate) || update.content?.type !== 'text') return
    const key = `${update.sessionUpdate} ${update.messageId}`
    runs.set(key, [...(runs.get(key) ?? []), at])
  })
  for (const run of runs.values()) {
    const texts = run.map((at) => frames[at].params.update.content.text), whole = texts.join(''), text = fix(whole)
    const size = Math.ceil(text.length / run.length)
    run.forEach((at, index) => { walked[at].params.update.content.text = text === whole ? texts[index] : text.slice(index * size, (index + 1) * size) })
  }
  return walked
}

/** Rewrites `<name>.in.jsonl` and `<name>.out.jsonl` from the saved raw wire; returns the line counts. */
export function writeGolden(wireScenario, name = wireScenario) {
  const entries = readFileSync(join(RUNS, `${wireScenario}.wire.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const meta = entries.find((e) => e.dir === 'meta' && e.repo)
  const frames = entries.filter((e) => e.dir === 'in' || e.dir === 'out')
  const normalised = normaliseFrames(frames.map((f) => f.msg), { repo: meta?.repo, appData: meta?.appData, geminiDir: meta?.geminiDir })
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

/** Records the run, and drops the synthetic stand-in the recording replaces. */
function updateProvenance(name, scenario, argv, turns) {
  const file = join(FIXTURES, 'provenance.json')
  const prov = JSON.parse(readFileSync(file, 'utf8'))
  prov.agyVersion = agyVersion()
  prov.model = MODEL
  prov.scenarios = { ...prov.scenarios, [name]: { agyVersion: prov.agyVersion, argv: ['agy', ...argv], liveTurns: turns, ...scenario.opts?.globalServer && { globalMcpServer: BRIDGE }, ...scenario.opts?.clientCapabilities && { clientCapabilities: scenario.opts.clientCapabilities } } }
  delete prov.synthetic[name]
  rmSync(join(FIXTURES, `${name}.synthetic.out.jsonl`), { force: true })
  prov.normalisation = NORMALISATION_RULES
  prov.liveTurns = turnsUsed()
  prov.maxLiveTurns = MAX_TURNS
  writeFileSync(file, JSON.stringify(prov, null, 2) + '\n')
}

function scenarioNamed(name) {
  const scenario = scenarios[name]
  if (!scenario) throw new Error(`unknown scenario ${name}; try: ${Object.keys(scenarios).join(' ')}`)
  return scenario
}

function assertMayRun(turns) {
  assertTurnBudget(turnsUsed(), turns)
  if (turns) assertNotStopped()
}

async function runScenario(name, { variant, appData } = {}) {
  const scenario = scenarioNamed(name)
  assertMayRun(variant ? 1 : scenario.turns)
  const p = new Probe(variant ? `${name}_${variant}` : name, { ...scenario.opts, ...(appData ? { appData } : {}) })
  try {
    await (variant ? scenario[variant](p) : scenario.run(p))
    await sleep(1500)
  } finally {
    await p.close({ keepAppData: Boolean(appData) })
  }
  return p
}

function record(p, name, variant) {
  const golden = variant ? `${name}_plain` : name
  console.log(`${golden}: ${JSON.stringify(writeGolden(p.scenario, golden))} turns=${p.turns} used=${turnsUsed()}/${MAX_TURNS}`)
  updateProvenance(golden, scenarios[name], p.argv, p.turns)
}

/** Two scenarios at once, each in its own `agy acp` process, both on one app data folder. */
async function runPair(names) {
  assertMayRun(names.reduce((sum, name) => sum + scenarioNamed(name).turns, 0))
  const appData = newAppData()
  try {
    const settled = await Promise.allSettled(names.map((name) => runScenario(name, { appData })))
    settled.forEach((r, i) => { if (r.status === 'fulfilled') record(r.value, names[i]); else console.error(`${names[i]}: ${r.reason.message}`) })
  } finally {
    removeAppData(appData)
  }
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2)
  if (cmd === 'list') {
    for (const [n, s] of Object.entries(scenarios)) console.log(`${n}\t${s.turns} turn(s)`)
    console.log(`total\t${Object.values(scenarios).reduce((sum, s) => sum + s.turns, 0)} of ${MAX_TURNS}`)
    return
  }
  if (cmd === 'turns') { console.log(`${turnsUsed()}/${MAX_TURNS}`); return }
  if (cmd === 'golden') { console.log(writeGolden(args[0], args[1])); return }
  if (cmd === 'pair') { await runPair(args); return }
  const variant = args[0] === 'plain' ? 'runPlain' : undefined
  record(await runScenario(cmd, { variant }), cmd, variant)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); process.exit(0) } catch (e) { console.error(e.message); process.exit(1) }
}
