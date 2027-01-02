/**
 * Moving a GUI chat between Skitarii (OMP) and Antigravity (`AgentChatSessions.transfer`) over both fake CLIs: the
 * OMP persona of `fakeAgentCli.mjs` and the `agy acp` one (`fakeAntigravity.mjs`), each launch logged with its argv,
 * every line main wrote to it, its exit and the grants issued and revoked around it.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV } from '../../../resources/skitarii/extension/dmClient'
import type { AgentChatTransfer } from '../../shared/agents/agentChat'
import type { ChatItem, ChatRecord } from '../../shared/agents/chat'
import { buildHandoff } from '../../shared/agents/chatHandoff'
import { antigravityModelOptions } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import type { ChatRef } from '../agents/chatStore'
import { checkModelChoice, type ModelChoice } from '../agents/modelChoice'
import { SENDER, desktopControlRig } from '../desktopControl/__mocks__/desktopControlRig'
import { agentChatRig, fakeAgentFixture } from './__mocks__/agentChatRig'
import { fakeAgentShim } from './__mocks__/fakeAgentShim'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function eventually(check: () => boolean) {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected session condition was not reached within 5 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
const alive = (pid: number | undefined): boolean => { try { process.kill(pid!, 0); return true } catch { return false } }

/** `computer`: its computer server serves the computer tools, or its overlay turns computer use on. */
interface Launch { protocol: string; args: string[]; pid: number | undefined; lines: string[]; computer: boolean }
type Frame = { method?: string; type?: string; message?: string; params?: { sessionId?: string; prompt?: Array<{ text?: string }> } }

/** The Antigravity catalog the init golden's `session/new` answer gives (`gemini-4-neon`, ...). */
function agyCatalog() {
  const golden = readFileSync(join(import.meta.dirname, '__fixtures__', 'antigravity', 'init.out.jsonl'), 'utf8').split('\n')[1]
  return antigravityModelOptions((JSON.parse(golden) as { result: unknown }).result)
}

/** An OMP rig whose agents are Skitarii, Antigravity (its own `fake-antigravity` shim) and Claude, all connected. */
function hostRig() {
  const r = agentChatRig('omp')
  cleanups.push(r.cleanup)
  const agy = fakeAgentShim(join(r.root, 'agy with spaces'), fakeAgentFixture, process.platform, 'antigravity')
  const agents: Partial<Record<AgentId, AgentView>> = {
    omp: builtInAgent('omp', { executablePath: r.executable }),
    antigravity: builtInAgent('antigravity', { executablePath: agy }),
    claude: builtInAgent('claude', { executablePath: r.executable })
  }
  r.deps.agentFor = id => agents[id] ?? null
  const log: string[] = [], launches: Launch[] = []
  const start = r.deps.startProcess!
  r.deps.startProcess = spec => {
    // `agy acp` is the Antigravity launch; every other one here is OMP's `--mode rpc-ui`.
    const protocol = spec.args.includes('acp') ? 'antigravity' : 'omp'
    const child = start(spec), files = [spec.env?.[DM_CLIENT_DESCRIPTOR_ENV], spec.args[spec.args.indexOf('--config') + 1]].filter((path): path is string => path !== undefined && existsSync(path))
    const launch: Launch = { protocol, args: spec.args, pid: child.pid, lines: [], computer: files.some(path => /"computer": ?true|^computer:/m.test(readFileSync(path, 'utf8'))) }
    launches.push(launch)
    log.push(`spawn ${protocol}`)
    return { ...child, write: line => { launch.lines.push(line); return child.write(line) },
      onExit: listener => child.onExit(exit => { log.push(`exit ${protocol}`); listener(exit) }) }
  }
  const issue = r.deps.issueChatCli, revoke = r.deps.revokeChatGrant
  r.deps.issueChatCli = async (...args) => { const issued = await issue(...args); log.push(`issue ${issued.grantId}`); return issued }
  r.deps.revokeChatGrant = async id => { log.push(`revoke ${id}`); await revoke(id) }
  const catalog = agyCatalog()
  const checkModel = (agent: AgentId, choice: ModelChoice) => checkModelChoice({ agents: { get: id => agents[id] ?? null },
    models: { catalogModels: async id => (id === 'antigravity' ? catalog : []) } }, agent, choice)
  const move = (chat: ChatRef, target: AgentChatTransfer) => r.sessions.transfer(chat, target, checkModel)
  return { ...r, agents, log, launches, checkModel, move }
}
type HostRig = ReturnType<typeof hostRig>

