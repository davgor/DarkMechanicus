/**
 * Composition of the two owners a chat's live process can have: the terminal (`TerminalSessions`, one PTY per chat)
 * and the GUI (`AgentChatSessions`, one structured CLI process per chat). Each refuses to start while the other is
 * live, through a lazy mutual `isLive`: the terminals are built first, so theirs reads the GUI owner through a
 * closure. The GUI owner is also given the Magos arbiter (`createPromptArbitration`) over the main-side settings and
 * the ticket and Standards context of each run's folder. Quit waits for both owners and cancels every arbiter,
 * deleting a chat stops its GUI process before its terminal and record go, untracking a folder or removing an agent
 * stops both owners' processes, and the one native confirmation that may stop a live terminal is built here over an
 * injected dialog. Browser tool approvals and desktop control (the owner chat's prompts, computer use) are registered
 * never-arbitrated, and each chat's pending browser origin prompt becomes a `browser_site` notification and a needs-you
 * item; a desktop-control end that did not come from the person becomes a `desktop_control` notification and a
 * needs-you item. Free of Electron runtime imports so it is unit tested; `bootstrap.ts` only passes the real factories,
 * settings, workspaces and Electron's dialog in.
 */
import type { MessageBoxOptions } from 'electron'
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentChatEvent, PendingPrompt } from '../../shared/agents/agentChat'
import type { ChatPushEvent } from '../../shared/agents/chatApi'
import type { ChatRecord } from '../../shared/agents/chat'
import type { NoticeRecord } from '../../core/notices'
import { formatCallsign, rootCallsignOf } from '../../shared/agents/callsign'
import { desktopEndNeedsPerson, desktopEndText } from '../../shared/agents/desktopControlEnd'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { ActivityBindings } from '../agents/activityBindings'
import type { ChatRef } from '../agents/chatStore'
import type { SitePromptEvent } from '../browser/browserHost'
import { readArbiterContext, ticketKeyOfAttempt, type ArbiterReads } from '../magos/arbiterContext'
import { registerNeverArbitrate, type ArbitrationInput } from '../magos/arbitrationRules'
import type { NotificationEvent } from '../notify/notifier'
import { endingTerminals, type TerminalSessions } from '../terminals/terminalSessions'
import { startsNewCodexThread, type AgentChatSessions, type AgentChatSessionsDeps } from './agentChatSessions'
import type { AttentionEvent } from './pendingPrompts'
import { createPromptArbitration } from './promptArbitration'

type DesktopControlEvent = Extract<AgentChatEvent, { type: 'desktop_control' }>

/** What the wiring needs of the terminals: their ownership, their stop of one owner generation, and quit. */
type TerminalOwners = Pick<TerminalSessions, 'isLive' | 'owner' | 'stop' | 'busy' | 'dispose'>
/**
 * What the GUI owner is given: the terminals' ownership, the `chats_changed` push for a persisted surface switch, the
 * Magos gate, the thread bindings, the ticket key of a bound attempt and the OS notifier's stall seam.
 */
export type AgentChatOwnerDeps = Required<Pick<AgentChatSessionsDeps,
  'terminalLive' | 'terminalOwner' | 'stopTerminal' | 'onChatChanged' | 'arbitrate' | 'bindings' | 'ticketKeyOfAttempt' | 'onAttention'>>

type ArbitrationDeps = Parameters<typeof createPromptArbitration>[0]

/** The Magos arbiter's main-side dependencies; its attention events go to the wiring's `attention` notifier. */
export interface ArbiterWiring extends Pick<ArbitrationDeps, 'settings' | 'platform' | 'env' | 'arbiterRoot' | 'startArbiter' | 'log'> {
  /** The read-only workspace of a tracked folder (its own desktop workspace); throws for an untracked one. */
  arbiterReads(folder: string): ArbiterReads
  /** Verified worker attempts of chat threads (`activity`), shared with the GUI owner. */
  bindings: Pick<ActivityBindings, 'bind' | 'threadsOf'>
  /** The folder's place in each registered worktree of its repository, read off the main thread (red-team fix 20). */
  allowedRoots(folder: string): Promise<readonly string[]>
}

