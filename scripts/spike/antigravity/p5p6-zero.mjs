import { spawnAcp, mkScratch } from './lib.mjs'
const init = { protocolVersion: 1, clientCapabilities: {} }
const cwd = mkScratch('p5')
const a = spawnAcp('dm1216-zero', cwd), b = spawnAcp('dm1216-zero', cwd)
await Promise.all([a.request('initialize', init), b.request('initialize', init)])
const [sa, sb] = await Promise.all([a.request('session/new', { cwd, mcpServers: [] }), b.request('session/new', { cwd, mcpServers: [] })])
// cross-resume while both live (second process opens the first's live session)
let cross; try { await b.request('session/resume', { sessionId: sa.sessionId, cwd, mcpServers: [] }); cross = 'ok' } catch (e) { cross = 'ERR ' + e.message }
await new Promise((r) => setTimeout(r, 1500))
console.log('P5 distinct ids', sa.sessionId !== sb.sessionId, 'cross-resume live session:', cross, 'stderr a/b:', JSON.stringify(a.stderr), JSON.stringify(b.stderr))
await a.close(); await b.close()
// P6: resume the session the terminal opened
const c = spawnAcp('antigravity-cli', cwd); await c.request('initialize', init)
try { const r = await c.request('session/resume', { sessionId: 'c0688a70-61e5-4127-967f-c80d4d539b82', cwd, mcpServers: [] }); console.log('P6 resume after terminal open: ok', Object.keys(r).join(',')) } catch (e) { console.log('P6 resume ERR', e.message) }
await c.close(); console.log('stderr', JSON.stringify(c.stderr))
