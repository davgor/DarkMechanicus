import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface ComputerCall { name: string; args: Record<string, unknown> }

/**
 * A stdio MCP server written into `folder` that answers the chat bridge's computer tools as main does, for the fake
 * Antigravity to start: `front` is the window its answers name, and from the call of `leavesAt` on another one is.
 */
export function stubComputerServer(folder: string, { front, leavesAt }: { front: string; leavesAt?: string }): { name: string; command: string; args: string[]; calls(): ComputerCall[] } {
  const script = join(folder, 'stub-computer.mjs'), log = join(folder, 'stub-computer.jsonl')
  writeFileSync(script, [
    "import { appendFileSync } from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    `let front = ${JSON.stringify(front)}`,
    "const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')",
    "const tools = ['computer_screenshot', 'computer_tree', 'computer_click', 'computer_type', 'computer_key'].map((name) => ({ name }))",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const { id, method, params } = JSON.parse(line)',
    "  if (method === 'initialize') reply(id, { capabilities: {} })",
    "  if (method === 'tools/list') reply(id, { tools })",
    "  if (method !== 'tools/call') return",
    `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name: params.name, args: params.arguments }) + '\\n')`,
    `  if (params.name === ${JSON.stringify(leavesAt ?? null)}) front = 'Another window'`,
    "  const text = { type: 'text', text: 'In front: \"' + front + '\" (\"electron\").' + (params.name === 'computer_tree' ? '\\nButton \"Probe button\" x=10 y=20 width=100 height=40' : '') }",
    "  reply(id, { content: params.name === 'computer_screenshot' ? [text, { type: 'image', data: 'AA==', mimeType: 'image/png' }] : [text] })",
    '})'
  ].join('\n'))
  return {
    name: 'darkmechanicus', command: process.execPath, args: [script],
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as ComputerCall) : []
  }
}
