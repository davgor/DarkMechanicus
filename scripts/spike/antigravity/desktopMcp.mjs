/**
 * DM-1247 K3/K4 throwaway stdio MCP server, started by `agy acp` from the session's `mcpServers` entry. It lists four
 * tools and relays every `tools/call` to the probe's loopback HTTP endpoint, whose port it reads from the inherited
 * environment (`DM1247_PROBE_PORT`, never an `env` entry: DM-1216 found those stored in plaintext). The probe
 * (`desktopLive.mjs`) owns the fixture and the desktop helper; this process touches neither. Imported by no product code.
 */
import { request } from 'node:http'
import readline from 'node:readline'

const PORT = Number(process.env.DM1247_PROBE_PORT)
const NONE = { type: 'object', properties: {} }
const POINT = {
  type: 'object',
  properties: { x: { type: 'integer', description: 'Pixels from the left edge of the image.' }, y: { type: 'integer', description: 'Pixels from the top edge of the image.' } },
  required: ['x', 'y']
}
const TOOLS = [
  { name: 'show_number', description: 'Returns an image. Takes no arguments.', inputSchema: NONE },
  { name: 'save_number', description: 'Saves the same image as a PNG file in the working folder and returns the file path.', inputSchema: NONE },
  { name: 'fixture_screenshot', description: 'Screenshot of the small DM-1247 test window only. Returns the image and its size in pixels.', inputSchema: NONE },
  { name: 'fixture_click', description: 'Left-clicks one point given in pixels of the last fixture_screenshot image (origin at its top-left corner).', inputSchema: POINT }
]

const write = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

function relay(name, args) {
  return new Promise((done, fail) => {
    const call = request({ host: '127.0.0.1', port: PORT, path: '/call', method: 'POST', headers: { 'content-type': 'application/json' } }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { text += chunk })
      response.on('end', () => done(JSON.parse(text)))
    })
    call.on('error', fail)
    call.end(JSON.stringify({ name, args: args ?? {} }))
  })
}

async function callTool(id, params) {
  try {
    write({ id, result: await relay(params?.name, params?.arguments) })
  } catch (error) {
    write({ id, result: { isError: true, content: [{ type: 'text', text: `relay failed: ${error.message}` }] } })
  }
}

function handle(message) {
  const { id, method } = message
  if (id === undefined) return
  if (method === 'initialize') write({ id, result: { protocolVersion: message.params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'dm1247', version: '0.0.1' } } })
  else if (method === 'tools/list') write({ id, result: { tools: TOOLS } })
  else if (method === 'tools/call') void callTool(id, message.params)
  else if (method === 'ping') write({ id, result: {} })
  else write({ id, error: { code: -32601, message: 'method not found' } })
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  try { handle(JSON.parse(line)) } catch { /* not JSON-RPC: ignored */ }
})
process.stdin.on('end', () => process.exit(0))
