/**
 * Where a built-in agent CLI is on this machine: an absolute `PATH` folder first, then the folder its install recipe
 * puts it in, and for Codex the Codex Desktop app's bundled CLI (`desktop`, see `codexLocator.ts`). Only the
 * executable names and the recipe folders differ per kind; nothing here starts a process except `desktop`.
 */
import { posix, win32 } from 'node:path'
import { expectedExecutableNames } from '../../shared/desktop/agentKinds'
import type { BuiltInAgentKind } from '../../shared/desktop/api'
import { DOWNLOADABLE_AGENT_KINDS, resolveRecipe, type DownloadableAgentKind, type InstallEnvironment } from './agentInstallRecipes'
import type { FileCheck, ProcessRunner } from './agentProbe'

export interface AgentLocation {
  path: string
  source: 'path' | 'msix' | 'recipe'
}

export interface AgentLocatorDeps {
  /** This machine: its platform, `%SystemRoot%` (for PowerShell) and the folders the install recipe names. */
  environment: InstallEnvironment
  /** Main's own environment, for `PATH`. */
  env: Readonly<Record<string, string | undefined>>
  run: ProcessRunner
  inspect: (path: string) => FileCheck
}

/** Finds the program an app package bundles for an agent, or null; only Codex has one (`codexLocator`). */
export type DesktopLocator = (deps: AgentLocatorDeps) => Promise<string | null>

function pathFolders(deps: AgentLocatorDeps): string[] {
  const windows = deps.environment.platform === 'win32'
  const value = Object.entries(deps.env).find(([key]) => (windows ? key.toUpperCase() === 'PATH' : key === 'PATH'))?.[1] ?? ''
  const path = windows ? win32 : posix
  // A relative folder would be read against main's own folder, so only absolute ones are searched.
  return value
    .split(path.delimiter)
    .map((folder) => folder.replaceAll('"', ''))
    .filter((folder) => folder !== '' && path.isAbsolute(folder))
}

function onPath(kind: BuiltInAgentKind, deps: AgentLocatorDeps): string | null {
  const windows = deps.environment.platform === 'win32'
  const join = windows ? win32.join : posix.join
  const names = expectedExecutableNames(kind, deps.environment.platform)
  for (const folder of pathFolders(deps)) {
    const found = names.map((name) => join(folder, name)).find((candidate) => deps.inspect(candidate) === 'ok')
    if (found !== undefined) return found
  }
  return null
}

function fromRecipe(kind: BuiltInAgentKind, deps: AgentLocatorDeps): string | null {
  if (!(DOWNLOADABLE_AGENT_KINDS as readonly BuiltInAgentKind[]).includes(kind)) return null
  const recipe = resolveRecipe(kind as DownloadableAgentKind, deps.environment)
  return recipe?.layout(deps.environment).executables.find((path) => deps.inspect(path) === 'ok') ?? null
}

/**
 * The agent's CLI on `PATH`, else the app package's bundled CLI (`desktop`, passed only for Codex), else where its
 * install recipe puts it; null when none. Reads nothing but the file system and the package query `desktop` makes.
 */
export async function locateAgent(kind: BuiltInAgentKind, deps: AgentLocatorDeps, desktop: DesktopLocator | null = null): Promise<AgentLocation | null> {
  const path = onPath(kind, deps)
  if (path !== null) return { path, source: 'path' }
  const bundled = desktop === null ? null : await desktop(deps)
  if (bundled !== null) return { path: bundled, source: 'msix' }
  const recipe = fromRecipe(kind, deps)
  return recipe === null ? null : { path: recipe, source: 'recipe' }
}
