/**
 * The fake agent CLI's Codex persona (codex-cli 0.171.0-alpha.13.2, docs/reports/codex-app-server.md): `app-server`,
 * `login status` and the terminal's `resume --no-daemon <id>`. `fakeAgentCli.mjs` dispatches here; the goldens in
 * `codex/` are authoritative.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { codexUsageFrame, logUsage, reportsUsage } from './fakeUsage.mjs'

const GOLDENS = join(dirname(fileURLToPath(import.meta.url)), 'codex')
/** `codex --version` of the Codex Desktop CLI the goldens were recorded with. */
const CODEX_VERSION = 'codex-cli 0.171.0-alpha.13.2'
/**
 * Codex options that take a value, skipped when reading Codex's subcommand and the thread `resume` names: `-c`
 * overrides, `--enable`/`--disable` features, the `-m` model and the `-C` working folder (terminalLaunchSpec.ts).
 */
const VALUE_OPTIONS = new Set(['-c', '--config', '--enable', '--disable', '-m', '--model', '-C', '--cd'])
/** Subcommands only Codex has: a run of any of them plays Codex without a `fake-codex` shim. */
const CODEX_COMMANDS = new Set(['app-server', 'login', 'resume'])
/** The bundled plugins a Dark Mechanicus launch disables (the report's final containment list). */
const BUNDLED_PLUGINS = ['computer-use@openai-bundled', 'unified-computer-use@openai-bundled', 'browser@openai-bundled', 'chrome@openai-bundled']
/**
 * Each turn keyword and the golden it replays: `[approval]` a command approval (declined, it goes on as
 * `approval_decline` did, on the held command), `[approval_file]` a file change approval, `[question]` a
 * request_user_input form, `[questions]` the same request asking SECOND_QUESTION too, `[interrupt]` a reply that holds
 * until `turn/interrupt`, `[steer]` one that holds until `turn/steer`, `[plan]` the partly synthetic plan and diff turn.
 * Any other turn replays `turn_text`.
 */
const SCENARIOS = {
  approval: 'approval_command', approval_file: 'approval_file', question: 'question', questions: 'question', interrupt: 'interrupt', steer: 'steer',
  plan: 'plan_diff.synthetic'
}
/**
 * `[questions]`' second question, asked after the recorded colour one in the same request, so a GUI chat shows a form.
 * Synthetic: the probe's model asked one question per request; its shape is the recorded one's.
 */
