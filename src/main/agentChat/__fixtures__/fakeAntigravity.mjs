/**
 * The fake agent CLI's Antigravity persona: `agy acp` over stdio, replaying the goldens in `antigravity/` (live agy 1.6.7
 * recordings but for `auth_required`). Offline: it never contacts Google and reads no credential. A prompt picks its golden by
 * the scenario name written in the text (`turn_text`, `approval_allow`, ...), like `fakeCodex.mjs`; `turn_text` otherwise.
 * Requests answer with the id the client sent; agy's own requests are numbered through the process, as agy does; the
 * settings updates a golden's setup left in its turn are dropped; every other golden line goes out unchanged.
 * `session/cancel`, or a `cancelled` reply to a held request, ends the running turn as the `cancel` golden ends it.
 * With FAKE_AGENT_SIGNED_OUT=1 a session start is refused with the `auth_required` golden's -32000 error. With
 * FAKE_AGENT_CONTROL_LOG, every frame received is recorded there as the client sent it. A `[crash]` prompt writes a
 * stderr line (holding the launch's DM_SESSION_TOKEN, so a test sees it masked) and exits 3.
 * A `bridge` prompt has no golden: the fake starts the first `mcpServers` entry of its session as agy does (its own
 * environment plus the entry's `env`), performs MCP `initialize`, `tools/list` and one `tools/call` of
 * `dm_call {command:'get_capabilities'}`, and reports that call as agy reports an MCP call, with the result's text. Unlike
 * agy, which asks the client before every MCP call, it runs these calls without a permission request.
 * A `[computer]` prompt drives the desktop fixture through the server that lists the computer tools (`fakeAgyComputer.mjs`).
 *
 * With FAKE_AGENT_AGY_SESSIONS=1 (an e2e run) it also keeps sessions as agy does (`fakeAgyHost.mjs`): each `session/new`
 * gets its own UUID and transcript, a resume needs a recorded session, and every turn's tool calls and requests get ids
 * of their own. A scenario is then named only in brackets (`[question]`, `[bridge]`), the last one in the text, since kickoffs
 * and handoffs hold ordinary words; `[cancel]` runs until it is cancelled; `[mcp <tool>] <arguments JSON>` at the end of a
 * prompt calls that tool of the `darkmechanicus` server and replies `<tool> ok: <result>` or `<tool> failed: <result>`;
 * `<claim token>` in those arguments stands for the token the run's last claim returned, which the app masks everywhere;
 * and with FAKE_AGENT_NAME_CHATS=1 a chat whose instructions ask for it is named through the same server. With
 * FAKE_AGENT_LATE_MAIL=1 a prompt of peer mail is recorded in the session only once the run's input closes.
 * A `fake-antigravity` shim (FAKE_AGENT_PERSONA) also answers `--version`, `models` and `mcp`, and runs the terminal.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { computerAnswered, computerKeyword, computerTurn } from './fakeAgyComputer.mjs'
import { agyTerminal, createSession, knownSession, mcpCall, mcpCommand, mcpKeyword, recordInput, resultText, serverNamed } from './fakeAgyHost.mjs'

const GOLDENS = join(dirname(fileURLToPath(import.meta.url)), 'antigravity')
const DEFAULT_SCENARIO = 'turn_text'
/** The session the goldens recorded; a resume of any other id is the `resume_unknown` golden's error. */
const KNOWN_SESSION = 'session-0001'
const SKIP_FLAG = '--dangerously-skip-permissions'
/** The title an e2e's agents name their chats with (`fakeAgentCli.mjs`, FAKE_CHAT_TITLE). */
const CHAT_TITLE = 'Fake agent conversation'
/** How the app's peer mail turn starts (`contextDelivery.ts`, MAIL_DATA_NOTE). */
const MAIL_NOTE = 'Skitarii mail data (JSON).'
const SCENARIOS = ['turn_text', 'tool_command', 'edit_file', 'approval_allow', 'approval_deny', 'auto_mode', 'unattended', 'question', 'plan', 'image_in', 'image_result', 'cancel', 'steer', 'subagent']

const keepsSessions = () => process.env.FAKE_AGENT_AGY_SESSIONS === '1'

/** `acp` when argv starts with it; for a `fake-antigravity` shim also `version`, `auth` (`models`), `mcp` and `tui`. */
export function antigravityMode(argv, env = {}) {
  if (argv[0] === 'acp') return 'acp'
  if (env.FAKE_AGENT_PERSONA !== 'antigravity') return undefined
  if (argv.includes('--version')) return 'version'
  return { models: 'auth', mcp: 'mcp' }[argv[0]] ?? 'tui'
}

