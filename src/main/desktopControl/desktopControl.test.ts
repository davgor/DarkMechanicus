/**
 * The desktop-control owner (DM-1156) over the real GUI session manager and the fake OMP computer persona (DM-1167),
 * which reads its `--config` overlay as OMP does. The machine-wide owner is the real `machineOwner` over a fake probe
 * stream and fake hook helper (the `dc-machine-owner` seam), with a temp owner directory shared by two instances.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChatRecord } from '../../shared/agents/chat'
import { DomainError } from '../../core/errors'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { agentChatRig } from '../agentChat/__mocks__/agentChatRig'
import { startAgentProcess, type AgentProcess } from '../agentChat/agentProcess'
import type { AgentChatSessionsDeps } from '../agentChat/agentChatSessions'
import { ompFilePaths } from '../terminals/ompSession'
import { SENDER, desktopControlRig } from './__mocks__/desktopControlRig'
import { COMPUTER_PRELUDE_MARKER, createDesktopControl, nativeDesktopControlConfirmation, type DesktopControl } from './desktopControl'
import type { MachineOwner } from './machineOwner'

const COMPUTER_BLOCK = 'computer:\n  enabled: true\n  display: all\n'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
})

/** Real child processes report over stdout and exit, which a fake clock cannot advance: poll the condition, bounded. */
async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the condition.')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

interface InstanceOptions {
  /** Rewrites each stdout line of the agent before the session manager reads it. */
  rewrite?: (line: string) => string
  answer?: boolean
  platform?: NodeJS.Platform
  agentFor?: AgentChatSessionsDeps['agentFor']
  ownerDir?: string
}

/** One Dark Mechanicus instance: a GUI session manager over the fake OMP, its machine owner and its desktop control. */
function instance(options: InstanceOptions = {}) {
  const specs: Array<Parameters<typeof startAgentProcess>[0]> = []
  let control: DesktopControl<typeof SENDER> | undefined
  const r = agentChatRig('omp', {
    holdsDesktopControl: id => control?.holds(id) ?? false,
    startProcess: spec => {
      specs.push(spec)
      const child = startAgentProcess(spec, undefined, false)
      const rewrite = options.rewrite
      return rewrite === undefined ? child : { ...wrap(child), onLine: listener => child.onLine(line => listener(rewrite(line))) }
    }
  })
  const desktop = desktopControlRig(r, r.sessions, options)
  control = desktop.control
  cleanups.push(async () => {
    await desktop.dispose()
    await r.cleanup()
  })
  return { r, specs, ...desktop }
}

/** The process object `startAgentProcess` answers, as a plain object a test can override one method of. */
function wrap(child: AgentProcess): AgentProcess {
  return { pid: child.pid, write: line => child.write(line), onLine: listener => child.onLine(listener), onStderr: listener => child.onStderr(listener),
    onExit: listener => child.onExit(listener), stop: stopOptions => child.stop(stopOptions) }
}

type Instance = ReturnType<typeof instance>

function launchesOf(r: Instance['r']): Array<{ argv: string[]; pid: number }> {
  // The fake writes its log only once it has launched.
  if (!existsSync(r.env.FAKE_AGENT_LOG!)) return []
  return readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(row => row.mode === 'omp')
}

const overlayOf = (r: Instance['r'], chat: ChatRecord) => readFileSync(ompFilePaths(r.userData, chat.id).config, 'utf8')

/** An OMP GUI chat that has started once and is idle on its stored session. */
async function idleChat(r: Instance['r']): Promise<{ chat: ChatRecord; session: string }> {
  const chat = r.newChat('hello')
  await r.sessions.start(chat)
  await eventually(() => r.sessions.snapshot(chat).status === 'idle' && r.store.getChat(chat)!.sessionId !== null)
  return { chat, session: r.store.getChat(chat)!.sessionId! }
}

const codeOf = async (work: Promise<unknown>): Promise<string> => work.then(() => 'ok', (error: unknown) => error instanceof DomainError ? error.code : String(error))

