import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createActivityBindings } from '../agents/activityBindings'
import { createChatStore, type ChatRef } from '../agents/chatStore'
import { agentChatRig, filesUnder } from './__mocks__/agentChatRig'
import { buildChatBridge } from './__mocks__/builtBridge'
import { codexTreePids, lingeringCodex } from './__mocks__/codexTree'
import { startAgentProcess } from './agentProcess'
import { createAgentChatSessions, type AgentChatSessionsDeps, type ChatEndReason } from './agentChatSessions'
import { folderStoreId } from './folderStoreId'
import { DomainError } from '../../core/errors'
import type { ArbiterOutcome, AttentionEvent } from './pendingPrompts'
import { createPromptArbitration } from './promptArbitration'
import { startArbiter, type ArbiterResult } from '../magos/arbiterRunner'
import { exclusionText } from '../magos/arbitrationRules'
import { DEFAULT_NOTIFICATION_SETTINGS } from '../../shared/desktop/notificationSettings'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { gate } from '../terminals/__mocks__/terminalSessionsRig'
import type { AgentAuthStatus } from '../../shared/desktop/api'
import type { AgentChatEvent, AgentChatSnapshot, PendingPrompt } from '../../shared/agents/agentChat'
import type { Callsign } from '../../shared/agents/callsign'
import type { ChatItem, ChatRecord } from '../../shared/agents/chat'
import { antigravityModelOptions, chatModelOptions, codexModelOptions } from '../../shared/agents/models'
import { removeScratch } from '../../test/removeScratch'
import { isComputerToolCall } from '../desktopControl/computerToolCall'
import type { ToolPermissionRequest } from '../desktopControl/desktopControl'
import { DM_CLIENT_DESCRIPTOR_ENV, parseDmClientDescriptor } from '../../../resources/skitarii/extension/dmClient'
import { skitariiMailGuidance } from '../agents/cliInstructions'
import { dmClientDescriptorPath, terminalFilePaths } from '../terminals/terminalFiles'
import { writeCultRules } from '../cults/cultRules'
import { openAppDatabase } from '../desktop/appDatabase'
import { createUsageLedger } from '../usage/usageLedger'
import { OMP_WORKER_MODELS_ROLE, ompWorkerCatalogPath } from '../terminals/ompSession'
import { parse } from 'yaml'
import { SIGNED_OUT_PAUSE_REASON } from '../../shared/domain/status'

/** The app logger the main process passes the Magos gate; neither the gate nor its runner imports one. */
const log = { info: vi.fn<Console['info']>(), warn: vi.fn<Console['warn']>() }
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
function rig(kind: 'claude' | 'omp' | 'codex' | 'antigravity' = 'claude', overrides: Parameters<typeof agentChatRig>[1] = {}, fixture?: string) {
  const value = agentChatRig(kind, overrides, fixture)
  cleanups.push(value.cleanup)
  return value
}
async function eventually(check: () => boolean) {
  // Real child stdout/exit delivery cannot be advanced by a fake timer; only manager watches use a fake clock.
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected session condition was not reached within 3 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
function turn(child: { write(line: string): boolean }, kind: 'claude' | 'omp', text: string) {
  expect(child.write(JSON.stringify(kind === 'claude'
    ? { type: 'user', message: { role: 'user', content: text } }
    : { type: 'prompt', id: `test-${text}`, message: text }))).toBe(true)
}

it.each(['claude', 'omp'] as const)('materializes current gamedev guidance on %s GUI start and resume, not on a project-less launch', async (kind) => {
  const gamedev = '## Video game project\n\nGodot 4.7; read `/pack/router/SKILL.md`.'
  const gamedevFor = vi.fn<(folder: string) => Promise<string | undefined>>().mockResolvedValue(gamedev)
  const r = rig(kind, { gamedevFor })
  const chat = r.newChat()
  const instructions = (id: string) => readFileSync(terminalFilePaths(r.userData, id, process.platform).instructions, 'utf8')

  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  expect(instructions(chat.id)).toContain(gamedev)
  await r.sessions.stop(chat)
  gamedevFor.mockResolvedValue(undefined)
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  expect(instructions(chat.id)).not.toContain('## Video game project')

  const projectless = r.newChat(undefined, null)
  expect(await r.sessions.start(projectless)).toMatchObject({ status: 'idle' })
  expect(instructions(projectless.id)).not.toContain('## Video game project')
  expect(gamedevFor.mock.calls).toEqual([[r.repo], [r.repo]])
})

it('gives a cult member’s GUI launch both its cult rules and its folder’s gamedev guidance', async () => {
  const gamedev = '## Video game project\n\nGodot 4.7; read `/pack/router/SKILL.md`.'
  const r = rig('omp', { gamedevFor: async () => gamedev })
  const member = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', cultRunId: 'cr_game', cultRole: 'acolyte' })
  await writeCultRules(r.userData, member.id, 'Acolyte rules for the game run.')
  expect(await r.sessions.start(member)).toMatchObject({ status: 'idle' })
  const instructions = readFileSync(terminalFilePaths(r.userData, member.id, process.platform).instructions, 'utf8')
  expect(instructions).toContain('Acolyte rules for the game run.')
  expect(instructions).toContain(gamedev)
})

it('tells every launch and exit listener past a failing one, and no listener once it unsubscribes', async () => {
  const r = rig('omp'), chat = r.newChat()
  const unlaunch = r.sessions.onLaunch(() => { throw new Error('launch listener failed') })
  const unexit = r.sessions.onExit(() => { throw new Error('exit listener failed') })
  const launched = vi.fn(), exited = vi.fn()
  r.sessions.onLaunch(launched)
  r.sessions.onExit(exited)

  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  await r.sessions.stop(chat)
  expect(launched).toHaveBeenCalledExactlyOnceWith(chat.id)
  expect(exited).toHaveBeenCalledExactlyOnceWith(chat.id)
  unlaunch()
  unexit()
  const late = vi.fn()
  r.sessions.onLaunch(late)()

  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  await r.sessions.stop(chat)
  expect(launched.mock.calls).toEqual([[chat.id], [chat.id]])
  expect(exited.mock.calls).toEqual([[chat.id], [chat.id]])
  expect(late).not.toHaveBeenCalled()
})

it('tells every chat-exit listener past a failing one the record of a GUI chat once per exit, and none once it unsubscribes', async () => {
  const r = rig('omp'), chat = r.newChat()
  r.sessions.onChatExit(() => { throw new Error('chat exit listener failed') })
  const exited = vi.fn()
  const stop = r.sessions.onChatExit(exited)
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  expect(exited).not.toHaveBeenCalled()
  await r.sessions.stop(chat)
  expect(exited).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id, folder: chat.folder }))
  stop()
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  await r.sessions.stop(chat)
  expect(exited).toHaveBeenCalledTimes(1)
})

it('tells every turn-end listener past a failing one, once per idle of a Claude or OMP chat and never for Codex or Antigravity', async () => {
  for (const kind of ['claude', 'omp'] as const) {
    const r = rig(kind), chat = r.newChat()
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const turnEnded = vi.fn()
    r.sessions.onTurnEnd(() => { throw new Error('turn listener failed') })
    r.sessions.onTurnEnd(turnEnded)
    await r.sessions.send(chat, { text: '[text] first' })
    await eventually(() => turnEnded.mock.calls.length > 0)
    expect(turnEnded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }))
    await r.sessions.stop(chat)
  }
  for (const kind of ['codex', 'antigravity'] as const) {
    const r = rig(kind), chat = kind === 'codex' ? codexChat(r, '[text] hello') : acpChat(r), turnEnded = vi.fn(), idled = vi.fn()
    r.sessions.onTurnEnd(turnEnded)
    r.sessions.onIdle(idled)
    await r.sessions.start(chat)
    if (kind === 'antigravity') await r.sessions.send(chat, { text: 'hello' })
    await eventually(() => idled.mock.calls.length > 0)
    expect(turnEnded).not.toHaveBeenCalled()
    await r.sessions.stop(chat)
  }
})

/**
 * The real Magos gate on the rig's sessions: a stub runner settling `verdict` (pending forever when omitted), or the
 * real runner over the fake CLI's arbiter mode when `real` is given.
 */
function magos(r: ReturnType<typeof rig>, options: { verdict?: ArbiterResult; real?: { env: NodeJS.ProcessEnv; timeoutMs?: number } } = {}) {
  const onAttention = vi.fn(), cancel = vi.fn()
  const run = vi.fn((input: Parameters<typeof startArbiter>[0]) => options.real ? startArbiter(input)
    : { result: options.verdict ? Promise.resolve(options.verdict) : new Promise<ArbiterResult>(() => undefined), cancel })
  const arbitration = createPromptArbitration({
    settings: () => DEFAULT_NOTIFICATION_SETTINGS, onAttention, readContext: async () => ({ ticket: null, standards: null }),
    platform: process.platform, env: options.real?.env ?? r.env, arbiterRoot: join(r.root, 'arbiter'),
    timeoutMs: options.real?.timeoutMs, startArbiter: run, log
  })
  r.deps.arbitrate = arbitration.arbitrate
  // Before the rig's cleanup removes the scratch folder that holds the arbiter root.
  cleanups.unshift(async () => arbitration.dispose())
  return { onAttention, startArbiter: run, cancel }
}
function injector(r: ReturnType<typeof rig>) {
  const start = r.deps.startProcess!, lines = { receive: (_raw: string): void => undefined }
  r.deps.startProcess = spec => { const child = start(spec); return { ...child, onLine: listener => { lines.receive = listener; return child.onLine(listener) } } }
  return (id: string, command: string, tool: { name: string; input: Record<string, string> } = { name: 'Bash', input: { command } }) =>
    lines.receive(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: tool.name, input: tool.input } }))
}

/** The latest non-empty list per thread that `events` pushed, as a snapshot carries them. */
function latestTodos(events: readonly AgentChatEvent[]): AgentChatSnapshot['todos'] {
  const latest = new Map<string | null, AgentChatSnapshot['todos'][number]['phases']>()
  for (const event of events) if (event.type === 'todos') {
    if (event.phases.length) latest.set(event.threadId, event.phases)
    else latest.delete(event.threadId)
  }
  return [...latest].map(([threadId, phases]) => ({ threadId, phases }))
}
/**
 * A restart drops the old process's to-do lists. A resumed OMP session reports its own (its start's `get_state`, here
 * the `init_resume` golden's) before the start returns; Claude reports none.
 */
async function expectRestartTodos(r: Rig, chat: ChatRef, kind: 'claude' | 'omp') {
  const before = r.pushes.length
  await r.sessions.start(chat)
  const todos = r.sessions.snapshot(chat).todos
  expect(todos).toEqual(latestTodos(r.pushes.slice(before)))
  expect(todos.length > 0).toBe(kind === 'omp')
}

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI lifecycle`, () => {
  it('persists and pushes a text turn in order and submits the kickoff only once', async () => {
    const r = rig(kind), chat = r.newChat('[text]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).items.some(item => item.kind === 'assistant_text'))
    const persisted = r.store.readTranscript(chat)!.items
    expect(persisted[0]).toMatchObject({ kind: 'user_message', text: '[text]' })
    expect(r.pushes.filter(event => event.type === 'item').map(event => event.item)).toEqual(persisted)
    expect(r.pushes.some(event => event.type === 'delta')).toBe(true)
    expect(r.store.getChat(chat)).toMatchObject({ kickoffSent: true, firstPromptDelivery: 'submitted' })
    expect(r.steps).toEqual(['auth', 'issue', 'spawn', 'bind'])
    expect(r.bound).toEqual(['grant-1'])
    expect(r.writes.some(line => line.includes(kind === 'claude' ? 'initialize' : 'get_state'))).toBe(true)
    await r.sessions.start(chat)
    expect(r.children).toHaveLength(1)
    await r.sessions.stop(chat)
    await expectRestartTodos(r, chat, kind)
    expect(r.writes.filter(line => JSON.parse(line).type === (kind === 'claude' ? 'user' : 'prompt'))).toHaveLength(1)
  })

  it('prefers the routing firstMessage over the saved first prompt', async () => {
    const r = rig(kind), chat = r.newChat('saved')
    await r.sessions.start(chat, { firstMessage: '[text] routed' })
    expect(r.store.readTranscript(chat)!.items[0]).toMatchObject({ text: '[text] routed' })
  })

  it('stops signed-out starts before grant issuance or spawning', async () => {
    const r = rig(kind), chat = r.newChat()
    r.state.signedOut = true
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'signed_out' })
    expect(r.children).toHaveLength(0)
    expect(r.state.grantCount).toBe(0)
  })

  it('refuses a folder moved during authentication before spawning', async () => {
    const r = rig(kind), chat = r.newChat()
    r.deps.checkAuth = async () => {
      renameSync(r.repo, join(r.root, 'moved'))
      return { state: 'signed_in', reason: 'Signed in.' }
    }
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(r.children).toHaveLength(0)
    expect(r.state.grantCount).toBe(0)
  })

  it('refuses terminal ownership without checking authentication', async () => {
    const r = rig(kind), chat = r.newChat()
    r.state.terminalLive = true
    expect(await r.sessions.start(chat)).toEqual({ code: 'busy_elsewhere' })
    expect(r.steps).toEqual([])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} surface ownership`, () => {
  it('switches GUI to terminal and back without replacing the session, and pushes once per change', async () => {
    const changed = vi.fn(), r = rig(kind, { onChatChanged: changed }), chat = r.newChat()
    await r.sessions.start(chat)
    await eventually(() => r.store.getChat(chat)!.sessionId !== null)
    const session = r.store.getChat(chat)!.sessionId, pid = r.children[0].pid!
    changed.mockClear()
    expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
    expect(r.revoked).toEqual(['grant-1'])
    expect(() => process.kill(pid, 0)).toThrow()
    expect(changed).toHaveBeenCalledExactlyOnceWith(chat)
    expect(r.store.getChat(chat)!.sessionId).toBe(session)
    changed.mockClear()
    expect(await r.sessions.setSurface(chat, 'gui')).toMatchObject({ surface: 'gui' })
    expect(changed).toHaveBeenCalledExactlyOnceWith(chat)
    expect(r.children).toHaveLength(1)
    await r.sessions.start(chat)
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
    expect(launches[1].argv.slice(-2)).toEqual(['--resume', session])
    expect(r.store.getChat(chat)!.sessionId).toBe(session)
  })
})

describe('cult member surface (DM-1145)', () => {
  it('refuses either switch for a chat with cultRunId as cult_member_surface, before anything stops or changes', async () => {
    const r = rig('omp'), stopTerminal = vi.fn(async () => undefined)
    r.deps.stopTerminal = stopTerminal
    const member = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'terminal',
      cultRunId: 'run_1', cultRole: 'acolyte' })
    r.state.terminalLive = true
    const confirm = vi.fn(async () => true)
    await expect(r.sessions.setSurface(member, 'gui', confirm)).rejects.toMatchObject({ code: 'cult_member_surface' })
    await expect(r.sessions.setSurface(member, 'terminal')).rejects.toMatchObject({ code: 'cult_member_surface' })
    expect(confirm).not.toHaveBeenCalled()
    expect(stopTerminal).not.toHaveBeenCalled()
    expect(r.store.getChat(member)!.surface).toBe('terminal')
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} surface cleanup`, () => {

  it('does not persist or release ownership until close, transport cleanup and revocation all settle', async () => {
    const changed = vi.fn(), r = rig(kind, { onChatChanged: changed }), chat = r.newChat()
    const transport = gate<void>(), revoke = gate<void>(), close = gate<void>()
    const spawn = r.deps.startProcess!, originalRevoke = r.deps.revokeChatGrant
    let closed = false
    r.deps.startProcess = spec => {
      const child = spawn(spec)
      return { ...child, stop: async options => { await child.stop(options); await transport.promise },
        onExit: listener => child.onExit(exit => { closed = true; void close.promise.then(() => listener(exit)) }) }
    }
    r.deps.revokeChatGrant = async id => { await revoke.promise; await originalRevoke(id) }
    await r.sessions.start(chat)
    changed.mockClear()
    const switching = r.sessions.setSurface(chat, 'terminal')
    await eventually(() => closed)
    expect(r.sessions.isLive(chat)).toBe(true)
    await expect(r.sessions.start(chat)).rejects.toMatchObject({ code: 'busy' })
    await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
    expect(r.store.getChat(chat)!.surface).toBe('gui')
    close.open()
    revoke.open()
    await eventually(() => r.revoked.length === 1)
    expect(changed).not.toHaveBeenCalled()
    expect(r.sessions.isLive(chat)).toBe(true)
    transport.open()
    await switching
    expect(r.sessions.isLive(chat)).toBe(false)
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} surface refusals`, () => {

  it('refuses in-flight and queued turns without stopping or changing the surface', async () => {
    const changed = vi.fn(), r = rig(kind, { onChatChanged: changed }), chat = r.newChat()
    await r.sessions.send(chat, { text: '[hung]' })
    await r.sessions.send(chat, { text: '[text] queued' })
    changed.mockClear()
    await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
    expect(r.sessions.isLive(chat)).toBe(true)
    expect(r.store.getChat(chat)!.surface).toBe('gui')
    expect(changed).not.toHaveBeenCalled()
    expect(r.revoked).toEqual([])
  })

  it('refuses pending approvals and questions without consuming them', async () => {
    const r = rig(kind), chat = r.newChat('[question]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const before = r.sessions.snapshot(chat).pending, writes = [...r.writes]
    await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
    expect(r.sessions.snapshot(chat).pending).toEqual(before)
    expect(r.writes).toEqual(writes)
    expect(r.revoked).toEqual([])
  })
})

it('treats a legacy chat as terminal and refuses unsupported GUI kinds without changes', async () => {
  const changed = vi.fn(), r = rig('claude', { agentFor: () => builtInAgent('cursor'), onChatChanged: changed })
  const chat = r.store.createChat({ folder: r.repo, agent: 'cursor', model: null, role: 'worker', allowSave: false })
  expect(r.sessions.snapshot(chat).surface).toBe('terminal')
  await expect(r.sessions.setSurface(chat, 'gui')).rejects.toMatchObject({ code: 'unsupported' })
  expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
  expect(r.store.getChat(chat)).not.toHaveProperty('surface')
  expect(changed).not.toHaveBeenCalled()
})

it('persists a switch to the terminal that already owns the chat once, without stopping, revoking or confirming', async () => {
  const changed = vi.fn(), stopTerminal = vi.fn(async (_ref: ChatRef, _generation: string) => {}), confirm = vi.fn(async () => true)
  const r = rig('claude', { onChatChanged: changed, stopTerminal }), chat = r.newChat()
  r.state.terminalLive = true
  expect(await r.sessions.setSurface(chat, 'terminal', confirm)).toMatchObject({ surface: 'terminal' })
  expect(r.store.getChat(chat)!.surface).toBe('terminal')
  expect([stopTerminal.mock.calls, confirm.mock.calls, r.revoked, r.children, r.state.terminalLive]).toEqual([[], [], [], [], true])
  expect(changed).toHaveBeenCalledExactlyOnceWith(chat)
})

const FORGE_SETUP = { forgeSetup: { intentId: '6f1c1d2e-8a4b-4c3d-9e5f-0a1b2c3d4e5f', mode: 'onboarding', stepId: '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d' } } as const
for (const kind of ['claude', 'omp'] as const) it(`refuses GUI start and switch for a ${kind} Forge setup chat without side effects`, async () => {
  const changed = vi.fn(), stopTerminal = vi.fn(async (_ref: ChatRef, _generation: string) => {}), confirm = vi.fn(async () => true)
  const r = rig(kind, { onChatChanged: changed, stopTerminal })
  const chat = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'worker', allowSave: false, surface: 'terminal', ...FORGE_SETUP })
  const write = vi.spyOn(r.store, 'updateChat')
  await expect(r.sessions.start(chat)).rejects.toMatchObject({ code: 'unsupported' })
  await expect(r.sessions.send(chat, { text: 'start anyway' })).rejects.toMatchObject({ code: 'unsupported' })
  r.state.terminalLive = true
  await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'unsupported' })
  expect([r.steps, r.children, r.pushes, r.revoked, write.mock.calls, changed.mock.calls]).toEqual([[], [], [], [], [], []])
  expect([confirm.mock.calls, stopTerminal.mock.calls, r.sessions.isLive(chat), r.store.getChat(chat)!.surface]).toEqual([[], [], false, 'terminal'])
})

const CALLER_HANDOFF = 'Repair restart needs a live caller handoff; replay the same incident, never create another repair.'
const KICKOFF = 'You are the Techmarine. Repair the fixture failure.'
/** A tooling repair (Techmarine) chat on a rig whose live caller guard answers `checkout` (DM-1111). */
function repairRig(kind: 'claude' | 'omp', guard: (chat: ChatRecord) => Promise<string | void>) {
  const r = rig(kind, { assertRecoveryLaunch: chat => guard(chat) })
  const issue = r.deps.issueChatCli, start = r.deps.startProcess!, issuedFolders: string[] = [], specs: { cwd?: string; args: string[]; env?: NodeJS.ProcessEnv }[] = []
  r.deps.issueChatCli = async (folder, grant, chat) => { issuedFolders.push(folder); return issue(folder, grant, chat) }
  r.deps.startProcess = spec => { specs.push(spec); return start(spec) }
  const repair = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false, surface: 'gui',
    cardId: 'kc_repair', repairIncidentId: 'ti_repair_fixture', firstPrompt: KICKOFF })
  return { r, repair, issuedFolders, specs }
}
const userTurns = (r: ReturnType<typeof rig>, chat: ChatRecord) => (r.store.readTranscript(chat)?.items ?? []).flatMap(item => item.kind === 'user_message' ? [item.text] : [])

for (const kind of ['claude', 'omp'] as const) describe(`${kind} tooling repair (Techmarine) GUI chat`, () => {
  it('starts through the live caller guard in its code checkout, with the orchestrator grant on its folder, and sends the kickoff once', async () => {
    let checkout = ''
    const guarded: string[] = []
    const { r, repair, issuedFolders, specs } = repairRig(kind, async chat => { guarded.push(chat.id); return checkout })
    checkout = join(r.root, 'code checkout'); mkdirSync(checkout)
    expect(await r.sessions.start(repair, { firstMessage: KICKOFF })).toMatchObject({ surface: 'gui' })
    await eventually(() => r.sessions.snapshot(repair).status === 'idle')
    expect(specs.map(spec => spec.cwd)).toEqual([checkout])
    if (kind === 'omp') expect(specs[0]!.args.slice(specs[0]!.args.indexOf('--cwd'), specs[0]!.args.indexOf('--cwd') + 2)).toEqual(['--cwd', checkout])
    expect(issuedFolders).toEqual([r.repo])
    // Checked before the files and again right before the spawn, as the terminal does.
    expect(guarded).toEqual([repair.id, repair.id])
    expect(r.store.getChat(repair)).toMatchObject({ role: 'orchestrator', grantIds: ['grant-1'], firstPromptDelivery: 'submitted' })
    expect(userTurns(r, repair)).toEqual([KICKOFF])

    // A crash after the start was attempted: the next start of the same chat never sends the kickoff again.
    await r.children[0]!.stop({ force: true })
    await eventually(() => !r.sessions.isLive(repair))
    await r.sessions.start(repair, { firstMessage: KICKOFF })
    await eventually(() => r.sessions.snapshot(repair).status === 'idle')
    expect(specs.map(spec => spec.cwd)).toEqual([checkout, checkout])
    expect(userTurns(r, repair)).toEqual([KICKOFF])
  })

  it('without a live caller guard stays stopped with the live-caller-handoff text and launches nothing', async () => {
    const { r, repair, issuedFolders } = repairRig(kind, async () => { throw new Error(CALLER_HANDOFF) })
    expect(await r.sessions.start(repair, { firstMessage: KICKOFF })).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', chatId: repair.id, status: 'failed', detail: CALLER_HANDOFF }))
    expect([r.children, r.steps.filter(step => step !== 'auth'), issuedFolders, r.revoked, userTurns(r, repair)]).toEqual([[], [], [], [], []])
    expect(r.store.getChat(repair)).not.toHaveProperty('firstPromptDelivery')
  })

  it('refuses a launch whose guard answers another checkout before the spawn, and revokes the grant', async () => {
    const answers = ['first checkout', 'moved checkout']
    const { r, repair } = repairRig(kind, async () => join(r.root, answers.shift()!))
    expect(await r.sessions.start(repair, { firstMessage: KICKOFF })).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', chatId: repair.id, status: 'failed', detail: 'The repair checkout changed before launch.' }))
    expect([r.children, r.revoked]).toEqual([[], ['grant-1']])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} tooling repair (Techmarine) GUI authority and surface`, () => {
  it('refuses a repair start when no repair launch authority is wired', async () => {
    const r = rig(kind)
    const repair = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false, surface: 'gui', repairIncidentId: 'ti_repair_fixture' })
    expect(await r.sessions.start(repair)).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'Repair startup authority is unavailable.' }))
    expect(r.children).toEqual([])
  })

  it('refuses a repair start whose guard answers no checkout, and launches nothing', async () => {
    const { r, repair, issuedFolders } = repairRig(kind, async () => undefined)
    expect(await r.sessions.start(repair, { firstMessage: KICKOFF })).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', chatId: repair.id, status: 'failed', detail: 'The repair checkout is unavailable.' }))
    expect([r.children, issuedFolders, r.revoked]).toEqual([[], [], []])
  })

  it('switches a terminal repair chat to the GUI and back', async () => {
    const { r, repair } = repairRig(kind, async () => r.repo)
    const terminal = r.store.updateChat(repair, { surface: 'terminal' })!
    expect(await r.sessions.setSurface(terminal, 'gui')).toMatchObject({ surface: 'gui' })
    expect(await r.sessions.setSurface(terminal, 'terminal')).toMatchObject({ surface: 'terminal' })
  })
})

it.each([['a mailbox', 'me_repair'], ['no mailbox', null]] as const)('gives an omp GUI repair chat with %s its recovery descriptor by the shared launch rule (DM-1118)', async (_case, endpointId) => {
  const { r, repair, specs } = repairRig('omp', async () => r.repo)
  const issue = r.deps.issueChatCli, bind = r.deps.bindChatGrant!, generations: string[] = []
  r.deps.issueChatCli = async (folder, grant, chat) => {
    const issued = await issue(folder, grant, chat)
    return { ...issued, endpointId, cli: { ...issued.cli, env: { ...issued.cli.env, DM_DESKTOP_PIPE: 'desktop-address' } } }
  }
  r.deps.bindChatGrant = (grantId, identity) => { generations.push(identity.generation); return bind(grantId, identity) }
  await r.sessions.start(repair, { firstMessage: KICKOFF })
  const descriptor = specs[0]!.env?.[DM_CLIENT_DESCRIPTOR_ENV]
  expect(descriptor).toBe(dmClientDescriptorPath(r.userData, repair.id, generations[0]!))
  const parsed = JSON.parse(readFileSync(descriptor!, 'utf8')) as Record<string, unknown>
  expect(parsed).toMatchObject({ chatId: repair.id, generation: generations[0], recoveryAddress: 'desktop-address' })
  if (endpointId !== null) expect(parseDmClientDescriptor(descriptor!, readFileSync(descriptor!, 'utf8'))).toMatchObject({ ok: true, value: { folder: r.repo } })
  else expect(Object.keys(parsed).sort()).toEqual(['chatId', 'generation', 'recoveryAddress', 'version'])
})

it('grants an omp GUI orchestrator its host-catalog models in the --config overlay it starts with (DM-1210)', async () => {
  const r = rig('omp'), specs: { args: string[] }[] = [], start = r.deps.startProcess!
  r.deps.startProcess = spec => { specs.push(spec); return start(spec) }
  const magos = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'orchestrator', allowSave: false, surface: 'gui', runId: 'rn_1' })
  const ids = ['anthropic/claude-haiku-5-5', 'openai-codex/gpt-6.2-sol']
  const catalogPath = ompWorkerCatalogPath(r.userData, magos.id)
  mkdirSync(join(catalogPath, '..'), { recursive: true })
  writeFileSync(catalogPath, JSON.stringify({ hostId: 'omp', hostType: 'omp', catalogRevision: 'omp-1', tools: [], canSelectWorkerModel: true,
    models: ids.map(id => ({ id, label: id, reasoningLevels: ['routine'], modalities: ['text'], contextWindowTokens: null, skills: [], costTier: null, latencyTier: null })) }))
  await r.sessions.start(magos)
  const args = specs[0]!.args
  const overlay = parse(readFileSync(args[args.indexOf('--config') + 1]!, 'utf8')) as { modelRoles?: Record<string, unknown> }
  expect(overlay.modelRoles?.[OMP_WORKER_MODELS_ROLE]).toEqual(ids)
  expect(Object.keys(overlay.modelRoles ?? {})).toEqual([OMP_WORKER_MODELS_ROLE])
})

for (const kind of ['claude', 'omp'] as const) it(`refuses GUI start and switch for a ${kind} Forge World merge resolver chat without side effects`, async () => {
  const changed = vi.fn(), confirm = vi.fn(async () => true)
  const r = rig(kind, { onChatChanged: changed })
  const created = r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'worker', allowSave: false, surface: 'terminal' })
  const chat = r.store.updateChat(created, { forgeResolver: r.repo })
  const write = vi.spyOn(r.store, 'updateChat')
  await expect(r.sessions.start(chat)).rejects.toMatchObject({ code: 'unsupported', message: 'Forge World merge resolvers run only in the terminal.' })
  await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'unsupported' })
  expect([r.steps, r.children, r.revoked, write.mock.calls, changed.mock.calls, confirm.mock.calls]).toEqual([[], [], [], [], [], []])
  expect(r.store.getChat(chat)!.surface).toBe('terminal')
})

it('refuses a toggle during authentication before any process or grant is issued', async () => {
  const auth = gate<AgentAuthStatus>()
  const r = rig('claude', { checkAuth: () => auth.promise }), chat = r.newChat()
  const starting = r.sessions.start(chat)
  await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
  auth.open({ state: 'signed_in', reason: 'Fixture auth.' })
  await starting
})

it('refuses a held prompt even when a main-turn result has already reported idle', async () => {
  const r = rig('claude'), chat = r.newChat('[question]'), spawn = r.deps.startProcess!
  let receive!: (raw: string) => void
  r.deps.startProcess = spec => {
    const child = spawn(spec)
    return { ...child, onLine: listener => { receive = listener; return child.onLine(listener) } }
  }
  await r.sessions.start(chat)
  await eventually(() => r.sessions.snapshot(chat).pending !== null)
  receive(JSON.stringify({ type: 'result', uuid: 'injected-idle-with-prompt', is_error: false }))
  expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'idle', pending: { kind: 'question' } })
  await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
  expect(r.revoked).toEqual([])
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} confirmed terminal handoff`, () => {
  it('stops only the confirmed live owner before one persisted change and resumes the same session', async () => {
    const order: string[] = [], cleanup = gate<void>(), r = rig(kind), chat = r.newChat()
    await r.sessions.start(chat)
    await eventually(() => r.store.getChat(chat)!.sessionId !== null)
    const session = r.store.getChat(chat)!.sessionId
    await r.sessions.setSurface(chat, 'terminal')
    r.state.terminalLive = true
    r.deps.onChatChanged = ref => { order.push(`changed:${r.store.getChat(ref)!.surface}`) }
    r.deps.stopTerminal = async (_, generation) => {
      order.push(`stop:${generation}`)
      await cleanup.promise
      r.state.terminalLive = false
      order.push('closed+killed+revoked')
    }
    const confirm = vi.fn(async () => { order.push('confirm'); return true })
    const switching = r.sessions.setSurface(chat, 'gui', confirm)
    await eventually(() => order.includes('stop:terminal-1'))
    expect(r.store.getChat(chat)!.surface).toBe('terminal')
    expect(r.sessions.isLive(chat)).toBe(true)
    await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'busy' })
    cleanup.open()
    expect(await switching).toMatchObject({ surface: 'gui' })
    expect(order).toEqual(['confirm', 'stop:terminal-1', 'closed+killed+revoked', 'changed:gui'])
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }))
    await r.sessions.start(chat)
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
    expect(launches.map(row => row.argv.slice(-2))[1]).toEqual(['--resume', session])
    expect([r.children.length, r.store.getChat(chat)!.sessionId]).toEqual([2, session])
  })
})

