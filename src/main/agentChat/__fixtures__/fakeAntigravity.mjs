/**
 * The fake agent CLI's Antigravity persona: `agy acp` over stdio, replaying the DM-1215 goldens in `antigravity/`
 * (synthetic ones included). Offline: it never contacts Google and reads no credential. A prompt picks its golden by
 * the scenario name written in the text (`turn_text`, `approval_allow`, ...), like `fakeCodex.mjs`; `turn_text` otherwise.
 * Requests answer with the id the client sent; every other golden line goes out unchanged.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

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

/** The `acp` run: start it with `antigravityRun`. */
class FakeAcp {
  constructor(write) {
    this.write = write
    /** Golden lines still to send; the turn pauses at an agent request until the client answers it. */
    this.queue = []
    this.waitingOn = null
    this.promptId = null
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
        continue
      }
      this.write(line.raw)
      if (isAgentRequest(line.value)) this.waitingOn = line.value.id
    }
  }

  receive(message) {
    if (message === null || typeof message !== 'object') return
    if (message.method === undefined) {
      if (message.id !== undefined && message.id === this.waitingOn) {
        this.waitingOn = null
        this.drain()
      }
      return
    }
    if (message.id === undefined) return
    const { id, method, params } = message
    if (method === 'initialize' || method === 'session/new') {
      this.reply(id, answerFor('init', method))
    } else if (method === 'session/resume') {
      const unknown = params?.sessionId !== KNOWN_SESSION
      this.reply(id, answerFor(unknown ? 'resume_unknown' : 'resume', method))
    } else if (method === 'session/set_model' || method === 'session/close') {
      this.reply(id, { result: {} })
    } else if (method === 'session/set_mode') {
      this.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params?.sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: params?.modeId } } })
      this.reply(id, { result: {} })
    } else if (method === 'session/prompt') {
      const turn = turnOf(scenarioIn(promptText(params)))
      this.promptId = turn.promptId
      this.currentId = id
      this.queue = turn.lines
      this.drain()
    } else {
      this.reply(id, { error: { code: -32601, message: 'Method not found' } })
    }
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
