import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { AgentChatEvent } from '../../../shared/agents/agentChat'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { ChatStore } from '../../agents/chatStore'
import type { AgentChatSessions, AgentChatSessionsDeps } from '../../agentChat/agentChatSessions'
import { builtInAgent } from '../../agents/__mocks__/chatFixtures'
import { COMPUTER_PRELUDE_MARKER, createDesktopControl, type DesktopControl, type DesktopControlOverlay } from '../desktopControl'
import type { EscHook, EscKill } from '../escHook'
import { ANOTHER_WINDOW, createMachineOwner, type MachineOwner } from '../machineOwner'
import type { MutexProbe, MutexState } from '../mutexProbe'

/** The window a test's requests come from. */
export const SENDER = { window: 'app' }

interface FakeProbe extends MutexProbe { report(state: MutexState): void; dispose(): void }

/** How often the fake probe repeats its last state, well inside `machineOwner`'s probe-silence fail-closed. */
const PROBE_REPEAT_MS = 200

/**
 * A mutex probe stream the test drives (`machineOwner`'s `startProbe` seam). Like the real helper it never goes
 * silent: it repeats the last reported state until disposed, so `locked()` reflects ownership, never probe silence.
 */
function fakeProbe(): FakeProbe {
  const states = new Set<(state: MutexState) => void>()
  let last: MutexState | undefined
  const emit = (): void => { if (last !== undefined) for (const listener of states) listener(last) }
  const repeat = setInterval(emit, PROBE_REPEAT_MS)
  repeat.unref()
  return {
    pid: 777,
    onState(listener) { states.add(listener); return () => { states.delete(listener) } },
    onExit: () => () => {},
    stop: async () => { clearInterval(repeat) },
    report(state) { last = state; emit() },
    dispose: () => { clearInterval(repeat) }
  }
}

interface FakeOverlay extends DesktopControlOverlay {
  /** Each call in order: `open` and `close`. */
  calls: Array<'open' | 'close'>
  /** Reports the open overlay lost, as its tick would (`overlayWindows`). */
  lose(): void
}

/** The overlay windows as calls a test reads (`DesktopOverlay`'s `open`/`close` seam). */
export function fakeOverlay(): FakeOverlay {
  let lost: (() => void) | undefined
  const calls: Array<'open' | 'close'> = []
  return {
    calls,
    open: vi.fn((onLost: () => void) => { calls.push('open'); lost = onLost }),
    close: vi.fn(() => { calls.push('close'); lost = undefined }),
    lose: () => lost?.()
  }
}

interface DesktopControlRigOptions {
  /** Shared by two instances so each reads the other's owner record. */
  ownerDir?: string
  /** The person's answer to the confirmation (default: confirm). */
  answer?: boolean
  platform?: NodeJS.Platform
  agentFor?: AgentChatSessionsDeps['agentFor']
}

/**
 * One instance's desktop control over `sessions`: the real `machineOwner` over a fake probe (reporting `free`) and fake
 * hook helpers, a recorded confirmation and the recorded push. `dispose` ends control and removes a temp owner folder.
 */
export function desktopControlRig(
  r: { userData: string; store: Pick<ChatStore, 'getChat'>; deps: Pick<AgentChatSessionsDeps, 'agentFor'> },
  sessions: AgentChatSessions, options: DesktopControlRigOptions = {}
) {
  const ownerDir = options.ownerDir ?? mkdtempSync(join(tmpdir(), 'dm-desktop-owner-'))
  const probe = fakeProbe()
  const kills: Array<(kill: EscKill) => void> = []
  const hooks: EscHook[] = []
  const machine = createMachineOwner({ userData: r.userData, ownerDir, startProbe: () => probe, startHook: async onKill => {
    kills.push(onKill)
    const hook: EscHook = { pid: 4242, onLine: () => () => {}, selfTestEscape: () => {}, stop: vi.fn(async () => {}) }
    hooks.push(hook)
    return hook
  } })
  probe.report('free')
  const dialogs: ChatRecord[] = []
  const pushes: AgentChatEvent[] = []
  const overlay = fakeOverlay()
  const platform = options.platform ?? 'win32'
  const control: DesktopControl<typeof SENDER> = createDesktopControl<typeof SENDER>({
    platform, userData: r.userData, store: r.store, agentFor: options.agentFor ?? r.deps.agentFor, sessions, overlay,
    machine: platform === 'win32' ? machine : null,
    confirm: async (sender, chat) => {
      if (sender !== SENDER) throw new Error('The confirmation is modal to the requesting window.')
      dialogs.push(chat)
      return options.answer ?? true
    },
    push: event => { pushes.push(event) }
  })
  return {
    control, machine, probe, kills, hooks, dialogs, pushes, ownerDir, overlay,
    dispose: async () => {
      probe.dispose()
      await control.dispose()
      if (options.ownerDir === undefined) rmSync(ownerDir, { recursive: true, force: true })
    }
  }
}

/** How long after its force stop the kill rig's process exits. */
export const EXIT_AFTER_MS = 120

/** The controlling chat of the kill rig. */
export const KILL_CHAT = { id: 'chat_a', folder: 'C:\\repo', agent: 'omp', surface: 'gui', title: 'A' } as ChatRecord

/** The mutex both of the kill rig's instances see: held from an acquire until its release. */
interface SharedMutex { held: boolean }

