/**
 * Builds the Windows agent job supervisor (src/main/agentChat/ownedAgentJob.cs) once, at build time, for the bundles
 * that start agents: electron.vite.config.ts (main) and vitest.config.ts inline it as base64 through `define`.
 * windowsAgentJob.ts sends those bytes to its PowerShell host on stdin, which loads them from memory, so no launch
 * compiles C# and nothing is loaded from a writable location.
 *
 * The compiler is the .NET Framework 4 csc.exe that Windows ships, the same one Windows PowerShell 5.1's Add-Type runs.
 * Off Windows there is no supervisor to start, so the assembly is empty there.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'agentChat', 'ownedAgentJob.cs')

/** The supervisor assembly compiled from `source`, the shipped source unless a test passes a variant. Windows only. */
export function compileAgentJobAssembly(source = readFileSync(SOURCE, 'utf8')) {
  const compiler = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  const dir = mkdtempSync(join(tmpdir(), 'dm-agent-job-'))
  try {
    const input = join(dir, 'ownedAgentJob.cs')
    const output = join(dir, 'ownedAgentJob.dll')
    writeFileSync(input, source)
    try {
      execFileSync(compiler, ['/nologo', '/noconfig', '/target:library', '/optimize+', '/reference:System.dll', `/out:${output}`, input],
        { stdio: 'pipe', windowsHide: true })
    } catch (error) {
      throw new Error(`Compiling the Windows agent job assembly with ${compiler} failed: ${String(error.stdout ?? '').trim() || error.message}`)
    }
    return readFileSync(output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The `define` that gives windowsAgentJob.ts its assembly: base64, or empty when built off Windows. */
export function agentJobAssemblyDefine() {
  const assembly = process.platform === 'win32' ? compileAgentJobAssembly().toString('base64') : ''
  return { __DM_AGENT_JOB_ASSEMBLY__: JSON.stringify(assembly) }
}
