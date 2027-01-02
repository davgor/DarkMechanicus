/**
 * The fake agy's `[computer]` turn (`fakeAntigravity.mjs`, DM-1249): it drives the desktop fixture window
 * (`scripts/desktop-fixture.electron.cjs`) through the chat bridge's computer tools, as a real model would, and asks
 * permission for each call as agy does. It sends no input itself: without desktop control the tools are not there.
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/**
 * An MCP client of the session's server over its stdio, started as agy starts it: its tools' names once it listed them,
 * and `call(name, arguments)`. Anything that fails answers as a failed call does; `close` ends the server.
 */
async function mcpClient(server) {
  const failure = (text) => ({ isError: true, content: [{ type: 'text', text }] })
  if (server === undefined) return { tools: [], call: async () => failure('The session has no mcpServers entry.'), close: () => {} }
  const env = { ...process.env, ...Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value])) }
  const child = spawn(server.command, server.args ?? [], { env, cwd: process.cwd(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
  const waiting = new Map()
  let nextId = 1
  let ended = null
  const end = (text) => { ended ??= failure(text); for (const settle of waiting.values()) settle(ended); waiting.clear() }
  child.on('error', () => end('The MCP server could not be started.'))
  child.on('exit', (code) => end(`The MCP server exited with code ${code}.`))
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    waiting.get(message.id)?.(message.result ?? failure(message.error?.message ?? 'The MCP server answered nothing.'))
    waiting.delete(message.id)
  })
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  const request = (method, params) => ended !== null ? Promise.resolve(ended) : new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method, params })
  })
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agy', version: '0' } })
  send({ method: 'notifications/initialized' })
  const listed = await request('tools/list')
  return {
    tools: (listed.tools ?? []).map((tool) => tool.name),
    call: (name, args) => request('tools/call', { name, arguments: args }),
    close: () => child.stdin.end()
  }
}

const resultText = (result) => (result?.content ?? []).map((part) => part.text ?? '').filter(Boolean).join('\n')

/** The permission requests the client has not answered, by id: only this turn asks with ids from 9001. */
const asked = new Map()
let nextAskId = 9001

/** `session/request_permission`, answered true only for its allow-once option. */
function askPermission(acp, params) {
  const id = nextAskId++
  acp.write({ jsonrpc: '2.0', id, method: 'session/request_permission', params })
  return new Promise((resolve) => { asked.set(id, resolve) })
}

/** Takes the client's answer to a request of this turn; false for any other message. */
export function computerAnswered(message) {
  const answer = asked.get(message.id)
  if (answer === undefined) return false
  asked.delete(message.id)
  answer(message.result?.outcome?.optionId === 'allow_once')
  return true
}

/** The turn's reply and its end, unless it was cancelled meanwhile. */
function endTurn(acp, id, sessionId, text) {
  if (acp.currentId !== id) return
  acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  acp.reply(id, { result: { stopReason: 'end_turn' } })
  acp.currentId = null
}

/** A `[computer]` or `[computer title=<t>]` prompt as the fixture title it drives, or null, as `fakeAgentCli.mjs` reads it. */
export function computerKeyword(prompt) {
  const match = prompt.match(/\[computer(?:\s+title=(?:"([^"]*)"|([^\s"\]]+)))?\s*\]/)
  return match === null ? null : { title: match[1] ?? match[2] ?? 'DM desktop fixture' }
}

/** One computer tool call as agy 1.5.27 makes it in its default mode (docs/reports/antigravity-desktop-backend.md, K4): shown, asked for, then made. */
async function computerCall(acp, { client, sessionId, count }, name, args) {
  const toolCallId = `tc-computer-${count}`, rawInput = { ServerName: acp.mcpServers[0].name, ToolName: name, Arguments: args }
  const call = { toolCallId, title: `MCP Tool ${name}`, kind: 'execute', rawInput }
  const update = (body) => acp.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: body } })
  update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' })
  const allowed = process.argv.includes('--dangerously-skip-permissions') || await askPermission(acp, { sessionId, toolCall: { ...call, status: 'pending' },
    options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }] })
  const result = allowed ? await client.call(name, args) : { isError: true, content: [{ type: 'text', text: 'The permission was refused.' }] }
  // agy shows the client an image only as the file it wrote.
  const text = [resultText(result), ...(result.content ?? []).some((part) => part.type === 'image') ? ['[Resource offloaded to media_0.png]'] : []].join('\n')
  update({ sessionUpdate: 'tool_call_update', ...call, status: result.isError ? 'failed' : 'completed', rawOutput: text, content: [{ type: 'content', content: { type: 'text', text } }] })
  return { ok: result.isError !== true, text }
}

/**
 * The `[computer]` turn: a screenshot and the element tree, then a click on the fixture's "Probe button", "hello" and
 * Escape through the bridge's computer tools. Each input is sent only while the last answer named the fixture as the
 * window in front; the turn's reply says what was sent and why it stopped.
 */
export async function computerTurn(acp, id, sessionId, { title }) {
  acp.currentId = id
  const client = await mcpClient(acp.mcpServers?.[0])
  const run = { client, sessionId, count: 0 }, sent = []
  const drive = async () => {
    if (!client.tools.includes('computer_screenshot')) return 'this session has no computer tools'
    let front = ''
    const use = async (name, args) => {
      run.count++
      const answer = await computerCall(acp, run, name, args)
      front = answer.ok ? answer.text.match(/In front: "([^"]*)"/)?.[1] ?? '' : front
      return answer
    }
    const shot = await use('computer_screenshot', {})
    if (!shot.ok) return shot.text
    const tree = await use('computer_tree', {})
    const box = tree.text.match(/^Button "Probe button" x=(\d+) y=(\d+) width=(\d+) height=(\d+)$/m)?.slice(1).map(Number)
    if (box === undefined) return `no Probe button in ${JSON.stringify(front)}: ${tree.text.slice(0, 200)}`
    const inputs = [['click', 'computer_click', { x: box[0] + Math.floor(box[2] / 2), y: box[1] + Math.floor(box[3] / 2) }],
      ['text hello', 'computer_type', { text: 'hello' }], ['Escape', 'computer_key', { keys: 'escape' }]]
    for (const [label, name, args] of inputs) {
      if (front !== title) return `${JSON.stringify(front)} is in front`
      const answer = await use(name, args)
      if (!answer.ok) return answer.text
      sent.push(label)
    }
    return 'the fixture was in front before every input'
  }
  const outcome = await drive()
  client.close()
  endTurn(acp, id, sessionId, `Computer turn on "${title}": ${outcome}. Input sent: ${sent.length > 0 ? sent.join(', ') : 'none'}.`)
}
