/**
 * The single desktop-control owner in main (design D §3-§4): at most one chat per desktop holds control, and only in
 * main's memory for the life of one OMP process. Nothing here is written to the chat record, the restart marker or the
 * session folder, so every later launch of the chat (a lazy resume, a restart resume, a Techmarine boot resume) writes
 * the default overlay and comes back with control off.
 *
 * Enabling checks that the chat is a Skitarii (OMP) GUI chat on Windows and that no owner exists in this or any other
 * Dark Mechanicus instance (`machineOwner`), all before the one native confirmation. It then acquires the machine-wide
 * owner (losing a race to another instance cleanly), force-stops the chat's live process and relaunches the same
 * session with the computer-use overlay (`ComputerLaunch`). Control is `active` only once OMP answers `/computer status`
 * with `Computer use: enabled` and its `get_state` system prompt carries the computer prelude marker; either missing
 * ends control with `status-unconfirmed`.
 *
 * Every end is the one kill of D §6.3 (`endDesktopControl`): the overlay closes and the forced tree kill starts in the
 * same step, the hook keeps listening for 1 s, and only after the process has exited are the chat's screenshot folder
 * deleted (`desktopScreens.ts`) and the owner record, the hook helper (and with it the mutex, so every instance's lock)
 * and the owner released.
 */
import type { MessageBoxOptions } from 'electron'
import { DomainError } from '../../core/errors'
import type { AgentChatEvent, DesktopControlPhase, DesktopControlState } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { ChatRef, ChatStore } from '../agents/chatStore'
import type { AgentChatSessions, AgentChatSessionsDeps, ChatEndReason, ComputerLaunch } from '../agentChat/agentChatSessions'
import { writeOmpFiles } from '../terminals/ompSession'
import { computerFolder, removeComputerFolder, watchComputerFolder, type ScreenWatch } from './desktopScreens'
import type { EscHook, EscKill } from './escHook'
import { ANOTHER_WINDOW, type MachineOwner } from './machineOwner'

/** How OMP's `/computer status` line starts while computer use is on (B:134-141). */
const COMPUTER_STATUS_ENABLED = 'Computer use: enabled'
/** What OMP's `get_state` system prompt carries while the computer prelude is on (B:222-224). */
export const COMPUTER_PRELUDE_MARKER = 'The `computer` eval prelude is enabled.'

/** How long the hook keeps listening after the kill decision, so a key injected after the tree ended is logged (D §6.3). */
export const HOOK_WATCH_MS = 1000

/**
 * Why control ended (D §6.3): the person's header Stop, a chat stop or delete, an untrack, an agent's removal, quit, the
 * owner process's own exit, a hook decision, a lost overlay or an unconfirmed status; or an enable whose launch failed.
 */
export type DesktopControlEndReason = 'stop' | ChatEndReason | 'omp-exited' | EscKill['reason'] | 'overlay-lost' | 'status-unconfirmed' | 'launch-failed'

/** The overlay windows (`overlayWindows.ts`): `open` shows the border, `close` destroys every window synchronously. */
export interface DesktopControlOverlay {
  open(onLost: () => void): void
  close(): void
}

/** The one owner (D §4): `pid` is the controlling OMP process's once it runs. */
export interface DesktopControlOwnerRecord {
  folder: string | null
  chatId: string
  pid: number | null
  since: string
  phase: Exclude<DesktopControlPhase, 'off'>
}

interface Owner extends DesktopControlOwnerRecord {
  /** The computer launch has started running: its exit now ends control. */
  launched: boolean
  /** The hook helper holding the mutex for this owner. */
  hook: EscHook | null
  ending?: Promise<void>
  reason?: DesktopControlEndReason
  /** When the owner process's exit was seen (`nowMs`). */
  exitedAt?: number
  /** The watch of the chat's `computer` folder while its computer-capable process runs. */
  screens?: ScreenWatch
}

type Sessions = Pick<AgentChatSessions, 'start' | 'endChat' | 'ompRequest' | 'onExit' | 'isRunning' | 'pidOf' | 'addComputerScreen'>

