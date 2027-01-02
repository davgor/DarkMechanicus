/**
 * The fake agent CLI's Antigravity persona: `agy acp` over stdio, replaying the DM-1215 goldens in `antigravity/`
 * (synthetic ones included). Offline: it never contacts Google and reads no credential. A prompt picks its golden by
 * the scenario name written in the text (`turn_text`, `approval_allow`, ...), like `fakeCodex.mjs`; `turn_text` otherwise.
 * Requests answer with the id the client sent; every other golden line goes out unchanged.
 * `session/cancel`, or a `cancelled` reply to a held request, ends the running turn as the `cancel` golden ends it.
 * With FAKE_AGENT_SIGNED_OUT=1 a session start is refused with the `auth_required` golden's -32000 error. With
 * FAKE_AGENT_CONTROL_LOG, every frame received is recorded there as the client sent it. A `[crash]` prompt writes a
 * stderr line (holding the launch's DM_SESSION_TOKEN, so a test sees it masked) and exits 3.
 * A `bridge` prompt has no golden: the fake starts the first `mcpServers` entry of its session as agy does (its own
 * environment plus the entry's `env`), performs MCP `initialize`, `tools/list` and one `tools/call` of
 * `dm_call {command:'get_capabilities'}`, and reports that call as a `call_mcp_tool` tool call with the result's text.
 * A `[computer]` prompt drives the desktop fixture through the same server (`fakeAgyComputer.mjs`).
 */
import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { computerAnswered, computerKeyword, computerTurn } from './fakeAgyComputer.mjs'

const GOLDENS = join(dirname(fileURLToPath(import.meta.url)), 'antigravity')
const DEFAULT_SCENARIO = 'turn_text'
/** The session the goldens recorded; a resume of any other id is the `resume_unknown` golden's error. */
const KNOWN_SESSION = 'session-0001'
const SKIP_FLAG = '--dangerously-skip-permissions'

/** `acp` when argv starts with it: the only mode this persona plays. */
export function antigravityMode(argv) {
  return argv[0] === 'acp' ? 'acp' : undefined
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

/** The prompt's turn: the golden's lines from the first after its setup answers through the prompt's own response. */
function turnOf(name) {
  const { requests, lines } = golden(name)
  const prompt = requests.find((request) => request.method === 'session/prompt')
  const setup = new Set(requests.slice(0, requests.indexOf(prompt)).map((request) => request.id))
  const lastSetup = lines.findLastIndex((line) => isResponse(line.value) && setup.has(line.value.id))
  const last = lines.findIndex((line) => isResponse(line.value) && line.value.id === prompt.id)
  return { promptId: prompt.id, lines: lines.slice(lastSetup + 1, last + 1) }
}

function scenarioIn(text) {
  const words = new Set(text.match(/[a-z][a-z_]*/g) ?? [])
  return ['turn_text', 'tool_command', 'edit_file', 'approval_allow', 'approval_deny', 'auto_mode', 'unattended', 'question', 'plan', 'image_in', 'image_result', 'cancel', 'steer', 'subagent']
    .find((name) => words.has(name)) ?? DEFAULT_SCENARIO
}

const promptText = (params) => (Array.isArray(params?.prompt) ? params.prompt : []).map((block) => (block?.type === 'text' ? block.text : '')).join('\n')

/** A client reply that cancels the agent's request: a permission's `cancelled` outcome or an elicitation's `cancel`. */
const cancelsRequest = (message) => message.result?.outcome?.outcome === 'cancelled' || message.result?.action === 'cancel'

/** The `acp` run: start it with `antigravityRun`. */
class FakeAcp {
  constructor(write) {
    this.write = write
    /** Golden lines still to send; the turn pauses at an agent request until the client answers it. */
    this.queue = []
    this.waitingOn = null
    this.promptId = null
    /** The client's id of the running `session/prompt`; null while no turn runs. */
    this.currentId = null
  }

  /** `body` is a golden line (its own key order, `id` swapped in place) or a bare result or error. */
  reply(id, body) {
    this.write(body.jsonrpc === undefined ? { jsonrpc: '2.0', id, ...body } : { ...body, id })
  }

  drain() {
    while (this.waitingOn === null && this.queue.length > 0) {
      const line = this.queue.shift()
      if (isResponse(line.value) && line.value.id === this.promptId) {
        this.reply(this.currentId, line.value)
        this.currentId = null
        continue
      }
      this.write(line.raw)
      if (isAgentRequest(line.value)) this.waitingOn = line.value.id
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
    if (computerAnswered(message)) return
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

/** MCP over the server's stdio: `initialize`, `tools/list` and one `dm_call`; settles with the call's result. */
function mcpCall(server) {
  return new Promise((resolve) => {
    if (server === undefined) { resolve({ isError: true, content: [{ type: 'text', text: 'The session has no mcpServers entry.' }] }); return }
    const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value])) }
    const child = spawn(server.command, server.args ?? [], { env, cwd: process.cwd(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    const failed = (text) => resolve({ isError: true, content: [{ type: 'text', text }] })
    child.on('error', () => failed('The MCP server could not be started.'))
    child.on('exit', (code) => failed(`The MCP server exited with code ${code}.`))
    const steps = {
      1: () => { send({ method: 'notifications/initialized' }); send({ id: 2, method: 'tools/list' }) },
      2: (result) => {
        if (!result?.tools?.some((tool) => tool.name === 'dm_call')) { failed('The MCP server lists no dm_call.'); child.stdin.end(); return }
        send({ id: 3, method: 'tools/call', params: { name: 'dm_call', arguments: { command: 'get_capabilities' } } })
      },
      3: (result) => { resolve(result); child.stdin.end() }
    }
    createInterface({ input: child.stdout }).on('line', (line) => {
      let message
      try { message = JSON.parse(line) } catch { return }
      steps[message.id]?.(message.result)
    })
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agy', version: '0' } } })
  })
}

/** The `bridge` turn: a `call_mcp_tool` tool call to the session's first MCP server, completed with its answer. */
function bridgeTurn(acp, id, sessionId) {
  const server = acp.mcpServers?.[0]
  const update = (body) => acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } })
  acp.currentId = id
  update({ sessionUpdate: 'tool_call', toolCallId: 'tc-bridge', title: 'call_mcp_tool', kind: 'other', status: 'in_progress',
    rawInput: { server_name: server?.name, tool_name: 'dm_call', arguments: { command: 'get_capabilities' } } })
  void mcpCall(server).then((result) => {
    const text = (result?.content ?? []).map((part) => part.text ?? '').join('\n')
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-bridge', status: result?.isError ? 'failed' : 'completed', content: [{ type: 'content', content: { type: 'text', text } }] })
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'The bridge answered.' } })
    if (acp.currentId === id) { acp.reply(id, { result: { stopReason: 'end_turn' } }); acp.currentId = null }
  })
}