const frames = (launch: Launch): Frame[] => launch.lines.map(line => JSON.parse(line) as Frame)
const acpPrompts = (launch: Launch) => frames(launch).flatMap(frame => frame.method === 'session/prompt' ? [frame.params!.prompt!.map(block => block.text).join('')] : [])
const ompPrompts = (launch: Launch) => frames(launch).flatMap(frame => frame.type === 'prompt' || frame.type === 'follow_up' ? [frame.message!] : [])
const items = (r: HostRig, chat: ChatRef): ChatItem[] => r.store.readTranscript(chat)!.items
const kinds = (r: HostRig, chat: ChatRef) => items(r, chat).map(item => item.kind)
const record = (r: HostRig, chat: ChatRef): ChatRecord => r.store.getChat(chat)!

const AT = '2026-12-05T10:00:00.000Z'
/** Six transcript items with no word the fake agy reads as a scenario. */
const SEEDED: ChatItem[] = [
  { kind: 'user_message', id: 'seed-1', at: AT, text: 'List the files in the repository.' },
  { kind: 'assistant_text', id: 'seed-2', at: AT, text: 'I will look at the folder first.' },
  { kind: 'tool_call', id: 'seed-3', at: AT, name: 'bash', input: { command: 'ls' }, status: 'completed', resultSummary: 'README.md' },
  { kind: 'assistant_text', id: 'seed-4', at: AT, text: 'There is one file, README.md.' },
  { kind: 'user_message', id: 'seed-5', at: AT, text: 'Summarize it for me.' },
  { kind: 'assistant_text', id: 'seed-6', at: AT, text: 'It describes the project in two lines.' }
]

/** An idle Skitarii GUI chat, its OMP process running, with the six seeded items. */
async function idleSkitariiChat(r: HostRig, fields: Partial<Parameters<HostRig['store']['createChat']>[0]> = {}): Promise<ChatRecord> {
  const chat = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', ...fields })
  expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
  r.store.appendItems(chat, SEEDED)
  return record(r, chat)
}

async function sendAndSettle(r: HostRig, chat: ChatRef, text: string) {
  const before = items(r, chat).filter(item => item.kind === 'assistant_text').length
  await r.sessions.send(chat, { text })
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && items(r, chat).filter(item => item.kind === 'assistant_text').length > before)
}

describe('moving a chat from Skitarii to Antigravity and back', () => {
  it('ends OMP, starts agy acp with session/new, appends one host_change and sends no prompt of its own', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const kept = chat.sessionId!, ompPid = r.sessions.pidOf(chat.id)
    expect(kept).toMatch(/^[0-9a-f-]{36}$/)

    const snapshot = await r.move(chat, { agent: 'antigravity', model: 'gemini-4-neon' })

    expect(snapshot).toMatchObject({ status: 'idle', transfer: { allowed: true, reason: null } })
    expect(alive(ompPid!)).toBe(false)
    const [omp, agy] = r.launches
    expect(r.launches.map(launch => launch.protocol)).toEqual(['omp', 'antigravity'])
    // `agy acp` (on Windows the shim's script comes first: `agentProcess` runs it under node).
    expect(agy.args.at(-1)).toBe('acp')
    // c5: the move itself writes no model turn on either host.
    expect(frames(agy).map(frame => frame.method)).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/set_model'])
    expect(ompPrompts(omp)).toEqual([])
    // c4: the old process is gone and its grant revoked before the new grant is issued and agy spawned.
    expect(r.log).toEqual(expect.arrayContaining(['spawn omp', 'issue grant-1', 'exit omp', 'revoke grant-1', 'issue grant-2', 'spawn antigravity']))
    expect(r.log.indexOf('revoke grant-1')).toBeLessThan(r.log.indexOf('issue grant-2'))
    expect(r.log.indexOf('exit omp')).toBeLessThan(r.log.indexOf('spawn antigravity'))
    const moved = record(r, chat)
    expect(moved).toMatchObject({ agent: 'antigravity', model: 'gemini-4-neon', sessionId: 'session-0001', sessionStarted: true,
      hostSessions: { omp: { sessionId: kept, model: null, thinking: null, seenThroughItemId: 'seed-6' } } })
    expect(items(r, chat).filter(item => item.kind === 'host_change')).toEqual([expect.objectContaining({ from: 'omp', to: 'antigravity', model: 'gemini-4-neon' })])
    expect(kinds(r, chat).at(-1)).toBe('host_change')
  })
})

