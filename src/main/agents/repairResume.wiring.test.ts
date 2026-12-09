/**
 * DM-1112: an open incident's Techmarine GUI chat after an app restart, over the real GUI session manager and the fake
 * Claude Code and Skitarii CLIs. The first app starts the repair with its kickoff and quits; the next app (a new GUI
 * manager and a new incident broker over the same stores, with no caller guard in memory) resumes the chat on its stored
 * session through the persisted incident guard, sends the fixed restart text once, and a caller message still reaches it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatRecord } from '../../shared/agents/chat'
import type { NamingOperationContext } from '../naming/controlPipe'
import { agentChatRig } from '../agentChat/__mocks__/agentChatRig'
import { createAgentChatSessions, type AgentChatSessions } from '../agentChat/agentChatSessions'
import { SENDER, desktopControlRig } from '../desktopControl/__mocks__/desktopControlRig'
import { ompFilePaths } from '../terminals/ompSession'
import { resumeOpenRepairs } from './repairResume'
import { createToolingRecovery, type ToolingRecoveryBroker } from './toolingRecovery'
import { createRecoveryStore } from './toolingRecoveryStore'

const KICKOFF = 'You are the Techmarine. Repair the fixture failure.'
const TARGET = { kind: 'darkmechanicus_source' as const, projectId: 'pj_fixture', projectName: 'Dark Mechanicus fixture' }
const rigs: Array<{ cleanup(): Promise<void> }> = []
const managers: AgentChatSessions[] = []
afterEach(async () => {
  while (managers.length) await managers.pop()!.dispose()
  while (rigs.length) await rigs.pop()!.cleanup()
})

function launchesOf(env: NodeJS.ProcessEnv, kind: string): Array<{ argv: string[] }> {
  return readFileSync(env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
}

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded (as repairGui.wiring.test.ts). */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

type Rig = ReturnType<typeof agentChatRig>

const userTurns = (r: Rig, chat: ChatRecord): string[] =>
  r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)

type Kind = 'claude' | 'omp' | 'antigravity'

/** The later launch resumed `session`: on argv for Claude and OMP, over `session/resume` for agy (its FAKE_AGENT_CONTROL_LOG). */
function expectResumed(r: Rig, kind: Kind, session: string): void {
  if (kind !== 'antigravity') { expect(launchesOf(r.env, kind)[1]!.argv.slice(-2)).toEqual(['--resume', session]); return }
  const received: Array<{ frame: { method?: string; params?: { sessionId?: string } } }> = readFileSync(r.env.FAKE_AGENT_CONTROL_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line))
  const frames = received.map(entry => entry.frame)
  expect(frames.filter(frame => frame.method === 'session/new')).toHaveLength(1)
  expect(frames.filter(frame => frame.method === 'session/resume').map(frame => frame.params!.sessionId)).toEqual([session])
}

/** The open incident an escalate left behind: card filed, repair chat created and started, caller still open. */
function seedIncident(r: Rig, kind: Kind) {
  const caller = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false, title: 'Epic Magos' })
  const repair = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false, surface: 'gui',
    cardId: 'kc_repair', repairIncidentId: 'ti_restart', firstPrompt: KICKOFF })
  createRecoveryStore({ userData: r.userData }).put({ id: 'ti_restart', callerIncidentId: 'restart', caller: { folder: r.repo, id: caller.id }, version: '0.92.0',
    diagnostic: { command: 'get_ticket', code: 'internal_error', message: 'Fixture failure', reproduction: 'Read it', expected: 'Return it' },
    sourceFolder: r.repo, sourceIdentity: JSON.stringify(TARGET), cardId: 'kc_repair', repairChatId: repair.id, startup: 'running', startAttempted: true,
    problem: null, messages: [], available: null, closed: null })
  return { caller, repair }
}

/** One app's incident broker over the rig's stores: its wake sends a queued recovery message as a user turn of the GUI manager. */
function appBroker(r: Rig, sessions: () => AgentChatSessions): ToolingRecoveryBroker {
  let wakeText = ''
  return createToolingRecovery({
    source: { requireAvailable: () => ({ path: r.repo, target: TARGET }) }, store: r.store, incidents: createRecoveryStore({ userData: r.userData }),
    version: () => '0.98.0', transportProblem: () => null, repairSurface: () => 'gui', createCard: async () => 'kc_repair', play: async () => {},
    card: async () => 'open', notifyPeers: async () => {}, authorizeLaunch: () => {}, runEpic: async () => null, start: async () => ({ state: 'running' }),
    running: chat => sessions().isLive(chat),
    delivery: { hasInput: () => true, queue: async (_chat, message) => { wakeText = message.text },
      received: (chat, message) => userTurns(r, chat).includes(message.text),
      wake: async chat => { await sessions().send(chat, { text: wakeText }); await eventually(() => sessions().snapshot(chat).status === 'idle'); return null } }
  })
}

/** The control-pipe context of one chat's own grant: its folder, id and bound card. */
const chatContext = (chat: ChatRecord) => ({ binding: { grantId: 'gr_chat', folder: chat.folder, chatId: chat.id, ...(chat.cardId === undefined ? {} : { cardId: chat.cardId }), generation: 'after-restart', signal: new AbortController().signal, assertCurrent() {} },
  signal: new AbortController().signal, deadline: Infinity, remainingMs: () => 1000, assertActive() {}, publish: (fn: () => void) => fn() }) as NamingOperationContext

