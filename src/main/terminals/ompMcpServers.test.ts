import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeOmpMcpServers, type ArtisMcpSecretRef, type ArtisMcpServerSpec } from './ompMcpServers'

const CHAT = 'ch_01hzzzzzzzzzzzzzzzzzzzzzzz'
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'artis-mcp-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

function systemRootFixture(): string {
  const entry = Object.entries(process.env).find(([key]) => key.toUpperCase() === 'SYSTEMROOT')
  if (!entry?.[1]) throw new Error('The Windows ACL fixture requires a system root.')
  return entry[1]
}

async function withSystemRoot(rootValue: string | undefined, run: () => Promise<void>): Promise<void> {
  // Node's native Windows environment is case-insensitive; use a case-sensitive snapshot like a test worker's.
  const previous = process.env
  process.env = Object.fromEntries(Object.entries(previous).filter(([key]) => key.toUpperCase() !== 'SYSTEMROOT'))
  try {
    if (rootValue !== undefined) process.env.SYSTEMROOT = rootValue
    await run()
  } finally {
    process.env = previous
  }
}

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
  })
})

describe('Windows MCP directory protection', () => {
  it.runIf(process.platform === 'win32')('protects the package and inherited manifest when only uppercase SYSTEMROOT is available', async () => {
    const systemRoot = systemRootFixture()
    const system32 = join(systemRoot, 'System32')
    await withSystemRoot(systemRoot, async () => {
      const file = await writeOmpMcpServers({ userData: root, chatId: CHAT, platform: 'win32',
        servers: { local: { transport: 'stdio', command: process.execPath, args: [], env: { TOKEN: { secretRef: 'local-token' as ArtisMcpSecretRef } } } },
        secrets: { resolve: () => 'synthetic-private-value' } })
      expect(JSON.parse(readFileSync(file!.manifestPath, 'utf8')).mcpServers.local.env.TOKEN).toBe('synthetic-private-value')
      const owner = /"[^"]+","(S-1-[0-9-]+)"/.exec(execFileSync(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }))?.[1]
      const acl = execFileSync(join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
        '$paths=@($env:ARTIS_MCP_TEST_DIRECTORY,$env:ARTIS_MCP_TEST_FILE); $rows=foreach($path in $paths) { $acl=[System.IO.File]::GetAccessControl($path); $sids=@($acl.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]).IdentityReference.Value); [Array]::Sort($sids); "{0}|{1}|{2}" -f $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value,$acl.AreAccessRulesProtected,($sids -join ",") }; $rows -join ";"'],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, ARTIS_MCP_TEST_DIRECTORY: file!.directory, ARTIS_MCP_TEST_FILE: file!.manifestPath } }).trim()
      expect(owner).toBeTruthy()
      const principals = [owner, 'S-1-5-18', 'S-1-5-32-544'].sort().join(',')
      const [directory, manifest] = acl.split(';')
      expect(directory).toBe(`${owner}|True|${principals}`)
      expect(manifest?.split('|').slice(1)).toEqual(['False', principals])
    })
  })

  it.each([undefined, 'Windows', 'C:Windows', '\\Windows', '\\\\host\\share'])('fails closed for SystemRoot %s before publishing files', async value => {
    await withSystemRoot(value, async () => {
      await expect(writeOmpMcpServers({ userData: root, chatId: CHAT, platform: 'win32',
        servers: { local: { transport: 'stdio', command: process.execPath, args: [] } }, secrets: { resolve: () => null } })).rejects.toThrow(/absolute local Windows SystemRoot/)
      const directory = join(root, 'agents', 'omp', CHAT, 'mcp')
      expect(existsSync(join(directory, '.mcp.json'))).toBe(false)
      expect(existsSync(join(directory, 'package.json'))).toBe(false)
    })
  })
})

