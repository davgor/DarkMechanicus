import { spawnAcp, mcpEntry, prompt, grepTree, mkScratch, save, out, ROOT, MODEL } from './lib.mjs'
import { join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
const APP = 'dm1216-p1'
const inherited = 'DM1216INH' + Math.random().toString(36).slice(2, 12)
const entry = 'DM1216ENT' + Math.random().toString(36).slice(2, 12)
const cwd = mkScratch('p1'), logFile = join(ROOT, 'p1-mcp.log')
save({ p1: { inherited, entry, cwd } })
const a = spawnAcp(APP, cwd, [], { DM1216_INHERITED_CANARY: inherited })
await a.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
const s = await a.request('session/new', { cwd, mcpServers: [mcpEntry('dm1216probe', logFile, entry)] })
console.log('session', s.sessionId)
try { console.log('set_model', JSON.stringify(await a.request('session/set_model', { sessionId: s.sessionId, modelId: MODEL }))) } catch (e) { console.log('set_model err', e.message) }
const r = await prompt(a, s.sessionId, 'Call the echo tool of the MCP server named dm1216probe with text "hello-p1-marker" and reply with only the tool result.', { label: 'P1' })
console.log('stop', JSON.stringify(r.res), 'reply:', r.reply)
console.log('updateKinds', r.updates.map((u) => u.sessionUpdate + (u.title ? ':' + u.title : '')).join(' | '))
out('p1-updates.json', r.updates)
out('p1-permission.json', a.frames.filter((f) => f.dir === 'in' && f.m.method === 'session/request_permission').map((f) => f.m))
console.log('permissionRequests', a.frames.filter((f) => f.dir === 'in' && f.m.method === 'session/request_permission').length)
await a.close()
console.log('stderr:', JSON.stringify(a.stderr.slice(0, 400)))
save({ p1: { inherited, entry, cwd, sessionId: s.sessionId } })
console.log('mcp log:\n' + (existsSync(logFile) ? readFileSync(logFile, 'utf8') : 'NONE'))
console.log('inherited canary hits:', JSON.stringify(grepTree(inherited)))
console.log('entry canary hits:', JSON.stringify(grepTree(entry)))
