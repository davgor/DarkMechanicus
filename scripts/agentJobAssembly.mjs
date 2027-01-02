/**
 * Builds the Windows agent job supervisor (src/main/agentChat/ownedAgentJob.cs) once, at build time, for the bundles
 * that start agents: electron.vite.config.ts (main) and vitest.config.ts inline it as base64 through `define`.
 * windowsAgentJob.ts sends those bytes to its PowerShell host on stdin, which loads them from memory, so no launch
 * compiles C# and nothing is loaded from a writable location.
 *
 * Off Windows there is no supervisor to start, so the assembly is empty there.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCsharpAssembly } from './csharpAssembly.mjs'

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'agentChat', 'ownedAgentJob.cs')

/** The supervisor assembly compiled from `source`, the shipped source unless a test passes a variant. Windows only. */
export function compileAgentJobAssembly(source = readFileSync(SOURCE, 'utf8')) {
  return compileCsharpAssembly({ label: 'Windows agent job', source, references: ['System.dll'] })
}

/** The `define` that gives windowsAgentJob.ts its assembly: base64, or empty when built off Windows. */
export function agentJobAssemblyDefine() {
  const assembly = process.platform === 'win32' ? compileAgentJobAssembly().toString('base64') : ''
  return { __DM_AGENT_JOB_ASSEMBLY__: JSON.stringify(assembly) }
}
