import { spawnAcp, mcpEntry, mkScratch, ROOT } from './lib.mjs'
import { join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rd = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
const cwd = mkScratch('p8'), g = join(ROOT, 'p8-global.log'), s = join(ROOT, 'p8-gui.log')
const init = { protocolVersion: 1, clientCapabilities: {} }
// 1) session with no servers: does the global entry start?
let a = spawnAcp('dm1216-zero', cwd); await a.request('initialize', init)
await a.request('session/new', { cwd, mcpServers: [] }); await sleep(2000); await a.close()
console.log('A no servers passed -> global starts:', rd(g).filter((r) => r.ev === 'start').map((r) => r.sawName))
// 2) same name passed by the GUI
a = spawnAcp('dm1216-zero', cwd); await a.request('initialize', init)
await a.request('session/new', { cwd, mcpServers: [mcpEntry('dm1216g', s, 'gui')] }); await sleep(2500); await a.close()
console.log('B same name -> global starts total:', rd(g).filter((r) => r.ev === 'start').length, 'gui starts:', rd(s).filter((r) => r.ev === 'start').map((r) => r.sawName))
