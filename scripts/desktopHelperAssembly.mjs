/**
 * Builds the desktop helper (src/main/desktopControl/desktopHelper.cs) once, at build time, as agentJobAssembly.mjs
 * builds the agent job supervisor: electron.vite.config.ts (main) and vitest.config.ts inline it as base64 through
 * `define`, and desktopHelper.ts sends those bytes to its PowerShell host, which loads them from memory.
 *
 * Desktop control runs on Windows only, so the assembly is empty in a build made elsewhere.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileCsharpAssembly } from './csharpAssembly.mjs'

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'main', 'desktopControl', 'desktopHelper.cs')
const REFERENCES = ['System.dll', 'System.Drawing.dll', 'System.Web.Extensions.dll', 'UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll']

/** The helper assembly compiled from `source`, the shipped source unless a test passes a variant. Windows only. */
export function compileDesktopHelperAssembly(source = readFileSync(SOURCE, 'utf8')) {
  return compileCsharpAssembly({ label: 'desktop helper', source, references: REFERENCES })
}

/** The `define` that gives desktopHelper.ts its assembly: base64, or empty when built off Windows. */
export function desktopHelperAssemblyDefine() {
  const assembly = process.platform === 'win32' ? compileDesktopHelperAssembly().toString('base64') : ''
  return { __DM_DESKTOP_HELPER_ASSEMBLY__: JSON.stringify(assembly) }
}
