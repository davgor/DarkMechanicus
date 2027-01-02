import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface StubCall { name: string; args: Record<string, unknown>; mark: string | null }

/**
 * A stdio MCP server written into `folder` for the fake Antigravity to start: it lists `dm_call`, `claim` (answers a
 * claim token) and `refuse` (an error result), and logs each call with the `STUB_MARK` of its environment.
 */
export function stubMcpServer(folder: string): { command: string; args: string[]; calls(): StubCall[] } {
  const script = join(folder, 'stub-mcp.mjs'), log = join(folder, 'stub-mcp.jsonl')
  writeFileSync(script, [
    "import { appendFileSync } from 'node:fs'",
    "import { createInterface } from 'node:readline'",
    "const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')",
    "const text = { claim: '{\\n  \"claimToken\": \"at_stub.secret\"\\n}', refuse: 'not allowed' }",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const { id, method, params } = JSON.parse(line)',
    "  if (method === 'initialize') reply(id, { capabilities: {} })",
    "  if (method === 'tools/list') reply(id, { tools: ['dm_call', 'claim', 'refuse'].map((name) => ({ name })) })",
    "  if (method !== 'tools/call') return",
    `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name: params.name, args: params.arguments, mark: process.env.STUB_MARK ?? null }) + '\\n')`,
    "  reply(id, { content: [{ type: 'text', text: text[params.name] ?? 'answered' }], ...(params.name === 'refuse' ? { isError: true } : {}) })",
    '})'
  ].join('\n'))
  return {
    command: process.execPath, args: [script],
    calls: () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as StubCall) : []
  }
}
