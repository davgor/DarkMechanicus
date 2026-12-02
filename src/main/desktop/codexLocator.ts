/**
 * Where Codex is on this machine. Codex may be installed as the CLI (on `PATH`, or where its installer puts it) or
 * only as the Codex Desktop app, an MSIX package whose bundled CLI is `<InstallLocation>\app\resources\codex.exe`.
 * That folder is under the ACL-restricted `C:\Program Files\WindowsApps` (no file dialog can browse it) and its name
 * holds the package version, so a stored path goes stale at every app update: a Desktop row is re-resolved before
 * each sign-in check and launch (`currentCodexPath`) rather than trusted.
 *
 * The package is asked of Windows PowerShell, started by its absolute path (a bare name would be looked up in the
 * working folder first) with a fixed command and no input from the renderer, and stopped after 5 s.
 */
import { posix, win32 } from 'node:path'
import type { AgentView } from '../../shared/desktop/api'
import { resolveRecipe, type InstallEnvironment } from './agentInstallRecipes'
import type { FileCheck, ProbeLaunch, ProcessRunner } from './agentProbe'
import type { AgentRegistry } from './agentRegistry'

export interface CodexLocation {
  path: string
  source: 'path' | 'msix' | 'recipe'
}

export interface CodexLocatorDeps {
  /** This machine: its platform, `%SystemRoot%` (for PowerShell) and the folders the install recipe names. */
  environment: InstallEnvironment
  /** Main's own environment, for `PATH`. */
  env: Readonly<Record<string, string | undefined>>
  run: ProcessRunner
  inspect: (path: string) => FileCheck
}

/** Observed warm at 551 to 681 ms; past this the Desktop app counts as not found. */
export const APPX_QUERY_TIMEOUT_MS = 5_000
/** A few install folders; more output than this is not a package list. */
const APPX_OUTPUT_CHARS = 8 * 1024
export const APPX_QUERY_ARGS = ['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'] as const
/** `OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0`: the package version is in the folder name. */
const PACKAGE_VERSION = /^OpenAI\.Codex_(\d+(?:\.\d+)*)_/i
const DESKTOP_PATH = /\\WindowsApps\\OpenAI\.Codex_/i

export const CODEX_DESKTOP_MISSING =
  'Codex Desktop app not found: Windows lists no OpenAI.Codex package with its bundled codex.exe. Reinstall the Codex app, or connect another Codex under Agents.'

/** The fixed PowerShell run that lists the Codex package's install folders. */
function appxQueryLaunch(environment: Pick<InstallEnvironment, 'systemRoot'>): ProbeLaunch {
  return {
    file: win32.join(environment.systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: APPX_QUERY_ARGS,
    verbatimArguments: false
  }
}

function pathFolders(deps: CodexLocatorDeps): string[] {
  const windows = deps.environment.platform === 'win32'
  const value = Object.entries(deps.env).find(([key]) => (windows ? key.toUpperCase() === 'PATH' : key === 'PATH'))?.[1] ?? ''
  const path = windows ? win32 : posix
  // A relative folder would be read against main's own folder, so only absolute ones are searched.
  return value
    .split(path.delimiter)
    .map((folder) => folder.replaceAll('"', ''))
    .filter((folder) => folder !== '' && path.isAbsolute(folder))
}

function onPath(deps: CodexLocatorDeps): string | null {
  const windows = deps.environment.platform === 'win32'
  const names = windows ? ['codex.exe', 'codex.cmd'] : ['codex']
  const join = windows ? win32.join : posix.join
  for (const folder of pathFolders(deps)) {
    const found = names.map((name) => join(folder, name)).find((candidate) => deps.inspect(candidate) === 'ok')
    if (found !== undefined) return found
  }
  return null
}

function packageVersion(installLocation: string): number[] {
  const match = PACKAGE_VERSION.exec(win32.basename(installLocation))
  return match === null ? [] : match[1]!.split('.').map(Number)
}

function newerFirst(a: string, b: string): number {
  const left = packageVersion(a)
  const right = packageVersion(b)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (right[index] ?? -1) - (left[index] ?? -1)
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * The Codex Desktop app's bundled CLI, from the newest installed package that has one; null when there is none, the
 * query fails or runs past its time, and always (without starting anything) on any platform but Windows.
 */
export async function locateCodexDesktop(deps: CodexLocatorDeps): Promise<string | null> {
  if (deps.environment.platform !== 'win32') return null
  const outcome = await deps.run(appxQueryLaunch(deps.environment), APPX_QUERY_TIMEOUT_MS, APPX_OUTPUT_CHARS)
  if (outcome.kind !== 'exited' || outcome.exitCode !== 0) return null
  const locations = outcome.output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => win32.isAbsolute(line))
    .sort(newerFirst)
  const executables = locations.map((location) => win32.join(location, 'app', 'resources', 'codex.exe'))
  return executables.find((path) => deps.inspect(path) === 'ok') ?? null
}

function fromRecipe(deps: CodexLocatorDeps): string | null {
  const recipe = resolveRecipe('codex', deps.environment)
  return recipe?.layout(deps.environment).executables.find((path) => deps.inspect(path) === 'ok') ?? null
}

/** Codex on `PATH`, else the Desktop app's bundled CLI (Windows), else where the install recipe puts it; null when none. */
export async function locateCodex(deps: CodexLocatorDeps): Promise<CodexLocation | null> {
  const path = onPath(deps)
  if (path !== null) return { path, source: 'path' }
  const desktop = await locateCodexDesktop(deps)
  if (desktop !== null) return { path: desktop, source: 'msix' }
  const recipe = fromRecipe(deps)
  return recipe === null ? null : { path: recipe, source: 'recipe' }
}

interface CurrentCodexPathDeps {
  /** `locateCodexDesktop` for this machine. */
  locateDesktop: () => Promise<string | null>
  agents: Pick<AgentRegistry, 'upsert'>
}

/**
 * The program an agent row runs now. A Codex row on the Desktop app's versioned folder is re-resolved to the
 * installed package, and the row is updated when the folder changed; when no package is found this throws
 * `CODEX_DESKTOP_MISSING` rather than run the stale path. Every other row's path is returned as stored.
 */
export async function currentCodexPath(agent: Pick<AgentView, 'kind' | 'executablePath' | 'version' | 'connectedVia'>, deps: CurrentCodexPathDeps): Promise<string> {
  if (agent.kind !== 'codex' || !DESKTOP_PATH.test(agent.executablePath)) return agent.executablePath
  const found = await deps.locateDesktop()
  if (found === null) throw new Error(CODEX_DESKTOP_MISSING)
  if (found !== agent.executablePath) {
    deps.agents.upsert({ kind: 'codex', executablePath: found, version: agent.version, connectedVia: agent.connectedVia })
  }
  return found
}