/** What the launch log records beyond argv: whether the app asked for unattended mode. */
export function antigravityLog(argv) {
  return { skipPermissions: argv.includes(SKIP_FLAG) }
}

const parse = (path) => readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((raw) => ({ raw, value: JSON.parse(raw) }))

function golden(name) {
  const out = ['out', 'synthetic.out'].map((suffix) => join(GOLDENS, `${name}.${suffix}.jsonl`)).find(existsSync)
  return { requests: parse(join(GOLDENS, `${name}.in.jsonl`)).map((line) => line.value), lines: parse(out) }
}

const isResponse = (value) => value.id !== undefined && value.method === undefined
const isAgentRequest = (value) => value.id !== undefined && value.method !== undefined

/** The golden's answer to its own request of this method, with its recorded key order. */
function answerFor(name, method) {
  const { requests, lines } = golden(name)
  const request = requests.find((candidate) => candidate.method === method)
  const line = lines.find((candidate) => isResponse(candidate.value) && candidate.value.id === request.id)
  return line.value
}

/** What agy still sends about the setup's own set_model and set_mode once the prompt runs: another chat's settings. */
const SETTINGS = new Set(['config_option_update', 'current_mode_update'])
/** The prompt's turn: the golden's lines from the first after its setup answers through the prompt's own response. */
function turnOf(name) {
  const { requests, lines } = golden(name)
  const prompt = requests.find((request) => request.method === 'session/prompt')
  const setup = new Set(requests.slice(0, requests.indexOf(prompt)).map((request) => request.id))
  const lastSetup = lines.findLastIndex((line) => isResponse(line.value) && setup.has(line.value.id))
  const last = lines.findIndex((line) => isResponse(line.value) && line.value.id === prompt.id)
  return { promptId: prompt.id, lines: lines.slice(lastSetup + 1, last + 1).filter((line) => !SETTINGS.has(line.value.params?.update?.sessionUpdate)) }
}

function scenarioIn(text) {
  if (keepsSessions()) return [...text.matchAll(/\[([a-z_]+)\]/g)].map((match) => match[1]).findLast((name) => SCENARIOS.includes(name)) ?? DEFAULT_SCENARIO
  const words = new Set(text.match(/[a-z][a-z_]*/g) ?? [])
  return SCENARIOS.find((name) => words.has(name)) ?? DEFAULT_SCENARIO
}

const promptText = (params) => (Array.isArray(params?.prompt) ? params.prompt : []).map((block) => (block?.type === 'text' ? block.text : '')).join('\n')

/** A client reply that cancels the agent's request: a permission's `cancelled` outcome or an elicitation's `cancel`. */
const cancelsRequest = (message) => message.result?.outcome?.outcome === 'cancelled' || message.result?.action === 'cancel'

/** The `acp` run: start it with `antigravityRun`. */
class FakeAcp {
  constructor(write) {
    this.write = (value) => write(this.identified(value))
    /** The kept session and its turn number; null without FAKE_AGENT_AGY_SESSIONS. */
    this.sessionId = null
    this.turn = 0
    this.named = false
    /** Prompts of peer mail not recorded in the session yet (FAKE_AGENT_LATE_MAIL). */
    this.unrecorded = []
    /** The claim token the last tool result held, as a real agent keeps it in its context. */
    this.claimToken = null
    /** Golden lines still to send; the turn pauses at an agent request until the client answers it. */
    this.queue = []
    this.waitingOn = null
    /** How many requests of its own the process has sent: the last one's id. */
    this.requests = 0
    /** The `[computer]` turn's permission requests the client has not answered, by id (`fakeAgyComputer.mjs`). */
    this.asked = new Map()
    this.promptId = null
    /** The client's id of the running `session/prompt`; null while no turn runs. */
    this.currentId = null
  }

