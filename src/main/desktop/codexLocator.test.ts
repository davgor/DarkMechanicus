import { describe, expect, it } from 'vitest'
import type { AgentView } from '../../shared/desktop/api'
import type { FileCheck, ProbeLaunch, ProcessOutcome } from './agentProbe'
import type { AgentConnection } from './agentRegistry'
import {
  APPX_QUERY_ARGS,
  APPX_QUERY_TIMEOUT_MS,
  CODEX_DESKTOP_MISSING,
  currentCodexPath,
  locateCodex,
  locateCodexDesktop
} from './codexLocator'
import type { AgentLocatorDeps } from './agentLocator'

const OLD = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1101.100.0_x64__2p2nqsd0c76g0'
const NEW = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1120.6357.0_x64__2p2nqsd0c76g0'
const bundled = (location: string): string => `${location}\\app\\resources\\codex.exe`
const RECIPE_BIN = 'C:\\Users\\me\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe'
const POWERSHELL = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'

interface Machine {
  deps: AgentLocatorDeps
  /** Every process started, with its time bound. */
  runs: { launch: ProbeLaunch; timeoutMs: number }[]
}

function machine(options: { platform?: string; files?: string[]; path?: string; outcome?: ProcessOutcome | (() => ProcessOutcome) } = {}): Machine {
  const files = new Set(options.files ?? [])
  const runs: Machine['runs'] = []
  const deps: AgentLocatorDeps = {
    environment: {
      platform: options.platform ?? 'win32',
      arch: 'x64',
      homeDir: options.platform === 'darwin' ? '/Users/me' : 'C:\\Users\\me',
      localAppData: 'C:\\Users\\me\\AppData\\Local',
      systemRoot: 'C:\\Windows'
    },
    env: { Path: options.path ?? 'C:\\Windows\\System32;relative\\bin;"C:\\Tools"' },
    run: (launch, timeoutMs) => {
      runs.push({ launch, timeoutMs })
      const outcome = options.outcome ?? { kind: 'exited', exitCode: 0, output: '' }
      return Promise.resolve(typeof outcome === 'function' ? outcome() : outcome)
    },
    inspect: (path): FileCheck => (files.has(path) ? 'ok' : 'not_a_file')
  }
  return { deps, runs }
}

const listed = (...locations: string[]): ProcessOutcome => ({ kind: 'exited', exitCode: 0, output: `${locations.join('\r\n')}\r\n` })

