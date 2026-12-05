import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DM_CLIENT_DESCRIPTOR_ENV, parseDmClientDescriptor } from '../../../resources/skitarii/extension/dmClient'
import { cultControlTurnText } from '../../../resources/skitarii/extension/cultControl'
import type { ChatRecord } from '../../shared/agents/chat'
import { agentChatRig } from '../agentChat/__mocks__/agentChatRig'
import { ompFilePaths } from '../terminals/ompSession'
import { dmClientDescriptorPath } from '../terminals/terminalFiles'
import { GRACEFUL_EXIT_MS } from './cultLauncher'
import { cultMemberFolder } from './cultMemberFolder'
import { createCultMemberHost } from './cultMemberHost'

const KICKOFF = '[text] Begin the hunt.'
const RULES = 'CULT-RULES-MARKER-DM1145: you are the magos of this run.'
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** The GUI rig over the fake agent CLI, its grants issued with a mailbox (so the launch writes a full DM client descriptor), and a host over it. */
function memberRig(env: NodeJS.ProcessEnv = {}, kind: 'omp' | 'antigravity' = 'omp') {
  const r = agentChatRig(kind)
  cleanups.push(r.cleanup)
  Object.assign(r.env, env)
  const issue = r.deps.issueChatCli, specs: NodeJS.ProcessEnv[] = [], start = r.deps.startProcess!, grants: object[] = []
  r.deps.issueChatCli = async (folder, options, chat) => { grants.push(options); return { ...await issue(folder, options, chat), endpointId: 'me_cult' } }
  r.deps.startProcess = spec => { specs.push(spec.env ?? {}); return start(spec) }
  const host = createCultMemberHost({ userData: r.userData, sessions: r.sessions })
  const exits: string[] = [], launches: string[] = []
  host.onExit(chatId => { exits.push(chatId) })
  host.onLaunch(chatId => { launches.push(chatId) })
  const member = (): ChatRecord => r.store.createChat({ folder: r.repo, agent: kind, model: null, role: 'orchestrator', allowSave: false,
    firstPrompt: KICKOFF, cultRunId: 'run_1', cultRole: 'magos' })
  return { ...r, host, exits, launches, specs, member, grants }
}

/** Real child stdout and exit delivery (the fake agent CLI) cannot be advanced by a fake clock. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000
  while (!check()) {
    if (Date.now() >= deadline) throw new Error('Expected condition was not reached within 3 seconds.')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

const prompts = (writes: readonly string[]) => writes.map(line => JSON.parse(line)).filter(frame => frame.type === 'prompt')

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** The member's rules file, its instructions and its launch descriptor naming its `cultRole` and running generation. */
function expectMemberFiles(r: ReturnType<typeof memberRig>, chat: ChatRecord): void {
  const folder = join(ompFilePaths(r.userData, chat.id).sessionDir, '..')
  expect(readFileSync(join(folder, 'cult-rules.md'), 'utf8')).toBe(RULES)
  expect(readFileSync(join(r.userData, 'agents', 'instructions', `${chat.id}.md`), 'utf8')).toContain(RULES)
  const generation = r.host.generationOf(chat.id)!
  const path = dmClientDescriptorPath(r.userData, chat.id, generation)
  expect(r.specs[0]![DM_CLIENT_DESCRIPTOR_ENV]).toBe(path)
  expect(parseDmClientDescriptor(path, readFileSync(path, 'utf8'))).toMatchObject({ ok: true, value: { chatId: chat.id, generation, cultRole: 'magos' } })
}

