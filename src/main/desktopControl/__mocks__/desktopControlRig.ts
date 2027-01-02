import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { AgentChatEvent } from '../../../shared/agents/agentChat'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { ChatStore } from '../../agents/chatStore'
import type { AgentChatSessions, AgentChatSessionsDeps, ComputerLaunch } from '../../agentChat/agentChatSessions'
import { builtInAgent } from '../../agents/__mocks__/chatFixtures'
import { COMPUTER_PRELUDE_MARKER, createDesktopControl, type DesktopControl, type DesktopControlEndReason, type DesktopControlHost, type DesktopControlOverlay } from '../desktopControl'
import type { DesktopHelper, HeldButton } from '../desktopHelper'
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
  /** The host each `open` named, whose note the border shows. */
  hosts: DesktopControlHost[]
  /** Reports the open overlay lost, as its tick would (`overlayWindows`). */
  lose(): void
}

/** The overlay windows as calls a test reads (`DesktopOverlay`'s `open`/`close` seam). */
export function fakeOverlay(): FakeOverlay {
  let lost: (() => void) | undefined
  const calls: Array<'open' | 'close'> = []
  const hosts: DesktopControlHost[] = []
  return {
    calls, hosts,
    open: vi.fn((onLost: () => void, host: DesktopControlHost) => { calls.push('open'); hosts.push(host); lost = onLost }),
    close: vi.fn(() => { calls.push('close'); lost = undefined }),
    lose: () => lost?.()
  }
}

/** A desktop helper the test drives: `readied` answers its start, `exit` ends it, and `state.held` is the button it held then. */
export function fakeDesktopHelper(order: string[] = []) {
  const listeners = new Set<() => void>()
  const state: { held: HeldButton | null; ended: boolean } = { held: null, ended: false }
  // The repository's ES library predates Promise.withResolvers.
  let readied: () => void = () => {}, failed: (error: Error) => void = () => {}, exited: (held: HeldButton | null) => void = () => {}
  const ready = new Promise<void>((resolve, reject) => { readied = resolve; failed = reject })
  ready.catch(() => {})
  const gone = new Promise<HeldButton | null>(resolve => { exited = resolve })
  let terminated = false
  const exit = (): void => {
    if (state.ended) return
    state.ended = true
    for (const listener of listeners) listener()
    failed(new Error('The desktop helper ended before it was ready'))
    exited(state.held)
  }
  const helper: DesktopHelper = {
    pid: 5151, ready, request: vi.fn(async () => ({})) as unknown as DesktopHelper['request'],
    onExit: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    terminate: vi.fn(() => {
      if (!terminated) { terminated = true; order.push('helper-terminate'); queueMicrotask(exit) }
      return gone
    })
  }
  return { helper, state, exit, readied: () => { order.push('helper-ready'); readied() } }
}
type FakeDesktopHelper = ReturnType<typeof fakeDesktopHelper>