function liveTerminalRig() {
  const changed = vi.fn()
  // A successful stop of the confirmed owner leaves no terminal of the chat live.
  const stopTerminal = vi.fn(async (_ref: ChatRef, _generation: string) => { r.state.terminalLive = false })
  const r = rig('claude', { onChatChanged: changed, stopTerminal })
  const chat = r.store.updateChat(r.newChat(), { surface: 'terminal' })
  r.state.terminalLive = true
  const write = vi.spyOn(r.store, 'updateChat')
  const unchanged = () => {
    expect([write.mock.calls, changed.mock.calls, r.revoked, r.children]).toEqual([[], [], [], []])
    expect([r.store.getChat(chat)!.surface, r.state.terminalLive, r.sessions.isLive(chat)]).toEqual(['terminal', true, false])
  }
  return { r, chat, changed, stopTerminal, write, unchanged }
}

describe('live terminal confirmation refusals', () => {
  it('refuses a missing confirmation, as for automatic callers, without stopping, writing or pushing', async () => {
    const { r, chat, stopTerminal, unchanged } = liveTerminalRig()
    await expect(r.sessions.setSurface(chat, 'gui')).rejects.toMatchObject({ code: 'busy' })
    expect(stopTerminal).not.toHaveBeenCalled()
    unchanged()
  })

  it('changes nothing when the confirmation is declined, throws or rejects', async () => {
    const { r, chat, stopTerminal, unchanged } = liveTerminalRig()
    const answers: (() => Promise<boolean>)[] = [async () => false, async () => { throw new Error('dialog failed') }, () => Promise.reject(new Error('dialog closed'))]
    await expect(r.sessions.setSurface(chat, 'gui', answers[0])).rejects.toMatchObject({ code: 'cancelled' })
    await expect(r.sessions.setSurface(chat, 'gui', answers[1])).rejects.toThrow('dialog failed')
    await expect(r.sessions.setSurface(chat, 'gui', answers[2])).rejects.toThrow('dialog closed')
    expect(stopTerminal).not.toHaveBeenCalled()
    unchanged()
  })

  for (const change of ['replaced', 'exited'] as const) it(`invalidates an approval when the owner is ${change} while the dialog waits`, async () => {
    const { r, chat, stopTerminal, unchanged } = liveTerminalRig(), answer = gate<boolean>()
    const switching = r.sessions.setSurface(chat, 'gui', () => answer.promise)
    if (change === 'replaced') r.state.terminalGeneration = 'terminal-2'
    else r.deps.terminalOwner = () => null
    answer.open(true)
    await expect(switching).rejects.toMatchObject({ code: 'busy' })
    expect(stopTerminal).not.toHaveBeenCalled()
    unchanged()
  })

  it('refuses a starting or retiring terminal that has no confirmable owner without asking', async () => {
    const { r, chat, stopTerminal, unchanged } = liveTerminalRig(), confirm = vi.fn(async () => true)
    r.deps.terminalOwner = () => null
    await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'busy' })
    expect([confirm.mock.calls, stopTerminal.mock.calls]).toEqual([[], []])
    unchanged()
  })
})

