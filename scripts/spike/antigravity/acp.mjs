// Minimal ACP (JSON-RPC over stdio) client for the DM-1216 probes. Spawns without a shell.
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The person's own install: `%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy` elsewhere. */
export const AGY = process.env.AGY_EXE || (process.platform === 'win32'
  ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
  : join(homedir(), '.local', 'bin', 'agy'))

export class Acp {
  constructor(args, { cwd, env } = {}) {
    this.frames = []
    this.stderr = ''
    this.pending = new Map()
    this.id = 0
    this.permissionPolicy = null // (params) => outcome object, or null = do not answer
    this.child = spawn(AGY, ['acp', ...args], { cwd, env: env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let buf = ''
    this.child.stdout.on('data', (d) => {
      buf += d.toString('utf8')
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line) this.onLine(line)
      }
    })
    this.child.stderr.on('data', (d) => { this.stderr += d.toString('utf8') })
    this.exited = new Promise((r) => this.child.on('exit', (c) => r(c)))
  }
  onLine(line) {
    let m
    try { m = JSON.parse(line) } catch { this.frames.push({ dir: 'raw', line }); return }
    this.frames.push({ dir: 'in', m })
    if (m.id !== undefined && !m.method && this.pending.has(m.id)) this.settle(m)
    else if (m.method && m.id !== undefined) this.answerAgentRequest(m)
  }
  settle(m) {
    const p = this.pending.get(m.id); this.pending.delete(m.id)
    if (m.error) p.reject(Object.assign(new Error(m.error.message), { rpc: m.error }))
    else p.resolve(m.result)
  }
  answerAgentRequest(m) {
    if (m.method === 'fs/read_text_file' || m.method === 'fs/write_text_file') {
      this.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } })
      return
    }
    let result = {}
    if (m.method === 'session/request_permission') {
      const opts = m.params?.options ?? []
      const allow = opts.find((o) => /allow/.test(o.kind)) ?? opts[0]
      result = this.permissionPolicy ? this.permissionPolicy(m.params, allow) : { outcome: { outcome: 'cancelled' } }
    }
    this.send({ jsonrpc: '2.0', id: m.id, result })
  }
  send(o) { this.frames.push({ dir: 'out', m: o }); this.child.stdin.write(JSON.stringify(o) + '\n') }
  request(method, params, timeoutMs = 120000) {
    const id = ++this.id
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout ${method}`)) }, timeoutMs)
      this.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v) }, reject: (e) => { clearTimeout(t); reject(e) } })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }
  notifications(method) { return this.frames.filter((f) => f.dir === 'in' && f.m.method === method).map((f) => f.m.params) }
  async close() {
    try { this.child.stdin.end() } catch {}
    const t = setTimeout(() => this.child.kill(), 3000)
    await this.exited; clearTimeout(t)
  }
}
