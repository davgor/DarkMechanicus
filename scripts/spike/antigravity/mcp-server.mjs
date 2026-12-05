// Throwaway stdio MCP server for the DM-1216 probes. NEVER prints env values: it logs only
// which of the canary variables it can see (a boolean), so the canary stays out of every file.
import { appendFileSync } from 'node:fs'
const LOG = process.env.DM1216_MCP_LOG
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n') }
log({ ev: 'start', pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2),
  sawInheritedCanary: Boolean(process.env.DM1216_INHERITED_CANARY),
  sawEnvEntryCanary: Boolean(process.env.DM1216_ENTRY_CANARY),
  sawName: process.env.DM1216_NAME ?? null })
const TOOLS = [{ name: 'echo', description: 'Echo the given text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }]
const METHODS = {
  initialize: (m) => ({ protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dm1216probe', version: '0.0.1' } }),
  'tools/list': () => ({ tools: TOOLS }),
  'tools/call': (m) => { log({ ev: 'call', name: m.params?.name, args: m.params?.arguments }); return { content: [{ type: 'text', text: `echo:${m.params?.arguments?.text}` }] } },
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