describe('CultMemberHost start', () => {
  it('writes the rules and the cultRole descriptor, sends the kickoff first and reports the GUI pid', async () => {
    const r = memberRig(), chat = r.member()
    const launch = await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    expect(launch).toEqual({ state: 'running', pid: r.children[0]!.pid })
    expect(r.host.pidOf(chat.id)).toBe(r.children[0]!.pid)
    expect(r.host.isRunning(chat.id)).toBe(true)
    expectMemberFiles(r, chat)
    expect(prompts(r.writes).map(frame => frame.message)).toEqual([KICKOFF])
    expect(r.launches).toEqual([chat.id])
  })

  it('issues the Magos grant out of the run Save exception, and an acolyte grant with it', async () => {
    const r = memberRig(), magos = r.member()
    await r.host.start(magos, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const acolyte = r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false,
      firstPrompt: KICKOFF, cultRunId: 'run_1', cultRole: 'acolyte' })
    await r.host.start(acolyte, { kickoff: KICKOFF, cultRole: 'acolyte', rules: RULES })
    expect(r.grants[0]).toMatchObject({ role: 'orchestrator', allowSave: false, cultMember: true, runSave: false })
    expect(r.grants[1]).toMatchObject({ role: 'worker', allowSave: false, cultMember: true })
    expect(r.grants[1]).not.toHaveProperty('runSave')
  })

  it('mints a new generation per start, told by onLaunch, and none while stopped', async () => {
    const r = memberRig(), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const first = r.host.generationOf(chat.id)
    await r.host.endGracefully(chat.id)
    expect(r.host.generationOf(chat.id)).toBeNull()
    expect(r.host.pidOf(chat.id)).toBeNull()
    await r.host.start(r.store.getChat(chat)!, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const second = r.host.generationOf(chat.id)
    expect(first).toEqual(expect.any(String))
    expect(second).toEqual(expect.any(String))
    expect(second).not.toBe(first)
    expect(r.launches).toEqual([chat.id, chat.id])
    // The kickoff went once: a relaunched member resumes its session.
    expect(prompts(r.writes)).toHaveLength(1)
  })
})

describe('CultMemberHost start refusals', () => {
  it('refuses a chat that is not a member in that role, and reports a refused or signed-out start', async () => {
    const r = memberRig(), chat = r.member()
    await expect(r.host.start(chat, { kickoff: KICKOFF, cultRole: 'acolyte', rules: RULES })).rejects.toMatchObject({ code: 'invalid_input' })
    const plain = r.newChat()
    await expect(r.host.start(plain, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })).rejects.toMatchObject({ code: 'invalid_input' })
    r.state.terminalLive = true
    expect(await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })).toMatchObject({ state: 'refused' })
    r.state.terminalLive = false
    r.state.signedOut = true
    expect(await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })).toMatchObject({ state: 'signed_out' })
    expect(r.children).toHaveLength(0)
  })

  it('fails a member start whose rules file is missing, before any grant or process', async () => {
    const r = memberRig(), chat = r.member()
    expect(await r.sessions.start(chat)).toMatchObject({ status: 'failed' })
    expect(r.state.grantCount).toBe(0)
    expect(r.children).toHaveLength(0)
  })

  it('reports a start that failed after its rules were written, and tells no launch', async () => {
    const r = memberRig(), chat = r.member()
    r.deps.issueChatCli = async () => { throw new Error('The grant could not be issued.') }
    expect(await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })).toEqual({ state: 'failed', message: "The member's chat did not start (failed)." })
    expect(r.launches).toEqual([])
    expect(r.host.generationOf(chat.id)).toBeNull()
  })
})

describe('CultMemberHost exit and ending', () => {
  it('tells onExit once when the child exits on its own, and revokes an attached grant with it', async () => {
    const r = memberRig(), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    expect(r.host.attachGrant(chat.id, 'grant-upgrade')).toBe(true)
    expect(r.host.attachGrant(chat.id, 'grant-spare')).toBe(true)
    expect(r.host.detachGrant(chat.id, 'grant-spare')).toBe(true)
    expect(r.host.detachGrant(chat.id, 'grant-spare')).toBe(false)
    await r.sessions.send(chat, { text: '[crash]' })
    await eventually(() => r.exits.length > 0)
    expect(r.exits).toEqual([chat.id])
    expect(r.host.isRunning(chat.id)).toBe(false)
    expect(r.host.attachGrant(chat.id, 'grant-late')).toBe(false)
    expect(r.host.detachGrant(chat.id, 'grant-upgrade')).toBe(false)
    await eventually(() => r.revoked.includes('grant-upgrade'))
    expect(r.revoked).not.toContain('grant-spare')
    await r.sessions.stop(chat)
    expect(r.exits).toEqual([chat.id])
  })
})