interface DesktopControlDeps<S> {
  platform: NodeJS.Platform
  userData: string
  store: Pick<ChatStore, 'getChat'>
  agentFor: AgentChatSessionsDeps['agentFor']
  sessions: Sessions
  /** The border on every display; opened before the computer-capable process launches, closed first by every kill. */
  overlay: DesktopControlOverlay
  /** This instance's view of the desktop-wide owner; null off Windows, where it is never created. */
  machine: MachineOwner | null
  /** The one native confirmation, modal to the requesting window (`nativeDesktopControlConfirmation`). */
  confirm(sender: S, chat: ChatRecord): Promise<boolean>
  /** The chat event push (`agentChat:event`). */
  push(event: AgentChatEvent): void
  log?: (message: string) => void
  now?: () => string
  /** The monotonic clock of the kill's timings, in ms (default `performance.now`). */
  nowMs?: () => number
}

export interface DesktopControl<S> {
  /** `agentChat:setDesktopControl`: on asks once and relaunches the chat with control; off ends the chat's control. */
  set(sender: S, ref: ChatRef, on: boolean): Promise<DesktopControlState>
  /** The owner in this instance, or null; never stored anywhere. */
  owner(): DesktopControlOwnerRecord | null
  /** The chat's phase: the owner's while the chat holds control, `off` otherwise. */
  phaseOf(chatId: string): DesktopControlPhase
  /** True while the chat holds control in any phase. */
  holds(chatId: string): boolean
  /** True while this instance owns control or another instance on the desktop does (fail closed while unknown). */
  locked(): boolean
  /**
   * Resolves once `locked()` rests on a check: at once without a machine-wide owner, else on the mutex probe's first
   * report or failure (`MachineOwner.firstReport`), so a call at startup is not refused only because nothing was checked.
   */
  settled(): Promise<void>
  /**
   * True while another instance on the desktop holds control (fail closed while the lock check is not reporting) and
   * this one has no owner or enable under way; each change is pushed as `desktop_control_elsewhere`.
   */
  elsewhere(): boolean
  /**
   * The one kill (D §6.3) of the owner, when `selects` picks its chat (default: any owner); resolves once control is
   * off, at once when nothing was selected.
   */
  endDesktopControl(reason: DesktopControlEndReason, selects?: (chat: ChatRecord) => boolean): Promise<void>
  /** Ends control, releases the machine-wide owner and stops its probe. */
  dispose(): Promise<void>
}

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)

class DesktopControlOwner<S> implements DesktopControl<S> {
  private current: Owner | null = null
  /** A chat whose enable is past its checks (awaiting its confirmation or acquire): any other enable is refused. */
  private pending: string | null = null
  private readonly unsubscribe: () => void
  private readonly unwatch: () => void
  /** The machine-wide owner `elsewhere()` watches: Windows only. */
  private readonly machine: MachineOwner | null
  /** This instance's owner released the mutex and the probe has not read it free since: the held is still ours. */
  private releasing = false
  /** The `elsewhere()` the windows were last told. */
  private told: boolean

  constructor(private readonly deps: DesktopControlDeps<S>) {
    this.unsubscribe = deps.sessions.onExit(chatId => {
      const owner = this.current
      if (owner?.chatId !== chatId || (!owner.ending && !owner.launched)) return
      // The exit is the tree exited moment of a kill under way, or the decision itself when the process ended on its own.
      owner.exitedAt ??= this.nowMs()
      void this.end(owner, 'omp-exited')
    })
    // Off Windows no instance can hold control, and the machine owner is never consulted.
    this.machine = deps.platform === 'win32' ? deps.machine : null
    this.unwatch = this.machine?.onChange(held => {
      if (!held) this.releasing = false
      this.tell()
    }) ?? (() => undefined)
    this.told = this.elsewhere()
  }

  elsewhere(): boolean {
    return this.current === null && this.pending === null && !this.releasing && this.machine?.held() === true
  }

  /** Pushes `elsewhere()` to every window when it changed since they were last told. */
  private tell(): void {
    const held = this.elsewhere()
    if (held === this.told) return
    this.told = held
    this.deps.push({ type: 'desktop_control_elsewhere', held })
  }

  owner(): DesktopControlOwnerRecord | null {
    const owner = this.current
    return owner === null ? null : { folder: owner.folder, chatId: owner.chatId, pid: owner.pid, since: owner.since, phase: owner.phase }
  }

  phaseOf(chatId: string): DesktopControlPhase {
    return this.current?.chatId === chatId ? this.current.phase : 'off'
  }

  holds(chatId: string): boolean {
    return this.current?.chatId === chatId
  }

  locked(): boolean {
    return this.current !== null || this.deps.machine?.held() === true
  }

