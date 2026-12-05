/**
 * DM-1111: a Techmarine (tooling repair) GUI chat over the real GUI session manager and the fake Claude Code and
 * Skitarii CLIs. Its process runs in the code checkout the live caller guard answers, on every start, and a later start
 * resumes the session it stored, as the Magos's GUI resume does.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentChatRig } from './__mocks__/agentChatRig'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { createAgentContextDelivery } from '../agents/agentContextDelivery'
import { createConversationDeliveries } from '../agents/conversationDeliveries'
import { createDesktopToolingRecovery, type DesktopToolingRecovery } from '../agents/toolingRecoveryDesktop'
import { createRecoveryStore } from '../agents/toolingRecoveryStore'
import type { ProjectWorkspace } from '../desktop/workspaceClient'

const KICKOFF = 'You are the Techmarine. Repair the fixture failure.'
const rigs: Array<{ cleanup(): Promise<void> }> = []
afterEach(async () => {
  while (rigs.length) await rigs.pop()!.cleanup()
})

/** The fake CLI's own record of each launch: its argv and the working directory it actually ran in. */
function launchesOf(env: NodeJS.ProcessEnv, kind: string): Array<{ argv: string[]; cwd: string }> {
  return readFileSync(env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
}

/** The session ids the fake agy received over `session/resume` (its FAKE_AGENT_CONTROL_LOG). */
function resumedSessions(env: NodeJS.ProcessEnv): string[] {
  const received: Array<{ frame: { method?: string; params?: { sessionId?: string } } }> = readFileSync(env.FAKE_AGENT_CONTROL_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
  return received.map(entry => entry.frame).filter(frame => frame.method === 'session/resume').map(frame => frame.params!.sessionId!)
}

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

for (const kind of ['claude', 'omp', 'antigravity'] as const) describe(`a ${kind} Techmarine GUI chat over the real GUI session manager`, () => {
  it('runs in its code checkout on every start and resumes its stored session after a stop', async () => {
    let checkout = ''
    const r = agentChatRig(kind, { assertRecoveryLaunch: async () => checkout })
    rigs.push(r)
    r.env.FAKE_AGENT_CONTROL_LOG = join(r.root, 'agy-frames.jsonl')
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

    const launches = launchesOf(r.env, kind === 'antigravity' ? 'acp' : kind)
    expect(launches.map(launch => launch.cwd)).toEqual([checkout, checkout])
    if (kind === 'antigravity') expect(resumedSessions(r.env)).toEqual([session])
    else expect(launches[1]!.argv.slice(-2)).toEqual(['--resume', session])
    expect(r.store.getChat(repair)).toMatchObject({ sessionId: session, folder: r.repo, firstPromptDelivery: 'submitted' })
    expect(r.store.readTranscript(repair)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual([KICKOFF])
  })
})

describe('a pending recovery message for an Antigravity Techmarine GUI chat', () => {
  const TARGET = { kind: 'darkmechanicus_source' as const, projectId: 'pj_fixture', projectName: 'Dark Mechanicus fixture' }
  const MESSAGE = { id: 'recovery_ti_pending_caller_q', text: 'Which saved ticket failed? (peer data)' }

  it('is sent once as one ledger-claimed turn to the fake agy however often delivery runs', async () => {
    let desktop!: DesktopToolingRecovery
    const r = agentChatRig('antigravity', { assertRecoveryLaunch: async chat => (await desktop.assertLaunch(chat))! })
    rigs.push(r)
    const caller = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'orchestrator', allowSave: false, title: 'Epic Magos' })
    const repair = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'orchestrator', allowSave: false, surface: 'gui',
      cardId: 'kc_repair', repairIncidentId: 'ti_pending', firstPrompt: KICKOFF })
    createRecoveryStore({ userData: r.userData }).put({ id: 'ti_pending', callerIncidentId: 'pending', caller: { folder: r.repo, id: caller.id }, version: '0.92.0',
      diagnostic: { command: 'get_ticket', code: 'internal_error', message: 'Fixture failure', reproduction: 'Read it', expected: 'Return it' },
      sourceFolder: r.repo, sourceIdentity: JSON.stringify(TARGET), cardId: 'kc_repair', repairChatId: repair.id, startup: 'running', startAttempted: true,
      problem: null, messages: [], available: null, closed: null })
    const deliveries = createConversationDeliveries({ userData: r.userData, onChanged() {} })
    const context = createAgentContextDelivery({ userData: r.userData, deliveries, agentKind: () => 'antigravity', env: r.env })
    desktop = createDesktopToolingRecovery({
      userData: r.userData, version: () => '0.98.0', source: { requireAvailable: () => ({ path: r.repo, target: TARGET }) }, store: r.store,
      agents: { get: () => builtInAgent('antigravity') }, workspace: () => ({ getKanbanCard: async () => ({ lane: 'doing' }) }) as unknown as ProjectWorkspace,
      resolveFolder: folder => folder, terminals: { start: async () => ({ state: 'running' as const, pid: 1 }), isRunning: () => false, activeChats: () => [], paste: async () => {}, pasteIfRunning: () => {} } as never,
      agentChats: r.sessions, context, deliveries,
      resume: async chat => { if (!r.sessions.isLive(chat)) await r.sessions.start(chat); return null }
    })
    await context.queueRecovery(repair, MESSAGE)

    await desktop.poll(r.repo)
    await eventually(() => r.sessions.snapshot(repair).status === 'idle')
    await desktop.poll(r.repo)
    await desktop.poll(r.repo)

    const sent = r.store.readTranscript(repair)!.items.filter(item => item.kind === 'user_message' && item.text === MESSAGE.text)
    expect(sent).toHaveLength(1)
    expect(deliveries.proof(r.repo, repair.id, 'recovery', MESSAGE.id)).toMatchObject({ state: 'pending', inputUncertain: true })
    expect(launchesOf(r.env, 'acp')).toHaveLength(1)
  })
})