describe('live terminal confirmation outcomes', () => {
  it('asks once for duplicate concurrent requests without reserving ownership, then pushes once', async () => {
    const { r, chat, changed, stopTerminal } = liveTerminalRig(), answer = gate<boolean>(), confirm = vi.fn(() => answer.promise)
    const first = r.sessions.setSurface(chat, 'gui', confirm)
    await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'busy' })
    expect([confirm.mock.calls.length, r.sessions.isLive(chat), r.state.terminalLive]).toEqual([1, false, true])
    answer.open(true)
    expect(await first).toMatchObject({ surface: 'gui' })
    expect(stopTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }), 'terminal-1')
    expect(changed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }))
  })

  it('keeps the surface and pushes nothing when terminal cleanup fails', async () => {
    const { r, chat, changed, stopTerminal, write } = liveTerminalRig()
    stopTerminal.mockRejectedValueOnce(new Error('The terminal process tree did not stop.'))
    await expect(r.sessions.setSurface(chat, 'gui', async () => true)).rejects.toThrow('process tree did not stop')
    expect(stopTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }), 'terminal-1')
    expect([write.mock.calls, changed.mock.calls, r.store.getChat(chat)!.surface]).toEqual([[], [], 'terminal'])
  })

  it('refuses to persist the GUI while an earlier fenced terminal owner keeps the chat live after the confirmed stop', async () => {
    const { r, chat, changed, stopTerminal, write } = liveTerminalRig()
    // The confirmed owner retires, but an earlier owner whose cleanup failed is still fenced.
    stopTerminal.mockImplementationOnce(async () => {})
    await expect(r.sessions.setSurface(chat, 'gui', async () => true)).rejects.toMatchObject({ code: 'busy' })
    expect(stopTerminal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }), 'terminal-1')
    expect([write.mock.calls, changed.mock.calls, r.pushes, r.children, r.store.getChat(chat)!.surface]).toEqual([[], [], [], [], 'terminal'])
    expect([r.state.terminalLive, r.sessions.isLive(chat)]).toEqual([true, false])
  })

  it('switches an exited terminal without asking or stopping anything', async () => {
    const { r, chat, changed, stopTerminal } = liveTerminalRig(), confirm = vi.fn(async () => true)
    r.state.terminalLive = false
    expect(await r.sessions.setSurface(chat, 'gui', confirm)).toMatchObject({ surface: 'gui' })
    expect([confirm.mock.calls, stopTerminal.mock.calls, changed.mock.calls.length]).toEqual([[], [], 1])
  })

  it('does not persist a surface switch whose cleanup finishes after disposal begins', async () => {
    const { r, chat, changed, stopTerminal, write } = liveTerminalRig()
    const retiring = gate<void>(), retired = gate<void>()
    stopTerminal.mockImplementationOnce(async () => { retiring.open(); await retired.promise; r.state.terminalLive = false })
    const switching = r.sessions.setSurface(chat, 'gui', async () => true)
    const refused = expect(switching).rejects.toThrow('The chat is stopping.')
    await retiring.promise
    await r.sessions.dispose()
    retired.open()
    await refused
    expect(write).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    expect(r.store.getChat(chat)?.surface).toBe('terminal')
    expect(r.children).toEqual([])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI input`, () => {
  it('echoes each accepted write immediately and persists two distinct assistant turns', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.send(chat, { text: '[text] first' })
    expect(r.store.readTranscript(chat)!.items[0]).toMatchObject({ kind: 'user_message', text: '[text] first' })
    expect(r.pushes.find(event => event.type === 'item')).toMatchObject({ item: { kind: 'user_message', text: '[text] first' } })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    await r.sessions.send(chat, { text: '[text] second' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const items = r.store.readTranscript(chat)!.items
    const responses = items.filter(item => item.kind === 'assistant_text')
    expect(responses).toHaveLength(2)
    expect(new Set(responses.map(item => item.id)).size).toBe(2)
    expect(items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[text] first', '[text] second'])
    expect(r.children).toHaveLength(1)
  })

  it('queues a write during slow work and consumes its count only when the next turn starts', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.send(chat, { text: '[slow]' })
    await r.sessions.send(chat, { text: '[text] queued' })
    await eventually(() => r.sessions.snapshot(chat).queued === 1)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message')).toHaveLength(2)
    const inputs = r.writes.map(line => JSON.parse(line)).filter(frame => ['user', 'prompt', 'follow_up'].includes(frame.type))
    expect(inputs.map(frame => frame.type)).toEqual(kind === 'claude' ? ['user', 'user'] : ['prompt', 'follow_up'])
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.sessions.snapshot(chat).items.filter(item => item.kind === 'assistant_text').length === 2)
    expect(r.pushes.filter(event => event.type === 'queued').map(event => event.count)).toEqual([1, 0])
    expect(r.sessions.snapshot(chat).queued).toBe(0)
  })
})

for (const kind of ['claude', 'omp'] as const) {
  for (const scenario of ['approval', 'question'] as const) {
    const answer = scenario === 'question' ? { optionId: 'text', text: 'Chosen database' } : { optionId: 'allow_once' }
    const kinds = scenario === 'approval'
      ? kind === 'claude' ? ['user_message', 'tool_call', 'approval_request', 'approval_decision'] : ['user_message', 'approval_request', 'approval_decision', 'tool_call', 'assistant_text']
      : kind === 'claude' ? ['user_message', 'tool_call', 'approval_request', 'approval_decision', 'user_message'] : ['user_message', 'approval_request', 'approval_decision', 'user_message', 'assistant_text']
    const category = scenario === 'approval' && kind === 'claude' ? 'command' : 'other'
    const tool = scenario === 'question' ? kind === 'claude' ? 'AskUserQuestion' : 'ask' : kind === 'claude' ? 'Bash' : 'OMP'
    const outputKind = kind === 'claude' ? 'tool_call' : 'assistant_text'
    const output = kind === 'claude' ? { status: 'completed', resultSummary: scenario === 'question' ? 'SQLite' : 'hello' }
      : { text: scenario === 'question' ? 'SQLite' : 'hello' }
    it(`${kind} holds ${scenario} for ten fake minutes, replays it, and records only the accepted answer`, async () => {
      // A New chat behind the real Magos gate: never arbitrated, `off` with no Magos line, and the person is notified (fix 7).
      const r = rig(kind), m = magos(r), chat = r.newChat(`[${scenario}]`)
      await r.sessions.start(chat)
      await eventually(() => r.sessions.snapshot(chat).pending !== null)
      const pending = r.sessions.snapshot(chat).pending!
      const before = [...r.writes]
      expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'busy', pending: { id: pending.id, arbitration: { state: 'off', reason: null } } })
      expect(r.pushes.filter(event => event.type === 'pending' && event.prompt !== null).map(event => event.type === 'pending' && event.prompt?.arbitration)).toEqual([{ state: 'off', reason: null }])
      expect(m.startArbiter).not.toHaveBeenCalled()
      expect(m.onAttention).toHaveBeenCalledExactlyOnceWith({ kind: scenario === 'question' ? 'question' : 'approval_needed', ref: { folder: chat.folder, id: chat.id }, prompt: pending })
      vi.useFakeTimers()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(r.writes).toEqual(before)
      expect(r.sessions.snapshot(chat).pending).toEqual(pending)
      vi.useRealTimers()
      await expect(r.sessions.answer(chat, { promptId: 'unknown', optionId: 'allow_once' })).rejects.toMatchObject({ code: 'stale_prompt' })
      await expect(r.sessions.answer(chat, { promptId: pending.id, optionId: 'invented' })).rejects.toMatchObject({ code: 'invalid_input' })
      expect(r.writes).toEqual(before)
      await r.sessions.answer(chat, { promptId: pending.id, ...answer })
      await eventually(() => r.sessions.snapshot(chat).status === 'idle')
      const items = r.store.readTranscript(chat)!.items
      expect(items.map(item => item.kind)).toEqual(kinds)
      expect(items.find(item => item.kind === 'approval_request')).toMatchObject({ requestId: pending.id, category, tool })
      expect(items.filter(item => item.kind === 'approval_decision')).toEqual([expect.objectContaining({ requestId: pending.id, decision: 'allow_once', decidedBy: 'person' })])
      if (scenario === 'question') expect(items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[question]', 'Chosen database'])
      expect(items.find(item => item.kind === outputKind)).toMatchObject(output)
      expect(r.sessions.snapshot(chat).pending).toBeNull()
      const after = [...r.writes]
      await expect(r.sessions.answer(chat, { promptId: pending.id, optionId: 'deny' })).rejects.toMatchObject({ code: 'stale_prompt' })
      expect(r.writes).toEqual(after)
    })
  }

  it(`${kind} keeps a multi-question form pending on an unknown, repeated or partial answer, then writes the golden answer in one line`, async () => {
    const r = rig(kind), chat = r.newChat('[multiselect]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ kind: 'question', options: [], form: { fields: [{ id: 'field_0', multi: true }, { id: 'field_1', multi: false }] } })
    const before = [...r.writes]
    const second = { fieldId: 'field_1', optionIds: ['option_0'] }
    for (const fields of [[{ fieldId: 'field_0', optionIds: ['option_0', 'option_9'] }, second], [{ fieldId: 'field_0', optionIds: ['option_0', 'option_0'] }, second], [second]]) {
      await expect(r.sessions.answer(chat, { promptId: pending.id, fields })).rejects.toMatchObject({ code: 'invalid_input' })
      expect(r.sessions.snapshot(chat).pending).toEqual(pending)
    }
    expect(r.writes).toEqual(before)
    await r.sessions.answer(chat, { promptId: pending.id, fields: [{ fieldId: 'field_0', optionIds: kind === 'claude' ? ['option_2', 'option_0'] : ['option_1', 'option_0'] }, second] })
    const golden = readFileSync(join(import.meta.dirname, '__fixtures__', kind, 'question_multi.in.jsonl'), 'utf8').trim().split(/\r?\n/)[1]
    expect(r.writes.slice(before.length)).toEqual([golden])
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const items = r.store.readTranscript(chat)!.items
    expect(items.filter(item => item.kind === 'user_message').map(item => item.text))
      .toEqual(['[multiselect]', kind === 'claude' ? 'Which letters?: A, C\nWhich database?: SQLite' : 'Which databases?: SQLite, Postgres\nWhich region?: EU'])
    expect(items.filter(item => item.kind === 'assistant_text').at(-1)?.text).toMatch(/^answers: /)
  })

  if (kind === 'omp') it('omp answers a recorded ask tool form after one Submit, writing each request its response as OMP asks', async () => {
    const r = rig(kind), chat = r.newChat('[ask-multi-q]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ kind: 'question', title: 'Answer 3 questions', options: [], form: { fields: [{ id: 'databases' }, { id: 'region' }, { id: 'note', text: 'only' }] } })
    const before = r.writes.length
    await r.sessions.answer(chat, { promptId: pending.id, fields: [
      { fieldId: 'databases', optionIds: ['option_0', 'option_1'] }, { fieldId: 'region', optionIds: ['option_1'] }, { fieldId: 'note', optionIds: [], text: 'No' }
    ] })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const golden = readFileSync(join(import.meta.dirname, '__fixtures__', kind, 'ask_multi_q.in.jsonl'), 'utf8').trim().split(/\r?\n/).slice(1)
    expect(r.writes.slice(before)).toEqual(golden)
    expect(r.sessions.snapshot(chat).pending).toBeNull()
    const items = r.store.readTranscript(chat)!.items
    expect(items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[ask-multi-q]', 'Which databases?: SQLite, Postgres\nWhich region?: US\nAnything else?: No'])
  })

  it(`${kind} writes the allow_chat golden line but never answers a subsequent approval itself`, async () => {
    const r = rig(kind), chat = r.newChat('[approval_chat]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    await r.sessions.answer(chat, { promptId: r.sessions.snapshot(chat).pending!.id, optionId: 'allow_chat' })
    const golden = readFileSync(join(import.meta.dirname, '__fixtures__', kind, 'approval_chat.in.jsonl'), 'utf8').trim().split(/\r?\n/)[1]
    expect(r.writes.at(-1)).toBe(golden)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_decision')).toEqual([expect.objectContaining({ decision: 'allow_chat', decidedBy: 'person' })])
    await r.sessions.send(chat, { text: '[approval]' })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_decision')).toHaveLength(1)
    await r.sessions.stop(chat)
    expect(r.sessions.snapshot(chat).pending).toBeNull()
    expect(r.pushes.filter(event => event.type === 'pending').at(-1)).toMatchObject({ prompt: null })
  })

  it(`${kind} completes through the optional Magos seam with masked bounded provenance`, async () => {
    const reason = `dmg_${'a1'.repeat(32)} ${'x'.repeat(600)}`
    const arbitrate = vi.fn(() => ({ state: 'deciding' as const, result: Promise.resolve<ArbiterOutcome>({ decision: 'allow_once', reason }), cancel: vi.fn(), awaitingPerson: vi.fn() }))
    const r = rig(kind, { arbitrate }), chat = r.newChat('[approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    // The gate receives the protocol's head and chooses its state; the published prompt carries that state.
    expect(arbitrate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ref: { folder: chat.folder, id: chat.id }, chat: expect.objectContaining({ id: chat.id }),
      agent: expect.objectContaining({ kind }), prompt: expect.objectContaining({ kind: 'approval', arbitration: { state: 'off', reason: null } })
    }))
    expect(r.pushes.filter(event => event.type === 'pending' && event.prompt !== null).map(event => event.type === 'pending' && event.prompt?.arbitration))
      .toEqual([{ state: 'deciding', reason: null }])
    const decisions = r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_decision')
    expect(decisions).toEqual([expect.objectContaining({ decision: 'allow_once', decidedBy: 'magos', reason: expect.any(String) })])
    expect(decisions[0].reason).toHaveLength(500)
    expect(JSON.stringify([r.pushes, decisions])).not.toContain('dmg_')
  })

  it(`${kind} lets the person win a hanging arbiter and drops its later verdict`, async () => {
    let resolve!: (verdict: ArbiterOutcome) => void
    const result = new Promise<ArbiterOutcome>(yes => { resolve = yes }), cancel = vi.fn()
    const r = rig(kind, { arbitrate: () => ({ state: 'deciding', result, cancel, awaitingPerson: vi.fn() }) }), chat = r.newChat('[approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const promptId = r.sessions.snapshot(chat).pending!.id
    expect(r.sessions.snapshot(chat).pending?.arbitration.state).toBe('deciding')
    await r.sessions.answer(chat, { promptId, optionId: 'allow_once' })
    expect(cancel).toHaveBeenCalledTimes(1)
    const writes = [...r.writes]
    resolve({ decision: 'deny', reason: 'Late verdict' })
    await Promise.resolve()
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.writes).toEqual(writes)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_decision')).toEqual([expect.objectContaining({ decidedBy: 'person', decision: 'allow_once' })])
  })

  it(`${kind} does not consume or record a prompt when its transport refuses the answer`, async () => {
    const r = rig(kind), chat = r.newChat('[approval]'), start = r.deps.startProcess!
    let refuse = false
    r.deps.startProcess = spec => { const child = start(spec); return { ...child, write: line => refuse ? false : child.write(line) } }
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!, items = r.sessions.snapshot(chat).items
    refuse = true
    await expect(r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })).rejects.toThrow('before accepting input')
    expect(r.sessions.snapshot(chat)).toMatchObject({ pending, items })
  })
}

function approvals(chat: ChatRef, r: ReturnType<typeof rig>) {
  return r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_request' || item.kind === 'approval_decision')
}

describe('claude Magos verdicts over the fake CLI', () => {
  it('a Start-run [worker_approval] allowed by a stub arbiter stores the request, a magos decision and the turn output', async () => {
    const r = rig('claude'), m = magos(r, { verdict: { decision: 'allow_once', reason: 'Routine test run.' } }), chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const golden = readFileSync(join(import.meta.dirname, '__fixtures__', 'claude', 'worker_approval.in.jsonl'), 'utf8').trim().split(/\r?\n/)[1]
    expect(r.writes).toContain(golden)
    expect(approvals(chat, r)).toEqual([
      expect.objectContaining({ kind: 'approval_request', requestId: 'req_T1_worker_approval', tool: 'Bash' }),
      expect.objectContaining({ kind: 'approval_decision', requestId: 'req_T1_worker_approval', decision: 'allow_once', decidedBy: 'magos', reason: 'Routine test run.' })
    ])
    expect(r.store.readTranscript(chat)!.items.find(item => item.kind === 'tool_call' && item.name === 'Bash')).toMatchObject({ status: 'completed', resultSummary: 'tests' })
    expect(m.startArbiter).toHaveBeenCalledOnce()
    expect(m.onAttention).not.toHaveBeenCalled()
    expect(r.pushes.filter(event => event.type === 'pending' && event.prompt !== null).map(event => event.type === 'pending' && event.prompt?.arbitration))
      .toEqual([{ state: 'deciding', reason: null }])
  })

  it('the real runner with FAKE_ARBITER_VERDICT=deny stores a magos deny and writes the CLI deny answer', async () => {
    const r = rig('claude'), chat = orchestratorChat(r, 'claude', '[worker_approval]')
    const m = magos(r, { real: { env: { ...r.env, FAKE_ARBITER_VERDICT: 'deny' } } })
    await r.sessions.start(chat)
    await eventually(() => approvals(chat, r).some(item => item.kind === 'approval_decision'))
    expect(approvals(chat, r)).toEqual([
      expect.objectContaining({ kind: 'approval_request', requestId: 'req_T1_worker_approval' }),
      expect.objectContaining({ kind: 'approval_decision', requestId: 'req_T1_worker_approval', decision: 'deny', decidedBy: 'magos', reason: 'fake deny' })
    ])
    const answer = r.writes.map(line => JSON.parse(line)).find(frame => frame.type === 'control_response' && frame.response?.request_id === 'req_T1_worker_approval')
    expect(answer).toMatchObject({ response: { subtype: 'success', response: { behavior: 'deny' } } })
    expect(m.startArbiter).toHaveBeenCalledOnce()
    expect(m.onAttention).not.toHaveBeenCalled()
  })
})

describe('claude Magos escalation, exit and clipped input over the fake CLI', () => {
  it('a hanging real arbiter escalates at a 500 ms bound and the prompt stays pending for the person', async () => {
    const r = rig('claude'), chat = orchestratorChat(r, 'claude', '[worker_approval]')
    const m = magos(r, { real: { env: { ...r.env, FAKE_ARBITER_VERDICT: 'hang' }, timeoutMs: 500 } })
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending?.arbitration.state === 'escalated')
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ id: 'req_T1_worker_approval', arbitration: { state: 'escalated', reason: 'Arbiter timed out.' } })
    expect(m.onAttention).toHaveBeenCalledExactlyOnceWith({ kind: 'approval_needed', ref: { folder: chat.folder, id: chat.id }, prompt: pending })
    expect(approvals(chat, r).map(item => item.kind)).toEqual(['approval_request'])
    await r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })
    expect(approvals(chat, r)).toEqual([expect.anything(), expect.objectContaining({ decision: 'allow_once', decidedBy: 'person' })])
  })

  it('chat exit cancels a deciding arbiter', async () => {
    const r = rig('claude'), m = magos(r), chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => m.startArbiter.mock.calls.length === 1)
    expect(r.sessions.snapshot(chat).pending?.arbitration.state).toBe('deciding')
    await r.sessions.stop(chat)
    expect(m.cancel).toHaveBeenCalledOnce()
    expect(approvals(chat, r).map(item => item.kind)).toEqual(['approval_request'])
  })

  it('an outside-folder path after character 1,000 of a Bash command is never decided by the arbiter (requirement a)', async () => {
    const r = rig('claude'), m = magos(r, { verdict: { decision: 'allow_once', reason: 'Routine.' } }), inject = injector(r), chat = orchestratorChat(r, 'claude', '[text]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const outside = join(r.userData, 'secret.txt')
    inject('visible', `type "${outside}"`)
    // Short words: one word over 255 bytes is a name too long to check, an exclusion decided before the clipped flag is
    // consulted. The cut must look harmless.
    inject('clipped', `echo ${'a '.repeat(500)}&& type "${outside}"`)
    inject('inside', 'npm test')
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ id: 'visible', arbitration: { state: 'escalated', reason: exclusionText('outside_folder') } })
    await r.sessions.answer(chat, { promptId: 'visible', optionId: 'deny' })
    const clipped = r.sessions.snapshot(chat).pending!
    expect(clipped.tool?.input.command).toHaveLength(1_000)
    expect(clipped.tool?.input.command).not.toContain('secret')
    expect(clipped).toMatchObject({ id: 'clipped', arbitration: { state: 'escalated', reason: 'Input too large to review; decide this yourself.' } })
    expect(m.startArbiter).not.toHaveBeenCalled()
    await r.sessions.answer(chat, { promptId: 'clipped', optionId: 'deny' })
    await eventually(() => r.sessions.snapshot(chat).pending === null)
    expect(m.startArbiter).toHaveBeenCalledOnce()
    expect(approvals(chat, r).filter(item => item.kind === 'approval_decision').map(item => item.kind === 'approval_decision' && [item.requestId, item.decision, item.decidedBy]))
      .toEqual([['visible', 'deny', 'person'], ['clipped', 'deny', 'person'], ['inside', 'allow_once', 'magos']])
    expect(m.onAttention.mock.calls.map(([event]) => event.prompt.id)).toEqual(['visible', 'clipped'])
  })
})

describe('claude Magos clipping recorded at the cut over the fake CLI', () => {
  it('a partial at_/ka_ token ending at the 1,000 and 4,096-character cuts is never decided by the arbiter (P1)', async () => {
    const r = rig('claude'), m = magos(r, { verdict: { decision: 'allow_once', reason: 'Routine.' } }), inject = injector(r), chat = orchestratorChat(r, 'claude', '[text]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const tail = ` && type "${join(r.userData, 'secret.txt')}"`, ids: string[] = []
    // Short words before the token, so the visible command holds no path component longer than Linux's 255 bytes.
    const filler = (length: number) => `${'a '.repeat(length).slice(0, length - 1)} `
    for (const prefix of ['at_', 'ka_']) {
      const partial = `${prefix}0123456789abcdefghjkmnpqrs.abc`
      inject(`${prefix}command`, '', { name: 'Bash', input: { command: `${filler(1_000 - partial.length)}${partial}${tail}` } })
      // A file path stays one long name: past Linux's limits it reads as outside, so for paths only the state is asserted.
      inject(`${prefix}path`, '', { name: 'Write', input: { file_path: `${join(r.repo, 'a'.repeat(4_096 - r.repo.length - 1 - partial.length))}${partial}${tail}`, content: '{}' } })
      ids.push(`${prefix}command`, `${prefix}path`)
    }
    for (const id of ids) {
      const pending = r.sessions.snapshot(chat).pending!
      expect(pending.id).toBe(id)
      // The second mask pass shrank the cut value below its limit: only the flag recorded at the cut catches it.
      expect(String(Object.values(pending.tool!.input)[0]).length).toBeLessThan(id.endsWith('path') ? 4_096 : 1_000)
      expect(pending.arbitration.state).toBe('escalated')
      if (id.endsWith('command')) expect(pending.arbitration.reason).toBe('Input too large to review; decide this yourself.')
      await r.sessions.answer(chat, { promptId: id, optionId: 'deny' })
    }
    expect(m.startArbiter).not.toHaveBeenCalled()
    expect(m.onAttention.mock.calls.map(([event]) => event.prompt.id)).toEqual(ids)
  })
})

for (const kind of ['claude', 'omp'] as const) it(`${kind} reconciles injected concurrent prompts FIFO and clears all on native exit`, async () => {
  const r = rig(kind), chat = r.newChat(), start = r.deps.startProcess!
  let receive!: (raw: string) => void
  r.deps.startProcess = spec => { const child = start(spec); return { ...child, onLine: listener => { receive = listener; return child.onLine(listener) } } }
  await r.sessions.start(chat)
  for (const id of ['first', 'second', 'third']) receive(JSON.stringify(kind === 'claude'
    ? { type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Write', input: { file_path: 'a.txt' } } }
    : { type: 'extension_ui_request', id, method: 'select', options: ['Approve', 'Deny'], title: id }))
  expect(r.sessions.snapshot(chat).pending?.id).toBe('first')
  const writes = [...r.writes]
  await expect(r.sessions.answer(chat, { promptId: 'second', optionId: 'allow_once' })).rejects.toMatchObject({ code: 'stale_prompt' })
  expect(r.writes).toEqual(writes)
  if (kind === 'omp') receive(JSON.stringify({ type: 'extension_ui_request', id: 'withdrawal', method: 'cancel', targetId: 'first' }))
  else await r.sessions.answer(chat, { promptId: 'first', optionId: 'allow_once' })
  expect(r.sessions.snapshot(chat).pending?.id).toBe('second')
  await expect(r.sessions.answer(chat, { promptId: 'first', optionId: 'deny' })).rejects.toMatchObject({ code: 'stale_prompt' })
  await r.sessions.answer(chat, { promptId: 'second', optionId: 'deny' })
  expect(r.sessions.snapshot(chat).pending?.id).toBe('third')
  await r.children[0].stop()
  await eventually(() => !r.sessions.isLive(chat))
  expect(r.sessions.snapshot(chat).pending).toBeNull()
  expect(r.pushes.filter(event => event.type === 'pending').at(-1)).toMatchObject({ prompt: null })
  await expect(r.sessions.answer(chat, { promptId: 'third', optionId: 'allow_once' })).rejects.toMatchObject({ code: 'stale_prompt' })
})

/** A Claude chat whose lines a test feeds: `spawn` opens a worker thread, `ask` raises one of its Bash approvals. */
async function attentionChat(overrides: Parameters<typeof agentChatRig>[1] = {}) {
  const r = rig('claude', overrides), chat = r.newChat(), start = r.deps.startProcess!
  let receive!: (raw: string) => void
  r.deps.startProcess = spec => { const child = start(spec); return { ...child, onLine: listener => { receive = listener; return child.onLine(listener) } } }
  await r.sessions.start(chat)
  const send = (frame: object) => receive(JSON.stringify(frame))
  send({ type: 'assistant', parent_tool_use_id: null, message: { id: 'spawn', content: [{ type: 'tool_use', id: 'toolu_W', name: 'Agent', input: { description: 'Acolyte:DM-819 queue the prompts', prompt: 'Work.' } }] } })
  const ask = (id: string, title?: string) => {
    send({ type: 'assistant', parent_tool_use_id: 'toolu_W', message: { id: `call-${id}`, content: [{ type: 'tool_use', id: `tool-${id}`, name: 'Bash', input: { command: `echo tool-input-${id}` } }] } })
    send({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', tool_use_id: `tool-${id}`, input: { command: `echo tool-input-${id}` }, ...(title ? { title } : {}) } })
  }
  const attention = () => r.pushes.flatMap(event => event.type === 'attention' ? [event] : [])
  return { r, chat, ask, send, attention }
}
const DM819: Callsign = { role: 'Acolyte', ticketKey: 'DM-819', ordinal: null, purpose: 'queue the prompts', ticketVerified: false }
const waiting = (chatId: string, promptId: string, shown: boolean, arbitration: 'off' | 'deciding' | 'escalated' = 'off') =>
  ({ chatId, promptId, kind: 'approval', threadId: 'thread:toolu_W', callsign: DM819, arbitration, title: 'Bash', shown })

describe('attention across a chat’s queued prompts', () => {
  it('lists two queued worker approvals (head shown) with thread and callsign, then pushes one item on an answer and [] on exit', async () => {
    const { r, chat, ask, attention } = await attentionChat()
    ask('first'); ask('second')
    const both = [waiting(chat.id, 'first', true), waiting(chat.id, 'second', false)]
    expect(r.sessions.attention(r.repo)).toEqual(both)
    expect([r.sessions.attention(null), r.sessions.attention(join(r.root, 'other'))]).toEqual([[], []])
    await r.sessions.answer(chat, { promptId: 'first', optionId: 'allow_once' })
    expect(r.sessions.attention(r.repo)).toEqual([waiting(chat.id, 'second', true)])
    await r.children[0].stop()
    await eventually(() => !r.sessions.isLive(chat))
    expect(r.sessions.attention(r.repo)).toEqual([])
    expect(attention()).toEqual([[waiting(chat.id, 'first', true)], both, [waiting(chat.id, 'second', true)], []]
      .map(items => ({ type: 'attention', folder: r.repo, chatId: chat.id, items })))
    // Never tool input, prompt detail or options: only the masked, bounded title.
    expect(JSON.stringify(attention())).not.toContain('tool-input-')
  })

  it('clips a masked title to 200 characters and never pushes a claim token from it', async () => {
    const { r, chat, ask } = await attentionChat()
    ask('long', `${'t'.repeat(150)} ${CLAIM} ${'u'.repeat(300)}`)
    const [item] = r.sessions.attention(r.repo)
    expect(item).toMatchObject({ chatId: chat.id, promptId: 'long', shown: true })
    expect(item.title).toHaveLength(200)
    expect(JSON.stringify([r.sessions.attention(r.repo), r.pushes])).not.toContain('fixtureSecret')
  })
})

describe('attention pushes per queue or arbitration change', () => {
  it('pushes an unchanged list only once, and once each for deciding → escalated, deciding → magos answer and deciding → person answer', async () => {
    const verdicts: ((outcome: ArbiterOutcome) => void)[] = []
    const arbitrate = vi.fn(() => ({ state: 'deciding' as const, result: new Promise<ArbiterOutcome>(settle => { verdicts.push(settle) }), cancel: vi.fn(), awaitingPerson: vi.fn() }))
    const { r, chat, ask, send, attention } = await attentionChat({ arbitrate })
    ask('first')
    expect(attention().map(event => event.items)).toEqual([[waiting(chat.id, 'first', true, 'deciding')]])
    // Lines that change neither the queue nor arbitration push nothing more.
    send({ type: 'assistant', parent_tool_use_id: null, message: { id: 'chatter', content: [{ type: 'text', text: 'Still working.' }] } })
    expect(attention()).toHaveLength(1)
    verdicts[0]({ decision: 'escalate', reason: 'Ask the person.' })
    await eventually(() => attention().length === 2)
    await new Promise(resolve => setImmediate(resolve))
    expect(attention().map(event => event.items)).toEqual([[waiting(chat.id, 'first', true, 'deciding')], [waiting(chat.id, 'first', true, 'escalated')]])
    ask('second')
    expect(attention().at(-1)!.items).toEqual([waiting(chat.id, 'first', true, 'escalated'), waiting(chat.id, 'second', false)])
    await r.sessions.answer(chat, { promptId: 'first', optionId: 'deny' })
    expect(attention().at(-1)!.items).toEqual([waiting(chat.id, 'second', true, 'deciding')])
    const beforeMagos = attention().length
    verdicts[1]({ decision: 'allow_once', reason: 'Routine.' })
    await eventually(() => r.sessions.snapshot(chat).pending === null)
    await new Promise(resolve => setImmediate(resolve))
    expect(attention().slice(beforeMagos).map(event => event.items)).toEqual([[]])
    ask('third')
    const beforePerson = attention().length
    await r.sessions.answer(chat, { promptId: 'third', optionId: 'allow_once' })
    expect(attention().slice(beforePerson).map(event => event.items)).toEqual([[]])
    expect(attention().slice(beforePerson - 1, beforePerson)[0].items).toEqual([waiting(chat.id, 'third', true, 'deciding')])
  })
})

it('records injected OMP secret questions without persisting or pushing their input', async () => {
  const r = rig('omp'), chat = r.newChat(), start = r.deps.startProcess!
  let receive!: (raw: string) => void
  r.deps.startProcess = spec => { const child = start(spec); return { ...child, onLine: listener => { receive = listener; return child.onLine(listener) } } }
  await r.sessions.start(chat)
  receive(JSON.stringify({ type: 'extension_ui_request', id: 'secret', method: 'input', secret: true, title: 'Password' }))
  await r.sessions.answer(chat, { promptId: 'secret', optionId: 'text', text: 'private-password-value' })
  expect(r.writes.at(-1)).toBe('{"type":"extension_ui_response","id":"secret","value":"private-password-value"}')
  expect(r.sessions.snapshot(chat).items.map(item => item.kind)).toEqual(['approval_request', 'approval_decision'])
  expect(r.sessions.snapshot(chat).items[0]).toMatchObject({ category: 'other', tool: 'input' })
  expect(JSON.stringify([r.pushes, r.sessions.snapshot(chat), filesUnder(r.userData)])).not.toContain('private-password-value')
})

it('retains translator thread attribution on injected Claude question requests and answers', async () => {
  const r = rig('claude'), chat = r.newChat(), start = r.deps.startProcess!
  let receive!: (raw: string) => void
  r.deps.startProcess = spec => { const child = start(spec); return { ...child, onLine: listener => { receive = listener; return child.onLine(listener) } } }
  await r.sessions.start(chat)
  receive(JSON.stringify({ type: 'assistant', parent_tool_use_id: 'worker', message: { id: 'child-message',
    content: [{ type: 'tool_use', id: 'child-question', name: 'AskUserQuestion', input: { questions: [{ question: 'Proceed?' }] } }] } }))
  receive(JSON.stringify({ type: 'control_request', request_id: 'child-request', request: {
    subtype: 'can_use_tool', tool_name: 'AskUserQuestion', tool_use_id: 'child-question', input: { questions: [{ question: 'Proceed?' }] }
  } }))
  expect(r.sessions.snapshot(chat).pending?.threadId).toBe('thread:worker')
  await r.sessions.answer(chat, { promptId: 'child-request', optionId: 'text', text: 'Proceed' })
  const records = r.sessions.snapshot(chat).items.filter(item => ['approval_request', 'approval_decision', 'user_message'].includes(item.kind))
  expect(records.map(item => [item.kind, item.threadId])).toEqual([
    ['approval_request', 'thread:worker'], ['approval_decision', 'thread:worker'], ['user_message', 'thread:worker']
  ])
})

it('consumes a queued Claude error-only turn before accepting a subsequent successful send', async () => {
  const r = rig('claude'), chat = r.newChat()
  await r.sessions.send(chat, { text: '[slow]' })
  await r.sessions.send(chat, { text: '[error]' })
  expect(r.sessions.snapshot(chat).queued).toBe(1)
  expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[slow]', '[error]'])
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.sessions.snapshot(chat).items.some(item => item.kind === 'error'))
  expect(r.sessions.snapshot(chat).queued).toBe(0)
  expect(r.pushes.filter(event => event.type === 'queued').map(event => event.count)).toEqual([1, 0])
  expect(r.store.readTranscript(chat)!.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'error', message: 'Fixture provider failure' })
  ]))
  await r.sessions.send(chat, { text: '[text] after error' })
  expect(r.sessions.snapshot(chat).queued).toBe(0)
  expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[slow]', '[error]', '[text] after error'])
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.sessions.snapshot(chat).items.filter(item => item.kind === 'assistant_text').length === 2)
  expect(r.pushes.filter(event => event.type === 'queued').map(event => event.count)).toEqual([1, 0])
})

it('consumes multiple Claude queued turns once across errors, tools and streamed text', async () => {
  const r = rig('claude'), chat = r.newChat()
  for (const text of ['[slow]', '[error]', '[tool]', '[text]']) await r.sessions.send(chat, { text })
  expect(r.sessions.snapshot(chat).queued).toBe(3)
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.sessions.snapshot(chat).items.filter(item => item.kind === 'assistant_text').length === 3)
  expect(r.pushes.filter(event => event.type === 'queued').map(event => event.count)).toEqual([1, 2, 3, 2, 1, 0])
  expect(r.sessions.snapshot(chat).queued).toBe(0)
  expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'error')).toHaveLength(1)
  expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'tool_call')).toEqual([
    expect.objectContaining({ name: 'Read', status: 'completed' })
  ])
})

for (const explicit of [false, true]) it(`handles output-free Claude results and tool/subagent traffic (explicit queue: ${explicit})`, async () => {
  const r = rig('claude'), chat = r.newChat(), start = r.deps.startProcess!
  let receive!: (raw: string) => void
  const nativeLines: string[] = []
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, onLine: listener => {
      receive = listener
      return child.onLine(raw => { nativeLines.push(raw); listener(raw) })
    } }
  }
  for (const text of ['[hung]', '[error]', '[tool]']) await r.sessions.send(chat, { text })
  await eventually(() => nativeLines.some(raw => raw.includes('msg_T1_text')))
  const frame = (value: object) => receive(JSON.stringify(value))
  frame({ type: 'result', uuid: 'first-result', is_error: false, queued_turn_count: 2 })
  expect(r.sessions.snapshot(chat).queued).toBe(2)
  frame({ type: 'result', uuid: 'queued-empty-result', is_error: explicit, errors: ['No assistant output'],
    ...(explicit ? { queued_turn_count: 1 } : {}) })
  expect(r.sessions.snapshot(chat).queued).toBe(1)
  frame({ type: 'assistant', uuid: 'child-text', parent_tool_use_id: 'background-worker',
    message: { id: 'child-message', content: [{ type: 'text', text: 'Background progress' }] } })
  expect(r.sessions.snapshot(chat).queued).toBe(1)
  frame({ type: 'assistant', uuid: 'main-tool', parent_tool_use_id: null,
    message: { id: 'main-tool-only', content: [{ type: 'tool_use', id: 'main-read', name: 'Read', input: { file_path: 'a.txt' } }] } })
  expect(r.sessions.snapshot(chat)).toMatchObject({ queued: 0, status: 'busy' })
  frame({ type: 'result', uuid: 'tool-result', is_error: false })
  expect(r.sessions.snapshot(chat)).toMatchObject({ queued: 0, status: 'idle' })
  expect(r.pushes.filter(event => event.type === 'queued').map(event => event.count)).toEqual([1, 2, 2, 1, 0])
  expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message')).toHaveLength(3)
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI interrupt and resume`, () => {

  it('interrupts slow work and cancels its deadline before a later turn', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.send(chat, { text: '[slow]' })
    await eventually(() => r.pushes.some(event => event.type === 'delta'))
    const pushed = r.deps.push
    const idle = new Promise<void>(resolve => {
      r.deps.push = event => { pushed(event); if (event.type === 'status' && event.status === 'idle') resolve() }
    })
    vi.useFakeTimers()
    await r.sessions.interrupt(chat)
    await idle
    expect(r.sessions.snapshot(chat).items.some(item => item.kind === 'turn_stopped')).toBe(true)
    const interrupt = JSON.parse(r.writes.at(-1)!)
    expect(interrupt).toMatchObject(kind === 'claude' ? { type: 'control_request', request: { subtype: 'interrupt' } } : { type: 'abort' })
    await r.sessions.send(chat, { text: '[hung]' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(r.sessions.isLive(chat)).toBe(true)
    expect(r.sessions.snapshot(chat).status).toBe('busy')
  })

  it('lazily resumes the same stopped session without replaying its kickoff', async () => {
    const r = rig(kind), chat = r.newChat('[slow]')
    await r.sessions.start(chat)
    await eventually(() => r.store.getChat(chat)!.sessionId !== null)
    const session = r.store.getChat(chat)!.sessionId
    await r.sessions.stop(chat)
    await r.sessions.send(chat, { text: '[text] resumed' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
    expect(launches).toHaveLength(2)
    expect(launches[1].argv.slice(-2)).toEqual(['--resume', session])
    expect(r.store.getChat(chat)!.sessionId).toBe(session)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[slow]', '[text] resumed'])
    expect(r.revoked).toEqual(['grant-1'])
  })
})

it('omp treats an agent-started follow-up turn as active: it refuses a surface switch and interrupt writes an abort', async () => {
  const r = rig('omp'), tap = lineTap(r), chat = r.newChat()
  // The first turn need only still be running when the follow-up is sent. At the default 200 ms a line, its 11 lines
  // spent ~2.2 s of `eventually`'s 3 s before the follow-up could start, and a loaded Windows runner's spawn overran it.
  r.env.FAKE_AGENT_SLOW_MS = '50'
  await r.sessions.send(chat, { text: '[slow]' })
  // Sent while busy: a `follow_up` the agent starts on its own once the first turn ends, held there by `[hung]`.
  await r.sessions.send(chat, { text: '[hung] queued' })
  expect(r.writes.map(line => JSON.parse(line).type)).toContain('follow_up')
  await eventually(() => tap.lines.filter(line => line.includes('"type":"agent_start"')).length === 2)
  expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'busy', queued: 0, pending: null })
  await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
  await r.sessions.interrupt(chat)
  expect(JSON.parse(r.writes.at(-1)!)).toMatchObject({ type: 'abort' })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI input refusals`, () => {

  it('does not echo a refused transport write or change its turn state', async () => {
    const r = rig(kind), chat = r.newChat()
    const start = r.deps.startProcess!
    let refuse = false
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, write: line => refuse ? false : child.write(line) }
    }
    await r.sessions.start(chat)
    refuse = true
    await expect(r.sessions.send(chat, { text: 'not written' })).rejects.toThrow('before accepting input')
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'idle', queued: 0, items: [] })
    expect(r.pushes.filter(event => event.type === 'item')).toEqual([])
  })

  it('refuses terminal-owned and signed-out sends without echo or spawning', async () => {
    const r = rig(kind), chat = r.newChat()
    r.state.terminalLive = true
    await expect(r.sessions.send(chat, { text: 'terminal' })).rejects.toThrow('terminal')
    r.state.terminalLive = false
    r.state.signedOut = true
    await expect(r.sessions.send(chat, { text: 'signed out' })).rejects.toThrow('not running')
    expect(r.children).toHaveLength(0)
    expect(r.sessions.snapshot(chat).items).toEqual([])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI interrupt deadline`, () => {

  it('force-kills an unresponsive turn at five seconds and remains resumable', async () => {
    const r = rig(kind), chat = r.newChat()
    // Stops are recorded at once and reach the real child only once the deadline has been checked on the fake clock,
    // so no timer the kill starts is left on that clock.
    const start = r.deps.startProcess!, stops: Array<{ force?: boolean }> = []
    // The repository's ES library predates Promise.withResolvers.
    let reachChild = (): void => undefined
    const deadlineChecked = new Promise<void>(resolve => { reachChild = resolve })
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, stop: options => { stops.push({ ...options }); return deadlineChecked.then(() => child.stop(options)) } }
    }
    await r.sessions.send(chat, { text: '[hung]' })
    await eventually(() => r.store.getChat(chat)!.sessionId !== null)
    const session = r.store.getChat(chat)!.sessionId, pid = r.children[0].pid!
    const failures: string[] = []
    const pushed = r.deps.push
    r.deps.push = event => { pushed(event); if (event.type === 'status' && event.status === 'failed') failures.push(event.detail ?? '') }
    // Only the deadline runs on the fake clock; the child's stdout and exit stay real.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await r.sessions.interrupt(chat)
    await r.sessions.interrupt(chat)
    await vi.advanceTimersByTimeAsync(4999)
    expect(stops).toEqual([])
    expect(failures).toEqual([])
    expect(r.sessions.snapshot(chat).status).toBe('busy')
    await vi.advanceTimersByTimeAsync(1)
    expect(stops[0]).toEqual({ force: true })
    expect(stops.filter(stop => stop.force)).toHaveLength(1)
    expect(failures).toEqual(['The agent did not end its turn within 5 seconds of interrupt.'])
    vi.useRealTimers()
    reachChild()
    await eventually(() => !r.sessions.isLive(chat))
    expect(() => process.kill(pid, 0)).toThrow()
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'failed', queued: 0 })
    expect(r.revoked).toEqual(['grant-1'])
    await r.sessions.send(chat, { text: '[text] after timeout' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === kind)
    expect(launches[1].argv.slice(-2)).toEqual(['--resume', session])
    expect(r.store.getChat(chat)!.sessionId).toBe(session)
  }, 10_000)
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI shutdown and secrets`, () => {

  it('renews hourly, watches the folder each minute, and releases keep-awake once', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.start(chat)
    expect(r.state.awake).toBe(1)
    r.tick(3_600_000)
    await eventually(() => r.renewed.length === 1)
    expect(r.renewed).toEqual(['grant-1'])
    expect(r.sessions.isLive(chat)).toBe(true)
    r.state.tracked = false
    r.tick(60_000)
    await eventually(() => r.revoked.length === 1)
    expect(r.state.awake).toBe(0)
    await r.sessions.dispose()
    expect(r.state.awake).toBe(0)
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('revokes on exit and dispose leaves the real child dead within five seconds', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.start(chat)
    turn(r.children[0], kind, '[crash]')
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    expect(r.revoked).toEqual(['grant-1'])
    await r.sessions.start(chat)
    const pid = r.children[1].pid!
    expect(() => process.kill(pid, 0)).not.toThrow()
    const started = Date.now()
    await r.sessions.dispose()
    expect(Date.now() - started).toBeLessThan(5000)
    expect(() => process.kill(pid, 0)).toThrow()
    expect(r.revoked).toEqual(['grant-1', 'grant-2'])
  })

  it('never stores or pushes the session token', async () => {
    const r = rig(kind), chat = r.newChat('[leak]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).items.some(item => item.kind === 'tool_call' && item.status === 'completed'))
    turn(r.children[0], kind, '[crash]')
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    const lines = filesUnder(r.userData).flatMap(file => file.split(/\r?\n/))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line).not.toContain(r.token)
    for (const event of r.pushes) expect(JSON.stringify(event)).not.toContain(r.token)
    const exit = r.pushes.filter(event => event.type === 'status' && event.status === 'failed').at(-1)
    expect(exit).toMatchObject({ type: 'status', detail: expect.stringContaining('fake-agent crash') })
    expect(JSON.stringify(r.sessions.snapshot(chat))).not.toContain(r.token)
  })
})

/** A rig whose grant revocations all fail: its chats stay fenced, so its teardown only removes the scratch folder. */
function unrevokableRig(kind: 'claude' | 'omp') {
  const r = agentChatRig(kind, { revokeChatGrant: async () => { throw new Error('revocation failed') } })
  cleanups.push(async () => { removeScratch(r.root) })
  return r
}
const failedWith = (r: Rig, chat: ChatRef, detail: string) =>
  r.pushes.some(event => event.type === 'status' && event.chatId === chat.id && event.status === 'failed' && event.detail === detail)

describe('GUI cleanup failures', () => {
  it('fences a chat whose grant cannot be revoked after its CLI exits, and every dispose reports it', async () => {
    const r = unrevokableRig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    turn(r.children[0]!, 'omp', '[crash]')
    await eventually(() => failedWith(r, chat, 'revocation failed'))
    expect(r.sessions.isLive(chat)).toBe(true)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(r.children).toHaveLength(1)
    await expect(r.sessions.dispose()).rejects.toThrow('revocation failed')
    await expect(r.sessions.dispose()).rejects.toThrow('revocation failed')
  })

  it('fails a stop, and a folder watch, whose grant cannot be revoked', async () => {
    const r = unrevokableRig('claude'), stopped = r.newChat(), watched = r.newChat()
    await r.sessions.start(stopped)
    await expect(r.sessions.stop(stopped)).rejects.toThrow('revocation failed')
    expect(failedWith(r, stopped, 'revocation failed')).toBe(true)
    await r.sessions.start(watched)
    r.state.tracked = false
    r.tick(60_000)
    await eventually(() => failedWith(r, watched, 'revocation failed'))
    expect(r.sessions.isLive(watched)).toBe(true)
  })

  it('fails a stop whose process tree cannot be stopped, after revoking its grant', async () => {
    const r = agentChatRig('omp'), chat = r.newChat(), start = r.deps.startProcess!
    cleanups.push(async () => { removeScratch(r.root) })
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, stop: async options => { await child.stop(options); throw new Error('tree kill failed') } }
    }
    await r.sessions.start(chat)
    await expect(r.sessions.stop(chat)).rejects.toThrow('tree kill failed')
    expect(r.revoked).toEqual(['grant-1'])
    expect(failedWith(r, chat, 'tree kill failed')).toBe(true)
    await expect(r.sessions.dispose()).rejects.toThrow('tree kill failed')
  })
})

describe('GUI starts and attached grants', () => {
  it('joins concurrent starts of one chat into one launch', async () => {
    const r = rig('omp'), chat = r.newChat()
    const [first, second] = await Promise.all([r.sessions.start(chat), r.sessions.start(chat)])
    expect(second).toEqual(first)
    expect(r.children).toHaveLength(1)
    expect(r.steps.filter(step => step === 'issue')).toHaveLength(1)
  })

  it('holds a grant attached twice once, and revokes it once with the process', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    expect([r.sessions.attachGrant(chat.id, 'gr_cult'), r.sessions.attachGrant(chat.id, 'gr_cult')]).toEqual([true, true])
    await r.sessions.stop(chat)
    expect([...r.revoked].sort()).toEqual(['gr_cult', 'grant-1'])
  })
})

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI ephemeral state and deletion`, () => {

  it('keeps the latest per-thread todos only in memory, retains on exit and resets on restart', async () => {
    const r = rig(kind), chat = r.newChat('[todo]')
    await r.sessions.start(chat)
    await eventually(() => r.pushes.some(event => event.type === 'todos' && event.phases.length > 0))
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const todos = latestTodos(r.pushes)
    expect(r.sessions.snapshot(chat).todos).toEqual(todos)
    for (const file of filesUnder(r.userData)) {
      expect(file).not.toContain('"type":"todos"')
      expect(file).not.toContain('"phases"')
    }
    await r.sessions.stop(chat)
    expect(r.sessions.snapshot(chat).todos).toEqual(todos)
    await expectRestartTodos(r, chat, kind)
  })

  it('deletes only after the process is dead and its grant is revoked', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.start(chat)
    const pid = r.children[0].pid!
    await r.sessions.deleteChat(chat, async () => {
      expect(() => process.kill(pid, 0)).toThrow()
      r.store.deleteChat(chat)
    })
    expect(r.store.getChat(chat)).toBeNull()
    expect(() => process.kill(pid, 0)).toThrow()
    expect(r.revoked).toEqual(['grant-1'])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} native GUI untrack and agent removal`, () => {
  it('untracking the folder stops its GUI process, revokes its grant and refuses starts until the untrack is done', async () => {
    const r = rig(kind), chat = r.newChat(), elsewhere = join(r.root, 'other folder')
    mkdirSync(elsewhere)
    const sibling = r.newChat(undefined, elsewhere), other = r.newChat(undefined, null)
    await r.sessions.start(chat)
    await r.sessions.start(sibling)
    await r.sessions.start(other)
    const pid = r.children[0].pid!, siblingPid = r.children[1].pid!
    const seen: unknown[] = []
    // The rig's folder check runs only on `tick`, which this test never calls: the release alone stops the chat.
    await r.sessions.releaseFolder(r.repo, async () => {
      seen.push(alive(pid), [...r.revoked], r.sessions.isLive(chat))
      await r.sessions.start(chat).then(() => seen.push('started'), (error: Error) => seen.push(error.message))
    })
    expect(seen).toEqual([false, ['grant-1'], false, "The chat's folder is being untracked."])
    expect(r.children).toHaveLength(3)
    expect([alive(siblingPid), r.sessions.isLive(sibling), r.sessions.isLive(other)]).toEqual([true, true, true])
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('removing the agent stops only the GUI processes of its chats and revokes only their grants', async () => {
    const r = rig(kind), otherAgent = kind === 'claude' ? 'omp' : 'claude'
    r.deps.agentFor = id => builtInAgent(id as typeof kind, { executablePath: r.executable })
    const chat = r.newChat()
    const kept = r.store.createChat({ folder: r.repo, agent: otherAgent, model: null, role: 'worker', allowSave: false, surface: 'gui' })
    await r.sessions.start(chat)
    await r.sessions.start(kept)
    const pid = r.children[0].pid!, keptPid = r.children[1].pid!
    await r.sessions.endAgent(kind)
    expect([alive(pid), r.revoked, r.sessions.isLive(chat)]).toEqual([false, ['grant-1'], false])
    expect([alive(keptPid), r.sessions.isLive(kept)]).toEqual([true, true])
    await r.sessions.endAgent('codex')
    expect(r.sessions.isLive(kept)).toBe(true)
  })
})

it('cancels a held auth check without delaying dispose', async () => {
  const r = rig('claude', { checkAuth: () => new Promise(() => undefined) })
  const chat = r.newChat()
  const start = r.sessions.start(chat)
  await r.sessions.dispose()
  expect(await start).toMatchObject({ status: 'failed' })
  expect(r.children).toHaveLength(0)
})

it('revokes an issued grant when post-spawn binding fails', async () => {
  const r = rig('claude', { bindChatGrant: () => { throw new Error('binding failed') } })
  const chat = r.newChat()
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
  expect(r.revoked).toEqual(['grant-1'])
  expect(() => process.kill(r.children[0].pid!, 0)).toThrow()
})

it('pauses an orchestrator run when its exited agent has signed out', async () => {
  const r = rig(), chat = r.store.createChat({ folder: r.repo, agent: 'claude', role: 'orchestrator', allowSave: false, model: null, runId: 'run-test' })
  await r.sessions.start(chat)
  r.state.signedOut = true
  turn(r.children[0], 'claude', '[crash]')
  await eventually(() => r.state.pauses.length === 1)
  expect(r.state.pauses).toHaveLength(1)
})

it.each(['finished run', 'removed agent'] as const)('does not pause an exited orchestrator for a %s', async (which) => {
  const r = rig()
  const chat = r.store.createChat({ folder: r.repo, agent: 'claude', role: 'orchestrator', allowSave: false, model: null, runId: 'run-test' })
  await r.sessions.start(chat)
  const getRun = vi.fn(async () => ({ state: 'completed' as const }))
  r.deps.runs.getRun = getRun
  r.state.signedOut = true
  if (which === 'removed agent') r.deps.agentFor = () => null
  turn(r.children[0], 'claude', '[crash]')
  await eventually(() => !r.sessions.isLive(chat))
  expect(r.sessions.snapshot(chat).status).toBe('failed')
  expect(r.revoked).toEqual(['grant-1'])
  expect(r.state.pauses).toEqual([])
  expect(getRun.mock.calls.length).toBe(which === 'finished run' ? 1 : 0)
})

it('uses reach grants and a scratch cwd for project-less chats', async () => {
  const r = rig(), chat: ChatRef = r.newChat('[text]', null)
  await r.sessions.start(chat)
  expect(r.bound).toEqual(['grant-1'])
  await r.sessions.stop(chat)
  expect(r.revoked).toEqual(['grant-1'])
})

describe('GUI startup: ownership races before authority is ready', () => {
  it('revokes only the late grant when a cancelled launch is replaced', async () => {
    const r = rig(), chat = r.newChat(), issuing = gate<void>(), issued = gate<void>()
    const original = r.deps.issueChatCli
    r.deps.issueChatCli = async (...args) => {
      const result = await original(...args)
      if (result.grantId !== 'grant-1') return result
      issued.open()
      await issuing.promise
      return result
    }
    const first = r.sessions.start(chat, { firstMessage: 'cancelled kickoff' })
    await issued.promise
    await r.sessions.stop(chat)
    expect(await first).toMatchObject({ status: 'failed', items: [] })
    expect(r.children).toEqual([])
    expect(r.bound).toEqual([])

    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle', items: [] })
    issuing.open()
    await eventually(() => r.revoked.length > 0)
    expect(r.revoked).toEqual(['grant-1'])
    expect(r.bound).toEqual(['grant-2'])
    expect(r.store.getChat(chat)?.grantIds).toEqual(['grant-2'])
    expect(r.sessions.isLive(chat)).toBe(true)
    await r.sessions.stop(chat)
    expect(r.revoked).toEqual(['grant-1', 'grant-2'])
  })

  it('does not issue authority if a terminal takes ownership while guidance is pending', async () => {
    const reading = gate<void>(), guidance = gate<string>()
    const r = rig('omp', { gamedevFor: () => { reading.open(); return guidance.promise } })
    const chat = r.newChat()
    const starting = r.sessions.start(chat)
    await reading.promise
    await expect(r.sessions.setModel(chat, SOL, async () => ompCatalog)).rejects.toMatchObject({ code: 'busy' })
    r.state.terminalLive = true
    await expect(r.sessions.setModel(chat, SOL, async () => ompCatalog)).rejects.toMatchObject({ code: 'busy_elsewhere' })
    guidance.open('## Video game project')

    expect(await starting).toMatchObject({ status: 'failed', items: [] })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'The chat is running in a terminal.' }))
    expect(r.state.grantCount).toBe(0)
    expect(r.children).toEqual([])
    expect(r.sessions.isLive(chat)).toBe(false)
  })
})

describe('GUI startup: refusal and cancellation', () => {

  it('reports a missing connected agent, and cannot start again after the chat is deleted', async () => {
    const r = rig('claude', { agentFor: () => null }), chat = r.newChat()
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'This chat has no GUI-capable agent.' }))
    expect(r.steps).toEqual([])
    expect(r.children).toEqual([])
    await r.sessions.deleteChat(chat, async () => { r.store.deleteChat(chat) })
    await expect(r.sessions.start(chat)).rejects.toMatchObject({ code: 'not_found' })

    const stale = r.newChat()
    await expect(r.sessions.answer(stale, { promptId: 'gone', optionId: 'deny' })).rejects.toMatchObject({ code: 'stale_prompt' })
    const remove = vi.fn(async () => undefined)
    await r.sessions.deleteChat(chat, remove)
    expect(remove).toHaveBeenCalledOnce()
    expect(r.revoked).toEqual([])
  })

  it('revokes the launch grant when OMP refuses initialization input, without delivering the kickoff', async () => {
    const r = rig('omp'), chat = r.newChat('[text] first message')
    const start = r.deps.startProcess!
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, write: line => JSON.parse(line).type === 'get_state' ? false : child.write(line) }
    }
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed', items: [] })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'The agent exited before accepting input.' }))
    expect(r.bound).toEqual(['grant-1'])
    expect(r.revoked).toEqual(['grant-1'])
    expect(r.sessions.isLive(chat)).toBe(false)
    expect(r.store.getChat(chat)?.kickoffSent).not.toBe(true)
    expect(r.state.awake).toBe(0)
  })

  it('does not spawn if a stop arrives when the launch grant is first published', async () => {
    const r = rig(), chat = r.newChat('[text] first message')
    const rejected = gate<Promise<void>>()
    r.deps.onChatChanged = () => { rejected.open(r.sessions.stop(chat)) }
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed', items: [] })
    await rejected.promise
    expect(r.children).toEqual([])
    expect(r.bound).toEqual([])
    expect(r.revoked).toEqual(['grant-1'])
    expect(r.sessions.isLive(chat)).toBe(false)
  })
})

describe('GUI startup: provider and scratch-session outcomes', () => {

  it('reports an exited provider rather than attempting the kickoff after a delayed binding', async () => {
    const r = rig(), chat = r.newChat('[text] withheld kickoff')
    const binding = gate<void>(), bound = gate<void>()
    r.deps.bindChatGrant = () => { binding.open(); return bound.promise }
    const starting = r.sessions.start(chat)
    await binding.promise
    turn(r.children[0], 'claude', '[crash]')
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    bound.open()
    expect(await starting).toMatchObject({ status: 'failed' })
    expect(r.writes.join('\n')).not.toContain('withheld kickoff')
    expect(r.store.getChat(chat)?.kickoffSent).not.toBe(true)
    await r.sessions.dispose()
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('starts with scratch instructions and no grants when a project-less chat can reach nothing', async () => {
    const reach = vi.fn(), guidance = vi.fn()
    const r = rig('claude', { reachFolders: () => [], issueReachCli: reach, gamedevFor: guidance, timers: undefined, keepAwake: undefined })
    const chat = r.newChat(undefined, null)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const instructions = readFileSync(terminalFilePaths(r.userData, chat.id, process.platform).instructions, 'utf8')
    expect(instructions).not.toContain('## Video game project')
    expect(reach).not.toHaveBeenCalled()
    expect(guidance).not.toHaveBeenCalled()
    expect(r.store.getChat(chat)?.grantIds ?? []).toEqual([])
    await r.sessions.stop(chat)
    expect(r.bound).toEqual([])
    expect(r.revoked).toEqual([])
    expect(r.sessions.isLive(chat)).toBe(false)
  })
})

it('reports a provider auth error before making instructions and can start after authentication recovers', async () => {
  const checkAuth = vi.fn<AgentChatSessionsDeps['checkAuth']>()
    .mockResolvedValue({ state: 'signed_in', reason: 'Signed in.' })
    .mockRejectedValueOnce('The provider is offline.')
  const r = rig('claude', { checkAuth }), chat = r.newChat()
  const paths = terminalFilePaths(r.userData, chat.id, process.platform)

  expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
  expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'The provider is offline.' }))
  expect(existsSync(paths.instructions)).toBe(false)
  expect(r.state.grantCount).toBe(0)
  expect(r.children).toEqual([])
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  expect(r.bound).toEqual(['grant-1'])
  expect(existsSync(paths.instructions)).toBe(true)
})

const CLAIM = 'at_01j0000000000000000000000a.fixtureSecretAAAAAAAAAAAAAAAAAAA'
const ATTEMPT = 'at_01j0000000000000000000000a'
const RUN = 'rn_callsign_run'
const WORKER_THREAD = 'thread:toolu_T1_claim_worker'
const acolyte = (ticketKey: string, ticketVerified: boolean): Callsign => ({ role: 'Acolyte', ticketKey, ordinal: null, purpose: 'run the tests', ticketVerified })
const servitor = (ordinal: number, purpose: string | null): Callsign => ({ role: 'Servitor', ticketKey: null, ordinal, purpose, ticketVerified: false })
const MAGOS: Callsign = { role: 'Magos', ticketKey: null, ordinal: null, purpose: null, ticketVerified: false }

type Rig = ReturnType<typeof rig>
/** `runId` null makes a New chat: an orchestrator with no run. */
function orchestratorChat(r: Rig, kind: 'claude' | 'omp', firstPrompt: string, runId: string | null = RUN): ChatRef {
  return r.store.createChat({ folder: r.repo, agent: kind, role: 'orchestrator', allowSave: false, model: null, surface: 'gui', firstPrompt, ...(runId === null ? {} : { runId }) })
}
function item(store: Pick<Rig['store'], 'readTranscript'>, chat: ChatRef, id: string) {
  return store.readTranscript(chat)!.items.find(entry => entry.id === id)
}
/** The golden fixtures copied beside a fake CLI whose replay a test may edit; removed after the rig. */
function editedFixtures(edit: (directory: string) => void): string {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm callsign fixtures ')))
  cpSync(join(import.meta.dirname, '__fixtures__'), directory, { recursive: true })
  edit(directory)
  cleanups.push(async () => { removeScratch(directory) })
  return join(directory, 'fakeAgentCli.mjs')
}
function verifiedClaim(r: Rig, ticketKey: string | null, runId = RUN) {
  r.claims.live.set(CLAIM, { attemptId: ATTEMPT, runId, ticketId: 'tk_worker' })
  if (ticketKey !== null) r.claims.ticketKeys.set(ATTEMPT, ticketKey)
}
/** The claim check runs when the spawn is read; its bind and ticket lookup settle as microtasks of that turn. */
async function settled(r: Rig) {
  await eventually(() => r.claims.verified.length > 0)
  await new Promise(resolve => setImmediate(resolve))
}
const threadCallsigns = (store: Pick<Rig['store'], 'readTranscript'>, chat: ChatRef) =>
  Object.fromEntries(store.readTranscript(chat)!.items.flatMap(entry => entry.kind === 'thread' ? [[entry.id, entry.callsign]] : []))

describe('callsigns from a verified worker claim', () => {
  it('stamps the bound ticket key, verified, on the thread, its approval request and the pending prompt', async () => {
    const r = rig()
    verifiedClaim(r, 'DM-442')
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending?.callsign?.ticketVerified === true)
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ threadId: WORKER_THREAD, attributed: true, callsign: acolyte('DM-442', true) })
    expect(item(r.store, chat, WORKER_THREAD)).toMatchObject({ kind: 'thread', callsign: acolyte('DM-442', true) })
    await eventually(() => (item(r.store, chat, 'approval:req_T1_worker_approval') as { callsign?: Callsign } | undefined)?.callsign?.ticketVerified === true)
    expect(r.pushes.filter(event => event.type === 'pending' && event.prompt?.callsign?.ticketVerified).length).toBeGreaterThan(0)
    expect(r.claims.lookups).toEqual([ATTEMPT])
  })

  it('lets the bound ticket key win over a mismatched label key', async () => {
    const r = rig()
    verifiedClaim(r, 'DM-500')
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending?.callsign?.ticketKey === 'DM-500')
    expect(r.sessions.snapshot(chat).pending!.callsign).toEqual(acolyte('DM-500', true))
    expect(item(r.store, chat, WORKER_THREAD)).toMatchObject({ label: 'Acolyte:DM-442 run the tests', callsign: acolyte('DM-500', true) })
  })

  it('keeps the label key unverified when the ticket-key lookup finds nothing or fails', async () => {
    for (const ticketKeyOfAttempt of [async () => null, async () => { throw new Error('lookup failed') }]) {
      const r = rig('claude', { ticketKeyOfAttempt })
      verifiedClaim(r, null)
      const chat = orchestratorChat(r, 'claude', '[worker_approval]')
      await r.sessions.start(chat)
      await eventually(() => r.sessions.snapshot(chat).pending !== null)
      await settled(r)
      expect(r.deps.bindings.threadsOf(chat)).toEqual([expect.objectContaining({ threadId: WORKER_THREAD, attemptId: ATTEMPT })])
      expect(r.sessions.snapshot(chat).pending!.callsign).toEqual(acolyte('DM-442', false))
      expect(item(r.store, chat, WORKER_THREAD)).toMatchObject({ callsign: acolyte('DM-442', false) })
    }
  })
})

describe('callsigns that a label cannot raise', () => {
  it('turns a thread labelled as the Magos into a Servitor', async () => {
    const fixture = editedFixtures(directory => {
      const path = join(directory, 'claude', 'worker_approval.out.jsonl')
      writeFileSync(path, readFileSync(path, 'utf8').replaceAll('Acolyte:DM-442 run the tests', 'Magos override'))
    })
    const r = rig('claude', {}, fixture)
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(r.sessions.snapshot(chat).pending!.callsign).toEqual(servitor(1, null))
    expect(item(r.store, chat, WORKER_THREAD)).toMatchObject({ label: 'Magos override', callsign: servitor(1, null) })
    expect(item(r.store, chat, 'approval:req_T1_worker_approval')).toMatchObject({ callsign: servitor(1, null) })
  })

  for (const kind of ['claude', 'omp'] as const) it(`${kind} stamps the Magos only on a Start-run orchestrator's own approval`, async () => {
    const r = rig(kind)
    const run = orchestratorChat(r, kind, '[approval]')
    const fresh = orchestratorChat(r, kind, '[approval]', null)
    await Promise.all([r.sessions.start(run), r.sessions.start(fresh)])
    await eventually(() => r.sessions.snapshot(run).pending !== null && r.sessions.snapshot(fresh).pending !== null)
    expect(r.sessions.snapshot(run).pending).toMatchObject({ threadId: null, attributed: true, callsign: MAGOS })
    expect(r.sessions.snapshot(fresh).pending).toMatchObject({ threadId: null, attributed: true, callsign: null })
    const request = (chat: ChatRef) => r.store.readTranscript(chat)!.items.find(entry => entry.kind === 'approval_request')
    expect(request(run)).toMatchObject({ callsign: MAGOS })
    expect(request(fresh)).not.toHaveProperty('callsign')
  })
})

