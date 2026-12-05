/**
 * A Codex row on the Codex Desktop app's versioned folder (`codexLocator.ts`): every start re-resolves it before the
 * sign-in check, so the check and the launch run the package installed now and the row is updated; when no package is
 * found the start fails with a clear error and the stale path never runs.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentView } from '../../shared/desktop/api'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import type { AgentConnection } from '../desktop/agentRegistry'
import { CODEX_DESKTOP_MISSING, currentCodexPath } from '../desktop/codexLocator'
import { eventually, recorder, startTerminal, terminalRig, type TerminalRig } from './__mocks__/terminalSessionsRig'

const PACKAGE = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_'
const STALE = `${PACKAGE}26.1101.100.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe`
const CURRENT = `${PACKAGE}26.1120.6357.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe`

let rig: TerminalRig | undefined

afterEach(() => {
  rig?.cleanup()
  rig = undefined
})

function codexRig(installed: string | null): { rig: TerminalRig; upserts: AgentConnection[]; checked: string[] } {
  const upserts: AgentConnection[] = []
  const checked: string[] = []
  const agents = { upsert: (agent: AgentConnection): AgentView => { upserts.push(agent); return builtInAgent('codex', agent) } }
  rig = terminalRig({
    agents: [builtInAgent('codex', { executablePath: STALE })],
    deps: (base) => ({
      currentCodexPath: (agent) => {
        base.steps.push('resolve')
        return currentCodexPath(agent, { locateDesktop: () => Promise.resolve(installed), agents })
      },
      checkAuth: async (_kind, executablePath) => {
        base.steps.push('auth')
        checked.push(executablePath)
        return base.auth.status
      }
    })
  })
  return { rig, upserts, checked }
}

describe('terminal sessions: a Codex Desktop row is re-resolved at every start', () => {
  it('checks sign-in with and launches the package installed now, and updates the row first', async () => {
    const { rig, upserts, checked } = codexRig(CURRENT)

    const { pty } = await startTerminal(rig, rig.newChat('codex'))

    expect(rig.steps.slice(0, 2)).toEqual(['resolve', 'auth'])
    expect(upserts).toEqual([{ kind: 'codex', executablePath: CURRENT, version: '1.0.0', connectedVia: 'found' }])
    expect(checked).toEqual([CURRENT])
    expect(pty.spec.file).toBe(CURRENT)
  })

  it('fails the start with the clear error when the Desktop app is gone, never running the stale path', async () => {
    const { rig, upserts, checked } = codexRig(null)
    const heard = recorder()

    expect(await rig.sessions.attach(rig.newChat('codex'), heard.listener)).toEqual({ state: 'checking' })
    await eventually(() => heard.events.length > 0, 'the start to end')

    expect(heard.events).toEqual([{ kind: 'not_started', state: 'failed', message: CODEX_DESKTOP_MISSING }])
    expect(checked).toEqual([])
    expect(upserts).toEqual([])
    expect(rig.host.spawns).toEqual([])
  })
})