describe('MCP package lifecycle', () => {
  it('revokes an already enabled overlay on disable, without removing sibling chat files', async () => {
    const options = { userData: root, chatId: CHAT, platform: process.platform, secrets: { resolve: () => null } }
    const enabled = await writeOmpMcpServers({ ...options, servers: { local: { transport: 'stdio', command: process.execPath, args: [] } } })
    const sibling = join(root, 'agents', 'omp', CHAT, 'config.yml')
    writeFileSync(sibling, 'unchanged')
    await writeOmpMcpServers({ ...options, servers: {} })
    expect(existsSync(enabled!.directory)).toBe(false)
    expect(readFileSync(sibling, 'utf8')).toBe('unchanged')
  })

  it('never creates or removes a package through a redirected chat directory', async () => {
    const outside = join(root, 'workspace')
    const parent = join(root, 'agents', 'omp')
    mkdirSync(join(outside, 'mcp'), { recursive: true })
    mkdirSync(parent, { recursive: true })
    symlinkSync(outside, join(parent, CHAT), 'junction')
    const sentinel = join(outside, 'mcp', 'index.ts')
    writeFileSync(sentinel, 'unchanged')
    const options = { userData: root, chatId: CHAT, platform: process.platform, secrets: { resolve: () => null } }
    await expect(writeOmpMcpServers({ ...options, servers: { local: { transport: 'stdio', command: process.execPath, args: [] } } })).rejects.toThrow(/safe directory/)
    await expect(writeOmpMcpServers({ ...options, servers: {} })).rejects.toThrow(/safe directory/)
    expect(readFileSync(sentinel, 'utf8')).toBe('unchanged')
  })

  it.runIf(process.platform === 'win32')('refuses an unrelated explicit grant before rendering a secret file', async () => {
    const directory = join(root, 'agents', 'omp', CHAT, 'mcp')
    mkdirSync(directory, { recursive: true })
    execFileSync(join(systemRootFixture(), 'System32', 'icacls.exe'), [directory, '/grant', '*S-1-1-0:(OI)(CI)R'])
    await expect(writeOmpMcpServers({ userData: root, chatId: CHAT, platform: process.platform,
      servers: { local: { transport: 'http', url: 'https://example.invalid', headers: { Authorization: { secretRef: 'fixture' as ArtisMcpSecretRef } } } },
      secrets: { resolve: () => 'fixture' } })).rejects.toThrow(/Unexpected MCP directory access rule/)
    expect(existsSync(join(directory, '.mcp.json'))).toBe(false)
  })
})

describe('MCP server descriptors', () => {
  it('renders stdio references only in the private manifest and rejects a missing or inline environment secret', async () => {
    const options = { userData: root, chatId: CHAT, platform: process.platform }
    const base = { transport: 'stdio' as const, command: process.execPath, args: [] }
    const protectedServer = { ...base, env: { API_KEY: { secretRef: 'provider' as ArtisMcpSecretRef } } }
    const file = await writeOmpMcpServers({ ...options, servers: { local: protectedServer }, secrets: { resolve: () => 'resolved-fixture' } })
    expect(JSON.parse(readFileSync(file!.manifestPath, 'utf8')).mcpServers.local.env).toEqual({ API_KEY: 'resolved-fixture' })
    await expect(writeOmpMcpServers({ ...options, servers: { local: protectedServer }, secrets: { resolve: () => null } })).rejects.toThrow(/Missing Artis MCP secret/)
    await expect(writeOmpMcpServers({ ...options, servers: { local: { ...base, env: { API_KEY: 'inline' } } }, secrets: { resolve: () => null } })).rejects.toThrow(/must use an Artis secret reference/)
  })

  it('writes a public HTTP descriptor without inventing authentication headers on the POSIX path', async () => {
    const headerless = await writeOmpMcpServers({ userData: root, chatId: CHAT, platform: 'darwin', secrets: { resolve: () => null },
      servers: { public: { transport: 'http', url: 'https://example.invalid/mcp' } } })
    expect(JSON.parse(readFileSync(headerless!.manifestPath, 'utf8')).mcpServers.public).toEqual({ type: 'http', url: 'https://example.invalid/mcp' })
  })

  it('rejects unsafe command, argument, URL and server names before publishing any package', async () => {
    const base = { transport: 'stdio' as const, command: process.execPath, args: [] }
    const options = { userData: root, chatId: CHAT, platform: process.platform, secrets: { resolve: () => null } }
    const invalid: Readonly<Record<string, ArtisMcpServerSpec>>[] = [
      { constructor: base }, { 'unsafe/path': base }, { local: { ...base, command: '' } },
      { local: { ...base, command: 'node\0other' } }, { local: { ...base, args: ['--password=inline'] } },
      { local: { ...base, args: ['bad\0argument'] } },
      { local: { transport: 'http' as const, url: 'https://person:password@example.invalid' } }
    ]
    for (const servers of invalid) {
      await expect(writeOmpMcpServers({ ...options, servers })).rejects.toThrow(/Invalid|credentials/)
    }
    expect(existsSync(join(root, 'agents', 'omp', CHAT, 'mcp', '.mcp.json'))).toBe(false)
  })

  it('omits the MCP package when no servers are enabled and fails closed for unresolved references', async () => {
    expect(await writeOmpMcpServers({ userData: root, chatId: CHAT, platform: process.platform, servers: {}, secrets: { resolve: () => null } })).toBeNull()
    await expect(writeOmpMcpServers({ userData: root, chatId: CHAT, platform: process.platform,
      servers: { images: { transport: 'http', url: 'https://example.invalid/mcp', headers: { Authorization: { secretRef: 'missing' as ArtisMcpSecretRef } } } },
      secrets: { resolve: () => null } })).rejects.toThrow(/Missing Artis MCP secret/)
  })
})
