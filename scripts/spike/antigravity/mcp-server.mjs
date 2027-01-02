// Throwaway stdio MCP server for the DM-1216 and DM-1414 probes. NEVER prints env values but its own label: it logs only
// which of the canary variables it can see (a boolean), so the canary stays out of every file. The `computer_*` tools
// only carry the bridge's names: they read no screen and send no input.
import { appendFileSync } from 'node:fs'
import { RED_PNG } from './testImage.mjs'
const LOG = process.env.DM1216_MCP_LOG
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n') }
log({ ev: 'start', pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2),
  sawInheritedCanary: Boolean(process.env.DM1216_INHERITED_CANARY),
  sawEnvEntryCanary: Boolean(process.env.DM1216_ENTRY_CANARY),
  sawName: process.env.DM1216_NAME ?? null })
const LABEL = process.env.DM1216_NAME ?? 'probe'
const tool = (name, description, properties = {}) => ({ name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties) } })
const TOOLS = [
  tool('echo', 'Echo the given text back.', { text: { type: 'string' } }),
  tool('computer_screenshot', 'Test tool: returns a fixed test image of one colour.'),
  tool('computer_click', 'Test tool: returns the given point as text. It clicks nothing.', { x: { type: 'number' }, y: { type: 'number' } }),
  tool('computer_status', 'Test tool: returns which server answered.')
]
const text = (value) => ({ type: 'text', text: value })
const ANSWERS = {
  echo: (args) => [text(`echo:${args?.text}`)],
  computer_screenshot: () => [{ type: 'image', mimeType: 'image/png', data: RED_PNG }, text('Image size: 32x32 pixels.')],
  computer_click: (args) => [text(`test point ${args?.x},${args?.y}`)],
  computer_status: () => [text(`answered by ${LABEL}`)]
}
const METHODS = {
  initialize: (m) => ({ protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dm1216probe', version: '0.0.1' } }),
  'tools/list': () => ({ tools: TOOLS }),
  'tools/call': (m) => { log({ ev: 'call', name: m.params?.name, args: m.params?.arguments }); return { content: ANSWERS[m.params?.name]?.(m.params?.arguments) ?? [text('unknown tool')] } },
  ping: () => ({})
}
const write = (m, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...body }) + '\n')
function handle(line) {
  let m; try { m = JSON.parse(line) } catch { return }
  log({ ev: 'rpc', method: m.method, hasId: m.id !== undefined })
  if (m.id === undefined) return
  const method = METHODS[m.method]
  if (method) write(m, { result: method(m) })
  else write(m, { error: { code: -32601, message: 'method not found' } })
}
let buf = ''
process.stdin.on('data', (d) => {
  buf += d.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (line) handle(line)
  }
})
process.stdin.on('end', () => { log({ ev: 'stdin-end' }); process.exit(0) })
