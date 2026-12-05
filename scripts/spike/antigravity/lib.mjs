import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync, appendFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Acp } from './acp.mjs'

export const HERE = dirname(fileURLToPath(import.meta.url))
export const ROOT = join(tmpdir(), 'dm1216')
mkdirSync(ROOT, { recursive: true })
export const STATE = join(ROOT, 'state.json')
export const state = () => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {})
export const save = (patch) => writeFileSync(STATE, JSON.stringify({ ...state(), ...patch }, null, 1))
export const GEMINI = join(homedir(), '.gemini')
export const MODEL = 'gemini-4-hydrogen-low'

/** counts one live turn in the shared ledger; refuses past the cap */
export function countTurn(label) {
  const f = join(ROOT, 'turns.log')
  const n = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0
  if (n >= 20) throw new Error('turn cap reached')
  appendFileSync(f, `${new Date().toISOString()} ${label}\n`)
  return n + 1
}

export function mcpEntry(name, logFile, entryCanary) {
  return { name, command: process.execPath, args: [join(HERE, 'mcp-server.mjs')],
    env: [{ name: 'DM1216_MCP_LOG', value: logFile }, { name: 'DM1216_NAME', value: name }, { name: 'DM1216_ENTRY_CANARY', value: entryCanary }] }
}

export function spawnAcp(appData, cwd, extraArgs = [], extraEnv = {}) {
  return new Acp(['--app-data-dir', appData, ...extraArgs], { cwd, env: { ...process.env, ...extraEnv } })
}

export async function prompt(a, sessionId, text, { label, timeoutMs = 180000 }) {
  countTurn(label)
  const from = a.frames.length
  const res = await a.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, timeoutMs)
  const frames = a.frames.slice(from)
  const updates = frames.filter((f) => f.dir === 'in' && f.m.method === 'session/update').map((f) => f.m.params.update)
  const reply = updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content?.text ?? '').join('')
  return { res, updates, reply, frames }
}

export function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out); else out.push(p)
  }
  return out
}

/** every file under dir (default ~/.gemini) whose bytes contain needle */
export function grepTree(needle, dir = GEMINI) {
  const n = Buffer.from(needle), n16 = Buffer.from(needle, 'utf16le'), hits = []
  for (const f of walk(dir)) {
    try { if (statSync(f).size > 200e6) continue; const b = readFileSync(f); if (b.includes(n) || b.includes(n16)) hits.push(f) } catch {}
  }
  return hits
}
export const mkScratch = (tag) => mkdtempSync(join(ROOT, `${tag}-`))
export const out = (name, data) => writeFileSync(join(ROOT, name), typeof data === 'string' ? data : JSON.stringify(data, null, 1))