describe('CultMemberHost ending', () => {
  it('endGracefully closes stdin and the member exits well before the kill timeout', async () => {
    const r = memberRig(), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const pid = r.host.pidOf(chat.id)!, started = Date.now()
    await r.host.endGracefully(chat.id)
    expect(Date.now() - started).toBeLessThan(3000)
    expect(alive(pid)).toBe(false)
    expect(r.exits).toEqual([chat.id])
    expect(r.revoked).toEqual(['grant-1'])
  })

  it('endGracefully kills a member that ignores the stdin close after the 3 s timeout, and onExit fires once', async () => {
    const r = memberRig({ FAKE_AGENT_IGNORE_STDIN_CLOSE: '1' }), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const pid = r.host.pidOf(chat.id)!, started = Date.now()
    await r.host.endGracefully(chat.id)
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(2900)
    expect(elapsed).toBeLessThan(5500)
    expect(alive(pid)).toBe(false)
    expect(r.exits).toEqual([chat.id])
    expect(r.host.isRunning(chat.id)).toBe(false)
  })

  it('kill ends a member that ignores the stdin close at once', async () => {
    const r = memberRig({ FAKE_AGENT_IGNORE_STDIN_CLOSE: '1' }), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const pid = r.host.pidOf(chat.id)!, started = Date.now()
    await r.host.kill(chat.id)
    expect(Date.now() - started).toBeLessThan(2900)
    expect(alive(pid)).toBe(false)
    expect(r.exits).toEqual([chat.id])
    expect(r.revoked).toEqual(['grant-1'])
  })
})

describe('CultMemberHost ending bound', () => {
  it('endGracefully resolves when the process stop takes its whole 5 s bound, with no second deadline to tie it', async () => {
    const r = memberRig({ FAKE_AGENT_IGNORE_STDIN_CLOSE: '1' }), chat = r.member(), start = r.deps.startProcess!
    // As the transport settles when its own 5 s deadline ends the stop (measured on a loaded Windows runner): the
    // member is killed at 3 s, and the stop settles at 5 s from its start. Real time on purpose: the child's exit and
    // the session's deadline are both real timers here, and the race between them is what is pinned.
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, stop: async options => {
        await Promise.all([child.stop(options), new Promise(resolve => setTimeout(resolve, 5000))])
      } }
    }
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const pid = r.host.pidOf(chat.id)!, started = Date.now()
    await r.host.endGracefully(chat.id)
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(4900)
    expect(elapsed).toBeLessThan(5500)
    expect(alive(pid)).toBe(false)
    expect(r.exits).toEqual([chat.id])
    expect(r.host.isRunning(chat.id)).toBe(false)
    expect(r.revoked).toEqual(['grant-1'])
  })
})

describe('CultMemberHost kill and listeners', () => {
  it('kill still ends the member when the forced tree kill rejects', async () => {
    const r = memberRig({ FAKE_AGENT_IGNORE_STDIN_CLOSE: '1' }), chat = r.member(), start = r.deps.startProcess!
    r.deps.startProcess = spec => {
      const child = start(spec)
      return { ...child, stop: options => options?.force ? child.stop(options).then(() => { throw new Error('tree kill failed') }) : child.stop(options) }
    }
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    await r.host.kill(chat.id)
    expect(r.exits).toEqual([chat.id])
  })

  it('stops telling a listener once it unsubscribes', async () => {
    const r = memberRig(), chat = r.member(), exits: string[] = [], launches: string[] = []
    r.host.onExit(chatId => { exits.push(chatId) })()
    r.host.onLaunch(chatId => { launches.push(chatId) })()
    r.host.onExit(() => { throw new Error('A listener failure is its own.') })
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    await r.host.endGracefully(chat.id)
    expect([exits, launches]).toEqual([[], []])
    expect(r.exits).toEqual([chat.id])
  })
})