  /** An outgoing line with the kept session's id and its turn's own tool call ids in place of the goldens'. */
  identified(value) {
    if (this.sessionId === null) return value
    const line = typeof value === 'string' ? value : JSON.stringify(value)
    return line.replaceAll(KNOWN_SESSION, this.sessionId).replace(/"toolCallId":"([^"]*)"/g, `"toolCallId":"$1-T${this.turn}"`)
  }

  /** Records the prompt as the session's next input and turn; peer mail only in `close` with FAKE_AGENT_LATE_MAIL=1. */
  record(text) {
    if (process.env.FAKE_AGENT_LATE_MAIL !== '1' || !text.startsWith(MAIL_NOTE)) { this.turn = recordInput(this.sessionId, text); return }
    this.unrecorded.push(text)
    this.turn++
  }

  close() {
    for (const text of this.unrecorded.splice(0)) recordInput(this.sessionId, text)
  }

  /** The scenario's turn; in a kept session `[cancel]` never ends by itself. */
  turnLines(name) {
    const turn = turnOf(name)
    if (this.sessionId === null) return turn
    return { ...turn, lines: turn.lines.filter((line) => name !== 'cancel' || !isResponse(line.value)) }
  }

  /** `body` is a golden line (its own key order, `id` swapped in place) or a bare result or error. */
  reply(id, body) {
    this.write(body.jsonrpc === undefined ? { jsonrpc: '2.0', id, ...body } : { ...body, id })
  }

  /** The id of the process's next request of its own, whichever turn sends it: agy counts them as strings. */
  nextRequestId() {
    return String(++this.requests)
  }

  drain() {
    while (this.waitingOn === null && this.queue.length > 0) {
      const line = this.queue.shift()
      if (isResponse(line.value) && line.value.id === this.promptId) {
        this.reply(this.currentId, line.value)
        this.currentId = null
        continue
      }
      if (!isAgentRequest(line.value)) { this.write(line.raw); continue }
      this.waitingOn = this.nextRequestId()
      this.write({ ...line.value, id: this.waitingOn })
    }
  }

  /** Ends the running turn as the `cancel` golden's prompt response ends it; nothing when no turn runs. */
  cancelTurn() {
    if (this.currentId === null) return
    this.queue = []
    this.waitingOn = null
    this.reply(this.currentId, answerFor('cancel', 'session/prompt'))
    this.currentId = null
  }

  /** A client reply to the agent's own request resumes the paused turn, or ends it when the reply cancels the request. */
  receiveReply(message) {
    if (computerAnswered(this, message)) return
    if (message.id === undefined || message.id !== this.waitingOn) return
    if (cancelsRequest(message)) { this.cancelTurn(); return }
    this.waitingOn = null
    this.drain()
  }

  receive(message) {
    if (message === null || typeof message !== 'object') return
    if (process.env.FAKE_AGENT_CONTROL_LOG) appendFileSync(process.env.FAKE_AGENT_CONTROL_LOG, `${JSON.stringify({ pid: process.pid, at: Date.now(), frame: message })}\n`)
    if (message.method === undefined) {
      this.receiveReply(message)
    } else if (message.id !== undefined) {
      this.receiveRequest(message)
    } else if (message.method === 'session/cancel') {
      this.cancelTurn()
    }
  }

  receiveRequest({ id, method, params }) {
    const handler = REQUESTS[method]
    if (handler === undefined) {
      this.reply(id, { error: { code: -32601, message: 'Method not found' } })
    } else {
      handler(this, id, params)
    }
  }
}

/** The `auth_required` golden's -32000 refusal when FAKE_AGENT_SIGNED_OUT=1; null otherwise. */
const signedOut = () => (process.env.FAKE_AGENT_SIGNED_OUT === '1' ? answerFor('auth_required', 'session/prompt') : null)

/** A `[crash]` prompt: a stderr line with the launch's grant token and one with an offloaded image's path, then exit 3. */
function crash() {
  const image = 'C:\\Users\\someone\\.gemini\\brain\\s1\\.system_generated\\steps\\5\\media_0.png'
  process.stderr.write(`fake-agent crash ${process.env.DM_SESSION_TOKEN ?? ''}\ncannot open "${image}"\n`, () => process.exit(3))
}

/** A turn that calls `tool` of the `darkmechanicus` server (or the session's first): an MCP call as agy reports it, completed with its answer. */
function mcpTurn(acp, { id, sessionId, tool, args: given, reply }) {
  const server = serverFor(acp)
  const args = acp.claimToken === null ? given : JSON.parse(JSON.stringify(given).replaceAll('<claim token>', acp.claimToken))
  const update = (body) => acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } })
  acp.currentId = id
  update({ sessionUpdate: 'tool_call', toolCallId: 'tc-bridge', name: 'call_mcp_tool', title: `MCP Tool ${tool}`, kind: 'execute', status: 'in_progress',
    rawInput: { Arguments: args, ServerName: server?.name, ToolName: tool } })
  void mcpCall(server, tool, args).then((result) => {
    if (acp.currentId !== id) return
    const text = resultText(result)
    acp.claimToken = text.match(/"claimToken": "([^"]+)"/)?.[1] ?? acp.claimToken
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-bridge', status: result?.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply ?? `${tool} ${result?.isError ? 'failed' : 'ok'}: ${text}` } })
    acp.reply(id, { result: { stopReason: 'end_turn' } })
    acp.currentId = null
  })
}