/** A machine owner over the shared mutex whose hook a test fires through `kill`; each step lands in `order`. */
function sharedMachine(mutex: SharedMutex, order: string[], early?: EscKill) {
  const hook: EscHook = { pid: 4242, onLine: () => () => {}, selfTestEscape: () => {}, stop: vi.fn(async () => { order.push('hook-stop') }) }
  const state: { kill?: (kill: EscKill) => void } = {}
  const machine: MachineOwner = {
    acquire: vi.fn(async (_owner: { folder: string; chatId: string }, onKill: (kill: EscKill) => void) => {
      if (mutex.held) return { ok: false as const, reason: 'already-owned' as const }
      mutex.held = true
      state.kill = onKill
      if (early) onKill(early)
      return { ok: true as const, hook }
    }),
    release: vi.fn(async () => {
      if (state.kill === undefined) return
      state.kill = undefined
      order.push('release')
      await hook.stop()
      mutex.held = false
    }),
    held: () => mutex.held,
    probeFailing: () => false,
    firstReport: async () => {},
    holder: async () => mutex.held ? { owner: null, note: ANOTHER_WINDOW } : null,
    onChange: () => () => {},
    dispose: vi.fn(async () => {})
  }
  return { machine, hook, kill: (kill: EscKill) => state.kill?.(kill) }
}

interface KillRigOptions {
  /** OMP answers no `/computer status`: the enable ends with `status-unconfirmed`. */
  unconfirmed?: boolean
  /** A hook decision made inside the acquire, before the owner exists. */
  early?: EscKill
  /** The computer launch fails to start: the enable ends with `launch-failed`. */
  launchFails?: boolean
  /** The profile folder (default a path no test creates): a test that reads the chat's `computer` folder names a temp one. */
  userData?: string
}

/** A session manager whose running process exits `EXIT_AFTER_MS` after a stop; each step lands in `order`. */
function killSessions(order: string[], options: KillRigOptions) {
  const exits = new Set<(chatId: string) => void>()
  const owned = { running: false }
  const exit = (): void => {
    owned.running = false
    order.push('exit')
    for (const listener of exits) listener(KILL_CHAT.id)
  }
  const sessions = {
    start: vi.fn(async () => {
      order.push('start')
      if (options.launchFails) return { code: 'launch_failed' }
      owned.running = true
      return {}
    }),
    endChat: vi.fn((_chatId: string, stop: { force: boolean }) => {
      order.push(stop.force ? 'force-stop' : 'stop')
      if (!owned.running) return Promise.resolve()
      return new Promise<void>(resolve => { setTimeout(() => { exit(); resolve() }, EXIT_AFTER_MS) })
    }),
    interrupt: vi.fn(async () => { order.push('interrupt') }),
    ompRequest: vi.fn(async (_ref: unknown, type: string) => {
      if (options.unconfirmed) return null
      return type === 'computer_status' ? { output: 'Computer use: enabled' } : { systemPrompt: COMPUTER_PRELUDE_MARKER }
    }),
    onExit: (listener: (chatId: string) => void) => { exits.add(listener); return () => { exits.delete(listener) } },
    isRunning: () => owned.running,
    pidOf: () => owned.running ? 4321 : null,
    addComputerScreen: vi.fn(() => true)
  }
  return { sessions, exit }
}

/**
 * Desktop control over a fake session manager whose running process exits `EXIT_AFTER_MS` after a force stop, a fake
 * overlay, and a fake machine owner whose mutex a second instance (`other`) shares. Each step lands in `order`; the
 * clock is `Date.now`, so a test's fake timers time the kill exactly.
 */
export function desktopKillRig(options: KillRigOptions = {}) {
  const order: string[] = []
  const { sessions, exit } = killSessions(order, options)
  const lost: { report?: () => void } = {}
  const overlay: DesktopControlOverlay = {
    open: vi.fn((onLost: () => void) => { order.push('overlay-open'); lost.report = onLost }),
    close: vi.fn(() => { order.push('overlay-close'); lost.report = undefined })
  }
  const mutex: SharedMutex = { held: false }
  const pushes: AgentChatEvent[] = []
  const instance = (machine: MachineOwner, overlayOf: DesktopControlOverlay, push: (event: AgentChatEvent) => void): DesktopControl<typeof SENDER> =>
    createDesktopControl<typeof SENDER>({
      platform: 'win32', userData: options.userData ?? 'C:\\dm-user-data', store: { getChat: () => KILL_CHAT }, agentFor: () => builtInAgent('omp'),
      sessions: sessions as unknown as AgentChatSessions, overlay: overlayOf, machine, confirm: async () => true, push, nowMs: () => Date.now()
    })
  const mine = sharedMachine(mutex, order, options.early)
  const control = instance(mine.machine, overlay, event => { pushes.push(event) })
  const other = instance(sharedMachine(mutex, []).machine, { open: () => {}, close: () => {} }, () => {})
  return {
    order, sessions, overlay, pushes, control, other, machine: mine.machine, hook: mine.hook,
    /** The hook's kill decision. */
    kill: mine.kill,
    /** The overlay's tick finding a window lost. */
    lose: () => lost.report?.(),
    /** The owner process exits on its own. */
    exit,
    /** The `off` ends pushed so far. */
    ends: () => pushes.filter(event => event.type === 'desktop_control' && event.phase === 'off')
  }
}
