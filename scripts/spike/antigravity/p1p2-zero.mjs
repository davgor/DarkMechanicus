import { spawnAcp, mcpEntry, grepTree, mkScratch, save, state, out, ROOT, GEMINI } from './lib.mjs'
import { join } from 'node:path'
import { readFileSync, existsSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { AGY } from './acp.mjs'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rd = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
const APP = 'dm1216-zero'
const sp = 'DM1216SYS' + Math.random().toString(36).slice(2, 10)
const cwd = mkScratch('zero')
const init = { protocolVersion: 1, clientCapabilities: {} }
const res = {}

// P2 zero-turn: where does the system prompt append go?
let a = spawnAcp(APP, cwd); await a.request('initialize', init)
const s = await a.request('session/new', { cwd, mcpServers: [], _meta: { antigravity: { systemPrompt: { append: `Always end replies with ${sp}.` } } } })
res.p2_newMeta = { sessionId: s.sessionId, resultMeta: s._meta ?? null }
await a.close()
res.p2_after_new_hits = grepTree(sp).map((f) => f.replace(GEMINI, '~/.gemini'))

// resume in new process, with _meta carrying a second canary, no mcp
const sp2 = 'DM1216SYZ' + Math.random().toString(36).slice(2, 10)
a = spawnAcp(APP, cwd); await a.request('initialize', init)
const rr = await a.request('session/resume', { sessionId: s.sessionId, cwd, mcpServers: [], _meta: { antigravity: { systemPrompt: { append: `Also say ${sp2}.` } } } })
res.p2_resume_keys = Object.keys(rr)
await a.close()
res.p2_resume_meta_hits = grepTree(sp2).map((f) => f.replace(GEMINI, '~/.gemini'))

// P1 resume: does the server need passing again?
const logA = join(ROOT, 'z-resumeA.log'), logB = join(ROOT, 'z-resumeB.log')
a = spawnAcp(APP, cwd); await a.request('initialize', init)
const s1 = await a.request('session/new', { cwd, mcpServers: [mcpEntry('dm1216zero', logA, 'x')] })
await sleep(1500); await a.close()
res.p1_new_server_started = rd(logA).filter((r) => r.ev === 'start').length
a = spawnAcp(APP, cwd); await a.request('initialize', init)
await a.request('session/resume', { sessionId: s1.sessionId, cwd, mcpServers: [] }); await sleep(2000)
res.p1_resume_without_servers_started = rd(logA).filter((r) => r.ev === 'start').length - res.p1_new_server_started
await a.close()
a = spawnAcp(APP, cwd); await a.request('initialize', init)
await a.request('session/resume', { sessionId: s1.sessionId, cwd, mcpServers: [mcpEntry('dm1216zero', logB, 'x')] }); await sleep(2000)
res.p1_resume_with_servers_started = rd(logB).filter((r) => r.ev === 'start').length
await a.close()
console.log(JSON.stringify(res, null, 1))