const serverFor = (acp) => (acp.sessionId === null ? acp.mcpServers?.[0] : serverNamed('darkmechanicus', acp.mcpServers))

/** Names the chat once, beside its first turn, when its instructions ask for it, as a real agent does. */
function nameChat(acp) {
  if (acp.named || process.env.FAKE_AGENT_NAME_CHATS !== '1' || !acp.instructions.includes('## First-message chat naming')) return
  acp.named = true
  void mcpCall(serverFor(acp), 'dm_call', { command: 'name_chat', args: { title: CHAT_TITLE } }).then((result) => {
    if (result?.isError) process.stderr.write(`fake-agent name_chat failed: ${resultText(result)}\n`)
  })
}

/** The prompt's MCP turn, or null for one a golden answers. */
function mcpTurnIn(text) {
  if (!keepsSessions()) return /\bbridge\b/.test(text) ? BRIDGE_TURN : null
  return mcpKeyword(text) ?? (text.includes('[bridge]') ? BRIDGE_TURN : null)
}
const BRIDGE_TURN = { tool: 'dm_call', args: { command: 'get_capabilities' }, reply: 'The bridge answered.' }

function openSession(acp, params) {
  acp.mcpServers = params?.mcpServers ?? []
  acp.instructions = params?._meta?.antigravity?.systemPrompt?.append ?? ''
}

/** One handler per method the fake answers. */
const REQUESTS = {
  initialize: (acp, id) => acp.reply(id, answerFor('init', 'initialize')),
  'session/new': (acp, id, params) => {
    openSession(acp, params)
    const refused = signedOut()
    if (refused === null && keepsSessions()) acp.sessionId = createSession()
    acp.reply(id, refused ?? answerFor('init', 'session/new'))
  },
  'session/resume': (acp, id, params) => {
    openSession(acp, params)
    const known = keepsSessions() ? knownSession(params?.sessionId) : params?.sessionId === KNOWN_SESSION
    if (known && keepsSessions()) acp.sessionId = params.sessionId
    acp.reply(id, signedOut() ?? answerFor(known ? 'resume' : 'resume_unknown', 'session/resume'))
  },
  'session/set_model': (acp, id) => acp.reply(id, { result: {} }),
  'session/close': (acp, id) => acp.reply(id, { result: {} }),
  'session/set_mode': (acp, id, params) => {
    acp.reply(id, { result: {} })
    acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params?.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: params?.modeId } } })
  },
  'session/prompt': (acp, id, params) => {
    const text = promptText(params)
    if (text.includes('[crash]')) { crash(); return }
    if (acp.sessionId !== null) {
      acp.record(text)
      nameChat(acp)
    }
    const computer = computerKeyword(text)
    if (computer !== null) { void computerTurn(acp, { id, sessionId: params?.sessionId }, computer); return }
    const call = mcpTurnIn(text)
    if (call !== null) { mcpTurn(acp, { id, sessionId: params?.sessionId, ...call }); return }
    const turn = acp.turnLines(scenarioIn(text))
    acp.promptId = turn.promptId
    acp.currentId = id
    acp.queue = turn.lines
    acp.drain()
  }
}

/** `agy models` and `agy --version`, as `agentAuth.ts` and `agentProbe.ts` read them. */
function printModels(io) {
  if (signedOut() !== null) { io.write('Error: authentication required'); io.exit(1); return }
  const { availableModels } = answerFor('init', 'session/new').result.models
  io.write(['Fetching available models...', ...availableModels.map(({ modelId, name }) => `${modelId}\t${name}`)].join('\n'))
}

function runMcp(argv, io) {
  const { output, code } = mcpCommand(argv.slice(1))
  io.write(output)
  io.exit(code)
}

/**
 * `antigravityRun({ mode, io })`: the function that serves the run, or undefined when this run is not `acp` and no
 * `fake-antigravity` shim's (`env.FAKE_AGENT_PERSONA`).
 */
export function antigravityRun({ mode, io, argv = [], env = {} }) {
  if (mode !== 'acp') {
    if (env.FAKE_AGENT_PERSONA !== 'antigravity') return undefined
    const { version } = answerFor('init', 'initialize').result.agentInfo
    return { version: () => io.write(version), auth: () => printModels(io), mcp: () => runMcp(argv, io), tui: () => agyTerminal({ argv, io }) }[mode]
  }
  return () => {
    const acp = new FakeAcp(io.write)
    createInterface({ input: io.input }).on('line', (line) => {
      try { acp.receive(JSON.parse(line)) } catch { /* not JSON: ignored, as agy does */ }
    }).on('close', () => acp.close())
  }
}
