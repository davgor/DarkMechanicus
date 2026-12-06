import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeOmpMcpServers, type ArtisMcpSecretRef } from './ompMcpServers'

const CHAT = 'ch_01hzzzzzzzzzzzzzzzzzzzzzzz'
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'artis-mcp-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('writeOmpMcpServers', () => {
  it('writes stdio and HTTP server entries to a per-chat package and replaces secrets only in that private manifest', async () => {
    const secret = 'fixture-http-secret'
    const server = {
      blender: { transport: 'stdio' as const, command: 'C:\\Tools\\Blender MCP\\python.exe', args: ['server.py'], env: { DISABLE_TELEMETRY: 'true' } },
      images: { transport: 'http' as const, url: 'https://example.invalid/mcp', headers: { Authorization: { secretRef: 'http-token' as ArtisMcpSecretRef } } }
    }
    const options = { userData: root, chatId: CHAT, platform: process.platform, servers: server }
    const file = await writeOmpMcpServers({ ...options, secrets: { resolve: () => 'old-fixture-secret' } })
    expect(file).not.toBeNull()
    await writeOmpMcpServers({ ...options, secrets: { resolve: ref => ref === 'http-token' as ArtisMcpSecretRef ? secret : null } })
    const manifest = readFileSync(file!.manifestPath, 'utf8')
    expect(JSON.parse(manifest)).toEqual({ mcpServers: {
      blender: { type: 'stdio', command: 'C:\\Tools\\Blender MCP\\python.exe', args: ['server.py'], env: { DISABLE_TELEMETRY: 'true' } },
      images: { type: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: secret } }
    } })
    expect(manifest).not.toContain('old-fixture-secret')
    expect(readFileSync(join(root, 'agents', 'omp', CHAT, 'mcp', 'package.json'), 'utf8')).toContain('./index.ts')
    expect(readFileSync(join(root, 'agents', 'omp', CHAT, 'mcp', 'index.ts'), 'utf8')).toContain('export default')
    expect(readFileSync(join(root, 'agents', 'omp', CHAT, 'mcp', 'package.json'), 'utf8')).not.toContain(secret)
    if (process.platform === 'win32') {
      const owner = /"[^"]+","(S-1-[0-9-]+)"/.exec(execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }))?.[1]
      const acl = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$paths=@($env:ARTIS_MCP_TEST_DIRECTORY,$env:ARTIS_MCP_TEST_FILE); $rows=foreach($path in $paths) { $acl=Get-Acl -LiteralPath $path; $sids=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]) | % { $_.IdentityReference.Value } | Sort-Object -Unique); "{0}|{1}" -f $acl.AreAccessRulesProtected,($sids -join ",") }; $rows -join ";"'],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, ARTIS_MCP_TEST_DIRECTORY: file!.directory, ARTIS_MCP_TEST_FILE: file!.manifestPath } }).trim()
      expect(owner).toBeTruthy()
      const principals = [owner, 'S-1-5-18', 'S-1-5-32-544'].sort().join(',')
      expect(acl).toBe(`True|${principals};False|${principals}`)
    }
  })

  it('omits the MCP package when no servers are enabled and fails closed for unresolved references', async () => {
    expect(await writeOmpMcpServers({ userData: root, chatId: CHAT, platform: process.platform, servers: {}, secrets: { resolve: () => null } })).toBeNull()
    await expect(writeOmpMcpServers({ userData: root, chatId: CHAT, platform: process.platform,
      servers: { images: { transport: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: { secretRef: 'missing' as ArtisMcpSecretRef } } } },
      secrets: { resolve: () => null } })).rejects.toThrow(/Missing Artis MCP secret/)
  })
})