/** One handler per method the fake answers. */
const REQUESTS = {
  initialize: (acp, id) => acp.reply(id, answerFor('init', 'initialize')),
  'session/new': (acp, id, params) => {
    acp.mcpServers = params?.mcpServers ?? []
    acp.reply(id, signedOut() ?? answerFor('init', 'session/new'))
  },
  'session/resume': (acp, id, params) => {
    acp.mcpServers = params?.mcpServers ?? []
    const unknown = params?.sessionId !== KNOWN_SESSION
    acp.reply(id, signedOut() ?? answerFor(unknown ? 'resume_unknown' : 'resume', 'session/resume'))
  },
  'session/set_model': (acp, id) => acp.reply(id, { result: {} }),
  'session/close': (acp, id) => acp.reply(id, { result: {} }),
  'session/set_mode': (acp, id, params) => {
    acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params?.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: params?.modeId } } })
    acp.reply(id, { result: {} })
  },
  'session/prompt': (acp, id, params) => {
    const text = promptText(params)
    if (text.includes('[crash]')) { crash(); return }
    const computer = computerKeyword(text)
    if (computer !== null) { void computerTurn(acp, id, params?.sessionId, computer); return }
    if (/\bbridge\b/.test(text)) { bridgeTurn(acp, id, params?.sessionId); return }
    const turn = turnOf(scenarioIn(text))
    acp.promptId = turn.promptId
    acp.currentId = id
    acp.queue = turn.lines
    acp.drain()
  }
}

/** `antigravityRun({ mode, io })`: the function that serves the run, or undefined when this run is not `acp`. */
export function antigravityRun({ mode, io }) {
  if (mode !== 'acp') return undefined
  return () => {
    const acp = new FakeAcp(io.write)
    createInterface({ input: io.input }).on('line', (line) => {
      try { acp.receive(JSON.parse(line)) } catch { /* not JSON: ignored, as agy does */ }
    })
  }
}
