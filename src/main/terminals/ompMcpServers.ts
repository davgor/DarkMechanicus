import { spawnSync } from 'node:child_process'
import { lstat, mkdir, rm } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { chatIdSchema } from '../../shared/agents/chat'
import { writePrivateFile } from './privateFile'

export type ArtisMcpSecretRef = string & { readonly __artisMcpSecretRef: unique symbol }
export type ArtisMcpServerSpec =
  | { transport: 'stdio'; command: string; args: readonly string[]; env?: Readonly<Record<string, string | { secretRef: ArtisMcpSecretRef }>> }
  | { transport: 'http'; url: string; headers?: Readonly<Record<string, { secretRef: ArtisMcpSecretRef }>> }
export interface ArtisMcpSecretStore { resolve(ref: ArtisMcpSecretRef): string | null }
export interface OmpMcpFile { directory: string; packagePath: string; manifestPath: string }

function windowsPowerShell(): string {
  const key = Object.keys(process.env).find(name => name.toUpperCase() === 'SYSTEMROOT')
  const root = key && process.env[key]
  // A leading backslash alone is relative to the current drive; never execute from PATH or a network share.
  if (!root || !/^[A-Za-z]:[\\/]/.test(root)) throw new Error('An absolute local Windows SystemRoot is required to protect the MCP directory.')
  return win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

function protectWindowsDirectory(directory: string): void {
  const protect = [
    '$ErrorActionPreference = "Stop"',
    '$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$allowed = @($sid, "S-1-5-18", "S-1-5-32-544")',
    '$path = $env:ARTIS_MCP_DIRECTORY',
    '$sections = [System.Security.AccessControl.AccessControlSections]"Owner,Access"',
    '$acl = [System.IO.Directory]::GetAccessControl($path, $sections)',
    '$owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value',
    'if ($owner -notin $allowed) { exit 2 }',
    'if ($owner -ne $sid) { $acl.SetOwner([System.Security.Principal.SecurityIdentifier]::new($sid)) }',
    '$acl.SetAccessRuleProtection($true, $false)',
    'foreach ($id in $allowed) { $principal = [System.Security.Principal.SecurityIdentifier]::new($id); $acl.SetAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new($principal, "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")) }',
    '[System.IO.Directory]::SetAccessControl($path, $acl)',
    '$acl = [System.IO.Directory]::GetAccessControl($path, $sections)',
    '$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))',
    'if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) { exit 2 }',
    'foreach ($rule in $rules) { if ($rule.IdentityReference.Value -notin $allowed -or $rule.IsInherited -or $rule.AccessControlType -ne "Allow" -or $rule.FileSystemRights -ne "FullControl" -or [int]$rule.InheritanceFlags -ne 3 -or [int]$rule.PropagationFlags -ne 0) { exit 3 } }',
    'foreach ($sid in $allowed) { if ($rules.IdentityReference.Value -notcontains $sid) { exit 4 } }'
  ].join('; ')
  const { status } = spawnSync(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(protect, 'utf16le').toString('base64')], {
    windowsHide: true, stdio: 'ignore', env: { ...process.env, ARTIS_MCP_DIRECTORY: directory }
  })
  if (status === 2) throw new Error('Unsafe MCP directory owner or DACL protection.')
  if (status === 3) throw new Error('Unexpected MCP directory access rule.')
  if (status === 4) throw new Error('Required MCP directory access rule is missing.')
  if (status !== 0) throw new Error('Windows could not apply or verify the private MCP directory ACL.')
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

function requiredValue(value: string | null, label: string): string {
  if (!value) throw new Error(`Missing Artis MCP secret for ${label}.`)
  return value
}

function stdioEntry(server: Extract<ArtisMcpServerSpec, { transport: 'stdio' }>, secrets: ArtisMcpSecretStore) {
  if (!server.command || server.command.includes('\0') || server.args.some(value => value.includes('\0') || /^--?(?:api[-_]?key|token|password|secret|authorization)(?:=|$)/i.test(value))) {
    throw new Error('Invalid stdio MCP command or secret argument.')
  }
  const entry = { type: 'stdio', command: server.command, args: server.args }
  const entries = Object.entries(server.env ?? {})
  if (!entries.length) return entry
  const env: Record<string, string> = Object.create(null)
  for (const [key, value] of entries) {
    if (typeof value === 'string' && /token|secret|password|credential|authorization|api[_-]?key/i.test(key)) {
      throw new Error(`MCP environment secret ${key} must use an Artis secret reference.`)
    }
    const resolved = typeof value === 'string' ? value : secrets.resolve(value.secretRef)
    env[key] = requiredValue(resolved, `environment key ${key}`)
  }
  return { ...entry, env }
}

function httpEntry(server: Extract<ArtisMcpServerSpec, { transport: 'http' }>, secrets: ArtisMcpSecretStore) {
  const target = new URL(server.url)
  if (target.username || target.password) throw new Error('MCP HTTP URLs must not contain credentials.')
  const entry = { type: 'http', url: server.url }
  const entries = Object.entries(server.headers ?? {})
  if (!entries.length) return entry
  const headers: Record<string, string> = Object.create(null)
  for (const [key, value] of entries) headers[key] = requiredValue(secrets.resolve(value.secretRef), `header ${key}`)
  return { ...entry, headers }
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
    mcpServers[name] = server.transport === 'stdio' ? stdioEntry(server, input.secrets) : httpEntry(server, input.secrets)
  }
  await writePrivateFile(join(root, 'package.json'), JSON.stringify({ name: `artis-chat-${chatId}`, omp: { extensions: ['./index.ts'] } }), 0o600)
  await writePrivateFile(join(root, 'index.ts'), 'export default function () {}\n', 0o600)
  const manifestPath = join(root, '.mcp.json')
  await writePrivateFile(manifestPath, JSON.stringify({ mcpServers }), 0o600)
  return { directory: root, packagePath: root, manifestPath }
}