interface AgentChatWiringOptions<T extends TerminalOwners> {
  /** Builds the chat terminals; `agentChatLive` refuses a terminal start while the GUI owns the chat. */
  terminalsFactory: (agentChatLive: (ref: ChatRef) => boolean) => T
  /** Builds the one GUI session manager over the terminals' ownership and the Magos gate. */
  agentChatsFactory: (owners: AgentChatOwnerDeps) => AgentChatSessions
  /** The `chats:event` push: a surface switch tells every window the chat changed. */
  push: (event: ChatPushEvent) => void
  arbiter: ArbiterWiring
  /** The notice queue for escalated prompts and questions, the OS notifier for the rest, and the chat record they name. */
  attention: AgentChatAttention
  /** The desktop-control owner (`DesktopControl.owner`), read at each arbitration: its chat is never arbitrated. */
  desktopControlOwner: () => DesktopControlHolder | null
}

export interface AgentChatWiring<T extends TerminalOwners> {
  terminals: T
  agentChats: AgentChatSessions
  /**
   * A chat's pending browser origin prompt changed (`BrowserHost.onSitePrompt`): one an agent or page raised notifies
   * `browser_site` (the person's own never does), and every change reaches the chat's needs-you items (`AgentChatSessions.siteChanged`).
   */
  sitePrompt(event: SitePromptEvent): void
  /**
   * A chat's desktop control changed (`desktopControl.ts`'s push): an end that did not come from the person (D §5.4)
   * notifies `desktop_control` once and becomes the chat's needs-you item; the person's Stop, Escape or quit raise
   * nothing. The chat's next start clears that item.
   */
  desktopControl(event: DesktopControlEvent): void
  /** Quit is held while either owner has work under way. */
  busy(): boolean
  /**
   * Resolves once both owners are disposed (every PTY and GUI process closed, its tree killed and its grants revoked)
   * and every arbiter is cancelled, its runner cleaned up or given up on after its bound.
   */
  dispose(): Promise<void>
}

/** Startup: arbiter working folders a previous run left behind (`<arbiterRoot>/*`) are removed, best effort. */
function sweepArbiterRoot(root: string): void {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  for (const entry of entries) {
    try {
      rmSync(join(root, entry), { recursive: true, force: true })
    } catch { /* A folder still held open is removed at the next start. */ }
  }
}

/** The Magos gate over the folder's workspace reads: the binding of a prompt's thread selects its ticket. */
function arbitration(arbiter: ArbiterWiring, onAttention: (event: AttentionEvent) => void) {
  const reads = (folder: string | null): ArbiterReads => {
    if (folder === null) throw new Error('A project-less chat has no workspace.')
    return arbiter.arbiterReads(folder)
  }
  return createPromptArbitration({
    settings: arbiter.settings, onAttention, platform: arbiter.platform, env: arbiter.env,
    arbiterRoot: arbiter.arbiterRoot, startArbiter: arbiter.startArbiter, log: arbiter.log,
    allowedRoots: async chat => chat.folder === null ? [] : arbiter.allowedRoots(chat.folder),
    // An async body turns a throwing lookup into a rejection, which the gate escalates to the person.
    readContext: async ({ chat, prompt }) => {
      const binding = chat.folder === null ? null
        : arbiter.bindings.threadsOf({ folder: chat.folder, id: chat.id }).find(bound => bound.kind === 'attempt' && bound.threadId === prompt.threadId) ?? null
      return readArbiterContext(reads(chat.folder), { chat, threadId: prompt.threadId, binding })
    }
  })
}