describe('enabling desktop control for an OMP GUI chat', () => {
  it('shows one dialog, relaunches the same session with the computer overlay and TEMP, and is active after both signatures', async () => {
    const a = instance()
    const { chat, session } = await idleChat(a.r)
    const before = a.r.sessions.pidOf(chat.id)

    expect(await a.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
    expect(a.dialogs.map(dialog => dialog.id)).toEqual([chat.id])
    const launches = launchesOf(a.r)
    expect(launches).toHaveLength(2)
    expect(launches[1]!.argv.slice(-2)).toEqual(['--resume', session])
    expect(a.r.sessions.pidOf(chat.id)).not.toBe(before)
    expect(overlayOf(a.r, chat).endsWith(COMPUTER_BLOCK)).toBe(true)
    const tempDir = join(dirname(ompFilePaths(a.r.userData, chat.id).config), 'computer')
    expect(existsSync(tempDir)).toBe(true)
    expect(a.specs[1]!.env).toMatchObject({ TEMP: tempDir, TMP: tempDir })
    expect(a.specs[0]!.env?.TEMP).not.toBe(tempDir)
    expect(a.control.owner()).toMatchObject({ folder: chat.folder, chatId: chat.id, phase: 'active', pid: a.r.sessions.pidOf(chat.id) })
    expect(a.control.phaseOf(chat.id)).toBe('active')
    expect(a.control.locked()).toBe(true)
    expect(a.pushes.filter(event => event.type === 'desktop_control')).toEqual([
      { type: 'desktop_control', folder: chat.folder, chatId: chat.id, phase: 'starting' },
      { type: 'desktop_control', folder: chat.folder, chatId: chat.id, phase: 'active' }
    ])
    // Ownership lives in main's memory only: neither the chat record nor the session folder names it.
    expect(JSON.stringify(a.r.store.getChat(chat))).not.toMatch(/computer|desktop/i)
    expect(a.hooks).toHaveLength(1)
  })

  it('changes nothing when the person cancels: no relaunch, no owner, the default overlay', async () => {
    const a = instance({ answer: false })
    const { chat } = await idleChat(a.r)
    const pid = a.r.sessions.pidOf(chat.id)
    expect(await codeOf(a.control.set(SENDER, chat, true))).toBe('cancelled')
    expect(a.dialogs).toHaveLength(1)
    expect(launchesOf(a.r)).toHaveLength(1)
    expect(a.r.sessions.pidOf(chat.id)).toBe(pid)
    expect(a.control.owner()).toBeNull()
    expect(a.hooks).toHaveLength(0)
    expect(overlayOf(a.r, chat)).not.toContain('computer:')
    expect(a.pushes.filter(event => event.type === 'desktop_control')).toEqual([])
  })
})

describe('confirming desktop control after the relaunch', () => {
  it('ends control with status-unconfirmed and clears the owner when OMP answers Computer use: disabled', async () => {
    const a = instance({ rewrite: line => line.replace('Computer use: enabled', 'Computer use: disabled') })
    const { chat } = await idleChat(a.r)
    expect(await a.control.set(SENDER, chat, true)).toEqual({ phase: 'off', reason: 'status-unconfirmed' })
    expect(a.control.owner()).toBeNull()
    expect(a.r.sessions.isRunning(chat.id)).toBe(false)
    expect(a.hooks[0]!.stop).toHaveBeenCalledOnce()
    expect(a.control.locked()).toBe(false)
    expect(a.pushes.filter(event => event.type === 'desktop_control').map(event => event.type === 'desktop_control' && [event.phase, event.reason])).toEqual([
      ['starting', undefined], ['ending', undefined], ['off', 'status-unconfirmed']
    ])
  })

  it('ends control with status-unconfirmed when get_state lacks the computer prelude marker', async () => {
    const a = instance({ rewrite: line => line.replace(COMPUTER_PRELUDE_MARKER, 'No computer prelude.') })
    const { chat } = await idleChat(a.r)
    expect(await a.control.set(SENDER, chat, true)).toEqual({ phase: 'off', reason: 'status-unconfirmed' })
    expect(a.control.owner()).toBeNull()
  })
})

describe('refusals before any dialog', () => {
  it('refuses a second chat while one owns control, with conflict, and leaves the owner unchanged', async () => {
    const a = instance()
    const { chat } = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    const owner = a.control.owner()
    const other = a.r.newChat()
    expect(await codeOf(a.control.set(SENDER, other, true))).toBe('conflict')
    await expect(a.control.set(SENDER, other, true)).rejects.toThrow(`Desktop control is already on for chat ${chat.id} in ${chat.folder}; stop it first.`)
    expect(a.dialogs).toHaveLength(1)
    expect(a.control.owner()).toEqual(owner)
    expect(a.r.sessions.isRunning(chat.id)).toBe(true)
    expect(a.hooks).toHaveLength(1)
  })

  it('refuses any chat while another instance holds the named mutex; the note names that instance\'s chat', async () => {
    const a = instance()
    const b = instance({ ownerDir: a.ownerDir })
    const { chat } = await idleChat(a.r)
    expect(await a.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
    // A's hook helper holds the mutex: B's probe reads it held.
    b.probe.report('held')
    const mine = b.r.newChat()
    await expect(b.control.set(SENDER, mine, true)).rejects.toMatchObject({ code: 'conflict', message: `Desktop control is already on for chat ${chat.id} in ${chat.folder}; stop it first.` })
    expect(b.dialogs).toEqual([])
    expect(b.hooks).toEqual([])
    expect(b.control.locked()).toBe(true)
    expect(a.control.owner()).toMatchObject({ chatId: chat.id, phase: 'active' })
    expect(launchesOf(b.r)).toEqual([])
  })

  it('loses the race cleanly when another instance takes the mutex between the dialog and the acquire', async () => {
    const a = instance()
    const chat = a.r.newChat()
    // The hook helper reports already-owned: another instance acquired first.
    vi.spyOn(a.machine, 'acquire').mockResolvedValueOnce({ ok: false, reason: 'already-owned' })
    expect(await codeOf(a.control.set(SENDER, chat, true))).toBe('conflict')
    expect(a.dialogs).toHaveLength(1)
    expect(a.control.owner()).toBeNull()
    expect(launchesOf(a.r)).toEqual([])
  })
})

describe('refusals before any dialog for a chat that cannot hold control', () => {
  for (const [label, options, chatOf] of [
    ['a Claude chat', { agentFor: () => builtInAgent('claude') }, (r: Instance['r']) => r.newChat()],
    ['a Codex chat', { agentFor: () => builtInAgent('codex') }, (r: Instance['r']) => r.newChat()],
    ['a terminal-surface chat', {}, (r: Instance['r']) => r.store.createChat({ folder: r.repo, agent: 'omp', model: null, role: 'worker', allowSave: false, surface: 'terminal' })],
    ['a non-Windows platform', { platform: 'linux' as const }, (r: Instance['r']) => r.newChat()]
  ] as const) it(`refuses ${label} with no dialog, no launch and no owner`, async () => {
    const a = instance(options)
    const chat = chatOf(a.r)
    const code = await codeOf(a.control.set(SENDER, chat, true))
    expect(code).toBe(label === 'a non-Windows platform' ? 'unsupported' : 'unsupported_agent')
    expect(a.dialogs).toEqual([])
    expect(a.hooks).toEqual([])
    expect(a.control.owner()).toBeNull()
    expect(launchesOf(a.r)).toEqual([])
  })
})

describe('after control', () => {
  it('Stop ends control with a force stop; the next lazy resume writes the default overlay and reports Off', async () => {
    const a = instance()
    const { chat, session } = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    expect(await a.control.set(SENDER, chat, false)).toEqual({ phase: 'off', reason: 'stopped' })
    expect(a.r.sessions.isRunning(chat.id)).toBe(false)
    expect(a.control.owner()).toBeNull()
    expect(a.hooks[0]!.stop).toHaveBeenCalledOnce()

    await a.r.sessions.send(chat, { text: 'after control' })
    await eventually(() => a.r.sessions.snapshot(chat).status === 'idle')
    const launches = launchesOf(a.r)
    expect(launches).toHaveLength(3)
    expect(launches[2]!.argv.slice(-2)).toEqual(['--resume', session])
    expect(overlayOf(a.r, chat)).not.toContain('computer:')
    expect(a.specs[2]!.env?.TEMP).toBe(a.specs[0]!.env?.TEMP)
    expect(a.control.phaseOf(chat.id)).toBe('off')
  })

  it('clears the owner when the owner process exits, and the relaunch after it is Off', async () => {
    const a = instance()
    const { chat } = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    await a.r.sessions.stop(chat)
    await eventually(() => a.control.owner() === null)
    expect(a.pushes.at(-1)).toEqual({ type: 'desktop_control', folder: chat.folder, chatId: chat.id, phase: 'off', reason: 'process-exited' })
    await a.r.sessions.start(chat)
    await eventually(() => a.r.sessions.snapshot(chat).status === 'idle')
    expect(overlayOf(a.r, chat)).not.toContain('computer:')
    expect(a.control.phaseOf(chat.id)).toBe('off')
  })
})

describe('ending control', () => {
  it('a hook kill ends control with its reason (placeholder force stop until dc-kill)', async () => {
    const a = instance()
    const { chat } = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    a.kills[0]!({ reason: 'physical-esc', atMs: 1 })
    await eventually(() => a.control.owner() === null)
    expect(a.r.sessions.isRunning(chat.id)).toBe(false)
    expect(a.pushes.at(-1)).toMatchObject({ type: 'desktop_control', phase: 'off', reason: 'physical-esc' })
  })

  it('dispose ends control, then releases the machine owner before stopping its probe', async () => {
    const a = instance()
    const { chat } = await idleChat(a.r)
    await a.control.set(SENDER, chat, true)
    const order: string[] = []
    const release = vi.spyOn(a.machine, 'release').mockImplementation(async () => { order.push('release') })
    vi.spyOn(a.machine, 'dispose').mockImplementation(async () => { order.push('dispose') })
    await a.control.dispose()
    expect(a.r.sessions.isRunning(chat.id)).toBe(false)
    expect(order.at(-1)).toBe('dispose')
    expect(order.slice(0, -1).every(step => step === 'release')).toBe(true)
    expect(release).toHaveBeenCalled()
  })

  it('refuses switching the owner chat to the terminal while it holds control', async () => {
    const a = instance()
    const { chat } = await idleChat(a.r)
    expect(await a.control.set(SENDER, chat, true)).toEqual({ phase: 'active' })
    await expect(a.r.sessions.setSurface(chat, 'terminal')).rejects.toMatchObject({ code: 'busy', message: 'The chat holds desktop control; stop desktop control before switching to the terminal.' })
    expect(a.r.store.getChat(chat)!.surface).toBe('gui')
    expect(a.r.sessions.isRunning(chat.id)).toBe(true)
    await a.control.set(SENDER, chat, false)
    expect(await a.r.sessions.setSurface(chat, 'terminal')).toMatchObject({ surface: 'terminal' })
  })
})

describe('the native confirmation', () => {
  it('is Cancel by default and a yes only for its enable button; a gone window or a failed dialog is a no', async () => {
    const showMessageBox = vi.fn(async () => ({ response: 1 }))
    const confirm = nativeDesktopControlConfirmation<string, string>({ windowFor: sender => sender === 'app' ? 'window' : null, showMessageBox })
    const chat = { title: 'Fixture chat' } as ChatRecord
    expect(await confirm('app', chat)).toBe(true)
    expect(showMessageBox).toHaveBeenCalledWith('window', expect.objectContaining({
      buttons: ['Cancel', 'Turn on desktop control'], defaultId: 0, cancelId: 0, message: 'Let "Fixture chat" control this desktop?'
    }))
    showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await confirm('app', chat)).toBe(false)
    expect(await confirm('gone', chat)).toBe(false)
    showMessageBox.mockRejectedValueOnce(new Error('dialog failed'))
    expect(await confirm('app', chat)).toBe(false)
    expect(showMessageBox).toHaveBeenCalledTimes(3)
  })
})

describe('the machine owner exists only on Windows', () => {
  it('is never consulted off Windows', async () => {
    const machine = { held: vi.fn(), acquire: vi.fn() } as unknown as MachineOwner
    const r = agentChatRig('omp')
    cleanups.push(() => r.cleanup())
    const control = createDesktopControl({ platform: 'darwin', userData: r.userData, store: r.store, agentFor: r.deps.agentFor, sessions: r.sessions, machine,
      confirm: async () => true, push: () => {} })
    expect(await codeOf(control.set(SENDER, r.newChat(), true))).toBe('unsupported')
    expect(machine.held).not.toHaveBeenCalled()
    expect(machine.acquire).not.toHaveBeenCalled()
  })
})
