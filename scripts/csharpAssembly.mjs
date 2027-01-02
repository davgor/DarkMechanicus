/**
 * Compiles one of Dark Mechanicus' C# sources to a .NET library at build time (agentJobAssembly.mjs,
 * desktopHelperAssembly.mjs). Windows only.
 *
 * The compiler is the .NET Framework 4 csc.exe that Windows ships, the same one Windows PowerShell 5.1's Add-Type runs.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'

/**
 * The library's bytes. `label` names it in a failure, which carries the compiler's diagnostics.
 * @param {{ label: string, source: string, references: string[] }} options
 */
export function compileCsharpAssembly({ label, source, references }) {
  const framework = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const compiler = win32.join(framework, 'csc.exe')
  const dir = mkdtempSync(join(tmpdir(), 'dm-csharp-'))
  try {
    const input = join(dir, 'source.cs')
    const output = join(dir, 'assembly.dll')
    writeFileSync(input, source)
    try {
      execFileSync(compiler, ['/nologo', '/noconfig', '/target:library', '/optimize+', `/lib:${win32.join(framework, 'WPF')}`,
        ...references.map((reference) => `/reference:${reference}`), `/out:${output}`, input], { stdio: 'pipe', windowsHide: true })
    } catch (error) {
      throw new Error(`Compiling the ${label} assembly with ${compiler} failed: ${String(error.stdout ?? '').trim() || error.message}`)
    }
    return readFileSync(output)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