/** MCP browser tools (`browser_*`, bare or `mcp__darkmechanicus__`-prefixed). */
const MCP_BROWSER_TOOL = /^(mcp__darkmechanicus__)?browser_/
/** Quotes and escape characters a shell drops (POSIX `"` `'` `\`, PowerShell `` ` ``, cmd `^`), removed before matching. */
const SHELL_QUOTING = /["'`\\^]/g
/** `dm call [--] browser_*` and its camelCase alias (`browserNavigate`, which the CLI's `resolveCommand` accepts). */
const CLI_BROWSER_CALL = /\bcall\s+(?:--\s+)?browser(?:_|[A-Z])/

/**
 * A browser tool approval: the Magos never decides it, so it always reaches the person (R19-1). Claude calls the browser
 * as `Bash … dm call browser_*`; the command is matched with shell quoting and escapes stripped, so `"browser_click"`,
 * `browser\_click` or `brow""ser_click` still match. A false positive only sends a prompt to the person. Residual: a
 * command name the shell builds at run time (`dm call $X`, command substitution) is not recognised here.
 */
function browserToolApproval({ prompt }: ArbitrationInput): boolean {
  const tool = prompt.tool
  if (tool === undefined) return false
  if (MCP_BROWSER_TOOL.test(tool.name)) return true
  return tool.name === 'Bash' && CLI_BROWSER_CALL.test(String(tool.input['command'] ?? '').replace(SHELL_QUOTING, ''))
}

/** The chat holding desktop control (`DesktopControl.owner`). */
export interface DesktopControlHolder {
  folder: string | null
  chatId: string
}

/** A call on OMP's `computer` eval prelude (`computer.click(…)`, `computer .screenshot()`). */
const COMPUTER_CALL = /\bcomputer\s*\./
/** The held-control approval OMP names `computer.control`. */
const COMPUTER_CONTROL = /\bcomputer\.control\b/

/**
 * Desktop control is never arbitrated (`dc-never-arbitrate`): every prompt of the chat that holds control, on any of
 * its threads, and any prompt about computer use (an `eval` whose code calls `computer.`, a `computer*` tool, a title or
 * detail naming `computer.control`) goes to the person. The owner is read at each check, so control ending lifts the
 * chat rule at once. A false positive only sends a prompt to the person.
 */
export function desktopControlPrompt(owner: () => DesktopControlHolder | null): (input: ArbitrationInput) => boolean {
  return ({ chat, prompt }) => {
    const holder = owner()
    if (holder !== null && holder.chatId === chat.id && holder.folder === chat.folder) return true
    const tool = prompt.tool
    if (tool !== undefined) {
      if (tool.name.startsWith('computer')) return true
      if (tool.name === 'eval' && COMPUTER_CALL.test(String(tool.input['code'] ?? ''))) return true
    }
    return COMPUTER_CONTROL.test(prompt.title) || COMPUTER_CONTROL.test(prompt.detail)
  }
}

export function wireAgentChats<T extends TerminalOwners>({ terminalsFactory, agentChatsFactory, push, arbiter, attention, desktopControlOwner }: AgentChatWiringOptions<T>): AgentChatWiring<T> {
  sweepArbiterRoot(arbiter.arbiterRoot)
  const unregisterBrowser = registerNeverArbitrate(browserToolApproval)
  const unregisterDesktop = registerNeverArbitrate(desktopControlPrompt(desktopControlOwner))
  const onAttention = notifiedAttention(attention)
  const notifySite = notifiedSite(attention)
  const notifyDesktopEnd = notifiedDesktopEnd(attention)
  const magos = arbitration(arbiter, onAttention)
  let agentChats: AgentChatSessions | undefined
  // The terminals exist before the GUI manager: until it does, nothing runs in the GUI.
  const terminals = terminalsFactory(ref => agentChats?.isLive(ref) ?? false)
  const gui = agentChatsFactory({
    terminalLive: ref => terminals.isLive(ref),
    terminalOwner: ref => terminals.owner(ref),
    stopTerminal: (ref, generation) => terminals.stop(ref, generation),
    onChatChanged: ref => push({ type: 'chats_changed', folder: ref.folder, chatId: ref.id }),
    arbitrate: magos.arbitrate,
    bindings: arbiter.bindings,
    ticketKeyOfAttempt: async (folder, attemptId) => {
      try {
        return await ticketKeyOfAttempt(arbiter.arbiterReads(folder), attemptId)
      } catch {
        return null
      }
    },
    onAttention
  })
  agentChats = gui
  return {
    terminals,
    agentChats: gui,
    sitePrompt: event => {
      // The person's own ask, raised from the panel they are looking at, never notifies; its needs-you item stays.
      if (event.kind === 'site' && event.requestedBy !== 'person') notifySite(event)
      gui.siteChanged(event)
    },
    desktopControl: event => desktopControlChanged(event, gui, notifyDesktopEnd),
    busy: () => terminals.busy() || gui.busy(),
    dispose: async () => {
      unregisterBrowser()
      unregisterDesktop()
      await Promise.all([terminals.dispose(), gui.dispose(), magos.dispose()])
    }
  }
}

/** A start clears the chat's end item; an end not from the person notifies once and becomes its needs-you item. */
function desktopControlChanged(event: DesktopControlEvent, gui: Pick<AgentChatSessions, 'desktopControlEnded'>,
  notify: (end: { folder: string | null; chatId: string; reason: string }) => void): void {
  const ref = { folder: event.folder, chatId: event.chatId }
  if (event.phase === 'starting') gui.desktopControlEnded({ ...ref, reason: null })
  if (event.phase !== 'off' || event.reason === undefined || !desktopEndNeedsPerson(event.reason)) return
  notify({ ...ref, reason: event.reason })
  gui.desktopControlEnded({ ...ref, reason: event.reason })
}

/** What the wiring needs to raise an OS notification for an attention event. */
export interface AgentChatAttention {
  /** The OS notifier's `notify` (`notifier.ts`): settings, focus and dedupe are its own. */
  notify(event: NotificationEvent): void
  /** Queues a waiting prompt's notice for the OS and Telegram, once per chat and prompt (`queuePromptNotice`). */
  queue(notice: NoticeRecord & { key: string; chatId: string }): void
  /** The chat's stored record, for its title and root callsign; null when it is gone. */
  chat(ref: ChatRef): ChatRecord | null
  /** A failed notification, logged by bootstrap; never thrown into the gate or the session. */
  onError(error: unknown): void
}

/** The chat's own name: its title, else its root callsign (`Magos`, `Lexmechanic`, `Techmarine`), else a generic one. */
export function chatName(chat: ChatRecord | null): string {
  const title = chat?.title.trim()
  if (title) return title
  const root = chat === null ? null : rootCallsignOf(chat)
  return root === null ? 'An agent chat' : formatCallsign(root)
}

/** OMP's approval title: this line, then the call's own command, path or content. */
const OMP_APPROVAL = /^Allow tool: ([\w.:-]+)[ \t]*(?:\r?\n|$)/

/** The name of the tool an approval is for. Never its title, which an agent can fill with the call's arguments. */
function toolName({ tool, title }: PendingPrompt): string {
  return tool?.name ?? OMP_APPROVAL.exec(title)?.[1] ?? 'a tool'
}

/** A waiting prompt's notice, named by its callsign before the chat's title, landing on its chat, thread and prompt. */
function promptNotice(chat: ChatRecord | null, { kind, ref, prompt }: Extract<AttentionEvent, { prompt: PendingPrompt }>): NoticeRecord & { key: string; chatId: string } {
  const name = prompt.callsign === null ? chatName(chat) : formatCallsign(prompt.callsign)
  return {
    repo: ref.folder ?? '', source: 'workflow', category: kind, key: `prompt:${prompt.id}`, title: `${name} needs you`,
    body: kind === 'question' ? 'has a question' : `wants to run: ${toolName(prompt)}`,
    chatId: ref.id, threadId: prompt.threadId, promptId: prompt.id
  }
}

/**
 * The one attention seam of the Magos gate and the GUI session manager: a waiting prompt is queued as a notice, which
 * reaches the OS and Telegram; a stalled chat notifies the OS directly. Neither carries a prompt's detail or tool input.
 */
function notifiedAttention(deps: AgentChatAttention): (event: AttentionEvent) => void {
  const deliver = (event: AttentionEvent): void => {
    const chat = deps.chat(event.ref)
    if (event.kind !== 'run_stalled') {
      deps.queue(promptNotice(chat, event))
      return
    }
    const since = Date.now() - event.silentMs
    deps.notify({
      kind: 'run_stalled', key: `stall:${event.ref.id}:${since}`, title: `${chatName(chat)} went quiet`, body: 'No output for 5 minutes.',
      target: { kind: 'chat', folder: event.ref.folder, chatId: event.ref.id }
    })
  }
  return event => {
    try {
      deliver(event)
    } catch (error) {
      try { deps.onError(error) } catch { /* Logging never changes an outcome. */ }
    }
  }
}

/** A raised origin prompt becomes a `browser_site` notification naming the chat and the origin, landing on the chat. */
function notifiedSite(deps: AgentChatAttention): (event: Extract<SitePromptEvent, { kind: 'site' }>) => void {
  return event => {
    try {
      const ref = { folder: event.folder, id: event.chatId }
      deps.notify({
        kind: 'browser_site', key: `site:${event.promptId}`, title: `${chatName(deps.chat(ref))} wants a site`, body: event.origin,
        target: { kind: 'chat', folder: event.folder, chatId: event.chatId }
      })
    } catch (error) {
      try { deps.onError(error) } catch { /* Logging never changes an outcome. */ }
    }
  }
}

/**
 * A desktop-control end that needs the person becomes one `desktop_control` notification naming the chat and the
 * reason; each end has its own dedupe key, so a second end within ten minutes notifies again.
 */
function notifiedDesktopEnd(deps: AgentChatAttention): (end: { folder: string | null; chatId: string; reason: string }) => void {
  let ends = 0
  return end => {
    try {
      deps.notify({
        kind: 'desktop_control', key: `desktop-control:${end.chatId}:${++ends}`,
        title: `${chatName(deps.chat({ folder: end.folder, id: end.chatId }))}: desktop control ended`, body: desktopEndText(end.reason),
        target: { kind: 'chat', folder: end.folder, chatId: end.chatId }
      })
    } catch (error) {
      try { deps.onError(error) } catch { /* Logging never changes an outcome. */ }
    }
  }
}

/**
 * `chats` with deleting a chat stopping its GUI process first (fenced against a new GUI start), then its terminal
 * (fenced likewise), and only then the record: nothing of the chat runs once it is gone.
 */
export function endingAgentChats<C extends { deleteChat(ref: ChatRef): Promise<void> }>(
  chats: C, terminals: Pick<TerminalSessions, 'deleteChat'>, agentChats: Pick<AgentChatSessions, 'deleteChat'>
): C {
  const ending = endingTerminals(chats, terminals)
  return { ...ending, deleteChat: (ref: ChatRef) => agentChats.deleteChat(ref, () => ending.deleteChat(ref)) }
}

/** What a chat's two owners do together when its folder is untracked or its agent removed. */
interface ChatOwnerRelease {
  /**
   * Untrack: the folders' terminals and GUI processes stopped, with every start of their chats refused, kills settled and
   * grants revoked on both surfaces; then `forget` runs, before starts are let through again.
   */
  releaseFolder(folder: string, forget: () => unknown, relatedFolders?: readonly string[]): Promise<void>
  /** A removed agent: the terminals and GUI processes of all its chats stopped, with their grants revoked. */
  endAgent(id: AgentId): Promise<void>
}

export function releasingChatOwners(
  terminals: Pick<TerminalSessions, 'releaseFolder' | 'endAgent'>, agentChats: Pick<AgentChatSessions, 'releaseFolder' | 'endAgent'>,
  desktop?: { endDesktopControl: NonNullable<AgentChatSessionsDeps['endDesktopControl']> }
): ChatOwnerRelease {
  return {
    releaseFolder: (folder, forget, relatedFolders = []) => {
      // Desktop control's kill starts at once, not after the terminals' stops; the GUI release awaits the same kill.
      const affected = new Set([folder, ...relatedFolders])
      // The GUI release awaits (and reports) the same kill; this start only must not surface an unhandled rejection.
      void desktop?.endDesktopControl('untrack', chat => chat.folder !== null && affected.has(chat.folder)).catch(() => undefined)
      return terminals.releaseFolder(folder, () => agentChats.releaseFolder(folder, forget, relatedFolders), relatedFolders)
    },
    endAgent: async (id) => {
      // As in `releaseFolder`: the kill starts before the terminals' stops; the GUI end awaits the same kill.
      void desktop?.endDesktopControl('agent-removed', chat => chat.agent === id).catch(() => undefined)
      await Promise.all([terminals.endAgent(id), agentChats.endAgent(id)])
    }
  }
}

/** The button the person clicks to stop a live terminal; Cancel (index 0) is the default and the escape answer. */
const STOP_BUTTON = 1

/**
 * The native confirmation for an explicit terminal→GUI switch: a live terminal's busy state is never inferred. A legacy
 * terminal Codex chat (no stored thread id) cannot carry its terminal session over: the GUI starts a new Codex thread.
 */
function terminalStopDialog(chat: ChatRecord, newCodexThread: boolean): MessageBoxOptions {
  const choice = newCodexThread ? {
    title: 'Switch to the GUI on a new Codex thread?',
    message: `Continue "${chat.title}" in the GUI on a new Codex thread?`,
    detail: 'A new Codex thread starts in the GUI: the terminal history does not carry over. A running terminal is stopped, and any work the agent is doing in it right now may be interrupted.',
    stop: 'Start new thread and switch'
  } : {
    title: 'Stop the terminal and switch to the GUI?',
    message: `Stop the running terminal of "${chat.title}" and continue in the GUI?`,
    detail: 'Any work the agent is doing in the terminal right now may be interrupted. The same session is kept: the GUI resumes the conversation where the terminal left it.',
    stop: 'Stop terminal and switch'
  }
  return { type: 'warning', title: choice.title, message: choice.message, detail: choice.detail, buttons: ['Cancel', choice.stop], defaultId: 0, cancelId: 0, noLink: true }
}

interface NativeConfirmationDeps<S, W> {
  /** The app window that sent the request; null when it is gone. */
  windowFor(sender: S): W | null
  /** Electron's `dialog.showMessageBox`, modal to `window`. */
  showMessageBox(window: W, options: MessageBoxOptions): Promise<{ response: number }>
  /** The chat's agent kind, so a legacy terminal Codex chat's dialog says a new thread starts; omitted, none does. */
  agentKind?(chat: ChatRecord): AgentView['kind'] | undefined
}

/**
 * The Main-owned confirmation `AgentChatSessions.setSurface` takes for one explicit `agentChat:setSurface` request:
 * a dialog modal to the requesting window. Only a click on "Stop terminal and switch" is a yes; Cancel, Escape,
 * closing the dialog, a window that is gone or a dialog that fails are all a no, with nothing stopped.
 */
export function nativeTerminalStopConfirmation<S, W>(deps: NativeConfirmationDeps<S, W>): (sender: S, chat: ChatRecord) => Promise<boolean> {
  return async (sender, chat) => {
    try {
      const window = deps.windowFor(sender)
      if (window === null) return false
      const { response } = await deps.showMessageBox(window, terminalStopDialog(chat, startsNewCodexThread(chat, deps.agentKind?.(chat))))
      return response === STOP_BUTTON
    } catch {
      return false
    }
  }
}