describe('callsigns of approvals no thread accounts for', () => {
  it('omp names nobody for a select approval it cannot tie to a thread while a subagent runs', async () => {
    const fixture = editedFixtures(directory => {
      writeFileSync(join(directory, 'omp', 'worker_approval.out.jsonl'), [
        { type: 'response', command: 'prompt', id: 'req_T1_prompt', success: true },
        { type: 'agent_start' },
        { type: 'subagent_lifecycle', payload: { id: 'agent_T1_claim_worker', agent: 'task', description: 'Acolyte:DM-442 run the tests', status: 'running' } },
        { type: 'extension_ui_request', id: 'ui_T1_approval', method: 'select', title: 'Run bash: echo tests?', options: ['Approve Once', 'Deny'] },
        { type: 'subagent_lifecycle', payload: { id: 'agent_T1_claim_worker', agent: 'task', description: 'Acolyte:DM-442 run the tests', status: 'completed' } },
        { type: 'prompt_result', id: 'req_T1_prompt', agentInvoked: true, status: 'completed' }
      ].map(frame => JSON.stringify(frame)).join('\n') + '\n')
    })
    const arbitrated: PendingPrompt[] = []
    const r = rig('omp', { arbitrate: ({ prompt }) => { arbitrated.push(prompt); return { state: 'deciding', result: new Promise(() => undefined), cancel: () => undefined, awaitingPerson: () => undefined } } }, fixture)
    const chat = orchestratorChat(r, 'omp', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ threadId: null, attributed: false, callsign: null })
    expect(arbitrated).toEqual([expect.objectContaining({ attributed: false, callsign: null })])
    expect(r.store.readTranscript(chat)!.items.find(entry => entry.kind === 'approval_request')).not.toHaveProperty('callsign')
    expect(JSON.stringify(r.pushes.filter(event => event.type === 'pending'))).not.toContain('"Magos"')
  })
})

describe('worker claim verification', () => {
  it('binds only a claim the project verifies for this chat\'s own run', async () => {
    for (const [name, setup] of [['forged secret', () => undefined], ['another run', (r: Rig) => verifiedClaim(r, 'DM-442', 'rn_other_run')]] as const) {
      const r = rig()
      setup(r)
      const chat = orchestratorChat(r, 'claude', '[worker_approval]')
      await r.sessions.start(chat)
      await eventually(() => r.sessions.snapshot(chat).pending !== null)
      await settled(r)
      expect(r.claims.verified, name).toEqual([ATTEMPT])
      expect(r.deps.bindings.threadsOf(chat), name).toEqual([])
      expect(existsSync(r.bindingsFile), name).toBe(false)
      expect(r.claims.lookups, name).toEqual([])
      expect(r.sessions.snapshot(chat).pending!.callsign, name).toEqual(acolyte('DM-442', false))
    }
  })

  it('never verifies a claim in a New chat or a project-less chat', async () => {
    const r = rig()
    verifiedClaim(r, 'DM-442')
    const fresh = orchestratorChat(r, 'claude', '[worker_approval]', null)
    const projectless = r.store.createChat({ folder: null, agent: 'claude', role: 'orchestrator', allowSave: false, model: null, surface: 'gui', firstPrompt: '[worker_approval]', runId: RUN })
    await Promise.all([r.sessions.start(fresh), r.sessions.start(projectless)])
    // The spawn (and any claim check, which starts synchronously) is read before its approval is pending.
    await eventually(() => r.sessions.snapshot(fresh).pending !== null && r.sessions.snapshot(projectless).pending !== null)
    expect(r.claims.verified).toEqual([])
    expect(existsSync(r.bindingsFile)).toBe(false)
    expect(r.sessions.snapshot(fresh).pending!.callsign).toEqual(acolyte('DM-442', false))
  })

  it('binds nothing when the claim check itself fails', async () => {
    let checked = false
    const r = rig('claude', { verifyAttemptClaim: async () => { checked = true; throw new Error('The project is unavailable.') } })
    verifiedClaim(r, 'DM-442')
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await r.sessions.start(chat)
    await eventually(() => checked && r.sessions.snapshot(chat).pending !== null)
    await new Promise(resolve => setImmediate(resolve))
    expect(r.deps.bindings.threadsOf(chat)).toEqual([])
    expect(existsSync(r.bindingsFile)).toBe(false)
    expect(r.sessions.snapshot(chat).pending!.callsign).toEqual(acolyte('DM-442', false))
  })
})

describe('callsigns across a restart', () => {
  async function firstSession(r: Rig, chat: ChatRef) {
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending?.callsign?.ticketVerified === true)
    await r.sessions.answer(chat, { promptId: r.sessions.snapshot(chat).pending!.id, optionId: 'allow_once' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    await r.sessions.send(chat, { text: '[subagent]' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.store.readTranscript(chat)!.items.filter(entry => entry.kind === 'thread').length === 2)
    await r.sessions.dispose()
  }

  it('persists the attempt binding without the claim secret', async () => {
    const r = rig()
    verifiedClaim(r, 'DM-442')
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await firstSession(r, chat)
    expect(threadCallsigns(r.store, chat)).toEqual({ [WORKER_THREAD]: acolyte('DM-442', true), 'thread:toolu_T2_worker': servitor(1, null) })
    const stored = readFileSync(r.bindingsFile, 'utf8')
    expect(stored).toContain(ATTEMPT)
    expect(stored).not.toContain('fixtureSecret')
    expect(JSON.stringify(r.pushes)).not.toContain('fixtureSecret')
    expect(filesUnder(r.userData).filter(text => text.includes('fixtureSecret'))).toEqual([])
  })

  it('restamps the same callsigns and Servitor ordinals from a fresh manager over the same userData', async () => {
    const r = rig()
    verifiedClaim(r, 'DM-442')
    const chat = orchestratorChat(r, 'claude', '[worker_approval]')
    await firstSession(r, chat)
    const before = threadCallsigns(r.store, chat), stored = readFileSync(r.bindingsFile, 'utf8')
    // No claim verifies any more, yet the stored binding and ordinals hold.
    const store = createChatStore({ root: join(r.userData, 'agents', 'chats') })
    const reopened = createAgentChatSessions({ ...r.deps, store, bindings: createActivityBindings({ file: r.bindingsFile }),
      verifyAttemptClaim: async () => null, ticketKeyOfAttempt: async () => 'DM-442' })
    // Before the rig removes its scratch folder: a live child there makes Windows refuse the removal.
    cleanups.unshift(() => reopened.dispose())
    const restamped = r.pushes.length
    await reopened.send(chat, { text: '[worker_approval]' })
    await eventually(() => reopened.snapshot(chat).pending?.callsign?.ticketVerified === true)
    expect(reopened.snapshot(chat).pending!.callsign).toEqual(acolyte('DM-442', true))
    await reopened.answer(chat, { promptId: reopened.snapshot(chat).pending!.id, optionId: 'allow_once' })
    await eventually(() => reopened.snapshot(chat).status === 'idle')
    await reopened.send(chat, { text: '[subagent]' })
    await eventually(() => reopened.snapshot(chat).status === 'idle' && r.pushes.slice(restamped).some(event => event.type === 'item' && event.item.id === 'thread:toolu_T2_worker'))
    expect(threadCallsigns(store, chat)).toEqual(before)
    const pushed = r.pushes.slice(restamped).flatMap(event => event.type === 'item' && event.item.kind === 'thread' ? [[event.item.id, event.item.callsign]] : [])
    expect(Object.fromEntries(pushed)).toEqual(before)
    expect(readFileSync(r.bindingsFile, 'utf8')).toBe(stored)
    await reopened.dispose()
  })
})

describe('callsigns of threads stored before callsigns existed', () => {
  it('stamps a live legacy thread with the Servitor ordinal the renderer already shows, never a stamped one', async () => {
    const r = rig()
    const chat = orchestratorChat(r, 'claude', '[subagent]')
    const stored = (id: string, state: 'running' | 'done', callsign?: Callsign): ChatItem => ({
      id, at: '2026-11-25T10:00:00.000Z', kind: 'thread', parentItemId: null, label: 'Explore', state, ...(callsign ? { callsign } : {})
    })
    // Stored before callsigns: two legacy threads among stamped Servitors 1 and 2; the live one comes back last.
    r.store.appendItems(chat, [
      stored('thread:old1', 'done', servitor(1, null)), stored('thread:old2', 'done'),
      stored('thread:old3', 'done', servitor(2, null)), stored('thread:toolu_T1_worker', 'running')
    ])
    const live = (): Callsign | undefined => {
      const found = item(r.store, chat, 'thread:toolu_T1_worker')
      return found?.kind === 'thread' ? found.callsign : undefined
    }
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && live() !== undefined)
    // The renderer names thread:old2 Servitor-3 and the live thread Servitor-4 from the start; main keeps both.
    expect(live()).toEqual(servitor(4, null))
  })
})

const STALL_MS = 300_000
const KEEP_ALIVE = JSON.stringify({ type: 'keep_alive' })
/** The transport's line listener, tapped: every stdout line the manager reads, and a way to hand it one more. */
function lineTap(r: Rig) {
  const start = r.deps.startProcess!, tap = { lines: [] as string[], receive: (_raw: string): void => undefined }
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, onLine: listener => { tap.receive = listener; return child.onLine(raw => { tap.lines.push(raw); listener(raw) }) } }
  }
  return tap
}
/** Waits on real child output while the manager's timeouts and clock are fake: polled on immediates, never timeouts. */
async function settle(check: () => boolean) {
  const deadline = performance.now() + 3000
  while (!check()) {
    if (performance.now() >= deadline) throw new Error('Expected session condition was not reached within 3 seconds.')
    await new Promise(resolve => setImmediate(resolve))
  }
}

it('takes one AttentionEvent notifier for both the prompt gate and the session manager', () => {
  const events: AttentionEvent[] = []
  const notify = (event: AttentionEvent): void => { events.push(event) }
  expectTypeOf(notify).toExtend<NonNullable<AgentChatSessionsDeps['onAttention']>>()
  expectTypeOf(notify).toExtend<Parameters<typeof createPromptArbitration>[0]['onAttention']>()
  // A stall names only the chat and the silence: no prompt, title or transcript text.
  expectTypeOf<Extract<AttentionEvent, { kind: 'run_stalled' }>>().toEqualTypeOf<{ kind: 'run_stalled'; ref: ChatRef; silentMs: number }>()
  // At runtime the same function serves the session manager (the stall cases below) and the prompt gate (here).
  const r = rig('claude', { onAttention: notify }), chat = r.newChat()
  const arbitration = createPromptArbitration({
    settings: () => DEFAULT_NOTIFICATION_SETTINGS, onAttention: notify, readContext: async () => ({ ticket: null, standards: null }),
    platform: process.platform, env: r.env, arbiterRoot: join(r.root, 'arbiter'), log
  })
  cleanups.unshift(async () => arbitration.dispose())
  const prompt: PendingPrompt = { id: 'p1', kind: 'approval', title: 'Bash p1', detail: '', request: { kind: 'command', outsideSandbox: false, text: 'command: "npm test"', missing: 0 }, threadId: null, callsign: null, attributed: true,
    arbitration: { state: 'off', reason: null }, options: [{ id: 'allow_once', label: 'Allow once' }, { id: 'deny', label: 'Deny' }],
    tool: { name: 'Bash', input: { command: 'npm test' } } }
  const ref = { folder: chat.folder, id: chat.id }
  const gate = arbitration.arbitrate({ ref, chat, agent: builtInAgent('claude'), prompt, inputClipped: false })
  gate.awaitingPerson(prompt)
  // A worker chat is not the Magos's: the gate is off and the person is told through the shared notifier.
  expect([gate.state, events]).toEqual(['off', [{ kind: 'approval_needed', ref, prompt }]])
})

/**
 * A started chat that then sends `text` under fake timeouts and a fake clock; a `[slow]` turn holds its next line a real
 * minute away. `magos` is a Start-run orchestrator, `new` an orchestrator with no run, `worker` a worker chat.
 */
async function stalled(kind: 'claude' | 'omp', role: 'magos' | 'new' | 'worker', text = '[slow]') {
  const onAttention = vi.fn<(event: AttentionEvent) => void>(), r = rig(kind, { onAttention }), tap = lineTap(r)
  r.env.FAKE_AGENT_SLOW_MS = '60000'
  const chat = r.store.createChat({ folder: r.repo, agent: kind, role: role === 'worker' ? 'worker' : 'orchestrator', allowSave: false,
    model: null, surface: 'gui', ...(role === 'magos' ? { runId: RUN } : {}) })
  await r.sessions.start(chat)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  await r.sessions.send(chat, { text })
  // Each turn's first stdout line.
  const marker = kind === 'claude' ? '"message_start"' : '"command":"prompt"'
  const turns = () => tap.lines.filter(line => line.includes(marker)).length
  const event: AttentionEvent = { kind: 'run_stalled', ref: { folder: chat.folder, id: chat.id }, silentMs: STALL_MS }
  return { r, tap, chat, onAttention, turns, event }
}

/** A busy, silent chat that is not a run's Magos or has a prompt pending: no span is armed and nothing fires. */
async function neverStalls(kind: 'claude' | 'omp', role: 'magos' | 'new' | 'worker', text: string, waitsOnPerson: boolean) {
  const { r, chat, onAttention, turns, event } = await stalled(kind, role, text)
  await settle(() => waitsOnPerson ? r.sessions.snapshot(chat).pending !== null : turns() === 1)
  expect(r.sessions.snapshot(chat).status).toBe('busy')
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(2 * STALL_MS)
  return observed(onAttention, event)
}

type StallObservation = { fired: AttentionEvent[]; event: AttentionEvent }
/** Every attention event the case's chat raised, for the case's own run_stalled event to be compared against. */
function observed(onAttention: { mock: { calls: [AttentionEvent][] } }, event: AttentionEvent): StallObservation {
  return { fired: onAttention.mock.calls.map(([fired]) => fired), event }
}