interface DesktopControlRigOptions {
  /** Shared by two instances so each reads the other's owner record. */
  ownerDir?: string
  /** The person's answer to the confirmation (default: confirm). */
  answer?: boolean
  platform?: NodeJS.Platform
  agentFor?: AgentChatSessionsDeps['agentFor']
  /** Each desktop helper waits for the test's `readied()`; by default it is ready at once. */
  holdHelper?: boolean
  /** Starts the desktop helpers instead of the fake ones. */
  startHelper?: () => DesktopHelper
  /** The machine-wide owner instead of the one over a fake probe and hooks. */
  machine?: MachineOwner
  /** Also gets each phase change, as the chat wiring does. */
  changed?: (event: Extract<AgentChatEvent, { type: 'desktop_control' }>) => void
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
  const machine = options.machine ?? createMachineOwner({ userData: r.userData, ownerDir, startProbe: () => probe, startHook: async onKill => {
    kills.push(onKill)
    const hook: EscHook = { pid: 4242, onLine: () => () => {}, selfTestEscape: () => {}, releaseButton: vi.fn(async () => true), stop: vi.fn(async () => {}) }
    hooks.push(hook)
    return hook
  } })
  probe.report('free')
  const dialogs: ChatRecord[] = []
  const pushes: AgentChatEvent[] = []
  const overlay = fakeOverlay()
  const helpers: FakeDesktopHelper[] = []
  const platform = options.platform ?? 'win32'
  const control: DesktopControl<typeof SENDER> = createDesktopControl<typeof SENDER>({
    platform, userData: r.userData, store: r.store, agentFor: options.agentFor ?? r.deps.agentFor, sessions, overlay,
    machine: platform === 'win32' ? machine : null,
    confirm: async (sender, chat) => {
      if (sender !== SENDER) throw new Error('The confirmation is modal to the requesting window.')
      dialogs.push(chat)
      return options.answer ?? true
    },
    startHelper: options.startHelper ?? (() => {
      const fake = fakeDesktopHelper()
      helpers.push(fake)
      if (options.holdHelper !== true) fake.readied()
      return fake.helper
    }),
    push: event => {
      pushes.push(event)
      if (event.type === 'desktop_control') options.changed?.(event)
    }
  })
  return {
    control, machine, probe, kills, hooks, helpers, dialogs, pushes, ownerDir, overlay,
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
/** The launch generation of the kill rig's running process. */
export const KILL_GENERATION = 'generation-1'

/** The mutex both of the kill rig's instances see: held from an acquire until its release. */
interface SharedMutex { held: boolean }

/** A machine owner over the shared mutex whose hook a test fires through `kill`; each step lands in `order`. */
function sharedMachine(mutex: SharedMutex, order: string[], early?: EscKill) {
  const hook: EscHook = {
    pid: 4242, onLine: () => () => {}, selfTestEscape: () => {},
    releaseButton: vi.fn(async (button: HeldButton) => { order.push(`hook-release:${button}`); return true }),
    stop: vi.fn(async () => { order.push('hook-stop') })
  }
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
  /** The controlling chat's host (default `omp`). */
  host?: DesktopControlHost
  /** More fields of the controlling chat. */
  chat?: Partial<ChatRecord>
  /** Each desktop helper waits for the test's `readied()`; by default it is ready at once. */
  holdHelper?: boolean
  /** Starting a desktop helper throws. */
  helperThrows?: boolean
}

/** Waits for the desktop helper of an Antigravity launch, as the session manager does before its spawn; false when it failed. */
async function helperReady(computer: ComputerLaunch | undefined): Promise<boolean> {
  return computer === undefined || !('helperReady' in computer) || computer.helperReady.then(() => true, () => false)
}

/** A session manager whose running process exits `EXIT_AFTER_MS` after a stop; each step lands in `order`. */
function killSessions(order: string[], options: KillRigOptions) {
  const exits = new Set<(chatId: string) => void>()
  const owned = { running: false, stops: 0 }
  const exit = (): void => {
    owned.running = false
    order.push('exit')
    for (const listener of exits) listener(KILL_CHAT.id)
  }
  const sessions = {
    start: vi.fn(async (_ref: unknown, launch?: { computer?: ComputerLaunch }) => {
      const { stops } = owned
      // A start stopped while it waits launches nothing.
      if (!await helperReady(launch?.computer) || owned.stops !== stops) return {}
      order.push('start')
      if (options.launchFails) return { code: 'launch_failed' }
      owned.running = true
      return {}
    }),
    endChat: vi.fn((_chatId: string, stop: { force: boolean }) => {
      order.push(stop.force ? 'force-stop' : 'stop')
      owned.stops++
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
    generationOf: () => owned.running ? KILL_GENERATION : null,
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
  const host = options.host ?? 'omp', chat: ChatRecord = { ...KILL_CHAT, agent: host, ...options.chat }
  const { sessions, exit } = killSessions(order, options)
  const helpers: FakeDesktopHelper[] = []
  const logged: string[] = []
  const lost: { report?: () => void } = {}
  const overlay: DesktopControlOverlay = {
    open: vi.fn((onLost: () => void) => { order.push('overlay-open'); lost.report = onLost }),
    close: vi.fn(() => { order.push('overlay-close'); lost.report = undefined })
  }
  const mutex: SharedMutex = { held: false }
  const pushes: AgentChatEvent[] = []
  const instance = (machine: MachineOwner, overlayOf: DesktopControlOverlay, push: (event: AgentChatEvent) => void): DesktopControl<typeof SENDER> =>
    createDesktopControl<typeof SENDER>({
      platform: 'win32', userData: options.userData ?? 'C:\\dm-user-data', store: { getChat: () => chat }, agentFor: () => builtInAgent(host),
      sessions: sessions as unknown as AgentChatSessions, overlay: overlayOf, machine, confirm: async () => true, push, nowMs: () => Date.now(),
      startHelper: () => {
        order.push('helper-start')
        if (options.helperThrows) throw new Error('no PowerShell')
        const fake = fakeDesktopHelper(order)
        helpers.push(fake)
        if (options.holdHelper !== true) fake.readied()
        return fake.helper
      },
      log: line => { logged.push(line) }
    })
  const mine = sharedMachine(mutex, order, options.early)
  const control = instance(mine.machine, overlay, event => { pushes.push(event) })
  const other = instance(sharedMachine(mutex, []).machine, { open: () => {}, close: () => {} }, () => {})
  return {
    order, chat, sessions, overlay, pushes, logged, helpers, control, other, machine: mine.machine, hook: mine.hook,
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

export type KillRig = ReturnType<typeof desktopKillRig>

/** Each reason's trigger while control is on; an exit of the owner's process or of its helper has its own tests. */
export const KILL_TRIGGERS: ReadonlyArray<[DesktopControlEndReason, (k: KillRig) => void]> = [
  ['physical-esc', k => k.kill({ reason: 'physical-esc', atMs: 0 })],
  ['heartbeat-lost', k => k.kill({ reason: 'heartbeat-lost', atMs: 0 })],
  ['ping-lost', k => k.kill({ reason: 'ping-lost', atMs: 0 })],
  ['hook-exited', k => k.kill({ reason: 'hook-exited', atMs: 0 })],
  ['overlay-lost', k => k.lose()],
  ['stop', k => { void k.control.set(SENDER, k.chat, false) }],
  ['chat-stop', k => { void k.control.endDesktopControl('chat-stop', chat => chat.id === k.chat.id) }],
  ['chat-delete', k => { void k.control.endDesktopControl('chat-delete', chat => chat.id === k.chat.id) }],
  ['untrack', k => { void k.control.endDesktopControl('untrack', chat => chat.folder === k.chat.folder) }],
  ['agent-removed', k => { void k.control.endDesktopControl('agent-removed', chat => chat.agent === k.chat.agent) }],
  ['quit', k => { void k.control.dispose() }]
]