describe('CultMemberHost resume', () => {
  it('sends rpc resume to the live session and resolves once OMP accepts it', async () => {
    const r = memberRig(), chat = r.member()
    expect(await r.host.resume(chat.id)).toBe(false)
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    expect(await r.host.resume(chat.id)).toBe(true)
    expect(r.writes.map(line => JSON.parse(line)).filter(frame => frame.type === 'resume')).toEqual([{ type: 'resume', id: expect.any(String) }])
    await r.host.endGracefully(chat.id)
    expect(await r.host.resume(chat.id)).toBe(false)
  })

  it('rejects when OMP refuses the resume', async () => {
    const r = memberRig(), chat = r.member(), start = r.deps.startProcess!
    r.deps.startProcess = spec => {
      const child = start(spec)
      let reply: (line: string) => void = () => undefined
      return { ...child, onLine: listener => { reply = listener; return child.onLine(listener) },
        write: line => {
          const frame = JSON.parse(line)
          if (frame.type !== 'resume') return child.write(line)
          setImmediate(() => reply(JSON.stringify({ id: frame.id, type: 'response', command: 'resume', success: false, error: 'Nothing to resume' })))
          return true
        } }
    }
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    await expect(r.host.resume(chat.id)).rejects.toMatchObject({ code: 'operation_unavailable' })
  })
})

/** The member's ACP `session/prompt` texts, in order. */
const acpPrompts = (writes: readonly string[]): string[] => writes.map(line => JSON.parse(line))
  .filter(frame => frame.method === 'session/prompt')
  .map(frame => frame.params.prompt.map((block: { text?: string }) => block.text ?? '').join('\n'))

/** What main last wrote to the member's `cult-status.json`, or null before any write. */
function statusOf(r: ReturnType<typeof memberRig>, chat: ChatRecord): string | null {
  try {
    return JSON.parse(readFileSync(join(cultMemberFolder(r.userData, chat.id, 'antigravity'), 'cult-status.json'), 'utf8')).state
  } catch {
    return null
  }
}