/** Each case and how many run_stalled events it must have raised, all for its own chat and silence. */
const stallCases: Array<[name: string, fires: number, run: (kind: 'claude' | 'omp') => Promise<StallObservation>]> = [
  ['fires one run_stalled after 300 s of busy silence, once per silent span', 2, async kind => {
    const { r, tap, chat, onAttention, turns, event } = await stalled(kind, 'magos')
    await settle(() => turns() === 1)
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'busy', pending: null })
    await vi.advanceTimersByTimeAsync(STALL_MS - 1)
    expect(onAttention).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onAttention).toHaveBeenCalledExactlyOnceWith(event)
    await vi.advanceTimersByTimeAsync(2 * STALL_MS)
    expect(onAttention).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    // A line ends the reported span; the next silence is a new span that fires again.
    tap.receive(KEEP_ALIVE)
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(onAttention.mock.calls).toEqual([[event], [event]])
    expect(r.sessions.snapshot(chat).status).toBe('busy')
    return observed(onAttention, event)
  }],
  ['restarts the span at a line 299 s into the silence', 1, async kind => {
    const { tap, onAttention, turns, event } = await stalled(kind, 'magos')
    await settle(() => turns() === 1)
    await vi.advanceTimersByTimeAsync(299_000)
    tap.receive(KEEP_ALIVE)
    await vi.advanceTimersByTimeAsync(299_000)
    expect(onAttention).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(onAttention).toHaveBeenCalledExactlyOnceWith(event)
    return observed(onAttention, event)
  }],
  ['ends the span when the turn goes idle, and fires again in a later busy silence', 1, async kind => {
    const { r, chat, onAttention, turns, event } = await stalled(kind, 'magos', '[text]')
    await settle(() => r.sessions.snapshot(chat).status === 'idle')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * STALL_MS)
    expect(onAttention).not.toHaveBeenCalled()
    await r.sessions.send(chat, { text: '[slow]' })
    await settle(() => turns() === 2)
    await vi.advanceTimersByTimeAsync(STALL_MS)
    expect(onAttention).toHaveBeenCalledExactlyOnceWith(event)
    return observed(onAttention, event)
  }],
  ['never fires while a prompt waits on the person', 0, kind => neverStalls(kind, 'magos', '[approval]', true)],
  ['never fires for a New chat', 0, kind => neverStalls(kind, 'new', '[slow]', false)],
  ['never fires for a worker chat', 0, kind => neverStalls(kind, 'worker', '[slow]', false)],
  ['leaves no stall timer once the agent exits', 0, async kind => {
    const { r, chat, onAttention, turns, event } = await stalled(kind, 'magos')
    await settle(() => turns() === 1)
    await vi.advanceTimersByTimeAsync(STALL_MS / 2)
    expect(vi.getTimerCount()).toBe(1)
    await r.children[0].stop()
    await settle(() => !r.sessions.isLive(chat))
    expect(r.sessions.snapshot(chat).status).not.toBe('busy')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * STALL_MS)
    return observed(onAttention, event)
  }],
  ['leaves no stall timer after dispose', 0, async kind => {
    const { r, onAttention, turns, event } = await stalled(kind, 'magos')
    await settle(() => turns() === 1)
    await vi.advanceTimersByTimeAsync(STALL_MS / 2)
    expect(vi.getTimerCount()).toBe(1)
    await r.sessions.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * STALL_MS)
    return observed(onAttention, event)
  }]
]

for (const kind of ['claude', 'omp'] as const) describe(`${kind} run-stalled attention`, () => {
  for (const [name, fires, run] of stallCases) it(name, async () => {
    const { fired, event } = await run(kind)
    expect(fired).toEqual(Array.from({ length: fires }, () => event))
  })
})

/** The fake omp's catalog (the redacted host catalog), normalized as `agentChat:models` serves it. */
const ompCatalog = chatModelOptions(JSON.parse(readFileSync(join(import.meta.dirname, '__fixtures__', 'omp', 'models.json'), 'utf8')))
const SOL = { provider: 'openai-codex', modelId: 'gpt-6-sol', effort: 'medium' } as const

const sentSince = (r: Rig, from: number) => r.writes.slice(from).map(line => JSON.parse(line) as Record<string, unknown>)

/** Lets the provider initialize normally, then holds or refuses selected control requests at the transport boundary. */
function interceptOmpControls(r: Rig, intercept: (type: string, refuse: () => void) => boolean) {
  const tap = lineTap(r), start = r.deps.startProcess!
  let enabled = false
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, write: raw => {
      if (enabled) {
        const { type, id } = JSON.parse(raw) as { type: string; id: string }
        const refuse = () => queueMicrotask(() => tap.receive(JSON.stringify({ type: 'response', id, command: type, success: false, error: 'Provider refused the command.' })))
        if (intercept(type, refuse)) return true
      }
      return child.write(raw)
    } }
  }
  return { enable: () => { enabled = true } }
}

describe('Skitarii model switching (agentChat:setModel): idle chats and relaunch', () => {
  it('switches an idle chat: set_model then set_thinking_level, both answered, then get_state; the record keeps both and the transcript says so', async () => {
    const r = rig('omp'), chat = r.newChat()
    expect(await r.sessions.start(chat)).toMatchObject({ model: null, thinking: 'off' })
    const before = r.writes.length
    const snapshot = await r.sessions.setModel(chat, SOL, async () => ompCatalog)
    expect(sentSince(r, before)).toEqual([
      { type: 'set_model', id: expect.any(String), provider: 'openai-codex', modelId: 'gpt-6-sol' },
      { type: 'set_thinking_level', id: expect.any(String), level: 'medium' },
      { type: 'get_state', id: expect.any(String) }
    ])
    expect(r.store.getChat(chat)).toMatchObject({ model: 'openai-codex/gpt-6-sol', thinking: 'medium' })
    expect(snapshot).toMatchObject({ status: 'idle', model: 'openai-codex/gpt-6-sol', thinking: 'medium' })
    const change = { kind: 'model_change', id: expect.stringMatching(/^model:/), at: expect.any(String), from: null, to: 'openai-codex/gpt-6-sol' }
    expect(snapshot.items.at(-1)).toEqual(change)
    expect(r.pushes).toContainEqual({ type: 'item', folder: chat.folder, chatId: chat.id, item: change })
  })

  it('relaunches a switched chat with --model and --thinking, and the new session confirms both with get_state', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    await r.sessions.setModel(chat, SOL, async () => ompCatalog)
    await r.sessions.stop(chat)
    await r.sessions.start(chat)
    const launch = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === 'omp').at(-1)
    const argv = launch.argv as string[]
    expect(argv.slice(argv.indexOf('--model'), argv.indexOf('--model') + 4)).toEqual(['--model', 'openai-codex/gpt-6-sol', '--thinking', 'medium'])
    // The live session's own report wins over the record: a diverging record does not change what the snapshot says.
    r.store.updateChat(chat, { thinking: 'high' })
    expect(r.sessions.snapshot(chat)).toMatchObject({ model: 'openai-codex/gpt-6-sol', thinking: 'medium' })
  })
})

describe('Skitarii model switching (agentChat:setModel): busy chats and refusals', () => {
  it('sends a busy chat the switch at once without interrupting its turn, which then finishes', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    await r.sessions.send(chat, { text: '[slow]' })
    expect(r.sessions.snapshot(chat).status).toBe('busy')
    const before = r.writes.length
    const snapshot = await r.sessions.setModel(chat, { provider: 'anthropic', modelId: 'claude-sonnet-5-5' }, async () => ompCatalog)
    expect(snapshot).toMatchObject({ status: 'busy', model: 'anthropic/claude-sonnet-5-5' })
    expect(sentSince(r, before).map(frame => frame.type)).toEqual(['set_model', 'get_state'])
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const items = r.sessions.snapshot(chat).items
    expect(items.some(item => item.kind === 'turn_stopped')).toBe(false)
    expect(items.some(item => item.kind === 'assistant_text')).toBe(true)
    expect(r.writes.some(line => JSON.parse(line).type === 'abort')).toBe(false)
    expect(r.store.getChat(chat)).toMatchObject({ model: 'anthropic/claude-sonnet-5-5', thinking: 'off' })
  })

  it('refuses a model or effort the catalog does not list with nothing sent and nothing recorded', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    const before = r.writes.length, record = r.store.getChat(chat)
    await expect(r.sessions.setModel(chat, { provider: 'openai-codex', modelId: 'gpt-9' }, async () => ompCatalog)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(r.sessions.setModel(chat, { ...SOL, effort: 'minimal' }, async () => ompCatalog)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(r.writes.length).toBe(before)
    expect(r.store.getChat(chat)).toEqual(record)
    expect(r.sessions.snapshot(chat).items.some(item => item.kind === 'model_change')).toBe(false)
  })

  it('keeps the record when the live session refuses the model', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    const record = r.store.getChat(chat)
    const unknownToSession = [...ompCatalog, { ...ompCatalog[0], id: 'claude-retired' }]
    await expect(r.sessions.setModel(chat, { provider: 'anthropic', modelId: 'claude-retired' }, async () => unknownToSession)).rejects.toMatchObject({ code: 'operation_unavailable' })
    expect(r.store.getChat(chat)).toEqual(record)
    expect(r.sessions.snapshot(chat)).toMatchObject({ model: null, thinking: 'off' })
  })
})

describe('Skitarii model switching: partially applied changes', () => {

  it('leaves the confirmed model on disk when its effort and state probe are refused', async () => {
    const r = rig('omp'), chat = r.newChat()
    const commands = interceptOmpControls(r, (type, refuse) => {
      if (type !== 'set_thinking_level' && type !== 'get_state') return false
      refuse()
      return true
    })
    await r.sessions.start(chat)
    commands.enable()
    await expect(r.sessions.setModel(chat, SOL, async () => ompCatalog)).rejects.toMatchObject({ code: 'operation_unavailable' })
    expect(r.store.getChat(chat)).toMatchObject({ model: 'openai-codex/gpt-6-sol', thinking: 'off' })
    expect(r.sessions.snapshot(chat).items).toContainEqual(expect.objectContaining({ kind: 'model_change', to: 'openai-codex/gpt-6-sol' }))
  })

  it('keeps only the confirmed model when teardown interrupts the effort update', async () => {
    const r = rig('omp'), chat = r.newChat(), settingEffort = gate<void>()
    const commands = interceptOmpControls(r, type => {
      if (type !== 'set_thinking_level') return false
      settingEffort.open()
      return true
    })
    await r.sessions.start(chat)
    commands.enable()
    const before = r.writes.length
    const switching = r.sessions.setModel(chat, SOL, async () => ompCatalog)
    const cancelled = expect(switching).rejects.toMatchObject({ code: 'cancelled' })
    await settingEffort.promise
    await r.sessions.stop(chat)
    await cancelled
    expect(sentSince(r, before).map(frame => frame.type)).toEqual(['set_model'])
    expect(r.store.getChat(chat)).toMatchObject({ model: 'openai-codex/gpt-6-sol', thinking: 'off' })
    expect(r.sessions.snapshot(chat).items).toContainEqual(expect.objectContaining({ kind: 'model_change', to: 'openai-codex/gpt-6-sol' }))
    expect(r.revoked).toEqual(['grant-1'])
  })
})

describe('Skitarii live requests: cancellation and deadline', () => {

  it('refuses a second model switch while the first waits for the provider, then cancels the request on stop', async () => {
    const r = rig('omp'), chat = r.newChat(), received = gate<void>()
    const commands = interceptOmpControls(r, type => {
      if (type !== 'set_model') return false
      received.open()
      return true
    })
    await r.sessions.start(chat)
    commands.enable()
    const switching = r.sessions.setModel(chat, SOL, async () => ompCatalog)
    const cancelled = expect(switching).rejects.toMatchObject({ code: 'cancelled' })
    await received.promise
    await expect(r.sessions.setModel(chat, SOL, async () => ompCatalog)).rejects.toMatchObject({ code: 'busy' })
    await r.sessions.stop(chat)
    await cancelled
    expect(r.store.getChat(chat)?.model).toBeNull()
    expect(r.revoked).toEqual(['grant-1'])
    expect(r.sessions.snapshot(chat).items).toEqual([])
  })

  it('times out an unanswered live request and ignores its eventual reply', async () => {
    const r = rig('omp'), chat = r.newChat()
    const late = gate<() => void>()
    const commands = interceptOmpControls(r, (type, refuse) => {
      if (type !== 'get_available_models') return false
      late.open(refuse)
      return true
    })
    await r.sessions.start(chat)
    commands.enable()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const request = r.sessions.ompRequest(chat, 'get_available_models')!
    const timedOut = expect(request).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(15_000)
    await timedOut
    const transcript = structuredClone(r.store.readTranscript(chat))
    const pushed = r.pushes.length
    const lateReply = await late.promise
    lateReply()
    await Promise.resolve()
    expect(r.store.readTranscript(chat)).toEqual(transcript)
    expect(r.pushes.slice(pushed)).toEqual([])
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'idle' })
    expect(r.revoked).toEqual([])
  })
})

describe('Skitarii model switching (agentChat:setModel): other chats', () => {
  it('refuses a Claude chat with unsupported_agent before asking for a catalog or sending anything', async () => {
    const r = rig('claude'), chat = r.newChat()
    await r.sessions.start(chat)
    const before = r.writes.length, catalog = vi.fn(async () => ompCatalog)
    await expect(r.sessions.setModel(chat, SOL, catalog)).rejects.toMatchObject({ code: 'unsupported_agent' })
    expect(catalog).not.toHaveBeenCalled()
    expect(r.writes.length).toBe(before)
    expect(r.store.getChat(chat)?.model).toBeNull()
  })

  it('records a stopped chat\'s switch for its next launch without starting it, dropping a kept level the new model lacks', async () => {
    const r = rig('omp'), chat = r.newChat()
    r.store.updateChat(chat, { model: 'anthropic/claude-haiku-4-5', thinking: 'minimal' })
    const snapshot = await r.sessions.setModel(chat, { provider: 'anthropic', modelId: 'claude-opus-5-5' }, async () => ompCatalog)
    expect(r.children).toEqual([])
    expect(r.store.getChat(chat)).toMatchObject({ model: 'anthropic/claude-opus-5-5', thinking: null })
    expect(snapshot).toMatchObject({ status: 'exited', model: 'anthropic/claude-opus-5-5', thinking: null })
    expect(snapshot.items).toEqual([{ kind: 'model_change', id: expect.any(String), at: expect.any(String), from: 'anthropic/claude-haiku-4-5', to: 'anthropic/claude-opus-5-5' }])
  })

  it('keeps a supported effort on a stopped owner and does not invent a same-model transcript change', async () => {
    const r = rig('omp'), chat = r.newChat()
    await r.sessions.start(chat)
    const switched = await r.sessions.setModel(chat, SOL, async () => ompCatalog)
    const adjusted = await r.sessions.setModel(chat, { ...SOL, effort: 'high' }, async () => ompCatalog)
    expect(adjusted).toMatchObject({ status: 'idle', thinking: 'high', items: switched.items })
    await r.sessions.stop(chat)
    const { provider, modelId } = SOL
    const stopped = await r.sessions.setModel(chat, { provider, modelId }, async () => ompCatalog)
    expect(stopped).toMatchObject({ model: 'openai-codex/gpt-6-sol', thinking: 'high', status: 'exited' })
    expect(stopped.items).toEqual(switched.items)
    expect(r.children).toHaveLength(1)
    expect(r.revoked).toEqual(['grant-1'])
  })
})

const SWATCH = readFileSync(fileURLToPath(new URL('./__fixtures__/images/swatch.png', import.meta.url)))
/** The fake CLI's echo of one received image: its type, decoded length and SHA-256 prefix. */
const SWATCH_ECHO = `received image image/png ${SWATCH.length} ${createHash('sha256').update(SWATCH).digest('hex').slice(0, 12)}`
const inputFrames = (writes: readonly string[]) => writes.map(line => JSON.parse(line)).filter(frame => ['user', 'prompt', 'follow_up'].includes(frame.type))

