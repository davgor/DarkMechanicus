/**
 * What the fake Antigravity (`fakeAntigravity.mjs`) keeps and runs as agy does outside one ACP turn: its session store
 * under the home folder (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/`), its global MCP configuration
 * (`~/.gemini/config/mcp_config.json`) with `mcp list|add|remove`, the MCP client that calls a server's tool, and the
 * terminal (`agy [--conversation <id>]`). Offline; the home folder is the run's own, so a test must isolate it.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const TRANSCRIPTS = ['transcript.jsonl', 'transcript_full.jsonl']
const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

const home = () => (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) ?? homedir()
const logsOf = (sessionId) => join(home(), '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs')
const configFile = () => join(home(), '.gemini', 'config', 'mcp_config.json')

/** A new session with its empty transcripts; its id. */
export function createSession() {
  const sessionId = randomUUID()
  mkdirSync(logsOf(sessionId), { recursive: true })
  for (const name of TRANSCRIPTS) writeFileSync(join(logsOf(sessionId), name), '')
  return sessionId
}

export function knownSession(sessionId) {
  return UUID.test(sessionId ?? '') && existsSync(join(logsOf(sessionId), TRANSCRIPTS[1]))
}

/** Records one user input as agy's `USER_INPUT` row; answers how many the session now holds, its turn number. */
export function recordInput(sessionId, text) {
  const index = readFileSync(join(logsOf(sessionId), TRANSCRIPTS[1]), 'utf8').split('\n').filter(Boolean).length
  const row = {
    step_index: index, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date().toISOString(),
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is fixed.\n</ADDITIONAL_METADATA>`
  }
  for (const name of TRANSCRIPTS) appendFileSync(join(logsOf(sessionId), name), `${JSON.stringify(row)}\n`)
  return index + 1
}

function globalServers() {
  return existsSync(configFile()) ? JSON.parse(readFileSync(configFile(), 'utf8')).mcpServers ?? {} : {}
}

function saveServers(mcpServers) {
  mkdirSync(dirname(configFile()), { recursive: true })
  writeFileSync(configFile(), `${JSON.stringify({ mcpServers }, null, 2)}\n`)
}

/**
 * Every server agy 1.6.7 starts for a session, as it names them: the global ones, then the session's own. A global one
 * keeps its name; a session's server of that name becomes `<name>_<hash>`.
 */
export function startedServers(sessionServers = []) {
  const configured = globalServers()
  const hash = (server) => createHash('sha256').update(JSON.stringify(server)).digest('hex').slice(0, 8)
  return [
    ...Object.entries(configured).map(([name, { command, args, env }]) => ({ name, command, args, env: Object.entries(env ?? {}).map(([key, value]) => ({ name: key, value })) })),
    ...sessionServers.map((server) => configured[server.name] === undefined ? server : { ...server, name: `${server.name}_${hash(server)}` })
  ]
}

/** The started server named exactly `name`. */
export function serverNamed(name, sessionServers) {
  return startedServers(sessionServers).find((server) => server.name === name)
}

/** `agy mcp list|add|remove`: the output and exit code. Flags come before the name: `-e K=V` pairs, `<name>`, `--`, the command. */
export function mcpCommand([verb, ...rest]) {
  const servers = globalServers()
  if (verb === 'list') {
    const rows = Object.entries(servers).map(([name, { command, args }]) => `${name}  ${[command, ...args].join(' ')}`)
    return { output: rows.length === 0 ? 'No MCP servers configured.' : rows.join('\n'), code: 0 }
  }
  if (verb === 'add') {
    const env = {}
    let index = 0
    for (; rest[index] === '-e'; index += 2) {
      const [key, ...value] = rest[index + 1].split('=')
      env[key] = value.join('=')
    }
    const [command, ...args] = rest.slice(rest.indexOf('--') + 1)
    saveServers({ ...servers, [rest[index]]: { command, args, env } })
    return { output: `Added ${rest[index]}`, code: 0 }
  }
  if (verb !== 'remove') return { output: `unknown mcp command ${verb ?? ''}`, code: 1 }
  if (servers[rest[0]] === undefined) return { output: 'No such server', code: 1 }
  delete servers[rest[0]]
  saveServers(servers)
  return { output: 'Removed', code: 0 }
}

/**
 * One tool call over the server's stdio, as agy starts a server (its own environment plus the entry's `env`): MCP
 * `initialize`, `tools/list` and one `tools/call` of `tool`; settles with the call's result.
 */
export function mcpCall(server, tool, args) {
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
        if (!result?.tools?.some((listed) => listed.name === tool)) { failed(`The MCP server lists no ${tool}.`); child.stdin.end(); return }
        send({ id: 3, method: 'tools/call', params: { name: tool, arguments: args } })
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

export const resultText = (result) => (result?.content ?? []).map((part) => part.text ?? '').join('\n')

/**
 * A prompt ending in `[mcp <tool>] <arguments JSON>` as the call it asks for, or null. The first keyword whose JSON runs
 * to the end of the prompt is the one: a summoned agent's prompt may hold a keyword of its own inside that JSON, and a
 * handoff before it earlier ones.
 */
export function mcpKeyword(text) {
  for (const match of text.matchAll(/\[mcp ([a-z_]+)\]\s*(?=\{)/g)) {
    try { return { tool: match[1], args: JSON.parse(text.slice(match.index + match[0].length)) } } catch { /* an earlier keyword */ }
  }
  return null
}

/**
 * The next whole token of a terminal's key stream: a bracketed paste (its text), a key, or a terminal's own query reply
 * (no text); null while the stream holds none.
 */
function nextKey(buffer) {
  if (buffer.startsWith(PASTE_START)) {
    const end = buffer.indexOf(PASTE_END)
    return end < 0 ? null : { size: end + PASTE_END.length, text: buffer.slice(PASTE_START.length, end).replaceAll('\r', '\n') }
  }
  if (buffer === '' || PASTE_START.startsWith(buffer)) return null
  // eslint-disable-next-line no-control-regex -- an escape sequence starts with the control character
  const reply = buffer.match(/^\x1b\[[0-9;?]*[A-Za-z]/)?.[0]
  return reply === undefined ? { size: 1, key: buffer[0], text: buffer[0] } : { size: reply.length, text: '' }
}

/** The inputs submitted in a terminal's raw key stream: typed text or bracketed pastes, each ended by Enter. */
export function terminalInputs(submit, interrupt) {
  let buffer = ''
  let text = ''
  return (chunk) => {
    buffer += chunk
    for (let token = nextKey(buffer); token !== null; token = nextKey(buffer)) {
      buffer = buffer.slice(token.size)
      if (token.key === '\x03') interrupt()
      else if (token.key === '\r' || token.key === '\n') {
        submit(text)
        text = ''
      } else text += token.text
    }
  }
}

/**
 * The terminal: opens `--conversation <id>` (or a new session), turns bracketed paste on and says
 * `fake-tui ready <id>`. Each input is recorded in the session; one that asks for an MCP call runs it on the global
 * server, the only ones agy's terminal has, and prints its result.
 */
export function agyTerminal({ argv, io }) {
  const sessionId = argv.includes('--conversation') ? argv[argv.indexOf('--conversation') + 1] : createSession()
  if (!knownSession(sessionId)) { io.stderr(`conversation ${sessionId} not found\n`); io.exit(1); return }
  const submit = (text) => {
    recordInput(sessionId, text)
    const call = mcpKeyword(text)
    if (call === null) { io.write(`fake-tui received ${text.length} characters`); return }
    void mcpCall(serverNamed('darkmechanicus'), call.tool, call.args).then((result) => {
      io.write(`fake-tui ${call.tool} ${result?.isError ? 'failed' : 'ok'}: ${resultText(result).replace(/\s+/g, ' ').slice(0, 300)}`)
    })
  }
  io.input.setRawMode?.(true)
  io.input.setEncoding('utf8')
  io.input.on('data', terminalInputs(submit, () => io.input.destroy()))
  io.write(`\x1b[?2004hfake-tui ready ${sessionId}`)
}