  settled(): Promise<void> {
    return this.deps.machine?.firstReport() ?? Promise.resolve()
  }

  async set(sender: S, ref: ChatRef, on: boolean): Promise<DesktopControlState> {
    const chat = this.chatFor(ref)
    if (!on) {
      const owner = this.current
      if (owner?.chatId !== chat.id) return this.stateOf(chat.id)
      await this.end(owner, 'stop')
      return this.stateOf(chat.id, owner.reason)
    }
    return this.enable(sender, chat)
  }

  endDesktopControl(reason: DesktopControlEndReason, selects: (chat: ChatRecord) => boolean = () => true): Promise<void> {
    const owner = this.current
    if (owner === null) return Promise.resolve()
    if (owner.ending) return owner.ending
    const chat = this.deps.store.getChat({ folder: owner.folder, id: owner.chatId })
    // An owner whose chat record is already gone ends with any selection (fail closed).
    return chat === null || selects(chat) ? this.end(owner, reason) : Promise.resolve()
  }

  async dispose(): Promise<void> {
    const owner = this.current
    if (owner) await this.end(owner, 'quit')
    this.unsubscribe()
    this.unwatch()
    // Release before dispose: the probe stops, and a hook still held would keep the mutex.
    await this.deps.machine?.release()
    await this.deps.machine?.dispose()
  }

  private nowMs(): number {
    return this.deps.nowMs?.() ?? performance.now()
  }

  private chatFor(ref: ChatRef): ChatRecord {
    const chat = this.deps.store.getChat(ref)
    if (!chat) throw new DomainError('not_found', 'The chat no longer exists.')
    return chat
  }

  private stateOf(chatId: string, reason?: DesktopControlEndReason): DesktopControlState {
    return { phase: this.phaseOf(chatId), ...(reason === undefined ? {} : { reason }) }
  }

  /** The chat may hold control: a Skitarii (OMP) GUI chat, on Windows. Claude, Codex and terminal chats never do. */
  private machineFor(chat: ChatRecord): MachineOwner {
    if (this.deps.platform !== 'win32' || this.deps.machine === null) throw new DomainError('unsupported', 'Desktop control runs on Windows only.')
    if (this.deps.agentFor(chat.agent)?.kind !== 'omp') throw new DomainError('unsupported_agent', 'Desktop control is for Skitarii (OMP) chats only.')
    if (chat.surface !== 'gui') throw new DomainError('unsupported_agent', 'Desktop control runs only in a GUI chat.')
    return this.deps.machine
  }

  /** No owner, and no other enable under way, in this instance; no owner in any other instance (fail closed while unknown). */
  private async assertFree(machine: MachineOwner): Promise<void> {
    const owner = this.current
    if (owner !== null) throw this.conflict(`chat ${owner.chatId}${owner.folder === null ? '' : ` in ${owner.folder}`}`)
    if (this.pending !== null) throw this.conflict(`chat ${this.pending}`)
    if (!machine.held()) return
    if (machine.probeFailing()) throw this.conflict('another window: the desktop-control lock check is not running')
    throw this.conflict((await machine.holder())?.note ?? ANOTHER_WINDOW)
  }

  private conflict(holder: string): DomainError {
    return new DomainError('conflict', `Desktop control is already on for ${holder}; stop it first.`)
  }

  /** Every refusal comes before the one dialog; Cancel changes nothing. */
  private async enable(sender: S, chat: ChatRecord): Promise<DesktopControlState> {
    if (this.current?.chatId === chat.id) return this.stateOf(chat.id)
    const machine = this.machineFor(chat)
    await this.assertFree(machine)
    this.pending = chat.id
    let owner: Owner
    try {
      if (!await this.deps.confirm(sender, chat).catch(() => false)) throw new DomainError('cancelled', 'Desktop control was left off.')
      // The chat may have changed while the dialog was open.
      const current = this.chatFor(chat)
      this.machineFor(current)
      owner = await this.acquire(machine, current)
    } finally {
      this.pending = null
      this.tell()
    }
    return this.relaunch(owner)
  }