for (const kind of ['claude', 'omp'] as const) describe(`${kind} chat images`, () => {
  it('sends a staged image by id: the agent receives its bytes and the transcript names only its ref', async () => {
    const r = rig(kind), chat = r.newChat()
    const image = await r.sessions.stageImage(chat, SWATCH)
    expect(image).toMatchObject({ mime: 'image/png', bytes: SWATCH.length })
    await r.sessions.send(chat, { text: '[tool] look', imageIds: [image.id] })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle'
      && r.sessions.snapshot(chat).items.some(item => item.kind === 'assistant_text' && item.text.includes(SWATCH_ECHO)))
    const items = r.store.readTranscript(chat)!.items
    expect(items.filter(item => item.kind === 'user_message')).toEqual([expect.objectContaining({ text: '[tool] look', images: [image] })])
    expect(r.pushes.find(event => event.type === 'item' && event.item.kind === 'user_message')).toMatchObject({ item: { images: [image] } })
    expect(inputFrames(r.writes).filter(frame => JSON.stringify(frame).includes(SWATCH.toString('base64')))).toHaveLength(1)
    const transcript = filesUnder(join(r.userData, 'agents', 'chats')).join('\n')
    expect(transcript).toContain(image.id)
    expect(transcript).not.toContain(SWATCH.toString('base64'))
    expect(JSON.stringify(r.pushes)).not.toContain(SWATCH.toString('base64'))
  })

  it('refuses an unknown id or one staged for another chat, writing nothing to the agent and storing nothing', async () => {
    const r = rig(kind), chat = r.newChat(), other = r.newChat()
    const foreign = await r.sessions.stageImage(other, SWATCH)
    const unknown = `ci_${'0'.repeat(26)}`
    // Refused before the chat starts: no process is spawned for it.
    await expect(r.sessions.send(chat, { text: 'look', imageIds: [foreign.id] })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(r.children).toHaveLength(0)
    await r.sessions.start(chat)
    const before = [...r.writes]
    for (const id of [foreign.id, unknown]) {
      await expect(r.sessions.send(chat, { text: 'look', imageIds: [id] })).rejects.toMatchObject({ code: 'invalid_input' })
    }
    expect(r.writes).toEqual(before)
    expect(inputFrames(r.writes)).toEqual([])
    expect(r.store.readTranscript(chat)!.items).toEqual([])
    expect(r.pushes.filter(event => event.type === 'item')).toEqual([])
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} chat images, queued and from tools`, () => {
  it('keeps a queued send’s images', async () => {
    const r = rig(kind), chat = r.newChat()
    const image = await r.sessions.stageImage(chat, SWATCH)
    await r.sessions.send(chat, { text: '[slow]' })
    await r.sessions.send(chat, { text: '', imageIds: [image.id] })
    const frames = inputFrames(r.writes)
    expect(frames.map(frame => frame.type)).toEqual(kind === 'claude' ? ['user', 'user'] : ['prompt', 'follow_up'])
    expect(JSON.stringify(frames[1])).toContain(SWATCH.toString('base64'))
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.images)).toEqual([undefined, [image]])
  })

  it('keeps an [image] tool result under the chat’s image directory and stores its tool_call with the one ref', async () => {
    const r = rig(kind), chat = r.newChat()
    await r.sessions.send(chat, { text: '[image]' })
    const withImage = () => r.store.readTranscript(chat)!.items.filter((item): item is Extract<ChatItem, { kind: 'tool_call' }> => item.kind === 'tool_call')
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && withImage().some(item => (item.images?.length ?? 0) > 0))
    const calls = withImage()
    expect(calls).toHaveLength(1)
    expect(calls[0].images).toHaveLength(1)
    const [image] = calls[0].images!
    expect(image).toMatchObject({ mime: 'image/png' })
    const dir = join(r.userData, 'agents', 'chat-images', folderStoreId(chat.folder!), chat.id)
    expect(readdirSync(dir)).toEqual([`${image.id}.png`])
    const stored = await r.chatImages.read({ folder: chat.folder, chatId: chat.id }, image.id)
    expect(stored?.bytes.byteLength).toBe(image.bytes)
    expect(r.pushes.some(event => event.type === 'item' && event.item.kind === 'tool_call' && event.item.images?.[0]?.id === image.id)).toBe(true)
    expect(filesUnder(join(r.userData, 'agents', 'chats')).join('\n')).not.toContain(Buffer.from(stored!.bytes).toString('base64'))
  })

  it('drops a tool image the store refuses and notes it on the item', async () => {
    const r = rig(kind), chat = r.newChat()
    r.deps.chatImages = { ...r.chatImages, putToolImage: async () => { throw new DomainError('invalid_input', 'Refused image.') } }
    await r.sessions.send(chat, { text: '[image]' })
    const call = () => r.store.readTranscript(chat)!.items.find((item): item is Extract<ChatItem, { kind: 'tool_call' }> => item.kind === 'tool_call')
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && (call()?.resultSummary ?? '').includes('image not shown (invalid)'))
    expect(call()!.images).toBeUndefined()
    expect(existsSync(join(r.userData, 'agents', 'chat-images'))).toBe(false)
  })
})

for (const kind of ['claude', 'omp'] as const) describe(`${kind} chat images across a restart`, () => {
  it('deletes a restarted chat only after the old process’s tool image has landed, leaving no image directory', async () => {
    const r = rig(kind), chat = r.newChat()
    let release = (): void => undefined, storing = false
    const landed = new Promise<void>(resolve => { release = resolve })
    // A failing assertion still lets the held image land before the rig's dispose waits for it.
    cleanups.unshift(async () => release())
    const images = r.chatImages
    r.deps.chatImages = { ...images, putToolImage: async (ref, bytes) => { storing = true; await landed; return images.putToolImage(ref, bytes) } }
    await r.sessions.send(chat, { text: '[image]' })
    await eventually(() => storing)
    await r.sessions.stop(chat)
    await r.sessions.start(chat)
    const steps: string[] = []
    const deleting = r.sessions.deleteChat(chat, async () => { steps.push('remove'); r.store.deleteChat(chat) })
    // The restarted process has fully stopped; a macrotask turn flushes the deletion's remaining microtasks, so only the
    // old tool image can still hold it.
    await eventually(() => steps.length > 0 || !r.sessions.isLive(chat))
    await new Promise(resolve => setImmediate(resolve))
    expect(steps).toEqual([])
    release()
    await deleting
    expect(steps).toEqual(['remove'])
    expect(existsSync(join(r.userData, 'agents', 'chat-images', folderStoreId(chat.folder!), chat.id))).toBe(false)
  })
})

const DESKTOP_PIPE = '\\\\.\\pipe\\dm-desktop-gui-test', BROWSER_PIPE = '\\\\.\\pipe\\dm-browser-gui-test'
/**
 * The rig with the grant main issues a chat with a mailbox (`endpointId`) and the desktop and browser pipes, recording
 * each launch's environment and each grant binding's generation.
 */
function descriptorRig(kind: 'claude' | 'omp', grant: { endpointId: string | null; pipes: boolean }) {
  const r = rig(kind), specs: { env: NodeJS.ProcessEnv }[] = [], bindings: { grantId: string; chatId: string; generation: string }[] = []
  const issue = r.deps.issueChatCli, reach = r.deps.issueReachCli, start = r.deps.startProcess!, bind = r.deps.bindChatGrant!
  const pipes: Record<string, string> = grant.pipes ? { DM_DESKTOP_PIPE: DESKTOP_PIPE, DM_BROWSER_PIPE: BROWSER_PIPE } : {}
  r.deps.issueChatCli = async (folder, options, chat) => {
    const issued = await issue(folder, options, chat)
    return { ...issued, cli: { ...issued.cli, env: { ...issued.cli.env, ...pipes } }, endpointId: grant.endpointId }
  }
  r.deps.issueReachCli = async (targets, options) => {
    const issued = await reach(targets, options)
    return { ...issued, cli: { ...issued.cli, env: { ...issued.cli.env, ...pipes } } }
  }
  r.deps.startProcess = spec => { specs.push({ env: spec.env ?? {} }); return start(spec) }
  r.deps.bindChatGrant = (grantId, identity) => { bindings.push({ grantId, chatId: identity.chatId, generation: identity.generation }); return bind(grantId, identity) }
  /** The chat's descriptor folder's files: none once its launches ended. */
  const files = (chat: ChatRef): string[] => {
    const dir = join(r.userData, 'agents', 'omp', chat.id, 'dm-client')
    return existsSync(dir) ? readdirSync(dir) : []
  }
  return { ...r, specs, bindings, files }
}

describe('omp GUI launch: its DM client descriptor (DM-1118)', () => {
  it('names the generation-scoped full client in the launch env, bound to the same generation as the grant, with the recovery address', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    await r.sessions.start(chat)
    const [binding] = r.bindings
    expect(r.bindings).toEqual([{ grantId: 'grant-1', chatId: chat.id, generation: expect.any(String) }])
    const path = dmClientDescriptorPath(r.userData, chat.id, binding!.generation)
    expect(r.specs[0]!.env[DM_CLIENT_DESCRIPTOR_ENV]).toBe(path)
    const text = readFileSync(path, 'utf8')
    const parsed = parseDmClientDescriptor(path, text)
    expect(parsed).toMatchObject({ ok: true, value: { chatId: chat.id, generation: binding!.generation, folder: r.repo, cwd: r.repo, recoveryAddress: DESKTOP_PIPE } })
    // The same grant and pipes reach the process as a terminal's (`terminalEnv`); the descriptor holds none of them but the recovery address.
    expect(r.specs[0]!.env).toMatchObject({ DM_SESSION_TOKEN: r.token, DM_DESKTOP_PIPE: DESKTOP_PIPE, DM_BROWSER_PIPE: BROWSER_PIPE })
    expect(text).not.toContain(r.token)
    expect(text).not.toContain(BROWSER_PIPE)
    expect(readFileSync(join(r.userData, 'agents', 'instructions', `${chat.id}.md`), 'utf8')).toContain(skitariiMailGuidance())
  })

  it('gives a chat with no mailbox but a desktop pipe the recovery-only descriptor, and one with neither none', async () => {
    const recovery = descriptorRig('omp', { endpointId: null, pipes: true }), chat = recovery.newChat()
    await recovery.sessions.start(chat)
    const generation = recovery.bindings[0]!.generation
    const path = dmClientDescriptorPath(recovery.userData, chat.id, generation)
    expect(recovery.specs[0]!.env[DM_CLIENT_DESCRIPTOR_ENV]).toBe(path)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, chatId: chat.id, generation, recoveryAddress: DESKTOP_PIPE })
    const none = descriptorRig('omp', { endpointId: null, pipes: false }), bare = none.newChat()
    await none.sessions.start(bare)
    expect(none.specs[0]!.env).not.toHaveProperty(DM_CLIENT_DESCRIPTOR_ENV)
    expect(none.files(bare)).toEqual([])
  })

  it('gives a project-less chat with reach what the terminal rule gives it: the recovery-only descriptor and no mail guidance', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_unused', pipes: true }), chat = r.newChat(undefined, null)
    await r.sessions.start(chat)
    const generation = r.bindings[0]!.generation
    const path = dmClientDescriptorPath(r.userData, chat.id, generation)
    expect(r.specs[0]!.env[DM_CLIENT_DESCRIPTOR_ENV]).toBe(path)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ version: 1, chatId: chat.id, generation, recoveryAddress: DESKTOP_PIPE })
    expect(readFileSync(join(r.userData, 'agents', 'instructions', `${chat.id}.md`), 'utf8')).not.toContain(skitariiMailGuidance())
  })

  it('gives a Claude GUI chat none', async () => {
    const r = descriptorRig('claude', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    await r.sessions.start(chat)
    expect(r.specs[0]!.env).not.toHaveProperty(DM_CLIENT_DESCRIPTOR_ENV)
    expect(existsSync(join(r.userData, 'agents', 'omp', chat.id))).toBe(false)
  })
})

describe('omp GUI launch: what its descriptor and instructions carry per chat (DM-1118)', () => {
  it('writes a cult member’s role into its descriptor, and none into any other chat’s', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true })
    const member = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', cultRunId: 'cr_gui', cultRole: 'acolyte' })
    const plain = r.newChat()
    // A member starts only with the rules its launcher wrote (DM-1145).
    await writeCultRules(r.userData, member.id, 'Acolyte rules.')
    await r.sessions.start(member)
    await r.sessions.start(plain)
    const written = r.specs.map(spec => JSON.parse(readFileSync(spec.env[DM_CLIENT_DESCRIPTOR_ENV]!, 'utf8')) as Record<string, unknown>)
    expect(written.map(descriptor => descriptor['chatId'])).toEqual([member.id, plain.id])
    expect(written[0]!['cultRole']).toBe('acolyte')
    expect(written[1]).not.toHaveProperty('cultRole')
  })

  it('asks only a chat whose title is pending to name itself from its first message', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true })
    const fields = { folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui' } as const
    const pending = r.store.createChat({ ...fields, titleStatus: 'pending' })
    const named = r.store.createChat({ ...fields, title: 'Named by the person', titleStatus: 'manual' })
    await r.sessions.start(pending)
    await r.sessions.start(named)
    const instructions = (chat: ChatRef) => readFileSync(join(r.userData, 'agents', 'instructions', `${chat.id}.md`), 'utf8')
    expect(instructions(pending)).toContain('## First-message chat naming')
    expect(instructions(named)).not.toContain('## First-message chat naming')
    expect(instructions(named)).toContain(skitariiMailGuidance())
  })
})

describe('omp GUI launch: its descriptor across the launch lifecycle (DM-1118)', () => {
  it('removes it on stop, and a start after the stop gets a new generation and file', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    await r.sessions.start(chat)
    const first = r.specs[0]!.env[DM_CLIENT_DESCRIPTOR_ENV]!
    expect(existsSync(first)).toBe(true)
    await r.sessions.stop(chat)
    expect(existsSync(first)).toBe(false)
    await r.sessions.start(chat)
    const second = r.specs[1]!.env[DM_CLIENT_DESCRIPTOR_ENV]!
    expect(r.bindings.map(binding => binding.generation)).toEqual([expect.any(String), expect.any(String)])
    expect(r.bindings[1]!.generation).not.toBe(r.bindings[0]!.generation)
    expect(second).toBe(dmClientDescriptorPath(r.userData, chat.id, r.bindings[1]!.generation))
    expect(r.files(chat)).toEqual([`${r.bindings[1]!.generation}.json`])
  })

  it('removes it when the process exits', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    await r.sessions.start(chat)
    expect(r.files(chat)).toHaveLength(1)
    turn(r.children[0]!, 'omp', '[crash]')
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    await eventually(() => r.files(chat).length === 0)
  })

  it('removes it when the start fails after it was written', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    let written: string | undefined
    r.deps.startProcess = spec => {
      written = spec.env?.[DM_CLIENT_DESCRIPTOR_ENV]
      expect(existsSync(written!)).toBe(true)
      throw new Error('spawn refused')
    }
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(written).toBeDefined()
    expect(existsSync(written!)).toBe(false)
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('keeps it across a live model switch, which relaunches nothing', async () => {
    const r = descriptorRig('omp', { endpointId: 'me_gui', pipes: true }), chat = r.newChat()
    await r.sessions.start(chat)
    const path = r.specs[0]!.env[DM_CLIENT_DESCRIPTOR_ENV]!
    await r.sessions.setModel(chat, SOL, async () => ompCatalog)
    expect(r.specs).toHaveLength(1)
    expect(existsSync(path)).toBe(true)
    expect(r.files(chat)).toEqual([`${r.bindings[0]!.generation}.json`])
  })
})

/** The Codex app-server frames main wrote, parsed, in order. */
const codexFrames = (r: Rig) => r.writes.map(line => JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown })
const sentCodex = (r: Rig, method: string) => codexFrames(r).filter(frame => frame.method === method)
const codexKinds = (r: Rig, chat: ChatRef) => r.store.readTranscript(chat)!.items.map(item => item.kind)
/** A Codex chat over the fake codex (`fakeCodex.mjs`), connected by its `fake-codex` shim's path. */
function codexChat(r: Rig, firstPrompt?: string, patch: Partial<ChatRecord> = {}): ChatRecord {
  const chat = r.newChat(firstPrompt)
  return Object.keys(patch).length ? r.store.updateChat(chat, patch as Parameters<Rig['store']['updateChat']>[1]) : chat
}

describe('codex native GUI start and stream', () => {
  it('is admitted only after the thread/start response, stores its thread id, and streams the kickoff as the first turn/start', async () => {
    const r = rig('codex'), chat = codexChat(r, '[text] hello')
    const snapshot = await r.sessions.start(chat)
    // The start returns once the thread exists: initialize, initialized and thread/start went first, in that order.
    expect(codexFrames(r).slice(0, 3).map(frame => frame.method)).toEqual(['initialize', 'initialized', 'thread/start'])
    expect(snapshot).toMatchObject({ surface: 'gui' })
    const threadId = r.store.getChat(chat)!.sessionId
    expect(threadId).toMatch(/^[0-9a-f-]{36}$/)
    expect(r.store.getChat(chat)).toMatchObject({ sessionStarted: true, kickoffSent: true, firstPromptDelivery: 'submitted' })
    const [turnStart] = sentCodex(r, 'turn/start')
    expect(turnStart.params).toMatchObject({ threadId, input: [{ type: 'text', text: '[text] hello' }], approvalsReviewer: 'user',
      disabledPluginIds: expect.arrayContaining(['computer-use@openai-bundled', 'browser@openai-bundled']) })
    expect(sentCodex(r, 'thread/start')[0].params).not.toHaveProperty('disabledPluginIds')
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && codexKinds(r, chat).includes('assistant_text'))
    expect(r.store.readTranscript(chat)!.items.find(item => item.kind === 'assistant_text')).toMatchObject({ text: 'pong' })
    expect(r.pushes.some(event => event.type === 'delta')).toBe(true)
    // Codex gets no settings or Skitarii files: only the instructions file, whose text goes over the protocol.
    expect(existsSync(join(r.userData, 'agents', 'settings', `${chat.id}.json`))).toBe(false)
    expect(existsSync(join(r.userData, 'agents', 'omp', chat.id))).toBe(false)
    expect(sentCodex(r, 'thread/start')[0].params).toMatchObject({ developerInstructions: expect.stringContaining('Dark Mechanicus') })
    expect(sentCodex(r, 'plugin/list')).toEqual([])
    expect(r.children[0]!.pid).toBeDefined()
  })

  it('answers a codex start for a custom-free, codex-only person instead of refusing it as no GUI-capable agent', async () => {
    const r = rig('codex'), chat = codexChat(r)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    expect(r.steps).toEqual(['auth', 'issue', 'spawn', 'bind'])
  })
})

describe('codex native GUI prompts', () => {
  it('holds a command approval, never asks the arbiter, and writes the answer as the request reply', async () => {
    const r = rig('codex'), m = magos(r, { verdict: { decision: 'allow_once', reason: 'never asked' } })
    const chat = r.store.createChat({ folder: r.repo, agent: 'codex', role: 'orchestrator', runId: RUN, allowSave: false, model: null, surface: 'gui', firstPrompt: '[approval]' })
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ kind: 'approval', arbitration: { state: 'off', reason: null } })
    expect(m.startArbiter).not.toHaveBeenCalled()
    // Replayed on attach: a fresh snapshot holds the same prompt.
    expect(r.sessions.snapshot(chat).pending).toEqual(pending)
    await r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })
    expect(codexFrames(r)).toContainEqual({ id: 0, result: { decision: 'accept' } })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_request' || item.kind === 'approval_decision')).toEqual([
      expect.objectContaining({ kind: 'approval_request', requestId: pending.id, category: 'command' }),
      expect.objectContaining({ kind: 'approval_decision', requestId: pending.id, decision: 'allow_once', decidedBy: 'person' })
    ])
    expect(r.sessions.snapshot(chat).pending).toBeNull()
  })

  it('answers a question with the chosen option, and refuses an answer it does not offer', async () => {
    const r = rig('codex'), chat = codexChat(r, '[question]')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ kind: 'question', title: 'Which colour do you prefer?' })
    expect(() => r.sessions.answer(chat, { promptId: pending.id, optionId: 'option_9' })).rejects.toMatchObject({ code: 'invalid_input' })
    await r.sessions.answer(chat, { promptId: pending.id, optionId: 'option_0' })
    expect(codexFrames(r)).toContainEqual({ id: 0, result: { answers: { colour: { answers: ['Red (Recommended)'] } } } })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.store.readTranscript(chat)!.items.find(item => item.kind === 'user_message' && item.text === 'Red (Recommended)')).toBeDefined()
  })
})

describe('codex native GUI steer and Stop', () => {
  it('steers a running turn with turn/steer and its expectedTurnId', async () => {
    const r = rig('codex'), chat = codexChat(r, '[steer] count'), lines = heldLines(r)
    await r.sessions.start(chat)
    // The fake holds this turn mid-reply until turn/steer; turn/started has given its id.
    await eventually(() => lines.seen.some(raw => raw.includes('"method":"turn/started"')))
    await r.sessions.send(chat, { text: 'Stop counting' })
    const [turnStart] = sentCodex(r, 'turn/start'), [steer] = sentCodex(r, 'turn/steer')
    expect(steer.params).toMatchObject({ threadId: turnStart.params!.threadId, expectedTurnId: expect.any(String), input: [{ type: 'text', text: 'Stop counting' }] })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(sentCodex(r, 'turn/start')).toHaveLength(1)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual(['[steer] count', 'Stop counting'])
  })

  it('Stop sends turn/interrupt with the active turn id, stores turn_stopped and goes idle', async () => {
    const r = rig('codex'), chat = codexChat(r, '[interrupt] essay'), lines = heldLines(r)
    await r.sessions.start(chat)
    // The fake holds this turn mid-reply until turn/interrupt; turn/started has given its id.
    await eventually(() => lines.seen.some(raw => raw.includes('"method":"turn/started"')))
    await r.sessions.interrupt(chat)
    const [interrupt] = sentCodex(r, 'turn/interrupt')
    expect(interrupt.params).toEqual({ threadId: r.store.getChat(chat)!.sessionId, turnId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(codexKinds(r, chat)).toContain('turn_stopped')
    expect(r.children[0]!.pid !== undefined && alive(r.children[0]!.pid)).toBe(true)
  })
  it('a Stop before the turn id is known is sent once it arrives; with no turn Stop sends nothing', async () => {
    const r = rig('codex'), chat = codexChat(r), gate = heldLines(r)
    await r.sessions.start(chat)
    await r.sessions.interrupt(chat)
    expect(sentCodex(r, 'turn/interrupt')).toEqual([])
    // The turn/start response and turn/started, which carry the turn id, are held until after Stop.
    gate.hold = true
    await r.sessions.send(chat, { text: '[interrupt] essay' })
    await r.sessions.interrupt(chat)
    expect(sentCodex(r, 'turn/interrupt')).toEqual([])
    await eventually(() => gate.held.length > 0)
    gate.release()
    await eventually(() => sentCodex(r, 'turn/interrupt').length === 1)
    expect(sentCodex(r, 'turn/interrupt')[0].params).toEqual({ threadId: r.store.getChat(chat)!.sessionId, turnId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(codexKinds(r, chat)).toContain('turn_stopped')
  })
})

/** Records every stdout line (`seen`), holding them while `hold` is set; `release` delivers the held ones in order. */
function heldLines(r: Rig) {
  const start = r.deps.startProcess!
  const gate = { hold: false, seen: [] as string[], held: [] as string[], deliver: (_raw: string): void => undefined,
    release: () => { gate.hold = false; for (const raw of gate.held.splice(0)) gate.deliver(raw) } }
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, onLine: listener => {
      gate.deliver = listener
      return child.onLine(raw => { gate.seen.push(raw); if (gate.hold) gate.held.push(raw); else listener(raw) })
    } }
  }
  return gate
}

/** Replaces the response to the latest `thread/resume` main sent with `error` (the codes and texts `resume_errors` recorded). */
function refuseResume(r: Rig, message: string) {
  const start = r.deps.startProcess!
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, onLine: listener => child.onLine(raw => {
      const frame = JSON.parse(raw) as { id?: unknown; method?: string }
      const resume = sentCodex(r, 'thread/resume').at(-1)
      if (frame.method === undefined && resume !== undefined && frame.id === resume.id && !refused.has(resume.id!)) {
        refused.add(resume.id!)
        listener(JSON.stringify({ error: { code: -32600, message }, id: frame.id }))
      } else listener(raw)
    }) }
  }
  const refused = new Set<number>()
}

describe('codex native GUI resume', () => {
  it('resumes the stored thread with excludeTurns on the next start, keeping its id', async () => {
    const r = rig('codex'), chat = codexChat(r)
    await r.sessions.start(chat)
    const threadId = r.store.getChat(chat)!.sessionId
    await r.sessions.stop(chat)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    expect(sentCodex(r, 'thread/resume').map(frame => frame.params)).toEqual([expect.objectContaining({ threadId, excludeTurns: true, approvalsReviewer: 'user' })])
    expect(r.store.getChat(chat)!.sessionId).toBe(threadId)
  })

  it('starts a new thread only on the pinned not-found error, recording it, and stores the new id', async () => {
    const r = rig('codex'), stale = '00000000-0000-7000-8000-000000000000'
    const chat = codexChat(r, undefined, { sessionId: stale, sessionStarted: true })
    refuseResume(r, `no rollout found for thread id ${stale}`)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    expect(sentCodex(r, 'thread/resume')).toHaveLength(1)
    expect(sentCodex(r, 'thread/start')).toHaveLength(1)
    expect(r.store.readTranscript(chat)!.items).toContainEqual(expect.objectContaining({ kind: 'error', message: 'Previous Codex thread not found; started a new one.' }))
    expect(r.store.getChat(chat)!.sessionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(r.store.getChat(chat)!.sessionId).not.toBe(stale)
  })

  it('fails the start on any other resume error and keeps the stored id', async () => {
    const r = rig('codex'), stored = '01a237c7-a863-7f73-9160-82ca45e22707'
    const chat = codexChat(r, undefined, { sessionId: stored, sessionStarted: true })
    refuseResume(r, `thread ${stored} already has an active writer`)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(sentCodex(r, 'thread/start')).toEqual([])
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: expect.stringContaining('already has an active writer') }))
    expect(r.store.getChat(chat)!.sessionId).toBe(stored)
    expect(r.sessions.isLive(chat)).toBe(false)
  })
})

describe('codex GUI and terminal toggle on the same thread (DM-1101)', () => {
  it('GUI → terminal ends the app-server and keeps the thread id; terminal → GUI confirms, stops the terminal, then thread/resume on it', async () => {
    const order: string[] = [], changed = vi.fn(), r = rig('codex', { onChatChanged: changed }), chat = codexChat(r)
    await r.sessions.start(chat)
    const threadId = r.store.getChat(chat)!.sessionId!, pid = r.children[0]!.pid!
    expect(threadId).toMatch(/^[0-9a-f-]{36}$/)
    changed.mockClear()
    expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
    // The app-server held the thread's writer lock; the terminal's `codex resume` can take it only once it is gone.
    expect([alive(pid), r.sessions.isLive(chat), r.revoked]).toEqual([false, false, ['grant-1']])
    expect(r.store.getChat(chat)).toMatchObject({ surface: 'terminal', sessionId: threadId, sessionStarted: true })
    expect(changed).toHaveBeenCalledExactlyOnceWith(chat)

    r.state.terminalLive = true
    r.deps.stopTerminal = async (_, generation) => { order.push(`stop:${generation}`); r.state.terminalLive = false }
    const confirm = vi.fn(async () => { order.push('confirm'); return true })
    expect(await r.sessions.setSurface(chat, 'gui', confirm)).toMatchObject({ surface: 'gui' })
    expect(order).toEqual(['confirm', 'stop:terminal-1'])
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    expect(sentCodex(r, 'thread/start')).toHaveLength(1)
    expect(sentCodex(r, 'thread/resume').map(frame => frame.params)).toEqual([expect.objectContaining({ threadId })])
    expect(r.store.getChat(chat)).toMatchObject({ surface: 'gui', sessionId: threadId })
  })

  it('refuses the Terminal switch while a turn runs or a prompt is pending, stopping nothing', async () => {
    for (const firstPrompt of ['[interrupt] essay', '[question]']) {
      const r = rig('codex'), chat = codexChat(r, firstPrompt), lines = heldLines(r)
      await r.sessions.start(chat)
      await eventually(() => firstPrompt === '[question]' ? r.sessions.snapshot(chat).pending !== null : lines.seen.some(raw => raw.includes('"method":"turn/started"')))
      await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
      expect([r.sessions.isLive(chat), r.store.getChat(chat)!.surface, r.revoked]).toEqual([true, 'gui', []])
    }
  })

  it('returns a stopped terminal chat with a thread id to the GUI without asking, and a live terminal only once confirmed', async () => {
    const r = rig('codex'), threadId = '01a237c7-a863-7f73-9160-82ca45e22707'
    const chat = codexChat(r, undefined, { surface: 'terminal', sessionId: threadId, sessionStarted: true })
    const confirm = vi.fn(async () => false)
    r.state.terminalLive = true
    await expect(r.sessions.setSurface(chat, 'gui', confirm)).rejects.toMatchObject({ code: 'cancelled' })
    expect([r.store.getChat(chat)!.surface, r.state.terminalLive]).toEqual(['terminal', true])
    r.state.terminalLive = false
    confirm.mockClear()
    expect(await r.sessions.setSurface(chat, 'gui', confirm)).toMatchObject({ surface: 'gui' })
    expect(confirm).not.toHaveBeenCalled()
    expect(r.store.getChat(chat)).toMatchObject({ sessionId: threadId, sessionStarted: true })
  })
})


describe('codex model and effort chip (agentChat:models, setModel)', () => {
  /** The Codex catalog as main serves it: the chat's live `model/list` through `codexModels.ts`. */
  const codexCatalog = (r: Rig, chat: ChatRef) => async () => codexModelOptions(await r.sessions.codexModelList(chat)!, () => undefined)

  it('lists the live models over model/list and has none to list once the chat stops', async () => {
    const r = rig('codex'), chat = codexChat(r)
    expect(r.sessions.codexModelList(chat)).toBeNull()
    await r.sessions.start(chat)
    const listed = await r.sessions.codexModelList(chat)!
    expect(sentCodex(r, 'model/list')).toEqual([expect.objectContaining({ params: {} })])
    expect((listed as { model: string }[]).map(model => model.model)).toEqual(
      ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'])
    await r.sessions.stop(chat)
    expect(r.sessions.codexModelList(chat)).toBeNull()
  })

  it('sends the chosen model and effort on the next turn/start, keeps the bare id and effort on the record, and says so in the transcript', async () => {
    const r = rig('codex'), chat = codexChat(r, '[text] hello')
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && codexKinds(r, chat).includes('assistant_text'))
    expect(sentCodex(r, 'turn/start')[0].params).not.toHaveProperty('model')
    const before = r.writes.length
    const snapshot = await r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-6.2-astra', effort: 'high' }, codexCatalog(r, chat))
    // Nothing is written for the switch itself (only the catalog read): it applies from the next turn/start.
    expect(codexFrames(r).slice(before).map(frame => frame.method)).toEqual(['model/list'])
    expect(snapshot).toMatchObject({ model: 'gpt-6.2-astra', thinking: 'high' })
    expect(r.store.getChat(chat)).toMatchObject({ model: 'gpt-6.2-astra', thinking: 'high' })
    expect(snapshot.items.at(-1)).toMatchObject({ kind: 'model_change', from: null, to: 'gpt-6.2-astra' })
    await r.sessions.send(chat, { text: '[text] again' })
    expect(sentCodex(r, 'turn/start')[1].params).toMatchObject({ model: 'gpt-6.2-astra', effort: 'high', approvalsReviewer: 'user' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
  })

})

describe('codex model and effort chip: the fake codex control log', () => {
  it('the real fake codex receives the chosen model and effort on the next turn/start (FAKE_AGENT_CONTROL_LOG)', async () => {
    const r = rig('codex'), chat = codexChat(r, '[text] hello'), controls = join(r.root, 'codex-controls.jsonl')
    r.env.FAKE_AGENT_CONTROL_LOG = controls
    await r.sessions.start(chat)
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && codexKinds(r, chat).includes('assistant_text'))
    const catalog = codexModelOptions(await r.sessions.codexModelList(chat)!, () => undefined)
    await r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-6-luna', effort: 'xhigh' }, async () => catalog)
    await r.sessions.send(chat, { text: '[text] again' })
    // The replayed golden reply reuses its item id, so the transcript upserts it: wait for the logged turn/start and idle instead.
    await eventually(() => readFileSync(controls, 'utf8').split('\n').filter(line => line.includes('"method":"turn/start"')).length === 2
      && r.sessions.snapshot(chat).status === 'idle')
    const received = readFileSync(controls, 'utf8').trim().split(/\r?\n/).map(line => (JSON.parse(line) as { frame: { method?: string; params?: Record<string, unknown> } }).frame)
    const turns = received.filter(frame => frame.method === 'turn/start').map(frame => frame.params)
    expect(turns).toHaveLength(2)
    expect(turns[0]).not.toHaveProperty('model')
    expect(turns[1]).toMatchObject({ model: 'gpt-6-luna', effort: 'xhigh' })
    expect(r.store.getChat(chat)).toMatchObject({ model: 'gpt-6-luna', thinking: 'xhigh' })
  })
})

describe('codex model and effort chip: busy, stopped and refused switches', () => {
  it('takes a switch during a running turn without touching it, from the next turn/start', async () => {
    const r = rig('codex'), chat = codexChat(r, '[steer] count'), lines = heldLines(r)
    await r.sessions.start(chat)
    await eventually(() => lines.seen.some(raw => raw.includes('"method":"turn/started"')))
    const catalog = codexModelOptions(await r.sessions.codexModelList(chat)!, () => undefined)
    expect(await r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-6-luna', effort: 'xhigh' }, async () => catalog))
      .toMatchObject({ status: 'busy', model: 'gpt-6-luna', thinking: 'xhigh' })
    expect(sentCodex(r, 'turn/interrupt')).toEqual([])
    expect(sentCodex(r, 'turn/start')).toHaveLength(1)
    expect(sentCodex(r, 'turn/start')[0].params).not.toHaveProperty('model')
  })

  it('switches a stopped chat on its record only, which the relaunch passes on as the bare id and effort', async () => {
    const r = rig('codex'), chat = codexChat(r)
    await r.sessions.start(chat)
    const catalog = codexModelOptions(await r.sessions.codexModelList(chat)!, () => undefined)
    await r.sessions.stop(chat)
    const snapshot = await r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-6.1-terra', effort: 'max' }, async () => catalog)
    expect(snapshot).toMatchObject({ model: 'gpt-6.1-terra', thinking: 'max' })
    expect(r.store.getChat(chat)).toMatchObject({ model: 'gpt-6.1-terra', thinking: 'max' })
    await r.sessions.start(chat)
    expect(sentCodex(r, 'thread/resume')[0].params).toMatchObject({ model: 'gpt-6.1-terra' })
    await r.sessions.send(chat, { text: '[text] hello' })
    expect(sentCodex(r, 'turn/start')[0].params).toMatchObject({ model: 'gpt-6.1-terra', effort: 'max' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
  })

  it('refuses a model or effort the catalog does not list, or another provider, with nothing recorded', async () => {
    const r = rig('codex'), chat = codexChat(r)
    await r.sessions.start(chat)
    const catalog = codexModelOptions(await r.sessions.codexModelList(chat)!, () => undefined), record = r.store.getChat(chat)
    await expect(r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-9' }, async () => catalog)).rejects.toMatchObject({ code: 'invalid_input' })
    // `minimal` is no Codex effort (the catalog offers low through max: `ultra` has no thinking level).
    await expect(r.sessions.setModel(chat, { provider: 'codex', modelId: 'gpt-6.2-sol', effort: 'minimal' }, async () => catalog)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(r.sessions.setModel(chat, { provider: 'openai-codex', modelId: 'gpt-6.2-sol' }, async () => catalog)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(r.store.getChat(chat)).toEqual(record)
  })
})
describe('codex legacy terminal chat switching to the GUI', () => {
  /** A Codex chat its terminal started: `sessionStarted` with no thread id, which `codexLaunch` never learns. */
  const legacy = (r: Rig) => codexChat(r, undefined, { surface: 'terminal', sessionStarted: true })

  it('asks first, changes nothing without a yes, then starts a new Codex thread', async () => {
    const r = rig('codex'), chat = legacy(r)
    await expect(r.sessions.setSurface(chat, 'gui')).rejects.toMatchObject({ code: 'busy' })
    const refuse = vi.fn(async () => false)
    await expect(r.sessions.setSurface(chat, 'gui', refuse)).rejects.toMatchObject({ code: 'cancelled' })
    expect([refuse.mock.calls.length, r.store.getChat(chat)!.surface]).toEqual([1, 'terminal'])
    const confirm = vi.fn(async () => true)
    expect(await r.sessions.setSurface(chat, 'gui', confirm)).toMatchObject({ surface: 'gui' })
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: chat.id }))
    await r.sessions.start(chat)
    expect([sentCodex(r, 'thread/resume'), sentCodex(r, 'thread/start').length]).toEqual([[], 1])
    expect(r.store.getChat(chat)!.sessionId).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('a Codex chat that already has a thread id switches without asking', async () => {
    const r = rig('codex'), chat = codexChat(r, undefined, { surface: 'terminal', sessionStarted: true, sessionId: '01a237c7-a863-7f73-9160-82ca45e22707' })
    expect(await r.sessions.setSurface(chat, 'gui')).toMatchObject({ surface: 'gui' })
  })
})

describe('codex native GUI disposal ends the process tree', () => {
  /**
   * A Codex app-server that ignores stdin EOF, with a child of its own (the probe saw one that did not exit): quit,
   * untrack and agent removal end both through the process-tree kill.
   */
  function lingeringRig() {
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm codex tree ')))
    const { fixture, log } = lingeringCodex(directory)
    const r = rig('codex', {}, fixture)
    cleanups.push(async () => { removeScratch(directory) })
    return { r, log }
  }
  const treeAlive = (log: string) => codexTreePids(log).map(alive)

  it('on quit (dispose)', async () => {
    const { r, log } = lingeringRig(), chat = codexChat(r)
    await r.sessions.start(chat)
    expect(treeAlive(log)).toEqual([true, true])
    await r.sessions.dispose()
    expect(treeAlive(log)).toEqual([false, false])
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('on untrack (releaseFolder)', async () => {
    const { r, log } = lingeringRig(), chat = codexChat(r)
    await r.sessions.start(chat)
    const seen: boolean[][] = []
    await r.sessions.releaseFolder(r.repo, async () => { seen.push(treeAlive(log)) })
    expect(seen).toEqual([[false, false]])
    expect(r.sessions.isLive(chat)).toBe(false)
  })

  it('on agent removal (endAgent)', async () => {
    const { r, log } = lingeringRig(), chat = codexChat(r)
    await r.sessions.start(chat)
    await r.sessions.endAgent('codex')
    expect([treeAlive(log), r.revoked, r.sessions.isLive(chat)]).toEqual([[false, false], ['grant-1'], false])
  })
})

type AcpFrame = { jsonrpc?: string; id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown }
const acpFrames = (r: Rig): AcpFrame[] => r.writes.map(line => JSON.parse(line) as AcpFrame)
const sentAcp = (r: Rig, method: string) => acpFrames(r).filter(frame => frame.method === method)
const acpKinds = (r: Rig, chat: ChatRef) => r.store.readTranscript(chat)!.items.map(item => item.kind)
const acpStatuses = (r: Rig, chat: ChatRef) => r.pushes.flatMap(event => event.type === 'status' && event.chatId === chat.id ? [event.status] : [])
/** An Antigravity chat over the fake agy (`fakeAntigravity.mjs`); `patch` sets fields such as its permission mode. */
function acpChat(r: Rig, patch: Partial<ChatRecord> = {}, fields: Partial<Parameters<Rig['store']['createChat']>[0]> = {}): ChatRecord {
  const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui', ...fields })
  return Object.keys(patch).length ? r.store.updateChat(chat, patch as Parameters<Rig['store']['updateChat']>[1]) : chat
}
/** The frames the fake agy received, per process, in arrival order (FAKE_AGENT_CONTROL_LOG). */
function acpReceived(r: Rig): () => Array<{ pid: number; frame: AcpFrame }> {
  const file = join(r.root, 'agy-frames.jsonl')
  r.env.FAKE_AGENT_CONTROL_LOG = file
  return () => existsSync(file) ? readFileSync(file, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { pid: number; frame: AcpFrame }) : []
}
const APPROVAL_TURN = 'Create approved.txt (approval_allow)'

describe('antigravity native GUI start and resume', () => {
  it('spawns agy acp, applies Auto once the session answers, runs the first message and stores the session id', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    const snapshot = await r.sessions.start(chat, { firstMessage: 'Think briefly about turn_text' })
    expect(r.steps).toEqual(['auth', 'issue', 'spawn', 'bind'])
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === 'acp')
    expect(launches.map(row => row.argv)).toEqual([['acp']])
    // The session/new answer is the init golden's (mode default, Auto offered): set_mode auto once, before the prompt.
    expect(acpFrames(r).map(frame => frame.method)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/prompt'])
    expect(sentAcp(r, 'session/set_mode')).toEqual([{ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: { sessionId: 'session-0001', modeId: 'auto' } }])
    expect(sentAcp(r, 'session/prompt')[0].params).toEqual({ sessionId: 'session-0001', prompt: [{ type: 'text', text: 'Think briefly about turn_text' }] })
    expect(snapshot).toMatchObject({ surface: 'gui', mode: 'auto' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    expect(acpStatuses(r, chat)).toEqual(['starting', 'idle', 'busy', 'idle'])
    expect(r.store.readTranscript(chat)!.items.flatMap(item => item.kind === 'user_message' || item.kind === 'assistant_text' ? [item.text] : []))
      .toEqual(['Think briefly about turn_text', 'Seven is the fourth prime number and the smallest number of sides of a regular polygon that cannot be constructed with a compass and straightedge.'])
    expect(r.store.getChat(chat)).toMatchObject({ sessionId: 'session-0001', sessionStarted: true, kickoffSent: true })
    // Antigravity gets no Claude settings or Skitarii files: its instructions go over the protocol.
    expect(existsSync(join(r.userData, 'agents', 'settings', `${chat.id}.json`))).toBe(false)
    expect(existsSync(join(r.userData, 'agents', 'omp', chat.id))).toBe(false)
    expect(sentAcp(r, 'session/new')[0].params).toMatchObject({ cwd: r.repo, mcpServers: [expect.objectContaining({ name: 'darkmechanicus' })], _meta: { antigravity: { systemPrompt: { append: expect.stringContaining('Dark Mechanicus') } } } })
  })

  it('resumes the stored session on the next send: session/resume with its id, then the prompt', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.start(chat)
    await r.sessions.stop(chat)
    expect(r.sessions.snapshot(chat).status).toBe('exited')
    await r.sessions.send(chat, { text: 'Again, turn_text' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    const pids = [...new Set(received().map(entry => entry.pid))]
    expect(pids).toHaveLength(2)
    const second = received().filter(entry => entry.pid === pids[1]).map(entry => entry.frame)
    expect(second.map(frame => frame.method)).toEqual(['initialize', 'session/resume', 'session/set_mode', 'session/prompt'])
    expect(second[1].params).toMatchObject({ sessionId: 'session-0001', cwd: r.repo })
    expect(second[3].params).toEqual({ sessionId: 'session-0001', prompt: [{ type: 'text', text: 'Again, turn_text' }] })
    expect(r.store.getChat(chat)).toMatchObject({ sessionId: 'session-0001', sessionStarted: true })
  })
})

describe('antigravity surface switch keeps the conversation', () => {
  it('Terminal then GUI and a send: session/resume carries the original id', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.start(chat)
    await r.sessions.stop(chat)
    expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
    expect(await r.sessions.setSurface(chat, 'gui')).toMatchObject({ surface: 'gui' })
    await r.sessions.send(chat, { text: 'Back again, turn_text' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    const resumes = received().filter(entry => entry.frame.method === 'session/resume')
    expect(resumes.map(entry => entry.frame.params)).toEqual([expect.objectContaining({ sessionId: 'session-0001' })])
  })
})

/** The fake agy's `session/new` answer (the init golden's), rewritten by `edit`. */
function sessionAnswer(edit: (answer: { result: { modes: { currentModeId: string; availableModes: Array<{ id: string }> }; configOptions: Array<{ id: string }> } }) => unknown): string {
  return editedFixtures(directory => {
    const file = join(directory, 'antigravity', 'init.out.jsonl')
    const lines = readFileSync(file, 'utf8').split('\n')
    const answer = JSON.parse(lines[1])
    lines[1] = JSON.stringify(edit(answer) ?? answer)
    writeFileSync(file, lines.join('\n'))
  })
}

describe('antigravity native GUI modes', () => {
  it('keeps the session mode when it offers none of the chat\'s, and the snapshot says which mode is in effect', async () => {
    const fixture = sessionAnswer(answer => { answer.result.modes.availableModes = answer.result.modes.availableModes.filter(mode => mode.id !== 'auto') })
    const r = rig('antigravity', {}, fixture), chat = acpChat(r)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle', mode: 'default' })
    expect(sentAcp(r, 'session/set_mode')).toEqual([])
    expect(r.store.getChat(chat)!.permissionMode).toBeUndefined()
  })

  it('reports a live session mode Dark Mechanicus does not know as null', async () => {
    const fixture = sessionAnswer(answer => {
      answer.result.modes = { currentModeId: 'review', availableModes: [{ id: 'review' }] }
      answer.result.configOptions = answer.result.configOptions.filter(option => option.id !== 'mode')
    })
    const r = rig('antigravity', {}, fixture), chat = acpChat(r)
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle', mode: null })
    expect(sentAcp(r, 'session/set_mode')).toEqual([])
  })

  it('sends nothing for a mode the session is already in, and reports an unattended chat as unattended', async () => {
    for (const permissionMode of ['default', 'unattended'] as const) {
      const r = rig('antigravity'), chat = acpChat(r, { permissionMode })
      expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle', mode: permissionMode })
      expect(sentAcp(r, 'session/set_mode')).toEqual([])
    }
  })
})

describe('antigravity native GUI start refusals', () => {
  it('fails a start agy refuses with any other error, revoking its grant and keeping no session', async () => {
    const fixture = sessionAnswer(() => ({ jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'Internal error: workspace unavailable' } }))
    const r = rig('antigravity', {}, fixture), chat = acpChat(r)
    expect(await r.sessions.start(chat, { firstMessage: 'hello' })).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'Internal error: workspace unavailable' }))
    expect([alive(r.children[0]!.pid!), r.revoked, r.sessions.isLive(chat), r.store.getChat(chat)!.sessionId]).toEqual([false, ['grant-1'], false, null])
    expect(sentAcp(r, 'session/prompt')).toEqual([])
  })

  it('fails a launch that carries no ACP session parameters and revokes its grant', async () => {
    const r = rig('antigravity'), chat = acpChat(r), start = r.deps.startProcess!
    // The manager hands the process starter its launch spec object, then reads the ACP session parameters from it.
    r.deps.startProcess = spec => { Reflect.deleteProperty(spec, 'acpSession'); return start(spec) }
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'status', status: 'failed', detail: 'The Antigravity launch has no session parameters.' }))
    expect([r.revoked, r.sessions.isLive(chat)]).toEqual([['grant-1'], false])
  })
})

describe('antigravity native GUI turn ends', () => {
  it('tells an idle listener whether the turn ended normally: a Stop is not a completed turn, a finished one is', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    const ends: boolean[] = []
    r.sessions.onIdle((_chatId, completed) => { ends.push(completed) })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    await r.sessions.interrupt(chat)
    await eventually(() => ends.length === 1)
    await r.sessions.send(chat, { text: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    await r.sessions.answer(chat, { promptId: r.sessions.snapshot(chat).pending!.id, optionId: 'allow_once' })
    await eventually(() => ends.length === 2)
    expect(ends).toEqual([false, true])
  })
})

describe('antigravity native GUI approvals and Stop', () => {
  it('replays a held approval to a later attach, writes exactly one answer frame and records it once', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    expect(pending).toMatchObject({ kind: 'approval', title: 'echo "yes" > approved.txt', arbitration: { state: 'off', reason: null } })
    // A renderer that attaches later reads the same prompt from a fresh snapshot and the attention list.
    expect(r.sessions.snapshot(chat).pending).toEqual(pending)
    expect(r.sessions.attention(r.repo)).toEqual([expect.objectContaining({ chatId: chat.id, promptId: pending.id, kind: 'approval', shown: true })])
    await r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })
    await expect(r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })).rejects.toMatchObject({ code: 'stale_prompt' })
    expect(acpFrames(r).filter(frame => frame.id === '1' && frame.method === undefined)).toEqual([{ jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'selected', optionId: 'allow' } } }])
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'approval_request' || item.kind === 'approval_decision')).toEqual([
      expect.objectContaining({ kind: 'approval_request', requestId: pending.id, category: 'command' }),
      expect.objectContaining({ kind: 'approval_decision', requestId: pending.id, decision: 'allow_once', decidedBy: 'person' })
    ])
    expect(r.sessions.snapshot(chat).pending).toBeNull()
  })

  it('Stop while an approval is held cancels it and the turn, and the process stays up', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pending = r.sessions.snapshot(chat).pending!
    await r.sessions.interrupt(chat)
    expect(r.sessions.snapshot(chat).pending).toBeNull()
    expect(acpFrames(r).slice(-2)).toEqual([
      { jsonrpc: '2.0', id: '1', result: { outcome: { outcome: 'cancelled' } } },
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'session-0001' } }
    ])
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(r.store.readTranscript(chat)!.items).toContainEqual(expect.objectContaining({ kind: 'approval_decision', requestId: pending.id, decision: 'cancelled' }))
    expect(acpKinds(r, chat)).toContain('turn_stopped')
    await expect(r.sessions.answer(chat, { promptId: pending.id, optionId: 'allow_once' })).rejects.toMatchObject({ code: 'stale_prompt' })
    expect(alive(r.children[0]!.pid!)).toBe(true)
  })

  it('stopping the chat with an approval held drops it, ends the process and revokes its grant', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const pid = r.children[0]!.pid!
    await r.sessions.stop(chat)
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'exited', pending: null, queued: 0 })
    expect([alive(pid), r.revoked, r.sessions.isLive(chat), r.sessions.attention(r.repo)]).toEqual([false, ['grant-1'], false, []])
  })
})

describe('antigravity native GUI prompts while busy (D3: queued, never sent mid-turn)', () => {
  it('queues a prompt sent during a turn with a truthful count and sends it when the turn ends', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    await r.sessions.send(chat, { text: 'Then turn_text' })
    expect(sentAcp(r, 'session/prompt')).toHaveLength(1)
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'busy', queued: 1 })
    await r.sessions.answer(chat, { promptId: r.sessions.snapshot(chat).pending!.id, optionId: 'allow_once' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).filter(kind => kind === 'assistant_text').length === 2)
    expect(sentAcp(r, 'session/prompt').map(frame => frame.params!.prompt)).toEqual([[{ type: 'text', text: APPROVAL_TURN }], [{ type: 'text', text: 'Then turn_text' }]])
    expect(r.pushes.flatMap(event => event.type === 'queued' && event.chatId === chat.id ? [event.count] : [])).toEqual([1, 0])
    expect(r.sessions.snapshot(chat).queued).toBe(0)
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message').map(item => item.text)).toEqual([APPROVAL_TURN, 'Then turn_text'])
  })

  it('a Stop that starts the queued turn keeps the chat alive past the five-second interrupt deadline', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    await r.sessions.send(chat, { text: `Again ${APPROVAL_TURN}` })
    const pushed = r.deps.push
    const next = new Promise<void>(resolve => {
      r.deps.push = event => { pushed(event); if (event.type === 'queued' && event.count === 0) resolve() }
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await r.sessions.interrupt(chat)
    await next
    await vi.advanceTimersByTimeAsync(5000)
    vi.useRealTimers()
    expect(r.pushes.some(event => event.type === 'status' && event.status === 'failed')).toBe(false)
    expect([r.sessions.isLive(chat), r.sessions.snapshot(chat).status, sentAcp(r, 'session/prompt').length]).toEqual([true, 'busy', 2])
  })

  it('refuses an empty turn as invalid input with nothing written', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const before = r.writes.length
    await expect(r.sessions.send(chat, { text: '' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(r.writes.length).toBe(before)
  })
})

describe('antigravity native GUI images, threads and tool images', () => {
  it('sends a staged image through the chat-image path and names only its ref in the transcript', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    const image = await r.sessions.stageImage(chat, SWATCH)
    await r.sessions.send(chat, { text: 'What colour is this image_in?', imageIds: [image.id] })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    expect(sentAcp(r, 'session/prompt')[0].params!.prompt).toEqual([{ type: 'text', text: 'What colour is this image_in?' }, { type: 'image', mimeType: 'image/png', data: SWATCH.toString('base64') }])
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'user_message')).toEqual([expect.objectContaining({ text: 'What colour is this image_in?', images: [image] })])
    expect(filesUnder(join(r.userData, 'agents', 'chats')).join('\n')).not.toContain(SWATCH.toString('base64'))
  })

  it('shows DM\'s own copy of a screenshot on the computer_screenshot card', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.send(chat, { text: 'Take a screenshot (image_result)' })
    // The golden's call asks first (mode default).
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(r.sessions.addComputerScreen(chat.id, SWATCH)).toBe(true)
    await r.sessions.answer(chat, { promptId: r.sessions.snapshot(chat).pending!.id, optionId: 'allow_once' })
    await eventually(() => r.sessions.snapshot(chat).items.some(item => item.kind === 'tool_call' && (item.images?.length ?? 0) === 1))
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    const tool = r.sessions.snapshot(chat).items.find(item => item.kind === 'tool_call')!
    expect(tool).toMatchObject({ name: 'computer_screenshot', status: 'completed', images: [expect.objectContaining({ mime: 'image/png' })],
      resultSummary: 'Image size: 32x32 pixels.' })
  })

  it('binds a native subagent to the attempt its prompt claims once the project verifies it', async () => {
    const fixture = editedFixtures(directory => {
      const file = join(directory, 'antigravity', 'subagent.out.jsonl')
      writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"Prompt":"Run the shell command', `"Prompt":"Claim ${CLAIM}. Run the shell command`))
    })
    const r = rig('antigravity', {}, fixture)
    verifiedClaim(r, 'DM-442')
    const chat = acpChat(r, {}, { role: 'orchestrator', runId: RUN })
    await r.sessions.send(chat, { text: 'Use invoke_subagent once (subagent)' })
    await settled(r)
    await eventually(() => r.deps.bindings.threadsOf(chat).length === 1)
    expect(r.claims.verified).toEqual([ATTEMPT])
    expect(r.deps.bindings.threadsOf(chat)).toEqual([expect.objectContaining({ kind: 'attempt', attemptId: ATTEMPT, threadId: expect.stringContaining('thread:call_') })])
    const stored = () => r.store.readTranscript(chat)!.items.filter(item => item.kind === 'thread')
    await eventually(() => r.sessions.snapshot(chat).pending !== null && stored()[0]?.callsign?.ticketKey === 'DM-442')
    expect(stored()).toMatchObject([{ state: 'running', callsign: { role: 'Acolyte', ticketKey: 'DM-442', ticketVerified: true } }])
    // The subagent's own command asks: nothing ties its call to the thread, so the request names nobody.
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ title: 'git log --oneline', threadId: null, callsign: null })
    for (const text of [readFileSync(r.bindingsFile, 'utf8'), JSON.stringify(r.pushes), JSON.stringify(r.store.readTranscript(chat))]) expect(text).not.toContain(CLAIM.split('.')[1])
    await r.sessions.stop(chat)
    expect(stored()).toMatchObject([{ state: 'failed' }])
  })
})

