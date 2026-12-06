import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readArtisMcpSetup, writeArtisMcpSetup } from './artisMcpSetup'

let root: string
let folder: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'artis-config-'))
  folder = join(root, 'workspace with spaces')
  mkdirSync(folder)
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('Artis per-folder MCP setup', () => {
  it('loads only the matching app-owned setup for the trusted artist role', async () => {
    const servers = { blender: { transport: 'stdio' as const, command: 'C:\\Blender tools\\python.exe', args: ['server.py'] } }
    await writeArtisMcpSetup(join(root, 'user data'), folder, servers)
    expect(readArtisMcpSetup(join(root, 'user data'), folder, 'artist')).toEqual(servers)
    expect(readArtisMcpSetup(join(root, 'user data'), folder, 'worker')).toEqual({})
    expect(readArtisMcpSetup(join(root, 'user data'), join(root, 'elsewhere'), 'artist')).toEqual({})
  })

  it('does not discover workspace config and leaves setup disabled when app-owned setup is absent', () => {
    expect(readArtisMcpSetup(join(root, 'user data'), folder, 'artist')).toEqual({})
  })
})