const SECOND_QUESTION = Object.freeze({
  id: 'size', header: 'Size', question: 'Which size do you want?', isOther: false, isSecret: false,
  options: [{ label: 'Small', description: 'Choose small.' }, { label: 'Large', description: 'Choose large.' }]
})
/** The approval requests a decision answers, and the decisions that refuse it: `cancel` also ends the turn. */
const APPROVALS = new Set(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'])
const DECLINES = new Set(['decline', 'cancel'])
/** The shell the real Codex Desktop CLI ran the instructions' `dm` line with on Windows (DM-1104's live runs). */
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const POWERSHELL = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
/** The longest a rehearsed command may run: the dm CLI starts Electron as Node on a loaded host. */
const REHEARSAL_COMMAND_MS = 120_000

/**
 * The one command a live smoke prompt (`scripts/e2e-agent-chat.mjs` `--live-rehearse`, DM-1104) asks for, as the real
 * Codex ran it: `git ls-files` through PowerShell, and the grant check as the instructions' own `dm` line with
 * `call get_capabilities '{}'` through Git Bash. `command` is what the approval shows, `file` and `args` what runs;
 * null for any other prompt, or a grant check whose instructions hold no `dm` line.
 */
export function rehearsalCommand(text, instructions = '', platform = process.platform) {
  if (text.includes('get_capabilities')) {
    const line = instructions.split(/\r?\n/).find((entry) => entry.includes(" call get_capabilities '{}'"))
    if (line === undefined) return null
    const script = `${line.slice(0, line.indexOf(' call get_capabilities')).trim()} call get_capabilities '{}'`
    const shell = platform === 'win32' ? GIT_BASH : 'sh'
    // Shown as Codex shows it: the script's backslashes and quotes escaped inside the double-quoted `-lc` argument.
    const shown = script.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
    return { file: shell, args: ['-lc', script], command: `"${shell.replaceAll('\\', '\\\\')}" -lc "${shown}"`, action: script, kind: 'capabilities' }
  }
  if (text.includes('`git ls-files`')) {
    return { file: 'git', args: ['ls-files'], command: `"${POWERSHELL.replaceAll('\\', '\\\\')}" -Command 'git ls-files'`, action: 'git ls-files', kind: 'listing' }
  }
  return null
}

/** The rehearsed command's reply: the files `git ls-files` listed, or whether `get_capabilities` answered ok. */
function rehearsalReply(planned, run) {
  if (run.exitCode !== 0) return `The command failed with exit code ${run.exitCode}.`
  if (planned.kind === 'listing') return `git ls-files listed ${run.stdout.split(/\r?\n/).filter(Boolean).join(', ') || 'no files'}.`
  try {
    return `get_capabilities answered ok ${JSON.parse(run.stdout).ok}.`
  } catch {
    return 'get_capabilities printed no JSON.'
  }
}

/** Runs `planned` in `cwd` with this run's environment (the app's, grant included), as an allowed Codex command does. */
function runRehearsed(planned, cwd) {
  const result = spawnSync(planned.file, planned.args, { cwd, env: process.env, encoding: 'utf8', windowsHide: true, timeout: REHEARSAL_COMMAND_MS })
  const exitCode = result.status ?? -1
  return { exitCode, stdout: result.stdout ?? '', output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? String(result.error.message) : ''}` }
}

/**
 * The approval_command turn as a rehearsal of `planned`: its held command item and approval show `planned.command`;
 * the item's output, status and the final reply are set once the command ran (`rehearsedRest`).
 */
function rehearsalTurn(planned) {
  const turn = goldenTurn('approval_command')
  const commandItem = (line) => {
    const frame = JSON.parse(line)
    const item = frame.params?.item
    if (item?.type === 'commandExecution') Object.assign(item, { command: planned.command, commandActions: [{ type: 'unknown', command: planned.action }] })
    if (frame.method === 'item/commandExecution/requestApproval') {
      Object.assign(frame.params, { command: planned.command, commandActions: [{ type: 'unknown', command: planned.action }], reason: 'DM-1104 live smoke rehearsal' })
      delete frame.params.proposedExecpolicyAmendment
      frame.params.availableDecisions = ['accept', 'decline', 'cancel']
    }
    return JSON.stringify(frame)
  }
  return { ...turn, lines: turn.lines.map(commandItem), rehearsal: planned }
}

/**
 * The rest of a rehearsal turn after its approval was accepted: `planned` runs now in `cwd`, the held item completes
 * with its real output and exit code (its recorded output deltas give way to one of the real output), and the final
 * answer says what the command gave.
 */
function rehearsedRest(rest, held, planned, cwd) {
  const run = runRehearsed(planned, cwd)
  const reply = rehearsalReply(planned, run)
  const finalId = rest.map((line) => JSON.parse(line).params?.item).find((item) => item?.type === 'agentMessage' && item.phase === 'final_answer')?.id
  const lines = []
  for (const line of rest) {
    const frame = JSON.parse(line)
    if (frame.method === 'item/commandExecution/outputDelta') {
      if (!lines.some((kept) => kept.includes('"method":"item/commandExecution/outputDelta"'))) lines.push(JSON.stringify({ ...frame, params: { ...frame.params, delta: run.output } }))
      continue
    }
    if (frame.method === 'item/agentMessage/delta' && frame.params.itemId === finalId) frame.params.delta = reply
    lines.push(patchItem(patchItem(JSON.stringify(frame), held.itemId, { status: run.exitCode === 0 ? 'completed' : 'failed', aggregatedOutput: run.output, exitCode: run.exitCode }), finalId, { text: reply }))
  }
  return lines
}


/** The words of a Codex command line that are not options: `app-server`, `login status`, `resume <id>`. */
function codexWords(argv) {
  return argv.filter((arg, index) => !arg.startsWith('-') && !VALUE_OPTIONS.has(argv[index - 1]))
}

/** The mode of a Codex subcommand: `codex` for `app-server`, `auth` for `login status`; undefined for any other. */
export function codexMode(argv) {
  const [command, action] = codexWords(argv)
  if (command === 'app-server') return 'codex'
  return command === 'login' && action === 'status' ? 'auth' : undefined
}

/** `codex` when this run plays Codex: a Codex-only subcommand, or a `fake-codex` shim's FAKE_AGENT_PERSONA. */
export function codexPersona(argv, env) {
  return CODEX_COMMANDS.has(codexWords(argv)[0]) || env.FAKE_AGENT_PERSONA === 'codex' ? 'codex' : undefined
}

/**
 * The run of `mode` when this run plays Codex, or undefined: the app-server, `login status` (stderr and exit code as
 * `agentAuth.ts` reads them), `--version` or the terminal. `io` is the process: `input` its stdin, `write` one stdout
 * line (a string or a frame), `stderr` and `exit` its exit code.
 */
export function codexRun({ mode, argv, env, io }) {
  if (!codexPersona(argv, env)) return undefined
  const runs = {
    codex: () => serve(argv, env, io), auth: () => login(env, io), version: () => io.write(CODEX_VERSION), tui: () => terminal(argv, io)
  }
  return runs[mode]
}

function login(env, io) {
  const signedIn = env.FAKE_AGENT_SIGNED_OUT !== '1'
  io.stderr(signedIn ? 'Logged in using ChatGPT\n' : 'Not logged in\n')
  io.exit(signedIn ? 0 : 1)
}

/** Codex's terminal on the thread `resume --no-daemon <id>` names (any `-c` overrides beside it): it echoes each line. */
function terminal(argv, io) {
  io.write(`fake-tui ready ${codexWords(argv)[1] ?? randomUUID()}`)
  createInterface({ input: io.input, crlfDelay: Infinity }).on('line', io.write)
}

function serve(argv, env, io) {
  const server = new CodexAppServer({ argv, env, write: io.write })
  createInterface({ input: io.input, crlfDelay: Infinity }).on('line', (line) => { if (line.trim()) server.receive(JSON.parse(line)) })
}

const golden = (name) => readFileSync(join(GOLDENS, `${name}.out.jsonl`), 'utf8').trimEnd().split('\n')
const emittedNow = (frame) => ({ ...frame, emittedAtMs: Date.now() })
const refusal = (id, message) => ({ error: { code: -32600, message }, id })

/**
 * This run's `-c key.path=value` overrides as one object, as Codex reads them: a dotted path (a quoted key keeps its
 * quotes, as codex-cli 0.171 does) and a TOML value, read here as JSON or else a bare string.
 */
function sessionFlags(argv) {
  const flags = {}
  argv.forEach((arg, index) => {
    const at = arg.indexOf('=')
    if (!['-c', '--config'].includes(argv[index - 1]) || at < 0) return
    const path = arg.slice(0, at).split('.')
    let value = arg.slice(at + 1)
    try { value = JSON.parse(value) } catch { /* a bare string */ }
    let node = flags
    for (const key of path.slice(0, -1)) node = node[key] ??= {}
    node[path.at(-1)] = value
  })
  return flags
}

/**
 * One turn of golden `name`: from the response to its `turn/start` through `turn/completed`, the ids of the requests its
 * `.in.jsonl` sent and the thread and turn ids it was recorded with. A golden without that response (the synthetic plan
 * one) answers with its `turn/started` turn.
 */
function goldenTurn(name) {
  const lines = golden(name)
  const sent = readFileSync(join(GOLDENS, `${name.replace('.synthetic', '')}.in.jsonl`), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
  const requests = new Map(sent.filter((frame) => frame.id !== undefined && frame.method).map((frame) => [frame.id, frame.method]))
  const frames = lines.map((line) => JSON.parse(line))
  const started = frames.findIndex((frame) => frame.method === 'turn/started')
  const response = frames.findIndex((frame) => frame.method === undefined && requests.get(frame.id) === 'turn/start')
  const completed = frames.findIndex((frame) => frame.method === 'turn/completed')
  const turnStart = sent.find((frame) => frame.method === 'turn/start')
  const head = response < 0 ? [JSON.stringify({ id: turnStart.id, result: { turn: frames[started].params.turn } })] : []
  const turn = frames[started].params.turn
  return { lines: [...head, ...lines.slice(response < 0 ? started : response, completed + 1)], requests, threadId: frames[started].params.threadId, turnId: turn.id }
}

/** The lines of `turn` after its first frame matching `after`, recorded under `like`'s thread and turn ids. */
function tail(turn, after, like) {
  const from = turn.lines.findIndex((line) => after(JSON.parse(line), turn.requests)) + 1
  return turn.lines.slice(from).map((line) => line.replaceAll(turn.threadId, like.threadId).replaceAll(turn.turnId, like.turnId))
}

/** `line` with `patch` applied to the item `itemId`, as a frame carries it (`params.item`) and as its turn lists it. */
function patchItem(line, itemId, patch) {
  const frame = JSON.parse(line)
  for (const item of [frame.params?.item, ...(frame.params?.turn?.items ?? [])]) if (item?.id === itemId) Object.assign(item, patch)
  return JSON.stringify(frame)
}

/**
 * The rest of a turn whose approval `held` (its request's params) was refused: a command goes on as `approval_decline`
 * did, on the held command's item id, command and actions; a file change completes `declined` and changes no diff.
 */
function refusedRest(active, held, method) {
  if (method === 'item/fileChange/requestApproval') {
    return active.lines.slice(active.index)
      .filter((line) => !line.includes('"method":"turn/diff/updated"'))
      .map((line) => patchItem(line, held.itemId, { status: 'declined' }))
  }
  const decline = goldenTurn('approval_decline')
  const recorded = JSON.parse(decline.lines.find((line) => line.includes(`"method":"${method}"`))).params.itemId
  return tail(decline, (frame) => frame.method === method, active.turn)
    .map((line) => patchItem(line.replaceAll(recorded, held.itemId), held.itemId, { command: held.command, commandActions: held.commandActions }))
}

/** The interrupt golden's end of a turn (after its `turn/interrupt` response), on `like`'s thread and turn. */
function interruptTail(like) {
  return tail(goldenTurn('interrupt'), (frame, requests) => requests.get(frame.id) === 'turn/interrupt', like)
}

/** The recorded item ids a golden carries: agent messages (`msg_…`), tool calls (`call_…`) and commands (`exec-…`). */
const ITEM_ID = /"((?:msg_|call_|exec-)[^"]*)"/g

/** `line` with each recorded item id given `suffix` (an id that already carries it is left alone). */
function ownItems(line, suffix) {
  return suffix ? line.replace(ITEM_ID, (whole, id) => (id.endsWith(suffix) ? whole : `"${id}${suffix}"`)) : line
}

/**
 * A golden line of `turn` as the frame this run sends: on the live thread and turn, emitted now, and with its item ids
 * the live turn's own (`idSuffix`), so a line from another golden (a decline or interrupt tail) gets them too.
 */
function liveLine(line, turn, live) {
  const frame = JSON.parse(ownItems(line.replaceAll(turn.threadId, live.threadId).replaceAll(turn.turnId, live.turnId), live.idSuffix))
  if (frame.emittedAtMs !== undefined) frame.emittedAtMs = Date.now()
  return frame
}

/** `turn` with its request_user_input request asking SECOND_QUESTION after the recorded question (`[questions]`). */
function withSecondQuestion(turn) {
  const lines = turn.lines.map((line) => {
    const frame = JSON.parse(line)
    if (frame.method !== 'item/tool/requestUserInput') return line
    frame.params.questions = [...frame.params.questions, SECOND_QUESTION]
    return JSON.stringify(frame)
  })
  return { ...turn, lines }
}

/**
 * The fake `codex app-server`: newline-delimited JSON both ways, no `jsonrpc` member, notifications with `emittedAtMs`
 * and the server's own request ids from 0 (report observation 1). Every response carries the id of the request it
 * answers, never the recorded one. `thread/start` makes a fresh thread id and `thread/resume` keeps the requested one;
 * a turn on any other thread is refused, so a "same thread" check can fail. A `turn/start` replays the golden its text
 * names (SCENARIOS) on its thread and a fresh turn id, holding at each server request until the client answers it, and
 * at a recorded `turn/interrupt` or `turn/steer` until the client sends one. `config/read`, `plugin/list` and
 * `mcpServerStatus/list` report this run's `-c` overrides, so a containment check fails without them. With
 * FAKE_AGENT_CONTROL_LOG, every frame received is recorded there as the client sent it, with the turn then running.
 */
export class CodexAppServer {
  threads = new Set()
  threadParams = new Map()
  /** Each thread's last reported token total (FAKE_AGENT_USAGE). */
  totals = new Map()
  nextRequestId = 0
  active = null

  constructor({ argv, env, write }) {
    this.flags = sessionFlags(argv)
    this.env = env
    this.write = write
    this.handlers = new Map([
      ['initialize', () => {
        const [response, status] = golden('turn_text')
        return { result: JSON.parse(response).result, notice: emittedNow(JSON.parse(status)) }
      }],
      ['thread/start', (params) => this.openThread(randomUUID(), 'turn_text', 2, params)],
      ['thread/resume', (params) => this.openThread(params.threadId, 'resume', 6, params)],
      ['model/list', () => ({ result: JSON.parse(golden('models')[2]).result })],
      ['config/read', (params) => ({ result: { config: this.flags, origins: {}, layers: params.includeLayers ? [{ name: { type: 'sessionFlags' }, version: 'fake', config: this.flags, disabledReason: null }] : null } })],
      ['plugin/list', () => ({ result: { marketplaces: [{ name: 'openai-bundled', path: null, interface: null, plugins: BUNDLED_PLUGINS.map((id) => this.plugin(id)) }], marketplaceLoadErrors: [], featuredPluginIds: [] } })],
      ['mcpServerStatus/list', () => ({ result: { data: this.mcpServers(), nextCursor: null } })],
      ['turn/start', (params, id) => this.startTurn(id, params)],
      ['turn/interrupt', (_params, id) => this.control(id, 'turn/interrupt')],
      ['turn/steer', (_params, id) => this.control(id, 'turn/steer')],
    ])
  }

  /** Logs `frame` (FAKE_AGENT_CONTROL_LOG) with the turn running as it arrived (`activeTurnId`, null for none), then handles it. */
  receive(frame) {
    const entry = { pid: process.pid, at: Date.now(), activeTurnId: this.active?.turnId ?? null, frame }
    if (this.env.FAKE_AGENT_CONTROL_LOG) appendFileSync(this.env.FAKE_AGENT_CONTROL_LOG, `${JSON.stringify(entry)}\n`)
    if (frame.method === undefined) this.answered(frame)
    else if (frame.id !== undefined) this.request(frame)
  }

  /** A client request: a handler's `result` (and any `notice` after it), or nothing once the handler has answered. */
  request({ id, method, params = {} }) {
    const handler = this.handlers.get(method)
    if (!handler) return this.write({ error: { code: -32601, message: `unknown method: ${method}` }, id })
    const answer = handler(params, id)
    if (!answer) return
    this.write({ id, result: answer.result })
    if (answer.notice) this.write(answer.notice)
  }

  /**
   * Opens thread `threadId` with golden `name`'s `thread/start` or `thread/resume` result at line `index`; a start also
   * announces it. The thread keeps the `cwd` and `developerInstructions` it was opened with, for a rehearsal turn.
   */
  openThread(threadId, name, index, params = {}) {
    const lines = golden(name)
    const recorded = JSON.parse(lines[index]).result.thread.id
    this.threads.add(threadId)
    this.threadParams.set(threadId, { cwd: params.cwd ?? process.cwd(), instructions: params.developerInstructions ?? '' })
    const started = lines.find((line) => line.includes('"method":"thread/started"'))
    return { result: JSON.parse(lines[index].replaceAll(recorded, threadId)).result, notice: started && emittedNow(JSON.parse(started.replaceAll(recorded, threadId))) }
  }

  pluginEnabled(id) {
    return this.flags.plugins?.[id]?.enabled !== false
  }

  plugin(id) {
    const name = id.split('@')[0]
    return { id, name, enabled: this.pluginEnabled(id), installed: true, installPolicy: 'INSTALLED_BY_DEFAULT', authPolicy: 'ON_USE', source: { type: 'local', path: join(GOLDENS, 'plugins', name) }, keywords: [], interface: null }
  }

  /** `node_repl`, disabled by its `-c` override, and the computer-use `cua_repl` while its plugin is on. */
  mcpServers() {
    const server = (name, pluginId, on) => ({ name, pluginId, authStatus: 'unsupported', runtimeStatus: on ? 'connected' : 'disabled', tools: {}, resources: [], resourceTemplates: [], toolsError: null })
    const computerUse = 'unified-computer-use@openai-bundled'
    const cua = this.pluginEnabled(computerUse) ? [server('cua_repl', computerUse, true)] : []
    return [server('node_repl', null, this.flags.mcp_servers?.node_repl?.enabled !== false), ...cua]
  }

  startTurn(id, params) {
    if (!this.threads.has(params.threadId)) return this.write(refusal(id, `thread not found: ${params.threadId}`))
    if (this.active) return this.write(refusal(id, 'a turn is already running on this thread'))
    const text = (params.input ?? []).filter((item) => item?.type === 'text').map((item) => item.text).join('\n')
    const keyword = [...text.matchAll(/\[([a-z_]+)\]/g)].map((match) => match[1]).find((key) => Object.hasOwn(SCENARIOS, key))
    // FAKE_CODEX_REHEARSE (the live smoke's rehearsal): a live prompt's one command docks and, allowed, really runs.
    const planned = this.env.FAKE_CODEX_REHEARSE === '1' ? rehearsalCommand(text, this.threadParams.get(params.threadId)?.instructions) : null
    const recorded = planned === null ? goldenTurn(SCENARIOS[keyword] ?? 'turn_text') : rehearsalTurn(planned)
    const turn = keyword === 'questions' ? withSecondQuestion(recorded) : recorded
    const turnId = randomUUID()
    // With FAKE_AGENT_CONTINUE_TURNS (the built-app e2e) each turn's items are its own, so a reply never replaces an
    // earlier turn's. Its lines carry them already, so a refusal finds the held item by the id it was asked with.
    const idSuffix = this.env.FAKE_AGENT_CONTINUE_TURNS === '1' ? `-${turnId}` : ''
    const lines = turn.lines.map((line) => ownItems(line, idSuffix))
    this.active = { turn, lines, index: 0, requestId: id, threadId: params.threadId, turnId, idSuffix, waiting: null, serverIds: new Map(), base: this.totals.get(params.threadId) }
    this.pump()
  }

  /** Replays the active turn until it ends or holds. */
  pump() {
    const active = this.active
    while (this.active === active && !active.waiting && active.index < active.lines.length) {
      const frame = this.liveFrame(active)
      if (frame === null) return
      active.index++
      this.write(frame)
    }
    if (this.active === active && active.index === active.lines.length) this.active = null
  }

  /**
   * The active turn's next frame as sent: the `turn/start` response under its request id, a server request under this
   * run's next id (holding the turn for its answer) and `serverRequest/resolved` naming it; null to hold the turn for
   * the recorded `turn/interrupt` or `turn/steer` it answers next.
   */
  liveFrame(active) {
    const frame = liveLine(active.lines[active.index], active.turn, active)
    if (reportsUsage(this.env)) this.reportUsage(frame, active)
    if (frame.method === undefined) {
      const method = active.turn.requests.get(frame.id)
      if (method !== 'turn/start') { active.waiting = { method }; return null }
      frame.id = active.requestId
    } else if (frame.id !== undefined) {
      const id = this.nextRequestId++
      active.serverIds.set(frame.id, id)
      active.waiting = { response: id, method: frame.method, params: frame.params }
      frame.id = id
    } else if (frame.method === 'serverRequest/resolved') {
      frame.params.requestId = active.serverIds.get(frame.params.requestId)
    }
    return frame
  }

  /** FAKE_AGENT_USAGE: `frame`'s total goes on from the thread's earlier turns (`codexUsageFrame`), and is logged. */
  reportUsage(frame, active) {
    codexUsageFrame(frame, active.lines[active.index], active.base)
    if (frame.method !== 'thread/tokenUsage/updated') return
    const { total } = frame.params.tokenUsage
    this.totals.set(active.threadId, total)
    logUsage({ kind: 'codex_total', host: 'codex', threadId: active.threadId, turnId: active.turnId, total }, this.env)
  }

  /**
   * The client's answer to a server request: the held turn goes on. A refused approval goes on refused
   * (`refusedRest`); a `cancel` also ends the turn interrupted right after the item completes, as the schema says.
   * An accepted rehearsal command really runs first (`rehearsedRest`).
   */
  answered(frame) {
    const active = this.active
    if (active?.waiting?.response !== frame.id) return
    const { method, params } = active.waiting
    const rest = APPROVALS.has(method) ? this.answeredRest(active, params, method, frame.result?.decision) : null
    if (rest !== null) active.lines = [...active.lines.slice(0, active.index), ...rest]
    active.waiting = null
    this.pump()
  }

  /** The rest of `active`'s turn after its approval `held` got `decision`, or null when it goes on as recorded. */
  answeredRest(active, held, method, decision) {
    if (DECLINES.has(decision)) {
      const rest = refusedRest(active, held, method)
      const end = rest.findIndex((line) => line.includes('"method":"item/completed"') && JSON.parse(line).params.item.id === held.itemId)
      return decision === 'cancel' ? [...rest.slice(0, end + 1), ...interruptTail(active.turn)] : rest
    }
    if (!active.turn.rehearsal) return null
    return rehearsedRest(active.lines.slice(active.index), held, active.turn.rehearsal, this.threadParams.get(active.threadId)?.cwd ?? process.cwd())
  }

  /**
   * `turn/interrupt` or `turn/steer`: a turn held for it goes on; any other running turn is interrupted as the
   * `interrupt` golden ended, or steered without a change. With no running turn an interrupt is a no-op and a steer is
   * refused.
   */
  control(id, method) {
    const active = this.active
    if (active?.waiting?.method === method) {
      this.write({ ...liveLine(active.lines[active.index], active.turn, active), id })
      active.index++
      active.waiting = null
      return this.pump()
    }
    if (method === 'turn/steer') return this.write(active ? { id, result: { turnId: active.turnId } } : refusal(id, 'no active turn to steer'))
    this.write({ id, result: {} })
    if (!active) return
    this.active = null
    for (const line of interruptTail(active.turn)) this.write(liveLine(line, active.turn, active))
  }
}