for (const kind of ['claude', 'omp', 'antigravity'] as const) describe(`a ${kind} Techmarine GUI chat after an app restart`, () => {
  it('resumes its same session with its earlier transcript, the fixed restart text once, and a caller message after it', async () => {
    let broker: ToolingRecoveryBroker | undefined
    const r = agentChatRig(kind, { assertRecoveryLaunch: async chat => broker!.assertLaunch(chat, undefined) })
    rigs.push(r)
    r.env.FAKE_AGENT_CONTROL_LOG = join(r.root, 'agy-frames.jsonl')
    const { caller, repair } = seedIncident(r, kind)
    let sessions: AgentChatSessions = r.sessions

    // The first app: the repair was started with its kickoff, then the app quit.
    broker = appBroker(r, () => sessions)
    await r.sessions.start(repair, { firstMessage: KICKOFF })
    await eventually(() => r.sessions.snapshot(repair).status === 'idle' && r.store.getChat(repair)!.sessionId !== null)
    const session = r.store.getChat(repair)!.sessionId!
    await r.sessions.stop(repair)

    // The next app: a new GUI manager and broker over the same stores; no caller guard exists in memory.
    sessions = createAgentChatSessions(r.deps)
    managers.push(sessions)
    broker = appBroker(r, () => sessions)
    const logs: string[] = []
    await resumeOpenRepairs({
      recovery: { closeFinished: async () => { await broker!.closeFinished() }, openRepairs: () => broker!.openStarted(), restartRepair: (id, resume) => broker!.restart(id, resume) },
      sessions, terminals: { isLive: () => false }, log: { info: line => { logs.push(line) }, warn: line => { logs.push(line) } }
    })
    await eventually(() => sessions.snapshot(repair).status === 'idle')
    const restart = '[App restarted: continue Techmarine repair ti_restart on card kc_repair; read recover_tooling status first]'
    expect(logs).toEqual([`Repair resume sent incident ti_restart's Techmarine chat ${repair.id} the restart message.`])
    expect(createRecoveryStore({ userData: r.userData }).get('ti_restart')).toMatchObject({ startup: 'running', problem: null, closed: null })
    const launches = launchesOf(r.env, kind === 'antigravity' ? 'acp' : kind)
    expect(launches).toHaveLength(2)
    expectResumed(r, kind, session)
    expect(r.store.getChat(repair)!.sessionId).toBe(session)
    expect(userTurns(r, repair)).toEqual([KICKOFF, restart])

    // The restart text tells the Techmarine to read status first: its own status call is answered, not refused.
    expect(await broker({ action: 'status', incidentId: 'ti_restart' }, chatContext(repair))).toMatchObject({ incidentId: 'ti_restart', repairChatId: repair.id, startup: 'running', closed: null })

    // A caller message after the restart reaches the resumed chat on the same session, with no replayed escalate.
    expect(await broker({ action: 'message', incidentId: 'ti_restart', messageId: 'after', text: 'Caller data after the restart' }, chatContext(caller))).toMatchObject({ messageDelivery: 'delivered' })
    const turns = userTurns(r, repair)
    expect(turns).toHaveLength(3)
    expect(turns.slice(0, 2)).toEqual([KICKOFF, restart])
    expect(turns[2]).toContain('Caller data after the restart')
    expect(launchesOf(r.env, kind === 'antigravity' ? 'acp' : kind)).toHaveLength(2)
  })
})

describe('an omp Techmarine GUI chat that held desktop control before the app restarted (DM-1156)', () => {
  it('resumes its same session with no computer block in its config.yml, no owner and the toggle Off', async () => {
    let broker: ToolingRecoveryBroker | undefined
    const r = agentChatRig('omp', { assertRecoveryLaunch: async chat => broker!.assertLaunch(chat, undefined) })
    rigs.push(r)
    const { repair } = seedIncident(r, 'omp')
    let sessions: AgentChatSessions = r.sessions

    // The first app: the repair runs, and the person turned desktop control on for it.
    broker = appBroker(r, () => sessions)
    await r.sessions.start(repair, { firstMessage: KICKOFF })
    await eventually(() => r.sessions.snapshot(repair).status === 'idle' && r.store.getChat(repair)!.sessionId !== null)
    const session = r.store.getChat(repair)!.sessionId!
    const first = desktopControlRig(r, r.sessions)
    expect(await first.control.set(SENDER, repair, true)).toEqual({ phase: 'active' })
    const overlay = ompFilePaths(r.userData, repair.id).config
    expect(readFileSync(overlay, 'utf8')).toContain('computer:\n  enabled: true\n')
    // The app quits: control ends with its process; nothing of it is stored.
    await first.dispose()
    await r.sessions.dispose()

    // The next app: a new GUI manager, broker and desktop control over the same stores.
    sessions = createAgentChatSessions(r.deps)
    managers.push(sessions)
    broker = appBroker(r, () => sessions)
    const next = desktopControlRig(r, sessions)
    const logs: string[] = []
    try {
      await resumeOpenRepairs({
        recovery: { closeFinished: async () => { await broker!.closeFinished() }, openRepairs: () => broker!.openStarted(), restartRepair: (id, resume) => broker!.restart(id, resume) },
        sessions, terminals: { isLive: () => false }, log: { info: line => { logs.push(line) }, warn: line => { logs.push(line) } }
      })
      await eventually(() => sessions.snapshot(repair).status === 'idle')
      expect(logs).toEqual([`Repair resume sent incident ti_restart's Techmarine chat ${repair.id} the restart message.`])
      const launches = launchesOf(r.env, 'omp')
      expect(launches).toHaveLength(3)
      expect(launches[2]!.argv.slice(-2)).toEqual(['--resume', session])
      expect(readFileSync(overlay, 'utf8')).not.toContain('computer:')
      expect(next.control.owner()).toBeNull()
      expect(next.control.phaseOf(repair.id)).toBe('off')
      expect(next.hooks).toEqual([])
    } finally {
      await next.dispose()
    }
  })
})
