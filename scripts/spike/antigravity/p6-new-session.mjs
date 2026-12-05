import { spawnAcp, mkScratch } from './lib.mjs'
import { writeFileSync } from 'node:fs'
const cwd = mkScratch('p6'); const a = spawnAcp('antigravity-cli', cwd)
await a.request('initialize', { protocolVersion: 1, clientCapabilities: {} })
const s = await a.request('session/new', { cwd, mcpServers: [] })
await new Promise((r) => setTimeout(r, 1500)); await a.close()
console.log(s.sessionId, cwd)