describe('moving a chat back and forth', () => {
  it('prefixes only the next message with the handoff, stores only what the person typed, and moves back and forth on the kept sessions', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const kept = chat.sessionId!
    await r.move(chat, { agent: 'antigravity', model: 'gemini-4-neon' })
    await sendAndSettle(r, chat, 'continue')

    const agy = r.launches[1]
    const handoff = buildHandoff(SEEDED, { fromLabel: 'Skitarii' })!
    expect(handoff.startsWith('Handoff from Skitarii.\nUser: List the files in the repository.')).toBe(true)
    expect(acpPrompts(agy)).toEqual([`${handoff}\n\ncontinue`])
    const stored = items(r, chat).filter(item => item.kind === 'user_message').at(-1)!
    expect(stored).toMatchObject({ kind: 'user_message', text: 'continue' })
    expect(record(r, chat).hostSessions?.antigravity).toMatchObject({ sessionId: 'session-0001', model: 'gemini-4-neon' })
    // A second message carries no handoff.
    await sendAndSettle(r, chat, 'and then')
    expect(acpPrompts(agy)).toEqual([`${handoff}\n\ncontinue`, 'and then'])

    // Back to Skitarii: the kept OMP session resumes, and the handoff names only the two Antigravity turns.
    const sinceSkitarii = items(r, chat).slice(SEEDED.length)
    await r.move(chat, { agent: 'omp' })
    expect(r.launches.map(launch => launch.protocol)).toEqual(['omp', 'antigravity', 'omp'])
    const back = r.launches[2]
    expect(back.args.slice(-2)).toEqual(['--resume', kept])
    expect(record(r, chat)).toMatchObject({ agent: 'omp', model: null, sessionId: kept, hostSessions: { antigravity: { sessionId: 'session-0001', model: 'gemini-4-neon' } } })
    expect(ompPrompts(back)).toEqual([])
    await sendAndSettle(r, chat, 'and now?')
    const fromAgy = buildHandoff(sinceSkitarii, { fromLabel: 'Antigravity' })!
    expect(ompPrompts(back)).toEqual([`${fromAgy}\n\nand now?`])
    expect(fromAgy.split('\n').filter(line => line.startsWith('User: '))).toEqual(['User: continue', 'User: and then'])
    expect(fromAgy).not.toContain('List the files')
    expect(items(r, chat).filter(item => item.kind === 'user_message').at(-1)).toMatchObject({ text: 'and now?' })

    // Forth again: agy resumes its kept session, and the handoff carries only the Skitarii turn.
    const all = items(r, chat), sinceAgy = all.slice(all.map(item => item.kind).lastIndexOf('host_change'))
    await r.move(chat, { agent: 'antigravity' })
    const again = r.launches[3]
    expect(frames(again).map(frame => frame.method).slice(0, 2)).toEqual(['initialize', 'session/resume'])
    expect(frames(again)[1].params).toMatchObject({ sessionId: 'session-0001' })
    await sendAndSettle(r, chat, 'once more')
    const fromSkitarii = buildHandoff(sinceAgy, { fromLabel: 'Skitarii' })!
    expect(acpPrompts(again)).toEqual([`${fromSkitarii}\n\nonce more`])
    expect(fromSkitarii.split('\n').filter(line => /^(User|Assistant): /.test(line))).toEqual(['User: and now?', 'Assistant: Hello world'])
    expect(items(r, chat).filter(item => item.kind === 'host_change').map(item => item.kind === 'host_change' && [item.from, item.to]))
      .toEqual([['omp', 'antigravity'], ['antigravity', 'omp'], ['omp', 'antigravity']])
    // At no point did two processes run for the chat.
    expect(r.log.filter(line => line.startsWith('spawn') || line.startsWith('exit'))).toEqual([
      'spawn omp', 'exit omp', 'spawn antigravity', 'exit antigravity', 'spawn omp', 'exit omp', 'spawn antigravity'])
  })
})