describe('CultMemberHost on Antigravity: start and status', () => {
  it('starts the member in its own Antigravity folder with its cultRole descriptor, its kickoff as the first prompt, and its status written by main', async () => {
    const r = memberRig({}, 'antigravity'), chat = r.member(), states: string[] = []
    r.sessions.onStatus((chatId, status) => { if (chatId === chat.id) states.push(status) })
    const launch = await r.host.start(chat, { kickoff: `${KICKOFF} turn_text`, cultRole: 'magos', rules: RULES })
    expect(launch).toEqual({ state: 'running', pid: r.children[0]!.pid })
    expect(r.host.agentOf(chat.id)).toBe('antigravity')
    expect(readFileSync(join(cultMemberFolder(r.userData, chat.id, 'antigravity'), 'cult-rules.md'), 'utf8')).toBe(RULES)
    const generation = r.host.generationOf(chat.id)!
    const path = dmClientDescriptorPath(r.userData, chat.id, generation, 'antigravity')
    expect(r.specs[0]![DM_CLIENT_DESCRIPTOR_ENV]).toBe(path)
    expect(parseDmClientDescriptor(path, readFileSync(path, 'utf8'))).toMatchObject({ ok: true, value: { chatId: chat.id, generation, cultRole: 'magos' } })
    await eventually(() => acpPrompts(r.writes).length === 1 && states.includes('busy') && r.host.isBusy(chat.id) === false && statusOf(r, chat) === 'idle')
    expect(acpPrompts(r.writes)[0]).toContain(KICKOFF)
  })

  it('writes working while the turn runs and idle once it ends, and resolves applyControl false for a Skitarii member', async () => {
    const r = memberRig({}, 'antigravity'), chat = r.member()
    await r.host.start(chat, { kickoff: 'question', cultRole: 'magos', rules: RULES })
    await eventually(() => r.host.isBusy(chat.id) && statusOf(r, chat) === 'working')
    await r.host.applyControl(chat.id, { action: 'interrupt' })
    await eventually(() => !r.host.isBusy(chat.id) && statusOf(r, chat) === 'idle')
    const omp = memberRig(), member = omp.member()
    await omp.host.start(member, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    expect(await omp.host.applyControl(member.id, { action: 'interrupt' })).toBe(false)
    expect(omp.host.agentOf(member.id)).toBe('omp')
  })
})

describe('CultMemberHost on Antigravity: control applied by main', () => {
  it('interrupt ends the running turn without a new one; resume, conclude and a petition each go in as one turn of the fixed text', async () => {
    const r = memberRig({}, 'antigravity'), chat = r.member()
    await r.host.start(chat, { kickoff: 'question', cultRole: 'magos', rules: RULES })
    await eventually(() => r.host.isBusy(chat.id))
    expect(await r.host.applyControl(chat.id, { action: 'interrupt' })).toBe(true)
    await eventually(() => !r.host.isBusy(chat.id))
    expect(acpPrompts(r.writes)).toHaveLength(1)
    expect(r.writes.map(line => JSON.parse(line)).some(frame => frame.method === 'session/cancel')).toBe(true)
    const petition = { action: 'petition' as const, petition: { kind: 'acolytes' as const, approved: true, granted: 2 } }
    for (const request of [{ action: 'resume' as const }, { action: 'conclude' as const }, petition]) {
      expect(await r.host.applyControl(chat.id, request)).toBe(true)
    }
    await eventually(() => acpPrompts(r.writes).length === 4)
    expect(acpPrompts(r.writes).slice(1)).toEqual([{ action: 'resume' as const }, { action: 'conclude' as const }, petition].map(request => cultControlTurnText(request)))
  })

  it('shutdown ends the member within the graceful bound and revokes its grant', async () => {
    const r = memberRig({}, 'antigravity'), chat = r.member()
    await r.host.start(chat, { kickoff: 'question', cultRole: 'magos', rules: RULES })
    await eventually(() => r.host.isBusy(chat.id))
    const pid = r.host.pidOf(chat.id)!, started = Date.now()
    expect(await r.host.applyControl(chat.id, { action: 'shutdown' })).toBe(true)
    await eventually(() => r.exits.includes(chat.id))
    expect(Date.now() - started).toBeLessThan(GRACEFUL_EXIT_MS)
    expect(r.host.isRunning(chat.id)).toBe(false)
    expect(alive(pid)).toBe(false)
    await eventually(() => r.revoked.includes('grant-1'))
  })

  it('a dismissed member leaves no process and no grant, and a later action never starts it again', async () => {
    const r = memberRig({ FAKE_AGENT_IGNORE_STDIN_CLOSE: '1' }, 'antigravity'), chat = r.member()
    await r.host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    const pid = r.host.pidOf(chat.id)!
    await r.host.kill(chat.id)
    expect(alive(pid)).toBe(false)
    expect(r.revoked).toEqual(['grant-1'])
    for (const action of ['resume', 'conclude', 'wind_down', 'shutdown'] as const) expect(await r.host.applyControl(chat.id, { action })).toBe(true)
    expect(r.children).toHaveLength(1)
    expect(r.host.isRunning(chat.id)).toBe(false)
    expect(r.exits).toEqual([chat.id])
  })
})

describe('CultMemberHost on Antigravity: a failed graceful end', () => {
  it('interrupts first, then reports a graceful end that fails to onError without failing the shutdown', async () => {
    const calls: string[] = [], errors: unknown[] = [], refused = new Error('The member could not be stopped.')
    const sessions = {
      start: async () => ({ status: 'idle' }), pidOf: () => 7, isRunning: () => true, onStatus: () => () => undefined,
      interrupt: async () => { calls.push('interrupt') },
      endChat: async () => { calls.push('endChat'); throw refused }
    } as unknown as Parameters<typeof createCultMemberHost>[0]['sessions']
    const r = memberRig({}, 'antigravity')
    const host = createCultMemberHost({ userData: r.userData, sessions, onError: error => { errors.push(error) } })
    const chat = r.member()
    await host.start(chat, { kickoff: KICKOFF, cultRole: 'magos', rules: RULES })
    expect(await host.applyControl(chat.id, { action: 'shutdown' })).toBe(true)
    await eventually(() => errors.length === 1)
    expect(calls).toEqual(['interrupt', 'endChat'])
    expect(errors).toEqual([refused])
  })
})
