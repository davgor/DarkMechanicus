import { describe, expect, it } from 'vitest'
import type { BuiltInAgentKind } from '../../shared/desktop/api'
import { locateAgent, type AgentLocatorDeps } from './agentLocator'
import type { FileCheck } from './agentProbe'

function machine(options: { platform?: string; files?: string[]; path?: string } = {}): AgentLocatorDeps {
  const files = new Set(options.files ?? [])
  const windows = (options.platform ?? 'win32') === 'win32'
  return {
    environment: {
      platform: options.platform ?? 'win32',
      arch: 'x64',
      homeDir: windows ? 'C:\\Users\\me' : '/Users/me',
      localAppData: 'C:\\Users\\me\\AppData\\Local',
      systemRoot: 'C:\\Windows'
    },
    env: windows
      ? { Path: options.path ?? 'C:\\Windows\\System32' }
      : { PATH: options.path ?? '/usr/bin' },
    run: () => Promise.reject(new Error('no process is started to find an agent')),
    inspect: (path): FileCheck => (files.has(path) ? 'ok' : 'not_a_file')
  }
}

describe('locateAgent finds an agent CLI by its executable names', () => {
  it('finds Claude as claude.exe in an absolute PATH folder on Windows', async () => {
    const deps = machine({ files: ['C:\\tools\\claude.exe'], path: 'C:\\tools' })

    expect(await locateAgent('claude', deps)).toEqual({ path: 'C:\\tools\\claude.exe', source: 'path' })
  })

  it('finds Claude as claude on macOS', async () => {
    const deps = machine({ platform: 'darwin', files: ['/opt/bin/claude'], path: '/opt/bin' })

    expect(await locateAgent('claude', deps)).toEqual({ path: '/opt/bin/claude', source: 'path' })
  })

  it.each<[string, string]>([
    ['agent.exe', 'C:\\tools\\agent.exe'],
    ['cursor-agent.cmd', 'C:\\tools\\cursor-agent.cmd']
  ])('finds Cursor by %s', async (_name, file) => {
    const deps = machine({ files: [file], path: 'C:\\tools' })

    expect(await locateAgent('cursor', deps)).toEqual({ path: file, source: 'path' })
  })

  it('never searches a relative PATH folder', async () => {
    const deps = machine({ files: ['bin\\omp.exe'], path: 'bin' })

    expect(await locateAgent('omp', deps)).toBeNull()
  })

  it('falls back to the install recipe folder when nothing is on PATH', async () => {
    const recipe = 'C:\\Users\\me\\.local\\bin\\claude.exe'
    const deps = machine({ files: [recipe] })

    expect(await locateAgent('claude', deps)).toEqual({ path: recipe, source: 'recipe' })
  })

  it('returns null when the agent is nowhere', async () => {
    expect(await locateAgent('claude' satisfies BuiltInAgentKind, machine())).toBeNull()
  })

  it('finds nothing on a machine with no PATH variable, rather than reading a missing one', async () => {
    const deps = { ...machine({ platform: 'darwin', files: ['/usr/bin/claude'] }), env: {} }

    expect(await locateAgent('claude', deps)).toBeNull()
  })

  it('finds an agent with no install recipe only on PATH, never in a recipe folder', async () => {
    const deps = machine({ platform: 'darwin', files: ['/Users/me/.local/bin/a8s'] })

    expect(await locateAgent('autonomous', deps)).toBeNull()
  })
})