  /** The machine-wide owner, taken before the relaunch; another instance that took it first refuses this one. */
  private async acquire(machine: MachineOwner, chat: ChatRecord): Promise<Owner> {
    const decided: { owner?: Owner; early?: EscKill } = {}
    // The hook's one decision ends this owner; one made before the owner exists ends it as soon as it does.
    const acquired = await machine.acquire({ folder: chat.folder ?? '(no folder)', chatId: chat.id }, kill => {
      if (decided.owner === undefined) decided.early = kill
      else void this.end(decided.owner, kill.reason)
    })
    if (!acquired.ok) throw this.conflict((await machine.holder())?.note ?? ANOTHER_WINDOW)
    const owner: Owner = { folder: chat.folder, chatId: chat.id, pid: null, since: this.deps.now?.() ?? new Date().toISOString(), phase: 'starting', launched: false, hook: acquired.hook }
    decided.owner = owner
    this.current = owner
    this.publish(owner)
    if (decided.early) void this.end(owner, decided.early.reason)
    return owner
  }

  /**
   * The overlay is shown and the chat's live process force-stopped, then the same session relaunches with the computer
   * overlay and is confirmed: the border and the hook are up before the computer-capable process starts.
   */
  private async relaunch(owner: Owner): Promise<DesktopControlState> {
    const ref = { folder: owner.folder, id: owner.chatId }
    const { sessions, userData } = this.deps
    try {
      if (owner.ending) return this.ended(owner)
      this.deps.overlay.open(() => { void this.end(owner, 'overlay-lost') })
      await sessions.endChat(owner.chatId, { force: true })
      if (owner.ending) return this.ended(owner)
      const tempDir = computerFolder(userData, owner.chatId)
      const launch: ComputerLaunch = {
        tempDir, writeOverlay: role => writeOmpFiles(userData, owner.chatId, { fresh: false, role, computer: { tempDir } })
      }
      const started = await sessions.start(ref, { computer: launch })
      if (owner.ending) return this.ended(owner)
      if ('code' in started || !sessions.isRunning(owner.chatId)) {
        await this.end(owner, 'launch-failed')
        return this.ended(owner)
      }
      owner.launched = true
      owner.pid = sessions.pidOf(owner.chatId)
      // Each screenshot OMP writes into its TEMP becomes a tool image of the chat's `eval` item.
      owner.screens = watchComputerFolder(tempDir, bytes => { sessions.addComputerScreen(owner.chatId, bytes) }, this.deps.log)
      if (!await this.confirmed(ref)) {
        await this.end(owner, 'status-unconfirmed')
        return this.ended(owner)
      }
      if (owner.ending) return this.ended(owner)
      owner.phase = 'active'
      this.publish(owner)
      return this.stateOf(owner.chatId)
    } catch (error: unknown) {
      this.deps.log?.(`Desktop control could not start for chat ${owner.chatId}: ${message(error)}`)
      await this.end(owner, 'launch-failed')
      return this.ended(owner)
    }
  }

  private async ended(owner: Owner): Promise<DesktopControlState> {
    await owner.ending
    return this.stateOf(owner.chatId, owner.reason)
  }

  /**
   * Both signatures of B:134-141: `/computer status` says enabled, and `get_state`'s system prompt has the marker. OMP
   * 18.20.2 reports the system prompt as an array of parts (DM-1169's live smoke); a single string is read the same way.
   */
  private async confirmed(ref: ChatRef): Promise<boolean> {
    const { sessions } = this.deps
    const status = await sessions.ompRequest(ref, 'computer_status')?.catch(() => null)
    const output = (status as { output?: unknown } | null | undefined)?.output
    if (typeof output !== 'string' || !output.startsWith(COMPUTER_STATUS_ENABLED)) return false
    const state = await sessions.ompRequest(ref, 'get_state')?.catch(() => null)
    const systemPrompt = (state as { systemPrompt?: unknown } | null | undefined)?.systemPrompt
    const parts = Array.isArray(systemPrompt) ? systemPrompt : [systemPrompt]
    return parts.some(part => typeof part === 'string' && part.includes(COMPUTER_PRELUDE_MARKER))
  }