describe('moving a chat to a host that lost its kept session', () => {
  it('rebuilds the handoff from the start', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    await r.move(chat, { agent: 'antigravity', model: 'gemini-4-neon' })
    await sendAndSettle(r, chat, 'continue')
    await r.move(chat, { agent: 'omp' })
    // agy no longer knows the kept session: its resume answers "not found" and a new session starts.
    const current = record(r, chat)
    r.store.updateChat(chat, { hostSessions: { ...current.hostSessions, antigravity: { ...current.hostSessions!.antigravity!, sessionId: 'session-gone' } } })
    await r.move(chat, { agent: 'antigravity' })
    expect(kinds(r, chat)).toContain('context_reset')
    await sendAndSettle(r, chat, 'once more')
    const [prompt] = acpPrompts(r.launches.at(-1)!)
    expect(prompt).toContain('User: List the files in the repository.')
    expect(prompt.endsWith('\n\nonce more')).toBe(true)
  })
})

/** A move `target` refuses with `reason`, and the chat's record, process and transcript stay as they were. */
async function expectRefused(r: HostRig, chat: ChatRecord, target: AgentChatTransfer, reason: { code: string; message: RegExp }) {
  const before = record(r, chat), pid = r.sessions.pidOf(chat.id), launches = r.launches.length, moved = kinds(r, chat).filter(kind => kind === 'host_change').length
  const refusal: { code: string } = await r.move(chat, target).then(() => Promise.reject(new Error('the move was not refused')), (error: { code: string }) => error)
  expect(refusal).toMatchObject({ code: reason.code, message: expect.stringMatching(reason.message) })
  expect(record(r, chat)).toEqual(before)
  expect(r.sessions.pidOf(chat.id)).toBe(pid)
  expect(r.launches.length).toBe(launches)
  expect(kinds(r, chat).filter(kind => kind === 'host_change')).toHaveLength(moved)
  return refusal
}

describe('moving a chat: refusals for what the chat is doing or is', () => {
  it('refuses a busy chat, and its snapshot says so', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    await r.sessions.send(chat, { text: '[hung]' })
    await eventually(() => r.sessions.snapshot(chat).status === 'busy')
    expect(r.sessions.snapshot(chat).transfer).toEqual({ allowed: false, reason: expect.stringMatching(/current turn/) })
    await expectRefused(r, chat, { agent: 'antigravity' }, { code: 'busy', message: /current turn/ })
  })

  it('refuses a chat with a prompt pending, and one with a message queued', async () => {
    const r = hostRig()
    const agyChat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    r.store.updateChat(agyChat, { permissionMode: 'default' })
    await r.sessions.start(agyChat, { firstMessage: 'Create approved.txt (approval_allow)' })
    await eventually(() => r.sessions.snapshot(agyChat).pending !== null)
    await expectRefused(r, record(r, agyChat), { agent: 'omp' }, { code: 'busy', message: /pending prompt/ })
    await r.sessions.send(agyChat, { text: 'Then turn_text' })
    expect(r.sessions.snapshot(agyChat).queued).toBe(1)
    await expectRefused(r, record(r, agyChat), { agent: 'omp' }, { code: 'busy', message: /queued/ })
  })

  it('refuses a terminal chat, a summoned child, a cult member and a tooling repair chat', async () => {
    const r = hostRig()
    const create = (fields: Partial<Parameters<HostRig['store']['createChat']>[0]>) =>
      r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui', ...fields })
    await expectRefused(r, create({ surface: 'terminal' }), { agent: 'antigravity' }, { code: 'unsupported', message: /terminal/ })
    const parent = create({})
    const child = create({ parentChatId: parent.id })
    await expectRefused(r, child, { agent: 'antigravity' }, { code: 'unsupported', message: /summoned/ })
    await expectRefused(r, create({ cultRunId: 'cr_1', cultRole: 'acolyte' }), { agent: 'antigravity' }, { code: 'unsupported', message: /cult/ })
    const repair = create({ repairIncidentId: 'inc_1' })
    await expectRefused(r, repair, { agent: 'antigravity' }, { code: 'unsupported', message: /repair/ })
    expect(r.sessions.snapshot(repair).transfer).toEqual({ allowed: false, reason: expect.stringMatching(/repair/) })
  })
})

