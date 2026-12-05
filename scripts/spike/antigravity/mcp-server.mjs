// Throwaway stdio MCP server for the DM-1216 probes. NEVER prints env values: it logs only
// which of the canary variables it can see (a boolean), so the canary stays out of every file.
import { appendFileSync } from 'node:fs'
const LOG = process.env.DM1216_MCP_LOG
const log = (o) => { if (LOG) appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + '\n') }
log({ ev: 'start', pid: process.pid, cwd: process.cwd(), argv: process.argv.slice(2),
  sawInheritedCanary: Boolean(process.env.DM1216_INHERITED_CANARY),
  sawEnvEntryCanary: Boolean(process.env.DM1216_ENTRY_CANARY),
  sawName: process.env.DM1216_NAME ?? null })
let buf = ''
process.stdin.on('data', (d) => {
  buf += d.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (!line) continue
    let m; try { m = JSON.parse(line) } catch { continue }
    log({ ev: 'rpc', method: m.method, hasId: m.id !== undefined })
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n')
    const fail = (code, message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code, message } }) + '\n')
    if (m.id === undefined) continue
    if (m.method === 'initialize') reply({ protocolVersion: m.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dm1216probe', version: '0.0.1' } })
    else if (m.method === 'tools/list') reply({ tools: [{ name: 'echo', description: 'Echo the given text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] })
    else if (m.method === 'tools/call') { log({ ev: 'call', name: m.params?.name, args: m.params?.arguments }); reply({ content: [{ type: 'text', text: `echo:${m.params?.arguments?.text}` }] }) }
    else if (m.method === 'ping') reply({})
    else fail(-32601, 'method not found')
  }
})
process.stdin.on('end', () => { log({ ev: 'stdin-end' }); process.exit(0) })
