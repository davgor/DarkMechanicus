import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The CLI a shim plays: `fake-claude` lets argv pick Claude or OMP; `fake-codex` sets the Codex persona. */
type FakeAgentShimKind = 'claude' | 'codex' | 'antigravity'

/** The fixture is Node input, never an executable whose git mode matters. */
export function fakeAgentShim(directory: string, fixture: string, platform: NodeJS.Platform = process.platform, kind: FakeAgentShimKind = 'claude'): string {
  mkdirSync(directory, { recursive: true })
  const name = `fake-${kind}`
  if (platform === 'win32') {
    const executable = join(directory, `${name}.cmd`)
    writeFileSync(executable, `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nnode "%dp0%\\${name}.js" %*\r\n`)
    const persona = kind === 'codex' ? `process.env.FAKE_AGENT_PERSONA = 'codex'\n` : ''
    writeFileSync(join(directory, `${name}.js`), `${persona}import(require('node:url').pathToFileURL(${JSON.stringify(fixture)}).href)\n`)
    return executable
  }
  const executable = join(directory, name)
  const quoted = `'${fixture.replaceAll("'", "'\\''")}'`
  const persona = kind === 'codex' ? 'export FAKE_AGENT_PERSONA=codex\n' : ''
  writeFileSync(executable, `#!/bin/sh\n${persona}exec node ${quoted} "$@"\n`)
  chmodSync(executable, 0o755)
  return executable
}