describe('moving a chat: refusals for the target and a run', () => {
  it('refuses the Magos of an unfinished run, a signed-out target, the same host, Claude and a model Antigravity lacks', async () => {
    const r = hostRig()
    const magos = await idleSkitariiChat(r, { role: 'orchestrator', runId: 'rn_1' })
    await expectRefused(r, magos, { agent: 'antigravity' }, { code: 'run_active', message: /run/ })
    const chat = await idleSkitariiChat(r)
    await expectRefused(r, chat, { agent: 'omp' }, { code: 'invalid_input', message: /already runs on Skitarii/ })
    await expectRefused(r, chat, { agent: 'claude' }, { code: 'unsupported_agent', message: /Skitarii and Antigravity/ })
    await expectRefused(r, chat, { agent: 'antigravity', model: 'gemini-9-imaginary' }, { code: 'invalid_input', message: /gemini-9-imaginary/ })
    const auth = r.deps.checkAuth
    r.deps.checkAuth = async (kind, path) => kind === 'antigravity' ? { state: 'signed_out', reason: 'Sign in to agy.' } : auth(kind, path)
    await expectRefused(r, chat, { agent: 'antigravity' }, { code: 'no_agent', message: /not signed in/ })
    r.deps.agentFor = id => (id === 'antigravity' ? null : r.agents[id] ?? null)
    expect(await expectRefused(r, chat, { agent: 'antigravity' }, { code: 'no_agent', message: /not connected/ })).toMatchObject({ code: 'no_agent' })
  })

  it('lets a finished run\'s Magos move', async () => {
    const r = hostRig()
    r.deps.runs = { ...r.deps.runs, getRun: async () => ({ state: 'completed' }) } as typeof r.deps.runs
    const magos = await idleSkitariiChat(r, { role: 'orchestrator', runId: 'rn_1' })
    expect(await r.move(magos, { agent: 'antigravity' })).toMatchObject({ status: 'idle' })
    expect(record(r, magos).agent).toBe('antigravity')
  })

  it('refuses a second move while one is under way', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const first = r.move(chat, { agent: 'antigravity' })
    expect(r.sessions.snapshot(chat).transfer).toEqual({ allowed: false, reason: expect.stringMatching(/moving/) })
    await expect(r.move(chat, { agent: 'antigravity' })).rejects.toMatchObject({ code: 'busy' })
    await expect(r.sessions.start(chat)).rejects.toMatchObject({ code: 'busy' })
    await first
    expect(r.launches.map(launch => launch.protocol)).toEqual(['omp', 'antigravity'])
  })
})

describe('moving a chat: refusals for the source, the target\'s name and its terminal', () => {
  it('refuses a Claude chat, whose snapshot offers no move, a custom target and a thinking level without a model', async () => {
    const r = hostRig()
    const claude = r.store.createChat({ folder: r.repo, agent: 'claude', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    expect(r.sessions.snapshot(claude)).not.toHaveProperty('transfer')
    await expectRefused(r, claude, { agent: 'antigravity' }, { code: 'unsupported_agent', message: /Only a Skitarii or Antigravity chat/ })
    const chat = await idleSkitariiChat(r)
    await expectRefused(r, chat, { agent: 'cu_01k8zq3v7c2m5n9p4r6t8w0xyb' }, { code: 'unsupported_agent', message: /Skitarii and Antigravity/ })
    await expectRefused(r, chat, { agent: 'antigravity', thinking: 'high' }, { code: 'invalid_input', message: /Choose a model/ })
  })

  it('refuses when the chat\'s terminal starts while the move checks the target', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r), auth = r.deps.checkAuth
    r.deps.checkAuth = async (kind, path) => {
      if (kind === 'antigravity') r.state.terminalLive = true
      return auth(kind, path)
    }
    expect(await expectRefused(r, chat, { agent: 'antigravity' }, { code: 'busy_elsewhere', message: /terminal/ })).toMatchObject({ code: 'busy_elsewhere' })
  })
})