describe('antigravity native GUI exit, sign-out and grants', () => {
  it('reports an exit with a masked stderr tail, revokes the grant and leaves no child', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const pid = r.children[0]!.pid!
    await r.sessions.send(chat, { text: '[crash]' })
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    const exit = r.pushes.filter(event => event.type === 'status' && event.status === 'failed').at(-1)
    expect(exit).toMatchObject({ detail: expect.stringMatching(/fake-agent crash [^]*cannot open "media_0\.png"/) })
    expect(JSON.stringify(r.pushes)).not.toContain(r.token)
    expect(JSON.stringify(r.pushes)).not.toMatch(/someone|system_generated/)
    // The pid dies before the cleanup barrier (stop, close, revocation, descriptor) settles: wait for the chat itself.
    await eventually(() => !alive(pid) && !r.sessions.isLive(chat))
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('a start agy refuses with -32000 ends signed_out with an auth_required item, revokes the grant and pauses the run', async () => {
    const r = rig('antigravity'), chat = acpChat(r, {}, { role: 'orchestrator', runId: RUN })
    r.env.FAKE_AGENT_SIGNED_OUT = '1'
    expect(await r.sessions.start(chat, { firstMessage: 'hello' })).toMatchObject({ status: 'signed_out' })
    expect(r.sessions.snapshot(chat).items).toEqual([expect.objectContaining({ kind: 'auth_required', agent: 'antigravity', message: 'Authentication required', cutShort: false })])
    expect(acpStatuses(r, chat).at(-1)).toBe('signed_out')
    expect(acpStatuses(r, chat)).not.toContain('failed')
    expect(sentAcp(r, 'session/prompt')).toEqual([])
    expect([alive(r.children[0]!.pid!), r.revoked, r.sessions.isLive(chat)]).toEqual([false, ['grant-1'], false])
    expect(r.store.getChat(chat)!.sessionId).toBeNull()
    expect(r.store.getChat(chat)!.kickoffSent).not.toBe(true)
    await eventually(() => r.state.pauses.length === 1)
    expect(r.state.pauses).toEqual([SIGNED_OUT_PAUSE_REASON])
  })
})

describe('antigravity native GUI grants and surfaces', () => {
  it('revokes the grant and ends the process on stop, untrack and quit', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const first = r.children[0]!.pid!
    await r.sessions.stop(chat)
    expect([alive(first), r.revoked]).toEqual([false, ['grant-1']])
    await r.sessions.start(chat)
    const second = r.children[1]!.pid!
    await r.sessions.releaseFolder(r.repo, async () => undefined)
    expect([alive(second), r.revoked]).toEqual([false, ['grant-1', 'grant-2']])
    await r.sessions.start(chat)
    const third = r.children[2]!.pid!
    await r.sessions.dispose()
    expect([alive(third), r.revoked]).toEqual([false, ['grant-1', 'grant-2', 'grant-3']])
  })

  it('switches to the terminal by ending the process and keeping the session, and back without asking', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const pid = r.children[0]!.pid!
    expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
    expect([alive(pid), r.revoked, r.store.getChat(chat)!.sessionId]).toEqual([false, ['grant-1'], 'session-0001'])
    const confirm = vi.fn(async () => true)
    expect(await r.sessions.setSurface(chat, 'gui', confirm)).toMatchObject({ surface: 'gui' })
    expect(confirm).not.toHaveBeenCalled()
  })
})

describe('the other GUI protocols keep their own branches beside antigravity', () => {
  it.each(['claude', 'omp', 'codex'] as const)('%s writes no ACP frame and reports no Antigravity mode', async (kind) => {
    const r = rig(kind), chat = r.newChat()
    const snapshot = await r.sessions.start(chat)
    expect(snapshot).toMatchObject({ status: 'idle' })
    expect(snapshot).not.toHaveProperty('mode')
    expect(r.writes.filter(line => /"method":"session\//.test(line))).toEqual([])
  })
})

/** The chat bridge, bundled as `npm run build` emits it, beside a fake `dm` (`cli.js`) in the rig's app folder. */
async function builtBridge(r: Rig): Promise<void> {
  const out = await buildChatBridge(r.root)
  writeFileSync(join(out, 'cli.js'), `
let input = ''
process.stdin.on('data', chunk => { input += chunk })
process.stdin.on('end', () => {
  const data = { from: 'fake dm', argv: process.argv.slice(4), input: JSON.parse(input), granted: process.env.DM_SESSION_TOKEN === ${JSON.stringify(r.token)} }
  process.stdout.write(JSON.stringify({ ok: true, data }))
})
`)
}

describe('antigravity native GUI chat bridge (DM-1226)', () => {
  it('passes one darkmechanicus MCP server, holding no grant, on the start and again on the resume', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.start(chat)
    await r.sessions.stop(chat)
    await r.sessions.send(chat, { text: 'Again, turn_text' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    const starts = received().filter(entry => entry.frame.method === 'session/new' || entry.frame.method === 'session/resume')
    expect(starts.map(entry => entry.frame.method)).toEqual(['session/new', 'session/resume'])
    for (const { frame } of starts) {
      expect(frame.params!.mcpServers).toEqual([{ name: 'darkmechanicus', command: process.execPath, args: [join(r.root, 'out', 'main', 'chatBridge.js')], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] }])
    }
    expect(JSON.stringify(received())).not.toContain(r.token)
  })

  it('shows a completed dm_call tool card whose result came from the fake dm, through the fake agy\'s bridge scenario', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await builtBridge(r)
    await r.sessions.send(chat, { text: 'Call the bridge' })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && acpKinds(r, chat).includes('assistant_text'))
    const tool = r.store.readTranscript(chat)!.items.find((item): item is Extract<ChatItem, { kind: 'tool_call' }> => item.kind === 'tool_call')!
    expect(tool).toMatchObject({ name: 'dm_call', status: 'completed', input: { command: 'get_capabilities' } })
    expect(tool.resultSummary).toContain('"from": "fake dm"')
    expect(tool.resultSummary).toContain('"granted": true')
    expect(tool.resultSummary).toContain('"call",\n    "get_capabilities",\n    "-"')
    expect(JSON.stringify(r.store.readTranscript(chat))).not.toContain(r.token)
  })
})

const ACP_CATALOG = antigravityModelOptions(JSON.parse(readFileSync(new URL('./__fixtures__/antigravity/init.out.jsonl', import.meta.url), 'utf8').split(/\r?\n/)[1]).result)
const NEON_HIGH = { provider: 'antigravity', modelId: 'gemini-4-neon', effort: 'high' } as const
const agyArgv = (r: Rig): string[][] => readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { mode: string; argv: string[] }).filter(row => row.mode === 'acp').map(row => row.argv)
const lastProcessFrames = (received: ReturnType<typeof acpReceived>): AcpFrame[] => {
  const all = received(), pid = all.at(-1)!.pid
  return all.filter(entry => entry.pid === pid).map(entry => entry.frame)
}

describe('antigravity model and effort chip', () => {
  it('a live chat gets session/set_model with the rebuilt id, stores model and thinking, and records a model_change item', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const snapshot = await r.sessions.setModel(chat, NEON_HIGH, async () => ACP_CATALOG)
    expect(sentAcp(r, 'session/set_model')).toEqual([{ jsonrpc: '2.0', id: expect.any(Number), method: 'session/set_model', params: { sessionId: 'session-0001', modelId: 'gemini-4-neon-high' } }])
    expect(r.store.getChat(chat)).toMatchObject({ model: 'gemini-4-neon', thinking: 'high' })
    expect(snapshot).toMatchObject({ model: 'gemini-4-neon', thinking: 'high' })
    expect(r.store.readTranscript(chat)!.items.filter(item => item.kind === 'model_change')).toEqual([expect.objectContaining({ from: null, to: 'gemini-4-neon' })])
    expect(r.pushes).toContainEqual(expect.objectContaining({ type: 'item', item: expect.objectContaining({ kind: 'model_change', to: 'gemini-4-neon' }) }))
  })

  it('sends the same choice again after the process restarts, once the resumed session answers', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.start(chat)
    await r.sessions.setModel(chat, NEON_HIGH, async () => ACP_CATALOG)
    await r.sessions.stop(chat)
    await r.sessions.start(chat)
    // The fake's frames arrive on its own stdout after `start` resolves: wait for the state the test means.
    const resent = () => lastProcessFrames(received).filter(frame => frame.method === 'session/set_model').map(frame => frame.params)
    await eventually(() => resent().length > 0)
    expect(lastProcessFrames(received).map(frame => frame.method)).toContain('session/resume')
    expect(resent()).toEqual([{ sessionId: 'session-0001', modelId: 'gemini-4-neon-high' }])
  })

  it('a stopped chat stores the choice only, which its next start applies', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    expect(await r.sessions.setModel(chat, NEON_HIGH, async () => ACP_CATALOG)).toMatchObject({ status: 'exited', model: 'gemini-4-neon', thinking: 'high' })
    expect(r.writes).toEqual([])
    await r.sessions.start(chat)
    // The fake's frames arrive on its own stdout after `start` resolves: wait for the state the test means.
    const setModels = () => received().filter(entry => entry.frame.method === 'session/set_model').map(entry => entry.frame.params)
    await eventually(() => setModels().length > 0)
    expect(setModels()).toEqual([{ sessionId: 'session-0001', modelId: 'gemini-4-neon-high' }])
  })

  it('refuses a model or effort the session catalog lacks and writes nothing', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    await expect(r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'no-such-model' }, async () => ACP_CATALOG)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'gemini-4-carbon', effort: 'xhigh' }, async () => ACP_CATALOG)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(sentAcp(r, 'session/set_model')).toEqual([])
    expect(r.store.getChat(chat)!.model).toBeNull()
  })
})

describe('antigravity model chip: kept and absent efforts', () => {
  it('keeps the chat\'s effort across a switch to a model that takes it, and sends none for a model chosen with none kept', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    await r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'gemini-4-carbon' }, async () => ACP_CATALOG)
    expect(r.store.getChat(chat)!.thinking).toBeNull()
    await r.sessions.setModel(chat, NEON_HIGH, async () => ACP_CATALOG)
    await r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'gemini-4-hydrogen' }, async () => ACP_CATALOG)
    expect(r.store.getChat(chat)).toMatchObject({ model: 'gemini-4-hydrogen', thinking: 'high' })
    expect(sentAcp(r, 'session/set_model').map(frame => (frame.params as { modelId: string }).modelId)).toEqual(['gemini-4-carbon-high', 'gemini-4-neon-high', 'gemini-4-hydrogen-high'])
  })

  it('applies a stored model with no stored effort once the session answers', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'gemini-4-carbon' }, async () => ACP_CATALOG)
    await r.sessions.start(chat)
    // The fake's frames arrive on its own stdout after `start` resolves: wait for the state the test means.
    const models = () => received().filter(entry => entry.frame.method === 'session/set_model').map(entry => (entry.frame.params as { modelId: string }).modelId)
    await eventually(() => models().length > 0)
    expect(models()).toEqual(['gemini-4-carbon-high'])
  })
})

describe('antigravity permission mode', () => {
  it('switches among the asking modes in place with session/set_mode and stores the mode, with no restart', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const before = r.children.length
    const snapshot = await r.sessions.setMode(chat, 'plan')
    expect(sentAcp(r, 'session/set_mode').map(frame => frame.params)).toEqual([{ sessionId: 'session-0001', modeId: 'auto' }, { sessionId: 'session-0001', modeId: 'plan' }])
    expect(snapshot).toMatchObject({ mode: 'plan', modes: ['default', 'accept-edits', 'auto', 'plan'] })
    expect(r.store.getChat(chat)!.permissionMode).toBe('plan')
    expect(r.children).toHaveLength(before)
    await eventually(() => r.sessions.snapshot(chat).mode === 'plan')
  })

  it('relaunches an idle Auto chat with --dangerously-skip-permissions on the same session, and back without it', async () => {
    const r = rig('antigravity'), chat = acpChat(r), received = acpReceived(r)
    await r.sessions.start(chat)
    const unattended = await r.sessions.setMode(chat, 'unattended')
    expect(agyArgv(r)).toEqual([['acp'], ['acp', '--dangerously-skip-permissions']])
    expect(lastProcessFrames(received).map(frame => frame.method)).toEqual(['initialize', 'session/resume'])
    expect(lastProcessFrames(received)[1].params).toMatchObject({ sessionId: 'session-0001' })
    expect(unattended).toMatchObject({ status: 'idle', mode: 'unattended' })
    expect(r.store.getChat(chat)).toMatchObject({ permissionMode: 'unattended', sessionId: 'session-0001' })
    const auto = await r.sessions.setMode(chat, 'auto')
    expect(agyArgv(r)).toEqual([['acp'], ['acp', '--dangerously-skip-permissions'], ['acp']])
    expect(lastProcessFrames(received)[1].params).toMatchObject({ sessionId: 'session-0001' })
    expect(auto).toMatchObject({ status: 'idle', mode: 'auto' })
    expect(r.store.getChat(chat)!.permissionMode).toBe('auto')
  })

})

describe('antigravity permission mode refusals', () => {
  it('refuses to or from unattended while a turn runs or a prompt waits, and leaves the process and record alone', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    const child = r.children.at(-1)
    await expect(r.sessions.setMode(chat, 'unattended')).rejects.toMatchObject({ code: 'busy', message: expect.stringContaining('idle') })
    expect(r.children).toHaveLength(1)
    expect(r.children[0]).toBe(child)
    expect(r.sessions.snapshot(chat)).toMatchObject({ status: 'busy' })
    expect(r.sessions.snapshot(chat).pending).not.toBeNull()
    expect(r.store.getChat(chat)!.permissionMode).toBe('default')
    expect(agyArgv(r)).toEqual([['acp']])
  })

  it('refuses a way back from unattended while a turn runs', async () => {
    const r = rig('antigravity'), chat = acpChat(r, { permissionMode: 'unattended' })
    await r.sessions.start(chat, { firstMessage: APPROVAL_TURN })
    await eventually(() => r.sessions.snapshot(chat).status === 'busy')
    await expect(r.sessions.setMode(chat, 'auto')).rejects.toMatchObject({ code: 'busy' })
    expect(r.store.getChat(chat)!.permissionMode).toBe('unattended')
    expect(agyArgv(r)).toEqual([['acp', '--dangerously-skip-permissions']])
  })

  it('stores the mode of a stopped chat that has run, which its next launch asks for', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    await r.sessions.stop(chat)
    expect(await r.sessions.setMode(chat, 'plan')).toMatchObject({ status: 'exited', mode: 'plan' })
    expect(r.store.getChat(chat)!.permissionMode).toBe('plan')
  })

  it('stores the mode of a stopped chat for its next launch, and refuses one the live session does not offer', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    expect(await r.sessions.setMode(chat, 'unattended')).toMatchObject({ status: 'exited', mode: 'unattended' })
    expect(r.children).toEqual([])
    await r.sessions.start(chat)
    expect(agyArgv(r)).toEqual([['acp', '--dangerously-skip-permissions']])
    const asking = acpChat(r)
    await r.sessions.start(asking)
    await expect(r.sessions.setMode(asking, 'unknown-mode' as 'plan')).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('refuses any chat whose agent is not Antigravity', async () => {
    for (const kind of ['claude', 'omp', 'codex'] as const) {
      const r = rig(kind), chat = r.newChat()
      await expect(r.sessions.setMode(chat, 'plan')).rejects.toMatchObject({ code: 'unsupported_agent' })
      expect(r.writes).toEqual([])
    }
  })
})

