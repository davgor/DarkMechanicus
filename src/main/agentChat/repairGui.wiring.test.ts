/**
 * DM-1111: a Techmarine (tooling repair) GUI chat over the real GUI session manager and the fake Claude Code and
 * Skitarii CLIs. Its process runs in the code checkout the live caller guard answers, on every start, and a later start
 * resumes the session it stored, as the Magos's GUI resume does.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentChatRig } from './__mocks__/agentChatRig'

const KICKOFF = 'You are the Techmarine. Repair the fixture failure.'
const rigs: Array<{ cleanup(): Promise<void> }> = []
afterEach(async () => {
  while (rigs.length) await rigs.pop()!.cleanup()
})

/** The fake CLI's own record of each launch: its argv and the working directory it actually ran in. */
function launchesOf(env: NodeJS.ProcessEnv, kind: string): Array<{ argv: string[]; cwd: string }> {
  return readFileSync(env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
}

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

for (const kind of ['claude', 'omp'] as const) describe(`a ${kind} Techmarine GUI chat over the real GUI session manager`, () => {
  it('runs in its code checkout on every start and resumes its stored session after a stop', async () => {
    let checkout = ''
    const r = agentChatRig(kind, { assertRecoveryLaunch: async () => checkout })
    rigs.push(r)
    checkout = join(r.root, 'code checkout')
    mkdirSync(checkout)
    const repair = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false, surface: 'gui',
      cardId: 'kc_repair', repairIncidentId: 'ti_repair_fixture', firstPrompt: KICKOFF })
    await r.sessions.start(repair, { firstMessage: KICKOFF })
    await eventually(() => r.sessions.snapshot(repair).status === 'idle' && r.store.getChat(repair)!.sessionId !== null)
    const session = r.store.getChat(repair)!.sessionId!
    await r.sessions.stop(repair)
    await r.sessions.start(repair)
    await eventually(() => r.sessions.snapshot(repair).status === 'idle')

    const launches = launchesOf(r.env, kind)
    expect(launches.map(launch => launch.cwd)).toEqual([checkout, checkout])
    expect(launches[1]!.argv.slice(-2)).toEqual(['--resume', session])
    expect(r.store.getChat(repair)).toMatchObject({ sessionId: session, folder: r.repo, firstPromptDelivery: 'submitted' })
    expect(r.store.readTranscript(repair)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual([KICKOFF])
  })
})