describe('moving a chat: a target that fails to start', () => {
  it('restores the source host on the record, stores an error item and leaves no process', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const exits = join(r.root, 'exits.mjs')
    writeFileSync(exits, 'process.exit(1)\n')
    r.agents.antigravity = builtInAgent('antigravity', { executablePath: fakeAgentShim(join(r.root, 'failing agy'), exits, process.platform, 'antigravity') })
    const before = record(r, chat)

    await expect(r.move(chat, { agent: 'antigravity', model: 'gemini-4-neon' })).rejects.toMatchObject({ code: 'operation_unavailable', message: expect.stringMatching(/stays on the host it was on/) })

    const after = record(r, chat)
    expect(after).toMatchObject({ agent: 'omp', model: before.model, sessionId: before.sessionId, sessionStarted: true })
    // A chat stored before moves keeps no hosts; the restored record keeps none either.
    expect(after.hostSessions ?? {}).toEqual({})
    expect(items(r, chat).at(-1)).toMatchObject({ kind: 'error', message: expect.stringMatching(/^Antigravity did not start/) })
    expect(kinds(r, chat)).not.toContain('host_change')
    expect(r.sessions.isRunning(chat.id)).toBe(false)
    expect(r.launches.every(launch => !alive(launch.pid))).toBe(true)
    // Every grant issued was revoked: the failed start's too.
    expect(r.log.filter(line => line.startsWith('issue')).map(line => line.slice(6)).sort()).toEqual(r.log.filter(line => line.startsWith('revoke')).map(line => line.slice(7)).sort())
    // The restored chat resumes on its own host, and its next message goes with no handoff.
    await sendAndSettle(r, chat, 'plain')
    expect(r.launches.at(-1)!.args.slice(-2)).toEqual(['--resume', before.sessionId])
    expect(ompPrompts(r.launches.at(-1)!)).toEqual(['plain'])
  })

  it('says why when the target refuses its sign-in at the start, and puts back the hosts the chat kept', async () => {
    const r = hostRig(), auth = r.deps.checkAuth
    const stopped = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    const kept = { antigravity: { sessionId: 'session-0001', model: 'gemini-4-neon' } }
    const chat = r.store.updateChat(stopped, { hostSessions: kept })
    let asked = 0
    // The move's own check finds agy signed in; the start's finds the sign-in gone.
    r.deps.checkAuth = async (kind, path) => kind === 'antigravity' && ++asked > 1 ? { state: 'signed_out', reason: 'Sign in to agy again.' } : auth(kind, path)
    await expect(r.move(chat, { agent: 'antigravity' })).rejects.toMatchObject({ message: 'Antigravity did not start (Sign in to agy again.), so the chat stays on the host it was on.' })
    expect(record(r, chat)).toMatchObject({ agent: 'omp', sessionId: null, sessionStarted: false, hostSessions: kept })
    expect([r.launches.length, r.sessions.isRunning(chat.id)]).toEqual([0, false])
  })
})

describe('moving a chat with nothing to hand off', () => {
  it('writes no prompt on either host, and the next message goes as typed', async () => {
    const r = hostRig(), chat = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    await r.sessions.start(chat)
    await r.move(chat, { agent: 'antigravity' })
    await r.move(chat, { agent: 'omp' })
    expect(r.launches.flatMap(launch => launch.protocol === 'omp' ? ompPrompts(launch) : acpPrompts(launch))).toEqual([])
    await sendAndSettle(r, chat, 'hello')
    expect(ompPrompts(r.launches.at(-1)!)).toEqual(['hello'])
    expect(record(r, chat).hostSessions?.omp?.seenThroughItemId).toBe(items(r, chat).filter(item => item.kind === 'user_message').at(-1)!.id)
  })
})

