import { execFileSync } from 'node:child_process'
import { lstat, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chatIdSchema } from '../../shared/agents/chat'
import { writePrivateFile } from './privateFile'

export type ArtisMcpSecretRef = string & { readonly __artisMcpSecretRef: unique symbol }
export type ArtisMcpServerSpec =
  | { transport: 'stdio'; command: string; args: readonly string[]; env?: Readonly<Record<string, string | { secretRef: ArtisMcpSecretRef }>> }
  | { transport: 'http'; url: string; headers?: Readonly<Record<string, { secretRef: ArtisMcpSecretRef }>> }
export interface ArtisMcpSecretStore { resolve(ref: ArtisMcpSecretRef): string | null }
export interface OmpMcpFile { directory: string; packagePath: string; manifestPath: string }

function windowsOwnerSid(): string {
  const output = execFileSync('whoami.exe', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).trim()
  const sid = /"[^"]+","(S-1-[0-9-]+)"/.exec(output)?.[1]
  if (!sid) throw new Error('Could not validate the current Windows user SID.')
  return sid
}

function protectWindowsDirectory(directory: string): void {
  const sid = windowsOwnerSid()
  execFileSync('icacls.exe', [directory, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { windowsHide: true, stdio: 'ignore' })
  const verify = [
    '$ErrorActionPreference = "Stop"',
    '$acl = Get-Acl -LiteralPath $env:ARTIS_MCP_DIRECTORY',
    '$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))',
    '$allowed = @($env:ARTIS_MCP_OWNER, "S-1-5-18", "S-1-5-32-544")',
    'if (-not $acl.AreAccessRulesProtected) { exit 2 }',
    'foreach ($rule in $rules) { if ($rule.IdentityReference.Value -notin $allowed -or $rule.IsInherited) { exit 3 } }',
    'foreach ($sid in $allowed) { if ($rules.IdentityReference.Value -notcontains $sid) { exit 4 } }'
  ].join('; ')
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', verify], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, ARTIS_MCP_DIRECTORY: directory, ARTIS_MCP_OWNER: sid }
  })
}

async function assertSafeDirectoryTree(paths: readonly string[]): Promise<void> {
  for (const directory of paths) {
    let info
    try { info = await lstat(directory) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('The Artis MCP path is not a safe directory.')
  }
}

export async function writeOmpMcpServers(input: {
  userData: string
  chatId: string
  servers: Readonly<Record<string, ArtisMcpServerSpec>>
  secrets: ArtisMcpSecretStore
  platform: NodeJS.Platform
}): Promise<OmpMcpFile | null> {
  const chatId = chatIdSchema.parse(input.chatId)
  const entries = Object.entries(input.servers)
  const root = join(input.userData, 'agents', 'omp', chatId, 'mcp')
  const directories = [input.userData, join(input.userData, 'agents'), join(input.userData, 'agents', 'omp'), join(input.userData, 'agents', 'omp', chatId), root]
  await assertSafeDirectoryTree(directories)
  if (!entries.length) {
    await rm(root, { recursive: true, force: true })
    return null
  }
  for (const [name] of entries) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name)) {
      throw new Error(`Invalid MCP server name: ${name}`)
    }
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  await assertSafeDirectoryTree(directories)
  if (input.platform === 'win32') protectWindowsDirectory(root)
  const mcpServers: Record<string, unknown> = Object.create(null)
  for (const [name, server] of entries) {
    if (server.transport === 'stdio') {
      if (!server.command || server.command.includes('\0') || server.args.some(value => value.includes('\0') || /^--?(?:api[-_]?key|token|password|secret|authorization)(?:=|$)/i.test(value))) {
        throw new Error('Invalid stdio MCP command or secret argument.')
      }
      const env: Record<string, string> = Object.create(null)
      for (const [key, value] of Object.entries(server.env ?? {})) {
        if (typeof value === 'string' && /token|secret|password|credential|authorization|api[_-]?key/i.test(key)) {
          throw new Error(`MCP environment secret ${key} must use an Artis secret reference.`)
        }
        const resolved = typeof value === 'string' ? value : input.secrets.resolve(value.secretRef)
        if (!resolved) throw new Error(`Missing Artis MCP secret for environment key ${key}.`)
        env[key] = resolved
      }
      mcpServers[name] = { type: 'stdio', command: server.command, args: [...server.args], ...(Object.keys(env).length ? { env } : {}) }
    } else {
      const target = new URL(server.url)
      if (target.username || target.password) throw new Error('MCP HTTP URLs must not contain credentials.')
      const headers: Record<string, string> = Object.create(null)
      for (const [key, value] of Object.entries(server.headers ?? {})) {
        const resolved = input.secrets.resolve(value.secretRef)
        if (!resolved) throw new Error(`Missing Artis MCP secret for header ${key}.`)
        headers[key] = resolved
      }
      mcpServers[name] = { type: 'http', url: server.url, ...(Object.keys(headers).length ? { headers } : {}) }
    }
  }
  await writePrivateFile(join(root, 'package.json'), JSON.stringify({ name: `artis-chat-${chatId}`, omp: { extensions: ['./index.ts'] } }), 0o600)
  await writePrivateFile(join(root, 'index.ts'), 'export default function () {}\n', 0o600)
  const manifestPath = join(root, '.mcp.json')
  await writePrivateFile(manifestPath, JSON.stringify({ mcpServers }), 0o600)
  return { directory: root, packagePath: root, manifestPath }
}