describe('locateCodex looks on PATH, then in the Desktop app, then where the installer puts it', () => {
  it('takes codex.exe or codex.cmd from an absolute PATH folder first, without asking PowerShell', async () => {
    const { deps, runs } = machine({ files: ['C:\\Tools\\codex.cmd', bundled(NEW), RECIPE_BIN], outcome: listed(NEW) })

    expect(await locateCodex(deps)).toEqual({ path: 'C:\\Tools\\codex.cmd', source: 'path' })
    expect(runs).toEqual([])
  })

  it('never searches a relative PATH folder', async () => {
    const { deps } = machine({ files: ['relative\\bin\\codex.exe'] })

    expect(await locateCodex(deps)).toBeNull()
  })

  it("finds the Desktop app's bundled codex.exe when nothing is on PATH", async () => {
    const { deps, runs } = machine({ files: [bundled(NEW), RECIPE_BIN], outcome: listed(NEW) })

    expect(await locateCodex(deps)).toEqual({ path: bundled(NEW), source: 'msix' })
    expect(runs).toEqual([{ launch: { file: POWERSHELL, args: APPX_QUERY_ARGS, verbatimArguments: false }, timeoutMs: 5_000 }])
  })

  it('asks a fixed PowerShell, by its absolute path, with a fixed command, bounded to 5 s', async () => {
    const { deps, runs } = machine({ outcome: listed(NEW), files: [bundled(NEW)] })

    await locateCodexDesktop(deps)

    expect(APPX_QUERY_TIMEOUT_MS).toBe(5_000)
    expect(runs[0]?.launch.file).toBe(POWERSHELL)
    expect(runs[0]?.launch.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', '(Get-AppxPackage -Name OpenAI.Codex).InstallLocation'])
  })

  it('falls back to the install recipe folder', async () => {
    const { deps } = machine({ files: [RECIPE_BIN] })

    expect(await locateCodex(deps)).toEqual({ path: RECIPE_BIN, source: 'recipe' })
  })

  it('returns null when Codex is nowhere', async () => {
    expect(await locateCodex(machine().deps)).toBeNull()
  })
})

describe('locateCodexDesktop', () => {
  it('takes the highest package version when several are installed', async () => {
    const { deps } = machine({ files: [bundled(OLD), bundled(NEW)], outcome: listed(OLD, NEW) })

    expect(await locateCodexDesktop(deps)).toBe(bundled(NEW))
  })

  it('skips a package without the bundled codex.exe', async () => {
    const { deps } = machine({ files: [bundled(OLD)], outcome: listed(NEW, OLD) })

    expect(await locateCodexDesktop(deps)).toBe(bundled(OLD))
  })

  it('finds nothing when no InstallLocation is listed', async () => {
    const { deps } = machine({ files: [bundled(NEW)], outcome: { kind: 'exited', exitCode: 0, output: '\r\n' } })

    expect(await locateCodexDesktop(deps)).toBeNull()
  })

  it('finds nothing when the package has no InstallLocation folder on disk', async () => {
    const { deps } = machine({ outcome: listed(NEW) })

    expect(await locateCodexDesktop(deps)).toBeNull()
  })

  it('treats a PowerShell timeout as not found and moves on to the recipe', async () => {
    const { deps } = machine({ files: [bundled(NEW), RECIPE_BIN], outcome: { kind: 'timed_out' } })

    expect(await locateCodexDesktop(deps)).toBeNull()
    expect(await locateCodex(deps)).toEqual({ path: RECIPE_BIN, source: 'recipe' })
  })

  it('treats a non-zero exit or a failed start as not found', async () => {
    const failed = machine({ files: [bundled(NEW)], outcome: { kind: 'exited', exitCode: 1, output: `${NEW}\r\n` } })
    const unstarted = machine({ files: [bundled(NEW)], outcome: { kind: 'spawn_failed', code: 'ENOENT', message: 'missing' } })

    expect(await locateCodexDesktop(failed.deps)).toBeNull()
    expect(await locateCodexDesktop(unstarted.deps)).toBeNull()
  })

  it('follows a versioned path change between two calls', async () => {
    const answers = [listed(OLD), listed(NEW)]
    const { deps } = machine({ files: [bundled(OLD), bundled(NEW)], outcome: () => answers.shift()! })

    expect(await locateCodexDesktop(deps)).toBe(bundled(OLD))
    expect(await locateCodexDesktop(deps)).toBe(bundled(NEW))
  })

  it('starts nothing and returns null on any platform but Windows', async () => {
    const { deps, runs } = machine({ platform: 'darwin', files: [bundled(NEW)], outcome: listed(NEW) })

    expect(await locateCodexDesktop(deps)).toBeNull()
    expect(runs).toEqual([])
  })

  it('on macOS looks on PATH and in the recipe folder only', async () => {
    const inRecipe = machine({ platform: 'darwin', path: '/usr/bin:/opt/codex/bin', files: ['/Users/me/.local/bin/codex'] })
    const onPath = machine({ platform: 'darwin', path: '/usr/bin:/opt/codex/bin', files: ['/opt/codex/bin/codex', '/Users/me/.local/bin/codex'] })
    inRecipe.deps.env = { PATH: '/usr/bin:/opt/codex/bin' }
    onPath.deps.env = { PATH: '/usr/bin:/opt/codex/bin' }

    expect(await locateCodex(inRecipe.deps)).toEqual({ path: '/Users/me/.local/bin/codex', source: 'recipe' })
    expect(await locateCodex(onPath.deps)).toEqual({ path: '/opt/codex/bin/codex', source: 'path' })
    expect([...inRecipe.runs, ...onPath.runs]).toEqual([])
  })
})

function codexRow(executablePath: string): AgentView {
  return {
    id: 'codex', kind: 'codex', displayName: 'Codex', executablePath, args: [], version: '0.171.0-alpha.13.2', needsReview: false,
    connectedVia: 'found', connectedAt: '2026-11-28T00:00:00.000Z', lastProbed: '2026-11-28T00:00:00.000Z'
  }
}

describe('currentCodexPath re-resolves a Codex Desktop row', () => {
  it('returns the installed package and updates a stale row', async () => {
    const upserts: AgentConnection[] = []
    const path = await currentCodexPath(codexRow(bundled(OLD)), {
      locateDesktop: () => Promise.resolve(bundled(NEW)),
      agents: { upsert: (agent) => { upserts.push(agent); return codexRow(agent.executablePath) } }
    })

    expect(path).toBe(bundled(NEW))
    expect(upserts).toEqual([{ kind: 'codex', executablePath: bundled(NEW), version: '0.171.0-alpha.13.2', connectedVia: 'found' }])
  })

  it('leaves a current row as it is', async () => {
    const upserts: AgentConnection[] = []
    const path = await currentCodexPath(codexRow(bundled(NEW)), {
      locateDesktop: () => Promise.resolve(bundled(NEW)),
      agents: { upsert: (agent) => { upserts.push(agent); return codexRow(agent.executablePath) } }
    })

    expect(path).toBe(bundled(NEW))
    expect(upserts).toEqual([])
  })

  it('fails with a clear error, never the stale path, when the Desktop app is gone', async () => {
    const result = currentCodexPath(codexRow(bundled(OLD)), {
      locateDesktop: () => Promise.resolve(null),
      agents: { upsert: () => { throw new Error('nothing may be stored') } }
    })

    await expect(result).rejects.toThrow(CODEX_DESKTOP_MISSING)
    expect(CODEX_DESKTOP_MISSING).toMatch(/^Codex Desktop app not found/)
  })

  it('never looks for any other row', async () => {
    const deps = { locateDesktop: () => Promise.reject(new Error('not asked')), agents: { upsert: () => { throw new Error('not stored') } } }

    expect(await currentCodexPath(codexRow('C:\\Tools\\codex.cmd'), deps)).toBe('C:\\Tools\\codex.cmd')
    expect(await currentCodexPath({ ...codexRow(bundled(OLD)), kind: 'claude' }, deps)).toBe(bundled(OLD))
  })
})