describe('the other host a chat could move to (otherHost)', () => {
  it('names the connected, signed-in other host, marks the one that kept a session, and is absent otherwise', async () => {
    const r = hostRig()
    const chat = await idleSkitariiChat(r)
    expect(await r.sessions.otherHost(chat)).toMatchObject({ agent: { id: 'antigravity' }, kept: false })
    await r.move(chat, { agent: 'antigravity' })
    expect(await r.sessions.otherHost(chat)).toMatchObject({ agent: { id: 'omp' }, kept: true })
    await r.move(chat, { agent: 'omp' })
    expect(await r.sessions.otherHost(chat)).toMatchObject({ agent: { id: 'antigravity' }, kept: true })
    const auth = r.deps.checkAuth
    r.deps.checkAuth = async (kind, path) => kind === 'antigravity' ? { state: 'signed_out', reason: 'Sign in to agy.' } : auth(kind, path)
    expect(await r.sessions.otherHost(chat)).toBeNull()
    r.deps.checkAuth = auth
    r.deps.agentFor = id => (id === 'antigravity' ? null : r.agents[id] ?? null)
    expect(await r.sessions.otherHost(chat)).toBeNull()
  })

  it('offers nothing for a Claude chat', async () => {
    const r = hostRig()
    const chat = r.store.createChat({ folder: r.repo, agent: 'claude', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    expect(await r.sessions.otherHost(chat)).toBeNull()
  })
})

describe('moving a chat and desktop control (DM-1249)', () => {
  const HOLDS = { code: 'busy', message: /holds desktop control; stop desktop control before moving/ }

  it('refuses a chat that holds it on either host, and its snapshot says so', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const held = { allowed: false, reason: expect.stringMatching(HOLDS.message) }
    r.deps.holdsDesktopControl = () => true
    await expectRefused(r, chat, { agent: 'antigravity' }, HOLDS)
    expect(r.sessions.snapshot(chat).transfer).toEqual(held)
    r.deps.holdsDesktopControl = () => false
    await r.move(chat, { agent: 'antigravity' })
    r.deps.holdsDesktopControl = () => true
    await expectRefused(r, record(r, chat), { agent: 'omp' }, HOLDS)
    expect([record(r, chat).agent, r.sessions.snapshot(chat).transfer]).toEqual(['antigravity', held])
  })

  it('refuses it when control starts while the move checks the target', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r), auth = r.deps.checkAuth
    let holds = false
    r.deps.holdsDesktopControl = () => holds
    r.deps.checkAuth = async (kind, path) => {
      if (kind === 'antigravity') holds = true
      return auth(kind, path)
    }
    await expect(r.move(chat, { agent: 'antigravity' })).rejects.toMatchObject({ code: 'busy' })
    expect([record(r, chat).agent, r.launches.length]).toEqual(['omp', 1])
  })

  it('starts the host it moves to without control, and so does the way back', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const desktop = desktopControlRig(r, r.sessions)
    cleanups.push(desktop.dispose)
    r.deps.holdsDesktopControl = id => desktop.control.holds(id)
    await r.move(chat, { agent: 'antigravity' })
    expect(await desktop.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
    await expectRefused(r, record(r, chat), { agent: 'omp' }, HOLDS)
    await desktop.control.set(SENDER, chat, false)
    await r.move(chat, { agent: 'omp' })
    await r.move(chat, { agent: 'antigravity' })
    expect(r.launches.map(launch => [launch.protocol, launch.computer])).toEqual([['omp', false], ['antigravity', false], ['antigravity', true], ['omp', false], ['antigravity', false]])
    expect([desktop.control.owner(), desktop.helpers.length]).toEqual([null, 1])
  })
})

describe('moving a chat right after a switch of its own', () => {
  it('answers a mode, model or surface switch with a snapshot that lets the idle chat move', async () => {
    const r = hostRig()
    const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'gui' })
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'idle' })
    const movable = { transfer: { allowed: true, reason: null } }
    expect(await r.sessions.setMode(chat, 'default')).toMatchObject({ mode: 'default', ...movable })
    expect(await r.sessions.setModel(chat, { provider: 'antigravity', modelId: 'gemini-4-carbon', effort: 'high' }, async () => agyCatalog())).toMatchObject({ model: 'gemini-4-carbon', ...movable })
    const terminal = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: null, role: 'worker', allowSave: false, surface: 'terminal' })
    expect(await r.sessions.setSurface(terminal, 'gui')).toMatchObject({ surface: 'gui', ...movable })
  })

  it('tells the window when a turn ends, a prompt is answered or a move settles, so the other host is offered without a new snapshot', async () => {
    const r = hostRig(), chat = await idleSkitariiChat(r)
    const told = () => r.pushes.flatMap(event => event.type === 'transfer' && event.chatId === chat.id ? [event] : [])
    expect(told().at(-1)).toMatchObject({ allowed: true, reason: null })
    const from = told().length
    await sendAndSettle(r, chat, 'hello')
    expect(told().slice(from).map(event => event.allowed)).toEqual([false, true])
    await r.move(chat, { agent: 'antigravity', model: 'gemini-4-neon' })
    expect(told().at(-1)).toMatchObject({ allowed: true })
    await r.sessions.setMode(chat, 'default')
    await r.sessions.send(chat, { text: 'Create approved.txt (approval_allow)' })
    await eventually(() => r.sessions.snapshot(chat).pending !== null)
    expect(told().at(-1)).toMatchObject({ allowed: false, reason: expect.stringMatching(/pending prompt/) })
  })
})