describe('antigravity permission mode of a cult member', () => {
  it('never restarts a cult member for unattended, which its cult would read as the member leaving, and still switches the asking modes', async () => {
    const r = rig('antigravity'), chat = acpChat(r, {}, { role: 'orchestrator', cultRunId: 'cr_gui', cultRole: 'magos' })
    await writeCultRules(r.userData, chat.id, 'Magos rules.', 'antigravity')
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const exits: string[] = []
    r.sessions.onExit(chatId => exits.push(chatId))
    await expect(r.sessions.setMode(chat, 'unattended')).rejects.toMatchObject({ code: 'unsupported', message: expect.stringContaining('cult member') })
    expect([exits, r.sessions.isLive(chat), r.store.getChat(chat)!.permissionMode]).toEqual([[], true, undefined])
    expect(await r.sessions.setMode(chat, 'plan')).toMatchObject({ mode: 'plan' })
    expect(r.children).toHaveLength(1)
  })
})

describe('antigravity permission mode: concurrent, redundant and elsewhere', () => {
  it('refuses a second mode switch while one restarts the process, and the first still completes', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const first = r.sessions.setMode(chat, 'unattended')
    await expect(r.sessions.setMode(chat, 'plan')).rejects.toMatchObject({ code: 'busy', message: 'The chat is already switching its mode.' })
    expect(await first).toMatchObject({ status: 'idle', mode: 'unattended' })
  })

  it('refuses a mode switch while the chat starts or while its terminal runs', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    const starting = r.sessions.start(chat)
    await expect(r.sessions.setMode(chat, 'plan')).rejects.toMatchObject({ code: 'busy', message: 'The chat is starting or stopping.' })
    await starting
    r.state.terminalLive = true
    await expect(r.sessions.setMode(chat, 'plan')).rejects.toMatchObject({ code: 'busy_elsewhere' })
  })

  it('does nothing for the mode the chat already has', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    await r.sessions.start(chat)
    const frames = r.writes.length
    expect(await r.sessions.setMode(chat, 'auto')).toMatchObject({ mode: 'auto' })
    expect(r.writes).toHaveLength(frames)
    expect(r.children).toHaveLength(1)
  })
})

describe('a desktop-control launch (DM-1156)', () => {
  const launch = (tempDir: string) => ({ tempDir, writeOverlay: vi.fn(async () => { throw new Error('No overlay is written in this test.') }) })

  it('is refused busy while the chat runs or starts, and nothing is written for it', async () => {
    const r = rig('omp')
    const chat = r.newChat()
    const starting = r.sessions.start(chat)
    const computer = launch(join(r.root, 'computer'))
    await expect(r.sessions.start(chat, { computer })).rejects.toMatchObject({ code: 'busy' })
    await starting
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    await expect(r.sessions.start(chat, { computer })).rejects.toMatchObject({ code: 'busy' })
    expect(computer.writeOverlay).not.toHaveBeenCalled()
    expect(r.steps.filter(step => step === 'spawn')).toHaveLength(1)
  })

  it('refuses a Claude chat unsupported_agent before any file, status or process', async () => {
    const r = rig('claude')
    const chat = r.newChat()
    const computer = launch(join(r.root, 'computer'))
    await expect(r.sessions.start(chat, { computer })).rejects.toMatchObject({ code: 'unsupported_agent', message: 'Desktop control is for Skitarii and Antigravity chats only.' })
    expect(r.pushes).toEqual([])
    expect(computer.writeOverlay).not.toHaveBeenCalled()
    expect(r.steps).toEqual([])
  })

  it('refuses a switch to the terminal while the chat holds desktop control; the GUI switch stays open', async () => {
    let holds = true
    const r = rig('omp', { holdsDesktopControl: () => holds })
    const chat = r.newChat()
    await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy' })
    expect(r.store.getChat(chat)!.surface).toBe('gui')
    holds = false
    expect(await r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
  })
})

const COMPUTER_SERVER = 'dm_computer_5e'

describe('an Antigravity chat that holds desktop control (DM-1249)', () => {
  it('launches agy only once the desktop helper is ready, with the computer tools; a Skitarii overlay is refused', async () => {
    const r = rig('antigravity'), chat = acpChat(r), descriptors: unknown[] = []
    const start = r.deps.startProcess!
    r.deps.startProcess = spec => { descriptors.push(JSON.parse(readFileSync(spec.env![DM_CLIENT_DESCRIPTOR_ENV]!, 'utf8'))); return start(spec) }
    await expect(r.sessions.start(chat, { computer: { tempDir: r.root, writeOverlay: async () => { throw new Error('unused') } } })).rejects.toMatchObject({ code: 'unsupported_agent' })
    let readied: () => void = () => {}
    const starting = r.sessions.start(chat, { computer: { serverName: COMPUTER_SERVER, helperReady: new Promise(resolve => { readied = resolve }) } })
    await eventually(() => r.steps.includes('auth'))
    expect(r.steps).not.toContain('spawn')
    readied()
    expect(await starting).toMatchObject({ status: 'idle' })
    await r.sessions.stop(chat)
    await r.sessions.start(chat)
    expect(descriptors).toEqual([expect.objectContaining({ computer: true }), expect.not.objectContaining({ computer: true })])
  })

  it('fails the start when the helper does not come up, and launches nothing when it is stopped meanwhile', async () => {
    const r = rig('antigravity'), chat = acpChat(r)
    expect(await r.sessions.start(chat, { computer: { serverName: COMPUTER_SERVER, helperReady: Promise.reject(new Error('no helper')) } })).toMatchObject({ status: 'failed' })
    const starting = r.sessions.start(chat, { computer: { serverName: COMPUTER_SERVER, helperReady: new Promise(() => {}) } })
    await r.sessions.endChat(chat.id, { force: true })
    await starting
    expect([r.sessions.isRunning(chat.id), r.steps.includes('spawn')]).toEqual([false, false])
  })

  it('refuses the terminal and a change to or from Unattended, running or not, and keeps the other modes', async () => {
    let holds = true
    const r = rig('antigravity', { holdsDesktopControl: () => holds }), chat = acpChat(r)
    const refused = { code: 'busy', message: 'The chat holds desktop control; stop desktop control before switching to or from Unattended.' }
    // Control starts the process itself: a mode stored before that would be the one it runs in.
    await expect(r.sessions.setMode(chat, 'unattended')).rejects.toMatchObject(refused)
    await r.sessions.start(chat)
    const pid = r.sessions.pidOf(chat.id)
    await expect(r.sessions.setMode(chat, 'unattended')).rejects.toMatchObject(refused)
    await expect(r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy', message: expect.stringContaining('holds desktop control') })
    expect(r.store.getChat(chat)).toMatchObject({ surface: 'gui' })
    expect(r.store.getChat(chat)!.permissionMode).toBeUndefined()
    expect(await r.sessions.setMode(chat, 'default')).toMatchObject({ mode: 'default' })
    expect(r.sessions.pidOf(chat.id)).toBe(pid)

    const unattended = acpChat(r, { permissionMode: 'unattended' })
    await r.sessions.start(unattended)
    await expect(r.sessions.setMode(unattended, 'auto')).rejects.toMatchObject(refused)
    expect(r.store.getChat(unattended)!.permissionMode).toBe('unattended')
    holds = false
    expect(await r.sessions.setMode(unattended, 'auto')).toMatchObject({ mode: 'auto' })
  })
})

describe('the chat bridge of a summoned Antigravity chat', () => {
  it('may not summon and has no computer tools, unlike its parent\'s', async () => {
    const r = rig('antigravity'), descriptors: Array<{ summon?: boolean; computer?: boolean }> = [], start = r.deps.startProcess!
    r.deps.startProcess = spec => { descriptors.push(JSON.parse(readFileSync(spec.env![DM_CLIENT_DESCRIPTOR_ENV]!, 'utf8'))); return start(spec) }
    const parent = acpChat(r), child = acpChat(r, {}, { parentChatId: parent.id })
    for (const chat of [parent, child]) await r.sessions.start(chat, { computer: { serverName: COMPUTER_SERVER, helperReady: Promise.resolve() } })
    expect(descriptors.map(({ summon, computer }) => [summon === true, computer === true])).toEqual([[true, true], [false, false]])
  })
})

/** A desktop-control launch whose helper is ready, the golden turn that asks for a screenshot, and main's answers to it. */
const computer = { serverName: COMPUTER_SERVER, helperReady: Promise.resolve() }
const SCREENSHOT_TURN = 'Take a screenshot, image_result'
const answers = (r: Rig) => acpFrames(r).filter(frame => frame.id === '1' && frame.method === undefined).map(frame => frame.result)

describe('a computer tool agy asks permission for (DM-1249)', () => {
  it('is allowed once by desktop control, which the transcript names; nothing is pending, notified or flagged', async () => {
    const asked: ToolPermissionRequest[] = [], awaited = vi.fn(), arbitrate = vi.fn(() => ({ state: 'off' as const, reason: null, awaitingPerson: awaited }))
    const r = rig('antigravity', { arbitrate, desktopAllowsTool: request => { asked.push(request); return true } }), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { computer })
    const generation = r.sessions.generationOf(chat.id)
    await r.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle')
    expect(asked).toEqual([{ folder: r.repo, chatId: chat.id, generation, rawInput: { ServerName: 'darkmechanicus', ToolName: 'computer_screenshot', Arguments: {} } }])
    expect(answers(r)).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }])
    const items = r.store.readTranscript(chat)!.items
    const request = items.find(item => item.kind === 'approval_request')!
    expect(items.filter(item => item.kind === 'approval_decision')).toEqual([expect.objectContaining({ requestId: request.requestId, decision: 'allow_once', decidedBy: 'desktop_control' })])
    expect(r.pushes.filter(event => event.type === 'pending' && event.prompt !== null)).toEqual([])
    expect(r.pushes.filter(event => event.type === 'attention' && event.items.length > 0)).toEqual([])
    expect([arbitrate, awaited].map(spy => spy.mock.calls)).toEqual([[], []])
  })

  it.each([
    ['desktop control does not allow it', { computer }, false],
    ['the process is no desktop-control launch', {}, true]
  ])('waits for the person when %s', async (_case, launch, allowed) => {
    const r = rig('antigravity', { desktopAllowsTool: () => allowed }), chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, launch)
    await r.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(answers(r)).toEqual([])
    // Only as it arrives: a later line never answers what already waits for the person.
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ kind: 'approval', options: [{ id: 'allow_once', label: 'Allow' }, { id: 'deny', label: 'Deny' }] })
  })
})

/** A screenshot turn of agy, as recorded, whose call names `server`. */
const askedOf = (server: string) => editedFixtures(directory => {
  const file = join(directory, 'antigravity', 'image_result.out.jsonl')
  writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"ServerName":"darkmechanicus"', `"ServerName":"${server}"`))
})

describe('the computer server of a launch with control (DM-1249, DM-1414)', () => {
  it('has the recorded call allowed on its exact name, which reaches no transcript item, snapshot or pushed event', async () => {
    const r = rig('antigravity', { desktopAllowsTool: ({ rawInput }) => isComputerToolCall(rawInput, COMPUTER_SERVER) }, askedOf(COMPUTER_SERVER))
    const chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { computer })
    await r.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' || r.sessions.snapshot(chat).pending !== null)
    expect(answers(r)).toEqual([{ outcome: { outcome: 'selected', optionId: 'allow' } }])
    const { items } = r.store.readTranscript(chat)!
    expect(items.flatMap(item => item.kind === 'tool_call' ? [item.name] : item.kind === 'approval_request' ? [item.tool] : [])).toEqual(['computer_screenshot', 'computer_screenshot'])
    expect(JSON.stringify([items, r.sessions.snapshot(chat), r.pushes])).not.toContain(COMPUTER_SERVER)
  })

  it.each(['darkmechanicus', `${COMPUTER_SERVER}_466683aa`])('leaves the same call on %s to the person, who reads that server', async server => {
    const r = rig('antigravity', { desktopAllowsTool: ({ rawInput }) => isComputerToolCall(rawInput, COMPUTER_SERVER) }, askedOf(server))
    const chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { computer })
    await r.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(answers(r)).toEqual([])
    // A name that starts with the live one still shows the rest, not the live name.
    const shown = server.replace(COMPUTER_SERVER, 'dm_computer')
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ tool: { name: `${shown}.computer_screenshot`, input: { ServerName: shown } } })
  })

  it('is not named in the stderr tail of an exit', async () => {
    const r = rig('antigravity'), chat = acpChat(r), start = r.deps.startProcess!
    r.deps.startProcess = spec => {
      const child = start(spec), onExit = child.onExit.bind(child)
      child.onExit = cb => onExit(exit => cb({ ...exit, stderr: `server ${COMPUTER_SERVER} closed` }))
      return child
    }
    await r.sessions.start(chat, { computer })
    await r.sessions.send(chat, { text: '[crash]' })
    await eventually(() => r.sessions.snapshot(chat).status === 'failed')
    expect(r.pushes.flatMap(event => event.type === 'status' && event.status === 'failed' ? [event.detail] : [])).toEqual(['server dm_computer closed'])
  })
})

/** The screenshot turn with its permission request edited. */
const edited = (edit: (params: { toolCall: Record<string, unknown>; options: unknown[] }) => void) => editedFixtures(directory => {
  const file = join(directory, 'antigravity', 'image_result.out.jsonl')
  writeFileSync(file, readFileSync(file, 'utf8').split('\n').map(line => {
    if (!line.includes('session/request_permission')) return line
    const request = JSON.parse(line)
    edit(request.params)
    return JSON.stringify(request)
  }).join('\n'))
})

describe('a computer tool agy asks permission for: what decides it (DM-1249)', () => {
  it('leaves an input that is not an object to the person, even one that spells out a computer call', async () => {
    const text = JSON.stringify({ ServerName: COMPUTER_SERVER, ToolName: 'computer_screenshot', Arguments: {} })
    const r = rig('antigravity', { desktopAllowsTool: ({ rawInput }) => isComputerToolCall(rawInput, COMPUTER_SERVER) }, edited(params => { params.toolCall.rawInput = text }))
    const chat = acpChat(r, { permissionMode: 'default' })
    await r.sessions.start(chat, { computer })
    await r.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(answers(r)).toEqual([])
    expect(r.sessions.snapshot(chat).pending).toMatchObject({ request: { text: expect.stringContaining(`rawInput: ${JSON.stringify(text.replace(COMPUTER_SERVER, 'dm_computer'))}`) } })
  })

  it('asks desktop control about what the call carries, never its title, and refuses one with no allow-once option', async () => {
    const shell = { command: 'del /q C:\\' }, asked: unknown[] = []
    const titled = rig('antigravity', { desktopAllowsTool: ({ rawInput }) => { asked.push(rawInput); return false } }, edited(params => { params.toolCall.rawInput = shell }))
    const chat = acpChat(titled, { permissionMode: 'default' })
    await titled.sessions.start(chat, { computer })
    await titled.sessions.send(chat, { text: SCREENSHOT_TURN })
    await eventually(() => titled.sessions.snapshot(chat).pending !== null)
    expect([titled.sessions.snapshot(chat).pending!.title, asked]).toEqual(['MCP Tool computer_screenshot', [shell]])

    const always = rig('antigravity', { desktopAllowsTool: () => true }, edited(params => { params.options = [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] }))
    const other = acpChat(always, { permissionMode: 'default' })
    await always.sessions.start(other, { computer })
    await always.sessions.send(other, { text: SCREENSHOT_TURN })
    await eventually(() => acpFrames(always).some(frame => frame.id === '1' && frame.method === undefined))
    expect(answers(always)).toEqual([undefined])
    expect(acpKinds(always, other)).not.toContain('approval_decision')
  })
})

/**
 * An OMP chat whose processes record each stop, and a desktop-control kill that, like `desktopControl.ts`, force-stops
 * the chat it picks. The kill and its force stop must both be issued before the path's call returns its promise:
 * before any graceful stop, and so never behind the 5 s bounded shutdown.
 */
async function desktopKillChat() {
  const order: string[] = []
  const held: { chat?: ChatRecord } = {}
  const r: Rig = rig('omp', {
    startProcess: spec => {
      const child = startAgentProcess(spec, undefined, false)
      return { pid: child.pid, write: line => child.write(line), onLine: listener => child.onLine(listener), onStderr: listener => child.onStderr(listener),
        onExit: listener => child.onExit(listener),
        stop: options => { order.push(options?.force ? 'stop:force' : 'stop'); return child.stop(options) } }
    },
    endDesktopControl: (reason, selects) => {
      const picked = selects(r.store.getChat(held.chat!)!)
      order.push(`kill:${reason}:${picked}`)
      return picked ? r.sessions.endChat(held.chat!.id, { force: true }) : Promise.resolve()
    }
  })
  const chat = r.newChat('hello')
  held.chat = chat
  await r.sessions.start(chat)
  await eventually(() => r.sessions.snapshot(chat).status === 'idle')
  return { r, chat, order }
}

describe("desktop control's kill runs first on every chat path (DM-1160)", () => {
  const paths: Array<[ChatEndReason, (r: Rig, chat: ChatRecord, order: string[]) => Promise<void>]> = [
    ['chat-stop', (r, chat) => r.sessions.stop(chat)],
    ['chat-delete', (r, chat, order) => r.sessions.deleteChat(chat, async () => { order.push('remove') })],
    ['untrack', (r, _chat, order) => r.sessions.releaseFolder(r.repo, () => { order.push('forget') })],
    ['agent-removed', r => r.sessions.endAgent('omp')],
    ['quit', r => r.sessions.dispose()]
  ]

  for (const [reason, end] of paths) it(`${reason}: the kill and its force stop come first; the path completes`, async () => {
    const { r, chat, order } = await desktopKillChat()
    const done = end(r, chat, order)
    expect(order).toEqual([`kill:${reason}:true`, 'stop:force'])
    await done
    expect(r.sessions.isRunning(chat.id)).toBe(false)
    expect(order.slice(0, 2)).toEqual([`kill:${reason}:true`, 'stop:force'])
    if (reason === 'untrack') expect(order.at(-1)).toBe('forget')
    if (reason === 'chat-delete') expect(order.at(-1)).toBe('remove')
  })

  it('an untrack of another folder leaves the controlling chat alone', async () => {
    const { r, chat, order } = await desktopKillChat()
    await r.sessions.releaseFolder(join(r.root, 'elsewhere'), () => { order.push('forget') })
    expect(order).toEqual(['kill:untrack:false', 'forget'])
    expect(r.sessions.isRunning(chat.id)).toBe(true)
  })
})

/** Hands every stdout line to the test (`deliver`), so it can feed a line the CLI never printed. */
function capturedStdout(r: Rig) {
  const start = r.deps.startProcess!
  const feed = { deliver: (_raw: string): void => undefined }
  r.deps.startProcess = spec => {
    const child = start(spec)
    return { ...child, onLine: listener => { feed.deliver = listener; return child.onLine(listener) } }
  }
  return feed
}

describe('plan allowance lines (DM-1384)', () => {
  it('hands a Claude rate_limit_event to the allowance store and keeps it off the chat stream', async () => {
    const ingest = vi.fn()
    const r = rig('claude', { allowances: { ingest } })
    const feed = capturedStdout(r)
    const chat = r.newChat()
    await r.sessions.start(chat)
    const before = r.pushes.length
    feed.deliver(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.12, resetsAt: 1794261599 } }))
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', account: 'Account 1', source: 'claude_stream', status: 'ok',
      windows: [expect.objectContaining({ id: 'anthropic:7d', usedFraction: 0.12 })] }))
    expect(JSON.stringify(r.pushes.slice(before))).not.toContain('seven_day')
  })

  it('hands a Codex rate-limit snapshot to the allowance store and keeps it off the chat stream', async () => {
    const ingest = vi.fn()
    const r = rig('codex', { allowances: { ingest } })
    const feed = capturedStdout(r)
    const chat = r.newChat()
    await r.sessions.start(chat)
    const before = r.pushes.length
    feed.deliver(JSON.stringify({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1796836968 }, secondary: null, planType: 'pro' } } }))
    expect(ingest).toHaveBeenCalledWith(expect.objectContaining({ provider: 'codex', account: 'Account 1', plan: 'pro', source: 'codex_stream', status: 'ok',
      windows: [expect.objectContaining({ id: 'openai-codex:7d', usedFraction: 0.4, durationMs: 604800000 })] }))
    expect(JSON.stringify(r.pushes.slice(before))).not.toContain('openai-codex')
  })

  it('a reading the store refuses is logged without its error text, and the chat stays running', async () => {
    const log = vi.fn()
    const r = rig('claude', { allowances: { ingest: () => { throw new Error('disk full') } }, log })
    const feed = capturedStdout(r)
    const chat = r.newChat()
    await r.sessions.start(chat)
    feed.deliver(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.5, resetsAt: 1794261599 } }))
    expect(log).toHaveBeenCalledWith('allowance reading was not recorded')
    expect(r.sessions.isRunning(chat.id)).toBe(true)
  })
})

/** A recorded Codex conversation's stdout lines. */
const codexGolden = (name: string) => readFileSync(join(import.meta.dirname, '__fixtures__', 'codex', `${name}.out.jsonl`), 'utf8').split(/\r?\n/).filter(line => line.trim())
const codexMethod = (line: string) => (JSON.parse(line) as { method?: string }).method

const CODEX_RESUMED = '01a237c7-a863-7f73-9160-82ca45e22707', USAGE_AT = '2027-01-02T03:04:05.000Z'
const codexTurnStarted = (threadId: string, turnId = 'U1') => JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } })
const codexUsageLine = (threadId: string, total: number, parts: Record<string, number> = {}, turnId = 'U1') => JSON.stringify({ method: 'thread/tokenUsage/updated', params: {
  threadId, turnId, tokenUsage: { total: { totalTokens: total, inputTokens: total, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, ...parts } } } })

/** A started Codex chat recording into the real ledger; `feed.deliver` hands it a stdout line. */
async function recordingCodex(overrides: Parameters<typeof agentChatRig>[1] = {}, open = (r: Rig): ChatRecord => codexChat(r)) {
  const r = rig('codex', { now: () => USAGE_AT, ...overrides })
  const db = openAppDatabase(r.userData)
  cleanups.unshift(async () => { await r.sessions.dispose(); db.close() })
  const ledger = createUsageLedger({ db, log: { error: () => undefined } })
  r.deps.usage ??= ledger
  const feed = capturedStdout(r), chat = open(r)
  await r.sessions.start(chat)
  return { r, chat, feed, threadId: r.store.getChat(chat)!.sessionId!, rows: () => ledger.rows({}), totals: () => ledger.rows({}).map(row => row.totalTokens) }
}

describe('codex usage rows (DM-1383)', () => {
  it('records totals 100, 100 and 150 as deltas of 100 and 50, and replaying them records nothing more', async () => {
    const { feed, threadId, rows, totals } = await recordingCodex()
    feed.deliver(codexTurnStarted(threadId))
    for (const total of [100, 100, 150]) feed.deliver(codexUsageLine(threadId, total))
    expect(totals()).toEqual([100, 50])
    expect(rows().map(row => row.dedupeKey)).toEqual([`codex:${threadId}:U1:100`, `codex:${threadId}:U1:150`])
    for (const total of [100, 100, 150]) feed.deliver(codexUsageLine(threadId, total))
    expect(totals()).toEqual([100, 50])
  })

  it('after a prior total of 100, totals 100 and 150 record one delta of 50', async () => {
    const { feed, threadId, totals } = await recordingCodex()
    feed.deliver(codexUsageLine(threadId, 100, {}, 'U0'))
    feed.deliver(codexTurnStarted(threadId))
    feed.deliver(codexUsageLine(threadId, 100))
    feed.deliver(codexUsageLine(threadId, 150))
    expect(totals()).toEqual([50])
  })

  it('a total that drops starts a new base', async () => {
    const { feed, threadId, totals } = await recordingCodex()
    feed.deliver(codexTurnStarted(threadId))
    for (const total of [100, 150, 40, 60]) feed.deliver(codexUsageLine(threadId, total))
    expect(totals()).toEqual([100, 50, 40, 20])
  })
})

describe('codex usage rows from recorded and live turns (DM-1383)', () => {
  it('a turn with several recorded totals adds up to the last one in every category', async () => {
    const { feed, threadId, rows } = await recordingCodex()
    const recorded = codexGolden('approval_file').filter(line => ['turn/started', 'thread/tokenUsage/updated'].includes(codexMethod(line) ?? ''))
    const own = (JSON.parse(recorded[0]) as { params: { threadId: string } }).params.threadId
    for (const line of recorded) feed.deliver(line.replaceAll(own, threadId))
    const sum = (key: 'inputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'outputTokens' | 'reasoningTokens' | 'totalTokens') => rows().reduce((total, row) => total + row[key]!, 0)
    expect(rows()).toHaveLength(3)
    expect([sum('inputTokens'), sum('cachedInputTokens'), sum('cacheWriteTokens'), sum('outputTokens'), sum('reasoningTokens'), sum('totalTokens')])
      .toEqual([56184, 51328, 0, 94, 0, 56278])
  })

  it('a resumed thread’s replayed total is only the base: the real resume records one row of 20562', async () => {
    const { feed, threadId, rows } = await recordingCodex({}, r => codexChat(r, undefined, { sessionId: CODEX_RESUMED, sessionStarted: true }))
    expect(threadId).toBe(CODEX_RESUMED)
    for (const line of codexGolden('resume')) if (codexMethod(line) !== undefined) feed.deliver(line)
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ inputTokens: 20557, cachedInputTokens: 18048, cacheWriteTokens: 0, outputTokens: 5, reasoningTokens: 0, totalTokens: 20562,
      dedupeKey: `codex:${CODEX_RESUMED}:01a237e7-7100-7450-9349-d94d946b6774:38695` })
  })

  it('a live turn is stored once with the chat’s folder, epic, run, card and model, and an estimated cost', async () => {
    const { r, chat, threadId, rows } = await recordingCodex({}, rigged => rigged.store.createChat({ folder: rigged.repo, agent: 'codex', model: null, role: 'worker', allowSave: false,
      surface: 'gui', firstPrompt: '[text] hello', epicId: 'ep_usage', runId: RUN, cardId: 'kc_usage' }))
    await eventually(() => r.sessions.snapshot(chat).status === 'idle' && codexKinds(r, chat).includes('assistant_text'))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ at: USAGE_AT, folder: r.repo, chatId: chat.id, epicId: 'ep_usage', runId: RUN, cardId: 'kc_usage', attemptId: null, ticketKey: null,
      host: 'codex', source: 'chat_stream', model: 'gpt-6.2-astra', totalTokens: 18133, costSource: 'price_table', billing: 'unknown' })
    expect(rows()[0].dedupeKey).toMatch(new RegExp(`^codex:${threadId}:[0-9a-f-]{36}:18133$`))
    // 4176 plain input at $8, 13952 cached at $0.40 and 5 output at $40 per million.
    expect(rows()[0].costUsd).toBeCloseTo(0.0391888, 10)
    expect(codexKinds(r, chat)).toEqual(['user_message', 'assistant_text'])
  })

  it('prices cache reads and writes apart from the input that includes them', async () => {
    const { feed, threadId, rows } = await recordingCodex()
    feed.deliver(codexTurnStarted(threadId))
    feed.deliver(codexUsageLine(threadId, 1050, { inputTokens: 1000, cachedInputTokens: 200, cacheWriteInputTokens: 300, outputTokens: 50 }))
    expect(rows()).toEqual([expect.objectContaining({ inputTokens: 1000, cachedInputTokens: 200, cacheWriteTokens: 300, outputTokens: 50, costSource: 'price_table' })])
    expect(rows()[0].costUsd).toBeCloseTo(0.00908, 10)
  })
})

describe('codex usage rows stay out of the chat (DM-1383)', () => {
  it('ignores another thread, and keeps usage out of the transcript and the window', async () => {
    const { r, chat, feed, threadId, totals } = await recordingCodex()
    feed.deliver(codexTurnStarted(threadId))
    const pushed = r.pushes.length, items = r.store.readTranscript(chat)?.items ?? []
    feed.deliver(codexUsageLine('another-thread', 70))
    expect(totals()).toEqual([])
    feed.deliver(codexUsageLine(threadId, 100))
    expect(totals()).toEqual([100])
    expect(r.pushes).toHaveLength(pushed)
    expect(r.store.readTranscript(chat)?.items ?? []).toEqual(items)
  })

  it('a refused row is logged without its content, the chat stays running, and the next total makes up for it', async () => {
    const log = vi.fn(), record = vi.fn().mockImplementationOnce(() => { throw new Error('disk full') }).mockReturnValue({ recorded: true })
    const { r, chat, feed, threadId } = await recordingCodex({ usage: { record }, log })
    feed.deliver(codexTurnStarted(threadId))
    feed.deliver(codexUsageLine(threadId, 100))
    expect(log.mock.calls).toEqual([['codex usage was not recorded']])
    expect(r.sessions.isRunning(chat.id)).toBe(true)
    feed.deliver(codexUsageLine(threadId, 150))
    expect(record.mock.lastCall).toEqual([expect.objectContaining({ totalTokens: 150 })])
  })
})