  /**
   * The one kill (D §6.3), in its fixed order: the overlay windows close synchronously and, in the same step, the forced
   * tree kill of the owner's process starts (`AgentProcess.stop({ force: true })`, never `interrupt` and never after the
   * graceful 5 s shutdown). The hook keeps listening for `HOOK_WATCH_MS` and logs any injected key that arrives after
   * the tree ended. Once the process has exited, the chat's `computer` folder and every screenshot in it are deleted.
   * Only then (and once that watch is over) are the owner record deleted, the hook helper stopped (releasing the mutex:
   * every instance lifts its lock), the owner cleared and the end pushed with its reason and the kill decision →
   * overlay closed and → tree exited times.
   */
  private end(owner: Owner, reason: DesktopControlEndReason): Promise<void> {
    if (owner.ending) return owner.ending
    const decidedAt = this.nowMs()
    owner.reason = reason
    owner.phase = 'ending'
    this.deps.overlay.close()
    const overlayClosedMs = this.nowMs() - decidedAt
    const stopped = this.deps.sessions.endChat(owner.chatId, { force: true })
    const watch = owner.hook?.onLine(line => {
      if (owner.exitedAt !== undefined && line.type === 'key' && line.injected && !line.own) {
        this.deps.log?.(`Desktop control: an injected key (vk ${line.vk}) arrived after chat ${owner.chatId}'s process exited.`)
      }
    })
    this.publish(owner)
    owner.ending = (async () => {
      try {
        await stopped
      } catch (error: unknown) {
        this.deps.log?.(`Desktop control could not stop chat ${owner.chatId}: ${message(error)}`)
      }
      // The owner's exit, or the stop's settling when no process was running (or its exit was missed).
      const exitedAt = owner.exitedAt ?? this.nowMs()
      owner.exitedAt = exitedAt
      this.deleteScreens(owner)
      const treeExitedMs = Math.max(0, exitedAt - decidedAt)
      const remaining = HOOK_WATCH_MS - (this.nowMs() - decidedAt)
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining))
      watch?.()
      try {
        await this.deps.machine?.release()
      } catch (error: unknown) {
        this.deps.log?.(`Desktop control could not release its owner: ${message(error)}`)
      }
      this.clear(owner)
      this.deps.push({ type: 'desktop_control', folder: owner.folder, chatId: owner.chatId, phase: 'off', reason, overlayClosedMs, treeExitedMs })
    })()
    return owner.ending
  }

  /** The owner is gone: the probe may still read its own mutex, which is not another window's until it reads it free. */
  private clear(owner: Owner): void {
    if (this.current !== owner) return
    this.current = null
    this.releasing = this.machine?.held() === true
  }

  /** Once no process writes into the chat's `computer` folder: no screenshot of the person's screen outlives control. */
  private deleteScreens(owner: Owner): void {
    owner.screens?.close()
    removeComputerFolder(this.deps.userData, owner.chatId, line => this.deps.log?.(`${line} (the next start removes them)`))
  }

  private publish(owner: Owner): void {
    this.deps.push({ type: 'desktop_control', folder: owner.folder, chatId: owner.chatId, phase: owner.phase })
  }
}

export function createDesktopControl<S>(deps: DesktopControlDeps<S>): DesktopControl<S> {
  return new DesktopControlOwner(deps)
}

/** The button that turns control on; Cancel (index 0) is the default and the escape answer. */
const ENABLE_BUTTON = 1

/** The confirmation, built like `confirmYolo`: Cancel by default, no Windows Hello. */
function desktopControlDialog(chat: ChatRecord): MessageBoxOptions {
  return {
    type: 'warning',
    title: 'Turn on desktop control?',
    message: `Let "${chat.title}" control this desktop?`,
    detail: 'The agent can see every display and use the mouse and keyboard in any window, with no further approval for each action. The chat restarts on its same session, and a red border shows while control is on. Stop desktop control or a physical Esc ends it.',
    buttons: ['Cancel', 'Turn on desktop control'], defaultId: 0, cancelId: 0, noLink: true
  }
}

interface NativeConfirmationDeps<S, W> {
  /** The app window that sent the request; null when it is gone. */
  windowFor(sender: S): W | null
  /** Electron's `dialog.showMessageBox`, modal to `window`. */
  showMessageBox(window: W, options: MessageBoxOptions): Promise<{ response: number }>
}

/**
 * The one native confirmation of an enable, modal to the requesting window. Only a click on "Turn on desktop control"
 * is a yes; Cancel, Escape, closing the dialog, a window that is gone or a dialog that fails are all a no.
 */
export function nativeDesktopControlConfirmation<S, W>(deps: NativeConfirmationDeps<S, W>): (sender: S, chat: ChatRecord) => Promise<boolean> {
  return async (sender, chat) => {
    try {
      const window = deps.windowFor(sender)
      if (window === null) return false
      const { response } = await deps.showMessageBox(window, desktopControlDialog(chat))
      return response === ENABLE_BUTTON
    } catch {
      return false
    }
  }
}
