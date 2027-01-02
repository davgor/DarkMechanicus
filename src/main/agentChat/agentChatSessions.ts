import { randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { DomainError } from '../../core/errors'
import { inspectImageBytes } from '../../core/attachments/intake'
import { GUI_PROTOCOL_KINDS, type AgentChatAnswer, type AgentChatModelChoice, type AgentChatSnapshot, type AgentChatTransfer, type AttentionItem, type ChatEvent, type PendingPrompt } from '../../shared/agents/agentChat'
import { callsignSchema, nextServitorOrdinal, resolveCallsign, rootCallsignOf, servitorOrdinals, type Callsign } from '../../shared/agents/callsign'
import type { ApprovalRequestItem, ChatImageRef, ChatItem, ChatRecord, DarkMechanicusCli, ThinkingLevel } from '../../shared/agents/chat'
import { buildHandoff } from '../../shared/agents/chatHandoff'
import { chatPermissionModeSchema, childThreadId, type ChatPermissionMode } from '../../shared/agents/chat'
import type { ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import { AGENT_DEFINITIONS, isBuiltInAgentKind } from '../../shared/desktop/agentKinds'
import { ACTIVE_RUN_STATES, SIGNED_OUT_PAUSE_REASON } from '../../shared/domain/status'
import type { AllowanceReading } from '../../shared/usage/allowance'
import { usageFieldsOf } from '../../shared/usage/usage'
import { cumulativeDeltas, type UsageBreakdown } from '../../core/space/hostUsage'
import type { UsageLedger } from '../usage/usageLedger'
import type { ActivityBinding, ActivityBindings } from '../agents/activityBindings'
import { reachTargets, type ReachTarget } from '../agents/chatReach'
import { mailboxChat } from '../agents/chatMailboxOperations'
import type { ChatRef, ChatStore } from '../agents/chatStore'
import { resolveLaunchFolder } from '../agents/launchFolder'
import type { ModelChoice } from '../agents/modelChoice'
import { ensureScratchFolder } from '../agents/scratchFolder'
import type { SitePromptEvent } from '../browser/browserHost'
import { forgeReachFolders, hasForgeManifest } from '../desktop/forgeContext'
import { claudeSessionExists } from '../terminals/claudeSession'
import { writeClaudeSettings } from '../terminals/claudeSettingsFile'
import { readCultRules } from '../cults/cultRules'
import { ompSessionId, writeOmpFiles, type OmpFiles } from '../terminals/ompSession'
import type { AntigravityMcp } from '../desktop/antigravityMcp'
import { type ManifestChat, writeHostSessions } from './hostSessions'
import type { ToolPermissionRequest } from '../desktopControl/desktopControl'
import { hostSessionsKindOf, launchHasMailbox, removeDmClientDescriptor, writeLaunchDmClient, writeTerminalFiles, type TerminalFiles } from '../terminals/terminalFiles'
import type { TerminalSessionsDeps } from '../terminals/terminalSessions'
import { agentChatLaunch, type AgentChatLaunchSpec } from './agentChatLaunch'
import { startAgentProcess, type AgentProcess, type AgentProcessExit } from './agentProcess'
import { acpInitLines, acpProcessEnded, createAcpState, encodeAcpCommand, translateAcpLine, withoutComputerServer, type AcpProtocolState } from './acpProtocol'
import { claudeInitLines, claudeInputClipped, createClaudeProtocolState, encodeClaudeCommand, translateClaudeLine, type ClaudeProtocolState } from './claudeProtocol'
import { codexInitLines, codexStderrDetail, createCodexProtocolState, encodeCodexCommand, translateCodexLine, type CodexProtocolState } from './codexProtocol'
import { createOmpState, encodeOmpCommand, initLines, translateOmpLine, type OmpEvent, type OmpRequest, type OmpState } from './ompProtocol'
import { withoutOffload } from './offloadedImages'
import { PendingPrompts, type ArbitrationGate, type AttentionEvent } from './pendingPrompts'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'
import { desktopEndText } from '../../shared/agents/desktopControlEnd'
import type { CodexUsageEvent, CommandResultEvent, ThreadClaimEvent } from './translatorEvents'
import { threadClaim } from './translatorEvents'
import type { ChatImages, ChatImagesRef } from './chatImages'
import type { TurnImage } from './toolResultImages'

export interface AgentChatSessionsDeps extends Pick<TerminalSessionsDeps,
  'agentFor' | 'folders' | 'checkAuth' | 'currentCodexPath' | 'cliFor' | 'gamedevFor' | 'runs' | 'issueChatCli' | 'issueReachCli' |
  'reachFolders' | 'revokeChatGrant' | 'renewChatGrant' | 'keepAwake' | 'userData' |
  'ompExtension' | 'platform' | 'env' | 'newSessionId' | 'bindChatGrant' | 'onChatChanged' | 'assertRecoveryLaunch'> {
  /** Whether agy's global bridge entry is registered and current: then an Antigravity launch passes no bridge of its own. */
  nativeBridge?: Pick<AntigravityMcp, 'registered'>
  store: Pick<ChatStore, 'getChat' | 'updateChat' | 'appendItems' | 'readTranscript'>
  terminalLive(ref: ChatRef): boolean
  /** The live terminal owner's generation; null when no PTY runs. */
  terminalOwner(ref: ChatRef): string | null
  /** Stops only that owner generation and waits for process close, tree cleanup and grant revocation. */
  stopTerminal(ref: ChatRef, generation: string): Promise<void>
  push(event: ChatEvent): void
  timers?: { repeat(callback: () => void, ms: number): () => void }
  now?: () => string
  startProcess?: typeof startAgentProcess
  /**
   * The Magos arbiter gate (`createPromptArbitration`) for each newly exposed prompt; omitted, the person decides every
   * prompt. `inputClipped`: the translator cut the prompt's tool input for display, so it shows less than the CLI runs.
   */
  arbitrate?: (input: { ref: ChatRef; chat: ChatRecord; agent: AgentView; prompt: PendingPrompt; inputClipped: boolean }) => ArbitrationGate
  /** Plan allowance readings the CLIs report in their own stream (Claude `rate_limit_event`, Codex `account/rateLimits/updated`). */
  allowances?: { ingest(reading: AllowanceReading): void }
  /** The app-wide usage ledger, which takes a Codex chat's tokens as its stream reports them. */
  usage?: Pick<UsageLedger, 'record'>
  /** One line with no reading content. */
  log?: (message: string) => void
  /** Verified worker attempts of a chat's threads, kept next to the chats; never a claim token. */
  bindings: Pick<ActivityBindings, 'bind' | 'threadsOf'>
  /**
   * A read-only check of a claim token (`<attemptId>.<secret>`) in the folder's project: the attempt and run it is the
   * live, latest claim of, or null. Omitted, nothing binds. The token is never stored, logged or pushed.
   */
  verifyAttemptClaim?: (folder: string, token: string) => Promise<{ attemptId: string; runId: string; ticketId: string } | null>
  /** The ticket key of a bound attempt; omitted or failing, the thread keeps its unverified label key. */
  ticketKeyOfAttempt?: (folder: string, attemptId: string) => Promise<string | null>
  /**
   * A run's Magos chat (`role` orchestrator with a `runId`) busy with no stdout line and no prompt pending for
   * `STALL_NOTIFY_MS`: told once per silent span, with no chat content. Omitted, nothing is told.
   */
  onAttention?(event: Extract<AttentionEvent, { kind: 'run_stalled' }>): void
  /** The chats' images (`chatImages`): images the person staged, read back by id for a turn, and tool-result images kept. */
  chatImages: Pick<ChatImages, 'put' | 'putToolImage' | 'read' | 'path'>
  /** Dark Mechanicus's version, as a Codex launch names its client in `initialize`. */
  appVersion: string
  /**
   * True while the chat holds desktop control (`desktopControl.ts`): a switch to the terminal, a move to another host and
   * a change to or from Unattended are refused then.
   */
  holdsDesktopControl?: (chatId: string) => boolean
  /** Whether desktop control already allows a tool call agy asks permission for (`DesktopControl.allowsTool`). */
  desktopAllowsTool?: (request: ToolPermissionRequest) => boolean
  /**
   * Desktop control's one kill (`desktopControl.ts`) when `selects` picks the controlling chat; resolves once control
   * is off. Each stop, delete, untrack, agent removal and quit calls it before anything else stops the chat's process.
   */
  endDesktopControl?: (reason: ChatEndReason, selects: (chat: ChatRecord) => boolean) => Promise<void>
}

/** Why a chat path ended desktop control: a chat stop or delete, an untrack, an agent's removal, or quit (D §6.3). */
export type ChatEndReason = 'chat-stop' | 'chat-delete' | 'untrack' | 'agent-removed' | 'quit'

/**
 * A desktop-control launch, built only by `desktopControl.ts`. Skitarii: `writeOverlay` writes the chat's OMP files with
 * the computer-use overlay (and makes `tempDir`), and the launch's `TEMP`/`TMP` name `tempDir`. Antigravity: agy starts
 * once the desktop helper is ready, with the computer tools on a server named `serverName`, which no other launch gets.
 * Every other start has neither, so a later launch of the same chat comes back with computer use off.
 */
export type ComputerLaunch = OmpComputerLaunch | AntigravityComputerLaunch
interface AntigravityComputerLaunch { helperReady: Promise<void>; serverName: string }
interface OmpComputerLaunch {
  writeOverlay(role: ChatRecord['role']): Promise<OmpFiles>
  tempDir: string
}
/** The chat's OMP computer launch; undefined for any other launch. */
function ompComputer(computer: ComputerLaunch | undefined): OmpComputerLaunch | undefined {
  return computer !== undefined && 'tempDir' in computer ? computer : undefined
}
function antigravityComputer(computer: ComputerLaunch | undefined): AntigravityComputerLaunch | undefined {
  return computer !== undefined && 'serverName' in computer ? computer : undefined
}

/**
 * A legacy terminal Codex chat: started, with no stored thread id (its terminal never learns one). The GUI cannot
 * resume it, so a switch to the GUI starts a new Codex thread, which the person confirms first.
 */
export function startsNewCodexThread(chat: Pick<ChatRecord, 'sessionStarted' | 'sessionId'>, kind: AgentView['kind'] | undefined): boolean {
  return kind === 'codex' && chat.sessionStarted === true && chat.sessionId === null
}
type ConfirmTerminalStop = (chat: ChatRecord) => Promise<boolean>
/** What `start` answers: the chat's snapshot, or that its terminal owns it. */
export type StartResult = AgentChatSnapshot | { code: 'busy_elsewhere' }
/** Checks the target's model and thinking level before a move (`checkModelChoice`); throws `invalid_input` for one it cannot start on. */
export type CheckModelChoice = (agent: AgentId, choice: ModelChoice) => Promise<void>
/** A chat's desktop control end that needs the person (its reason), or `null` once its control starts again. */
interface DesktopControlEnd { folder: string | null; chatId: string; reason: string | null }
export interface AgentChatSessions {
  /**
   * `computer`: a desktop-control launch (`ComputerLaunch`), refused `busy` while the chat's process runs or starts, so
   * it never stands in for a launch already under way.
   */
  start(ref: ChatRef, options?: { firstMessage?: string; computer?: ComputerLaunch }): Promise<StartResult>
  /**
   * A user turn, with the ids of images staged for this chat (`stageImage`). An id this chat does not hold refuses
   * `invalid_input` before anything is written or stored; the turn's item names the images, never their bytes.
   */
  send(ref: ChatRef, input: { text: string; imageIds?: readonly string[] }): Promise<void>
  /** Keeps an image the person staged for the chat (PNG or JPEG); an unknown chat is `not_found`. */
  stageImage(ref: ChatRef, bytes: Uint8Array): Promise<ChatImageRef>
  interrupt(ref: ChatRef): Promise<void>
  answer(ref: ChatRef, input: AgentChatAnswer): Promise<void>
  snapshot(ref: ChatRef): AgentChatSnapshot
  /**
   * Every queued prompt of the folder's live GUI chats (null: project-less chats), head first per chat, then each of
   * the folder's chats' pending browser origin prompt (`siteChanged`) and desktop-control end (`desktopControlEnded`);
   * never tool input.
   */
  attention(folder: string | null): AttentionItem[]
  /** A chat's pending browser origin prompt changed (`BrowserHost`): its attention list is pushed again. */
  siteChanged(event: SitePromptEvent): void
  /**
   * A chat's desktop control ended without the person (`reason`), or started again (`null`, clearing that end): its
   * attention list is pushed again with or without the `desktop_control` item.
   */
  desktopControlEnded(event: DesktopControlEnd): void
  /**
   * A chat's desktop control is off and no chat holds it, whatever ended it: whether the chat may move is pushed again,
   * even when it is what was last pushed, since a snapshot read meanwhile said the chat held control.
   */
  desktopControlReleased(ref: { folder: string | null; chatId: string }): void
  /**
   * A live terminal switches to the GUI only after `confirmTerminalStop` (Main-only, per call) resolves true for the
   * same owner generation; omitted, it refuses `busy`. Nothing renderer-supplied can stand in for it.
   */
  setSurface(ref: ChatRef, surface: 'gui' | 'terminal', confirmTerminalStop?: ConfirmTerminalStop): Promise<AgentChatSnapshot>
  stop(ref: ChatRef): Promise<void>
  /**
   * Asks the chat's live OMP process `type` over its RPC stdin and resolves with the reply's `data` (rejecting on a
   * failed reply, exit, stop or `OMP_REQUEST_TIMEOUT_MS`). Null when the chat has no live, initialized OMP process.
   */
  ompRequest(ref: ChatRef, type: 'get_available_models' | 'get_state' | 'computer_status' | 'session_info'): Promise<unknown> | null
  /**
   * Lists the chat's live Codex models (`model/list`, every page) and resolves with Codex's raw `Model` objects
   * (rejecting on a refusal, exit, stop or `OMP_REQUEST_TIMEOUT_MS`). Null when the chat has no live, ready Codex thread.
   */
  codexModelList(ref: ChatRef): Promise<unknown[]> | null
  /** The chat's live Antigravity session's own model catalog (its `session/new` answer); null when it has no live, ready session. */
  antigravityModelList(ref: ChatRef): ChatModelOption[] | null
  /**
   * Switches an Antigravity chat's permission mode. Between default, accept-edits, auto and plan a live session gets
   * `session/set_mode`; to or from unattended (agy's skip-permissions flag, on argv) the chat must be idle with nothing
   * pending, and its process is stopped and started again on the same session. A stopped chat only stores the mode.
   * `unsupported_agent` for any other agent; `busy` for a chat that cannot restart now.
   */
  setMode(ref: ChatRef, mode: ChatPermissionMode): Promise<AgentChatSnapshot>
  /**
   * Switches a Skitarii or Codex chat to `choice`, checked against `catalog` (the chat's current one, asked only once
   * the chat is known to be one of those): a live Skitarii session gets `set_model`, then `set_thinking_level` with an
   * effort, then `get_state`; a live Codex session uses the bare model id and effort from its next `turn/start`; a
   * stopped chat only its record. A busy session takes the switch at once and uses it from its next model request (omp
   * 18.20.2 accepts `set_model` mid-turn); the turn is never interrupted. The record keeps the model (a Codex chat's
   * bare id, which its launch passes on) and thinking level for every later launch, and a changed model appends a
   * `model_change` item.
   */
  setModel(ref: ChatRef, choice: AgentChatModelChoice, catalog: () => Promise<readonly ChatModelOption[]>): Promise<AgentChatSnapshot>
  /**
   * Moves a GUI chat between Skitarii and Antigravity (either way). Refused, each with its own reason and nothing
   * changed, unless the chat is idle on the GUI with nothing queued or pending, is no summoned child, cult member, repair
   * chat or Magos of an unfinished run, and the target is connected, signed in and takes the model (`checkModel`). The
   * move stops the process (its grants revoked), keeps the leaving host's session in `hostSessions`, switches the record
   * to the target's kept session (or none), starts the target and appends a `host_change` item; no turn is sent. A
   * target that does not start puts the record back, stores an error item and throws `operation_unavailable`. The next
   * message the person sends starts with the handoff of what the target has not seen (`send`).
   */
  transfer(ref: ChatRef, target: AgentChatTransfer, checkModel: CheckModelChoice): Promise<AgentChatSnapshot>
  /**
   * The other one of Skitarii and Antigravity as a move target for the chat (`transfer`): connected and signed in, with
   * whether it already holds a session of this chat; null for any other chat or when the other host is not usable.
   */
  otherHost(ref: ChatRef): Promise<{ agent: AgentView; kept: boolean } | null>
  /** Stops the GUI process (refusing new starts meanwhile), then runs `remove`, which deletes the record. */
  deleteChat(ref: ChatRef, remove: () => Promise<void>): Promise<void>
  /**
   * Untrack: refuses every GUI start of the folders' chats, stops their processes and starts, waits until each process
   * has closed and its grants are revoked, then runs `forget` (the untrack itself) before starts are let through again.
   */
  releaseFolder(folder: string, forget: () => unknown, relatedFolders?: readonly string[]): Promise<void>
  /** Stops the GUI processes and starts of every chat of a removed agent, with their grants revoked. */
  endAgent(id: AgentId): Promise<void>
  isLive(ref: ChatRef): boolean
  busy(): boolean
  dispose(): Promise<void>
  /**
   * Ends one chat's GUI process by its id (a cult member's end, `cultMemberHost.ts`): its start is cancelled, stdin
   * closed and the tree killed 3 s later if it is still running (`AgentProcess.stop`), or at once with `force`; its
   * grants are revoked. Resolves once that cleanup has settled: the process stop bounds itself at 5 s, and the close
   * and revocation are bounded at 5 s from then (`awaitCleanup`).
   */
  endChat(chatId: string, options: { force: boolean }): Promise<void>
  /**
   * Sends rpc `resume` to the chat's live OMP session and resolves true once OMP accepts it: after a pause's
   * user-interrupt abort only `resume` or a person's prompt starts the next turn (DM-1144 probe, 2b). False when the
   * chat has no live, initialized OMP session; rejects when OMP refuses it.
   */
  resume(chatId: string): Promise<boolean>
  /** The running launch's generation (its descriptor's and grant bindings'); null while no GUI process of the chat runs. */
  generationOf(chatId: string): string | null
  /** The running GUI process's pid; null while none runs. On Windows it is the owned job supervisor's (`windowsAgentJob`). */
  pidOf(chatId: string): number | null
  /** True while the chat's GUI process runs (from spawn until its exit). */
  isRunning(chatId: string): boolean
  /**
   * Keeps a desktop-control screenshot (`desktopScreens.ts`, `desktopActions.ts`) as a tool image of the running
   * process's `eval` or `computer_screenshot` item: the one still running, else the latest (the call can end before its file is read). Stored and capped like every tool
   * image, so the item names it by id only; bytes the intake refuses are dropped and the item notes it. False, and
   * nothing kept, when no process runs or it has no such item.
   */
  addComputerScreen(chatId: string, bytes: Uint8Array): boolean
  /**
   * Adds a grant issued while the chat runs (a cult petition's) to its running process, so it is renewed with the
   * others and revoked when the process ends. False, and nothing held, when none runs on or it is being stopped.
   */
  attachGrant(chatId: string, grantId: string): boolean
  /** Takes an attached grant back from the running process; false when none runs, it is being stopped or lacks the grant. */
  detachGrant(chatId: string, grantId: string): boolean
  /** Tells `listener` the chat id of every GUI process that exits, however it ended; the returned function stops that. */
  onExit(listener: (chatId: string) => void): () => void
  /** Tells `listener` the chat id of every turn that ends with the chat idle, and whether it ended normally (not stopped or failed); the returned function stops that. */
  onIdle(listener: (chatId: string, completed: boolean) => void): () => void
  /** Tells `listener` the chat id of every launch that has just started running (a new generation); the returned function stops that. */
  onLaunch(listener: (chatId: string) => void): () => void
  /** Tells `listener` each status a GUI chat reports (`starting`, `busy`, `idle`, `exited`, ...); the returned function stops that. */
  onStatus(listener: (chatId: string, status: AgentChatSnapshot['status']) => void): () => void
  /**
   * Upserts a summoned child's `thread` item in its parent's transcript (`childChats.ts`), stamped like any thread. With
   * `claimPrompt`, a prompt holding exactly one claim token binds the thread to that attempt through the thread claim check.
   */
  childThread(parent: ChatRef, item: ThreadItem, claimPrompt?: string): void
  /** Tells `listener` each Claude or OMP chat whose turn has just gone idle; the returned function stops that. */
  onTurnEnd(listener: (chat: ChatRecord) => void): () => void
  /** Tells `listener` each GUI chat whose process exits, with its record, however it ended; the returned function stops that. */
  onChatExit(listener: (chat: ChatRecord) => void): () => void
}
interface Entry {
  chat: ChatRecord
  /** The running turn was stopped or failed: set by its `turn_stopped` or `error` item, cleared when the next turn starts. */
  turnBroken?: boolean
  status: AgentChatSnapshot['status']
  /** The detail of the status last emitted (a failed start's reason, an exit's stderr tail). */
  statusDetail?: string
  /** The `transfer` last pushed for the chat (`tellTransfer`). */
  transferTold?: string
  /** Started by a host move (`transfer`), which holds the chat's other starts off until it has settled. */
  moving?: boolean
  prompts?: PendingPrompts
  /** The attention list last pushed for this entry, serialized: an unchanged list is not pushed again. */
  attention: string
  todos: Map<string | null, AgentChatSnapshot['todos'][number]['phases']>
  queued: number
  turnActive: boolean
  interruptTimer?: NodeJS.Timeout
  interruptFailure?: string
  /** The silent span's notification; armed only while a run's Magos chat is busy with no prompt pending. */
  stallTimer?: NodeJS.Timeout
  /** The current silent span was already reported: nothing more until a line, a non-busy status or a prompt ends it. */
  stallReported?: boolean
  process?: AgentProcess
  protocol: AgentChatLaunchSpec['protocol']
  claude: ClaudeProtocolState
  omp: OmpState
  codex: CodexProtocolState
  acp: AcpProtocolState
  /** The ACP mode id an Antigravity launch asks for once its session answers (`applyAcpMode`); null for every other kind. */
  acpMode: string | null
  /** agy's own sign-in refusal (-32000) of this process, with its message: the process ends `signed_out` (`acpSignedOut`). */
  signedOut?: { detail: string | undefined }
  /** Each Codex thread's last running token total in this process: the base of the next delta. */
  codexTotals: Map<string, UsageBreakdown>
  /** Main's own requests awaiting their reply: OMP ones by command id (`ompRequest`), Codex listings by `listing`. */
  requests: Map<string, { resolve(data: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout; listing?: number }>
  grantIds: string[]
  /** The members this world launch may reach; never substitute a member for the chat's own folder. */
  worldMembers?: string[]
  /** The launch generation, minted per start before any file is written; its descriptor and grant bindings name it. */
  generation?: string
  /** This launch's DM client descriptor (`writeLaunchDmClient`), removed with its cleanup; unset when it has none. */
  dmClient?: string
  /** An Antigravity launch whose agy already serves the bridge from its global entry. */
  globalBridge?: boolean
  release?: () => void
  /** This launch has desktop control (`ComputerLaunch`); unset for every other launch. */
  computer?: ComputerLaunch
  cancelled: boolean
  cancel(): void
  cancellation: Promise<never>
  ready: Promise<void>
  admit(): void
  rejectReady(error: unknown): void
  closed: Promise<void>
  completeClose(): void
  rejectClose(error: unknown): void
  revoking?: Promise<void>
  transportStopped?: Promise<void>
  cleanup?: Promise<void>
  cleanupComplete?: boolean
  stopResult?: Promise<void>
  starting?: Promise<StartResult>
  ending?: Promise<void>
  /** The latest copy of each tool_call item, so a tool image stored later upserts the item as last shown. */
  toolCalls: Map<string, ToolCallItem>
  /** Tool images kept per tool_call item, and whether one was dropped; applied to every later copy of the item. */
  toolImages: Map<string, HeldToolImages>
  /** Tool images being stored, in arrival order. */
  imageWork?: Promise<void>
}
type ToolCallItem = Extract<ChatItem, { kind: 'tool_call' }>
interface HeldToolImages { images: NonNullable<ToolCallItem['images']>; invalid: boolean }
/** Image bytes for one tool_call item: a tool result's lifted image or a desktop-control screenshot. */
interface ToolImageBytes { itemId: string; bytes: Uint8Array }
/** Transcript items hold at most 8 images (`chat.ts`). */
const IMAGES_PER_ITEM = 8
/** The calls that take a desktop-control screenshot: OMP's `eval` and the chat bridge's own tool. */
const SCREEN_TOOLS: ReadonlySet<string> = new Set(['eval', 'computer_screenshot'])
const INVALID_IMAGE_NOTE = 'image not shown (invalid)'
const imagesRef = (chat: ChatRecord): ChatImagesRef => ({ folder: chat.folder, chatId: chat.id })
/** The item with the tool images kept for it, and the invalid-image note once (`withToolImages` is idempotent). */
function withToolImages(item: ToolCallItem, held: HeldToolImages | undefined): ToolCallItem {
  if (!held) return item
  const summary = held.invalid && !(item.resultSummary ?? '').includes(INVALID_IMAGE_NOTE)
    ? [item.resultSummary, INVALID_IMAGE_NOTE].filter(Boolean).join('\n') : item.resultSummary
  return { ...item, ...(held.images.length ? { images: [...held.images] } : {}), resultSummary: summary }
}
/**
 * A turn's user_message as the person sent it: their own text (never the handoff the wire prompt starts with) and the
 * images it carried, named, never their bytes.
 */
function withSentImages(event: OmpEvent, refs: ChatImageRef[], text: string): OmpEvent {
  if (event.type !== 'item' || event.item.kind !== 'user_message') return event
  return { ...event, item: { ...event.item, text, ...(refs.length ? { images: refs } : {}) } }
}
type HostChangeItem = Extract<ChatItem, { kind: 'host_change' }>
/** The latest `host_change` item that brought the chat to `agent`, and its index; null when none did. */
function lastArrival(items: readonly ChatItem[], agent: AgentId): { item: HostChangeItem; index: number } | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.kind === 'host_change' && item.to === agent) return { item, index }
  }
  return null
}
type HostSession = NonNullable<ChatRecord['hostSessions']>[AgentId]
/** A move's checked target: its agent, the model and thinking level it starts on, and the session it kept for the chat. */
interface MoveTarget { agent: AgentView; model: string | null; thinking: ThinkingLevel | null; kept: HostSession | undefined }
/** A move's target agent, of one of the two kinds a chat moves between. */
interface MoveHost { agent: AgentView; kind: 'omp' | 'antigravity' }
/** The model and thinking level a move asks for, else the ones the target kept; a new model without a level takes none. */
function targetChoice(target: AgentChatTransfer, kept: HostSession | undefined): Pick<MoveTarget, 'model' | 'thinking'> {
  if (target.model !== undefined) return { model: target.model, thinking: target.thinking ?? null }
  return { model: kept?.model ?? null, thinking: target.thinking !== undefined ? target.thinking : kept?.thinking ?? null }
}
/** A chat whose host someone else chose: a summoned child, a cult member or a tooling repair chat. */
function placeRefusal(chat: ChatRecord): DomainError | null {
  if (chat.parentChatId !== undefined) return new DomainError('unsupported', 'A summoned chat stays on the host its parent chose.')
  if (chat.cultRunId !== undefined) return new DomainError('unsupported', 'A cult member stays on the host its cult started it on.')
  if (chat.repairIncidentId !== undefined) return new DomainError('unsupported', 'A tooling repair chat stays on its host.')
  return null
}
const TURN_RUNNING = 'Wait for the current turn to end before moving the chat.'
/** A running process's work a move must wait for: queued messages, a pending prompt, a running turn. */
function liveRefusal(entry: Entry): DomainError | null {
  if (entry.queued > 0 || entry.acp.queue.length > 0) return new DomainError('busy', 'Wait until the queued messages have been sent before moving the chat.')
  if (entry.prompts?.snapshot()) return new DomainError('busy', 'Answer the pending prompt before moving the chat.')
  return entry.turnActive || entry.status !== 'idle' ? new DomainError('busy', TURN_RUNNING) : null
}
/**
 * The handoff of what a host that arrived at `arrived` has not seen: from its `seenThroughItemId` up to its arrival, or
 * from the start for a first visit or a kept session it lost (`own.sessionId` no longer the chat's). Null once it has
 * seen past its arrival; `text` null when the span holds no message or tool call.
 */
function handoffAfter(items: readonly ChatItem[], arrived: number, own: HostSession | undefined, context: { sessionId: string | null; fromLabel: string }): { text: string | null } | null {
  const { sessionId, fromLabel } = context
  if (own === undefined || own.sessionId !== sessionId) return { text: buildHandoff(items, { fromLabel }) }
  const seen = own.seenThroughItemId === undefined ? -1 : items.findIndex(item => item.id === own.seenThroughItemId)
  if (seen > arrived) return null
  return { text: buildHandoff(items.slice(0, arrived), { afterItemId: own.seenThroughItemId, fromLabel }) }
}
type ThreadItem = Extract<ChatItem, { kind: 'thread' }>
/** A turn's images: their refs for the transcript, their bytes (Claude, OMP) and the paths they are kept at (Codex). */
interface TurnImages { refs: ChatImageRef[]; turn: TurnImage[]; paths: string[] }
/** A chat's thread identities: seeded once from its stored thread items and attempt bindings, so a restart keeps them. */
interface Callsigns {
  /** The latest stamped item of each thread. */
  threads: Map<string, ThreadItem>
  /** Servitor ordinals, assigned once per thread id in first-seen order. */
  ordinals: Map<string, number>
  next: number
  /** Verified worker attempts by thread id; never a claim token. */
  attempts: Map<string, string>
  /** Unstamped approval requests raised inside threads, restamped when their thread's identity resolves. */
  requests: Map<string, ApprovalRequestItem>
}
const ticketKeySchema = callsignSchema.shape.ticketKey

function startsMainTurn(event: OmpEvent): boolean {
  if (event.type !== 'item' || event.item.threadId) return false
  return event.item.kind === 'assistant_text' || event.item.kind === 'tool_call' && event.item.status === 'running'
}
/**
 * Busy silence that reports a run's Magos chat stalled: well past the activity line's 30 s warning, because a long tool
 * such as the full gate (about 3.5 minutes) prints nothing.
 */
const STALL_NOTIFY_MS = 300_000

const repeat = (callback: () => void, ms: number): (() => void) => {
  const timer = setInterval(callback, ms)
  timer.unref()
  return () => clearInterval(timer)
}
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
/** Finds a status event of `status` among a translator's events. */
const isStatus = <S extends AgentChatSnapshot['status']>(status: S) =>
  (event: OmpEvent): event is Extract<OmpEvent, { type: 'status' }> & { status: S } => event.type === 'status' && event.status === status
/** How long main waits for a live OMP process to answer one of its own requests (`ompRequest`). */
const OMP_REQUEST_TIMEOUT_MS = 15_000

/** The catalog's entry for `choice` (`to` is its `provider/id`); refused when the catalog lacks the model or the model the effort. */
function catalogChoice(catalog: readonly ChatModelOption[], choice: AgentChatModelChoice, to: string): ChatModelOption {
  const option = catalog.find(model => model.provider === choice.provider && model.id === choice.modelId)
  if (!option) throw new DomainError('invalid_input', `${to} is not in this chat's model catalog.`)
  if (choice.effort !== undefined && !option.efforts.includes(choice.effort)) {
    throw new DomainError('invalid_input', `${to} does not take the ${choice.effort} thinking level.`)
  }
  return option
}

function newEntry(chat: ChatRecord, previous?: Entry): Entry {
  // The repository's ES library predates Promise.withResolvers.
  let cancel!: () => void, admit!: () => void, rejectReady!: (error: unknown) => void
  let completeClose!: () => void, rejectClose!: (error: unknown) => void
  const cancellation = new Promise<never>((_, reject) => { cancel = () => reject(new Error('The chat start was cancelled.')) })
  const ready = new Promise<void>((resolve, reject) => { admit = resolve; rejectReady = reject })
  const closed = new Promise<void>((resolve, reject) => { completeClose = resolve; rejectClose = reject })
  for (const pending of [cancellation, ready, closed]) void pending.catch(() => undefined)
  return { chat, status: 'starting', queued: 0, turnActive: false, todos: previous?.todos ?? new Map(), protocol: 'claude', attention: '[]',
    claude: createClaudeProtocolState(), omp: createOmpState(`${randomUUID()}:`), codex: createCodexProtocolState(`${randomUUID()}:`),
    acp: createAcpState(`${randomUUID()}:`), acpMode: null,
    codexTotals: new Map(), requests: new Map(), grantIds: [], cancelled: false,
    cancellation, cancel, ready, admit, rejectReady, closed, completeClose, rejectClose, toolCalls: new Map(), toolImages: new Map(),
    // A restarted chat still waits for (and chains after) the old process's tool images, so deleteChat sees them land.
    imageWork: previous?.imageWork }
}

/** A missing close is a failure, not proof that the process or its authority was cleaned up. Never wraps a process stop. */
async function boundedShutdown(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Agent shutdown did not complete within 5 seconds.')), 5000)
  })
  try { await Promise.race([work, deadline]) } finally { clearTimeout(timer) }
}

class SessionManager {
  private readonly entries = new Map<string, Entry>()
  /** Each chat's pending browser origin prompt, by chat id, as `siteChanged` last reported it. */
  private readonly sites = new Map<string, Extract<SitePromptEvent, { kind: 'site' }>>()
  /** Each chat's last desktop-control end that needs the person, by chat id, as `desktopControlEnded` reported it. */
  private readonly desktopEnds = new Map<string, { folder: string | null; chatId: string; reason: string; id: string }>()
  private desktopEndCount = 0
  private readonly callsignStates = new Map<string, Callsigns>()
  /** Ticket-key lookups per folder and attempt, and their settled values. */
  private readonly ticketKeys = new Map<string, Promise<string | null>>()
  private readonly resolvedKeys = new Map<string, string | null>()
  private readonly startingEntries = new Map<string, Entry>()
  private readonly cleanup = new Set<Promise<unknown>>()
  private readonly deleting = new Set<string>()
  private readonly switching = new Set<string>()
  /** Surface requests awaiting confirmation: refuses duplicates without reserving either owner. */
  private readonly confirming = new Set<string>()
  /** Folders being untracked (`releaseFolder`): no GUI chat of theirs may start until the untrack has finished. */
  private readonly releasing = new Set<string>()
  /** Chats with a model switch in flight (`setModel`): a second one is refused until it settles. */
  private readonly modelSwitches = new Set<string>()
  /** Chats with a mode switch in flight (`setMode`): a second one is refused until it settles. */
  private readonly modeSwitches = new Set<string>()
  /** Chats moving to another host (`transfer`): every other start, switch and move is refused until the move has settled. */
  private readonly moves = new Set<string>()
  private closing = false
  /** `onExit` and `onLaunch` listeners: told each GUI process's exit and each launch that has started running. */
  private readonly exitListeners = new Set<(chatId: string) => void>()
  private readonly chatExitListeners = new Set<(chat: ChatRecord) => void>()
  private readonly launchListeners = new Set<(chatId: string) => void>()
  private readonly idleListeners = new Set<(chatId: string, completed: boolean) => void>()
  private readonly statusListeners = new Set<(chatId: string, status: AgentChatSnapshot['status']) => void>()
  /** `onTurnEnd` listeners: told each Claude or OMP chat whose turn has just gone idle. */
  private readonly turnListeners = new Set<(chat: ChatRecord) => void>()
  private disposing?: Promise<void>

  /** Each chat's latest session manifest write (`writeManifest`): the next one waits for it. */
  private readonly manifestWrites = new Map<string, Promise<void>>()

  constructor(private readonly deps: AgentChatSessionsDeps) {}

  private now(): string { return this.deps.now?.() ?? new Date().toISOString() }
  private step<T>(entry: Entry, work: Promise<T>): Promise<T> { return Promise.race([work, entry.cancellation]) }

  private chatFor(ref: ChatRef): ChatRecord {
    const chat = this.deps.store.getChat(ref)
    if (!chat) throw new DomainError('not_found', 'The chat no longer exists.')
    return chat
  }
  private update(entry: Entry, patch: Parameters<ChatStore['updateChat']>[1]): void {
    const sessionChanged = patch.sessionId !== undefined && patch.sessionId !== entry.chat.sessionId
    entry.chat = this.deps.store.updateChat(entry.chat, mask(patch))
    this.deps.onChatChanged?.(entry.chat)
    if (sessionChanged) void this.refreshHostSessions(entry)
  }
  /** The chat as the session manifest lists it: only an OMP or Antigravity chat whose process was started has a session to name. */
  private manifestChat(entry: Entry): ManifestChat | null {
    return entry.protocol === 'omp' || entry.protocol === 'antigravity' ? { chat: entry.chat, host: entry.protocol } : null
  }
  /**
   * Writes the session manifest of the chat and, for a child, of its parent (`hostSessions.ts`), once the earlier write of
   * each has finished so the last state wins. A failed write never stands in the chat's way: `dm usage` then reads the
   * manifest as it was.
   */
  private refreshHostSessions(entry: Entry): Promise<void> {
    const parent = entry.chat.parentChatId === undefined ? undefined : this.entries.get(entry.chat.parentChatId)
    return Promise.all([entry, parent].map(target => target === undefined ? undefined : this.writeManifest(target))).then(() => undefined)
  }
  private writeManifest(entry: Entry): Promise<void> {
    const id = entry.chat.id
    const write = async (): Promise<void> => {
      const self = this.manifestChat(entry)
      if (self === null || this.deleting.has(id)) return
      const children = [...this.entries.values()].filter(other => other.chat.parentChatId === id).flatMap(other => this.manifestChat(other) ?? [])
      await writeHostSessions({ userData: this.deps.userData, home: homedir(), self, children }).catch(() => undefined)
    }
    const queued = (this.manifestWrites.get(id) ?? Promise.resolve()).then(write)
    this.manifestWrites.set(id, queued)
    return queued
  }
  /** A tool_call item as last shown, with the tool images kept for it; any other event unchanged. */
  private withHeldImages(entry: Entry, event: OmpEvent): OmpEvent {
    if (event.type !== 'item' || event.item.kind !== 'tool_call') return event
    entry.toolCalls.set(event.item.id, event.item)
    return { ...event, item: withToolImages(event.item, entry.toolImages.get(event.item.id)) }
  }
  private statusChanged(entry: Entry, status: AgentChatSnapshot['status'], detail: string | undefined): void {
    const wasBusy = entry.status === 'busy'
    entry.status = status
    entry.statusDetail = detail
    // Claude reports a queued turn's start by its output (`consumeClaudeQueue`); OMP and Codex say busy when a turn starts.
    if (status === 'busy' && entry.protocol !== 'claude') entry.turnActive = true
    if (status === 'idle') {
      entry.turnActive = false
      this.clearInterrupt(entry)
      this.turnEnded(entry)
    }
    this.watchStall(entry)
    this.tellStatus(entry.chat.id, status)
    if (status === 'busy') entry.turnBroken = false
    if (status === 'idle' && wasBusy) {
      for (const listener of this.idleListeners) {
        try { listener(entry.chat.id, entry.turnBroken !== true) } catch { /* A listener's failure is its own. */ }
      }
    }
  }
  private emit(entry: Entry, event: OmpEvent): void {
    if (event.type === 'pending') return // The registry publishes only the FIFO head.
    const safe = mask(this.stamped(entry, this.withHeldImages(entry, event)))
    if (safe.type === 'item') {
      this.deps.store.appendItems(entry.chat, [safe.item])
      if (safe.item.kind === 'error' || safe.item.kind === 'turn_stopped') entry.turnBroken = true
    }
    if (safe.type === 'status') this.statusChanged(entry, safe.status, safe.detail)
    if (safe.type === 'queued') entry.queued = safe.count
    if (safe.type === 'todos') this.keepTodos(entry, safe)
    this.deps.push(mask({ ...safe, folder: entry.chat.folder, chatId: entry.chat.id }))
    if (['status', 'queued'].includes(safe.type)) this.tellTransfer(entry.chat.id)
  }
  private keepTodos(entry: Entry, { threadId, phases }: Extract<OmpEvent, { type: 'todos' }>): void {
    if (phases.length) entry.todos.set(threadId, phases)
    else entry.todos.delete(threadId)
  }
  /** Publishes the chat's pending prompt (the FIFO head), which also decides whether it may move. */
  private pushPending(chat: ChatRecord, prompt: AgentChatSnapshot['pending']): void {
    this.deps.push(mask({ type: 'pending', folder: chat.folder, chatId: chat.id, prompt }))
    this.tellTransfer(chat.id)
  }
  /** Pushes the chat's `transfer` once it changed: the window reads a snapshot rarely, and what it says of a turn goes stale. */
  private tellTransfer(chatId: string): void {
    const entry = this.startingEntries.get(chatId) ?? this.entries.get(chatId)
    const chat = entry === undefined ? null : this.deps.store.getChat(entry.chat)
    const transfer = chat === null ? undefined : this.transferOf(chat).transfer
    if (entry === undefined || transfer === undefined) return
    const told = JSON.stringify(transfer)
    if (entry.transferTold === told) return
    entry.transferTold = told
    this.deps.push(mask({ type: 'transfer', folder: entry.chat.folder, chatId, ...transfer }))
  }
  snapshot(ref: ChatRef): AgentChatSnapshot {
    const chat = this.chatFor(ref), entry = this.entries.get(chat.id)
    return mask({ items: this.deps.store.readTranscript(chat)?.items ?? [], status: entry?.status ?? 'exited',
      pending: entry?.prompts ? entry.prompts.snapshot() : null, queued: entry ? entry.queued : 0, surface: chat.surface ?? 'terminal',
      todos: entry ? [...entry.todos].map(([threadId, phases]) => ({ threadId, phases })) : [], ...this.modelOf(chat, entry), ...this.modeOf(chat, entry),
      ...this.transferOf(chat) })
  }
  /** Whether a Skitarii or Antigravity chat may move to the other host now, and why not; nothing for every other kind. */
  private transferOf(chat: ChatRecord): Pick<AgentChatSnapshot, 'transfer'> {
    const kind = this.deps.agentFor(chat.agent)?.kind
    if (kind !== 'omp' && kind !== 'antigravity') return {}
    const refusal = this.moveRefusal(chat)
    return { transfer: { allowed: refusal === null, reason: refusal?.message ?? null } }
  }
  /** The chat's model and thinking level: as its live OMP session's last `get_state` reported them, else as its record keeps them. */
  private modelOf(chat: ChatRecord, entry: Entry | undefined): Required<Pick<AgentChatSnapshot, 'model' | 'thinking'>> {
    const live = entry?.process && entry.protocol === 'omp' ? entry.omp : null
    return { model: live?.model ?? chat.model, thinking: live?.thinking ?? chat.thinking ?? null }
  }
  /**
   * An Antigravity chat's mode in effect: its live session's (agy's own mode id; null for one Dark Mechanicus does not
   * know), or what its record asks for while no session is live. An unattended chat is unattended whatever agy reports:
   * its argv flag approves. Nothing for every other kind.
   */
  private modeOf(chat: ChatRecord, entry: Entry | undefined): Pick<AgentChatSnapshot, 'mode' | 'modes'> {
    if (this.deps.agentFor(chat.agent)?.kind !== 'antigravity') return {}
    const asked = chat.permissionMode ?? 'auto'
    if (entry?.process === undefined || entry.protocol !== 'antigravity' || !entry.acp.ready) return { mode: asked }
    const modes = entry.acp.modes.flatMap(id => { const known = chatPermissionModeSchema.safeParse(id); return known.success ? [known.data] : [] })
    if (asked === 'unattended') return { mode: asked, modes }
    const live = chatPermissionModeSchema.safeParse(entry.acp.mode)
    return { mode: live.success ? live.data : null, modes }
  }
  attention(folder: string | null): AttentionItem[] {
    // A summoned child's prompts are listed under its live parent (`childAttention`), never on a row of their own.
    const live = [...this.entries.values()].filter(entry => entry.chat.folder === folder && this.parentOf(entry) === undefined)
    const ids = new Set(live.map(entry => entry.chat.id))
    const chatOnly = new Set([...this.sites.values(), ...this.desktopEnds.values()]
      .filter(item => item.folder === folder && !ids.has(item.chatId)).map(item => item.chatId))
    return [...live.flatMap(entry => this.attentionOf(entry)), ...[...chatOnly].flatMap(chatId => this.chatItems(chatId))]
  }
  siteChanged(event: SitePromptEvent): void {
    if (event.kind === 'site') this.sites.set(event.chatId, event)
    else if (!this.sites.delete(event.chatId)) return
    this.pushChatItems(event)
  }
  desktopControlEnded(event: DesktopControlEnd): void {
    if (event.reason !== null) this.desktopEnds.set(event.chatId, { folder: event.folder, chatId: event.chatId, reason: event.reason, id: `desktop-control:${++this.desktopEndCount}` })
    else if (!this.desktopEnds.delete(event.chatId)) return
    this.pushChatItems(event)
  }
  desktopControlReleased({ folder, chatId }: { folder: string | null; chatId: string }): void {
    const chat = this.deps.store.getChat({ folder, id: chatId }), entry = this.entries.get(chatId)
    const transfer = chat === null ? undefined : this.transferOf(chat).transfer
    if (transfer === undefined) return
    if (entry !== undefined) entry.transferTold = JSON.stringify(transfer)
    this.deps.push(mask({ type: 'transfer', folder, chatId, ...transfer }))
  }
  /** The chat's whole attention list again after one of its chat-level items changed. */
  private pushChatItems(ref: { folder: string | null; chatId: string }): void {
    const entry = this.entries.get(ref.chatId)
    if (entry !== undefined) this.pushAttention(entry)
    else this.deps.push({ type: 'attention', folder: ref.folder, chatId: ref.chatId, items: this.chatItems(ref.chatId) })
  }
  /** The entry's queue, head `shown`, then its chat-level items: masked, bounded titles and never tool input, prompt detail or options. */
  private attentionOf(entry: Entry): AttentionItem[] {
    return [...mask((entry.prompts?.queue() ?? []).map((prompt, index) => ({
      chatId: entry.chat.id, promptId: prompt.id, kind: prompt.kind, threadId: prompt.threadId, callsign: prompt.callsign,
      arbitration: prompt.arbitration.state, title: mask(prompt.title).slice(0, 200), shown: index === 0
    }))), ...this.chatItems(entry.chat.id), ...this.childrenOf(entry).flatMap(child => this.childAttention(entry, child))]
  }
  /** The live parent of a summoned child chat; undefined for any other chat. */
  private parentOf(entry: Entry): Entry | undefined {
    const id = entry.chat.parentChatId
    return id === undefined ? undefined : this.entries.get(id)
  }
  private childrenOf(entry: Entry): Entry[] {
    return [...this.entries.values()].filter(child => child.chat.parentChatId === entry.chat.id)
  }
  /** The callsign a parent's transcript stamped on a child's thread; null until it has one. */
  private childCallsign(parentId: string, childId: string): Callsign | null {
    return this.callsignStates.get(parentId)?.threads.get(childThreadId(childId))?.callsign ?? null
  }
  /** A child's prompts as its parent's: on the parent's row and the child's thread, named by that thread's callsign. */
  private childAttention(parent: Entry, child: Entry): AttentionItem[] {
    const threadId = childThreadId(child.chat.id), callsign = this.childCallsign(parent.chat.id, child.chat.id)
    return this.attentionOf(child).map(item => ({ ...item, chatId: parent.chat.id, threadId, callsign }))
  }
  /**
   * The chat's own items, always shown, never arbitrated and on its own row: its pending origin prompt titled by the
   * masked origin, then its desktop control's last end that needs the person.
   */
  private chatItems(chatId: string): AttentionItem[] {
    const site = this.sites.get(chatId), end = this.desktopEnds.get(chatId)
    const chatItem = { chatId, threadId: null, callsign: null, arbitration: 'off', shown: true } as const
    return [
      ...site === undefined ? [] : [{ ...chatItem, promptId: site.promptId, kind: 'site' as const, title: mask(site.origin).slice(0, 200) }],
      ...end === undefined ? [] : [{ ...chatItem, promptId: end.id, kind: 'desktop_control' as const, title: desktopEndText(end.reason).slice(0, 200) }]
    ]
  }
  /** Pushes the entry's attention list whenever it differs from the one last pushed; `[]` once it empties. */
  private pushAttention(entry: Entry): void {
    const parent = this.parentOf(entry)
    if (parent !== undefined) { this.pushAttention(parent); return }
    const items = this.attentionOf(entry), serialized = JSON.stringify(items)
    if (serialized === entry.attention) return
    entry.attention = serialized
    this.deps.push({ type: 'attention', folder: entry.chat.folder, chatId: entry.chat.id, items })
  }
  private heldPrompts(entry: Entry): PendingPrompt[] {
    if (entry.protocol === 'claude') return [...entry.claude.pending.values()].map(held => held.prompt)
    if (entry.protocol === 'codex') return [...entry.codex.pending.values()].map(held => held.prompt)
    if (entry.protocol === 'antigravity') return [...entry.acp.pending.values()].map(held => held.prompt)
    return entry.omp.pending.map(held => held.prompt)
  }
  private stampedPrompts(entry: Entry): PendingPrompt[] {
    return this.heldPrompts(entry).map(prompt => ({ ...prompt, callsign: this.promptCallsign(entry, prompt.threadId, prompt.attributed) }))
  }
  private callsigns(entry: Entry): Callsigns {
    const { chat } = entry
    const known = this.callsignStates.get(chat.id)
    if (known) return known
    const state = this.storedCallsigns(chat)
    this.callsignStates.set(chat.id, state)
    if (chat.folder === null) return state
    for (const binding of this.deps.bindings.threadsOf(chat)) {
      if (binding.kind !== 'attempt' || binding.threadId === null) continue
      state.attempts.set(binding.threadId, binding.attemptId)
      this.lookup(entry, chat.folder, binding.attemptId)
    }
    return state
  }
  /** The stored thread items and the Servitor ordinals they hold, legacy threads' included, so a later stamp keeps the name shown. */
  private storedCallsigns(chat: ChatRecord): Callsigns {
    const threads = (this.deps.store.readTranscript(chat)?.items ?? []).filter((item): item is ThreadItem => item.kind === 'thread')
    const ordinals = servitorOrdinals(threads)
    return { threads: new Map(threads.map(thread => [thread.id, thread])), ordinals,
      next: nextServitorOrdinal(ordinals), attempts: new Map(), requests: new Map() }
  }
  /** Records decide identity: the chat's role and run, the verified attempt's ticket key, then the masked label. */
  private threadCallsign(entry: Entry, threadId: string, label: string): Callsign | null {
    const state = this.callsigns(entry), attemptId = state.attempts.get(threadId), ordinal = state.ordinals.get(threadId)
    const boundTicketKey = attemptId === undefined || entry.chat.folder === null ? null
      : this.resolvedKeys.get(JSON.stringify([entry.chat.folder, attemptId])) ?? null
    const callsign = resolveCallsign({ chat: entry.chat, threadId, label, boundTicketKey, servitorOrdinal: ordinal ?? state.next })
    if (callsign !== null && callsign.ordinal !== null && ordinal === undefined) {
      state.ordinals.set(threadId, callsign.ordinal)
      state.next++
    }
    return callsign
  }
  /** A request no thread or quiet main turn accounts for names nobody: never the chat's own, most trusted identity. */
  private promptCallsign(entry: Entry, threadId: string | null, attributed: boolean): Callsign | null {
    if (threadId !== null) return this.threadCallsign(entry, threadId, this.callsigns(entry).threads.get(threadId)?.label ?? '')
    return attributed ? rootCallsignOf(entry.chat) : null
  }
  private stamped(entry: Entry, event: OmpEvent): OmpEvent {
    if (event.type !== 'item') return event
    const { item } = event
    if (item.kind === 'thread') {
      const callsign = this.threadCallsign(entry, item.id, item.label)
      const thread = callsign ? { ...item, callsign } : item
      this.callsigns(entry).threads.set(item.id, thread)
      return { ...event, item: thread }
    }
    if (item.kind !== 'approval_request') return event
    if (item.threadId !== undefined) this.callsigns(entry).requests.set(item.id, item)
    const held = this.heldPrompts(entry).find(prompt => prompt.id === item.requestId)
    const callsign = this.promptCallsign(entry, item.threadId ?? null, held?.attributed ?? false)
    return callsign ? { ...event, item: { ...item, callsign } } : event
  }
  /**
   * Binds a thread to the attempt its spawn prompt claimed, only once the project confirms the token is that attempt's
   * live, latest claim in this Start-run chat's own run. The token goes nowhere else and is dropped here.
   */
  private claim(entry: Entry, event: ThreadClaimEvent): void {
    const { chat } = entry, verify = this.deps.verifyAttemptClaim
    if (verify === undefined || chat.folder === null || chat.runId === undefined) return
    const folder = chat.folder, runId = chat.runId, { threadId, attemptId } = event
    void verify(folder, event.token).then(found => {
      if (found?.attemptId !== attemptId || found.runId !== runId) return
      if (this.deleting.has(chat.id) || this.deps.store.getChat(chat) === null) return
      const state = this.callsigns(entry)
      if (state.attempts.has(threadId)) return
      const binding: ActivityBinding = { chatId: chat.id, folder, threadId, kind: 'attempt', attemptId, role: 'worker' }
      this.deps.bindings.bind(binding)
      state.attempts.set(threadId, attemptId)
      this.lookup(entry, folder, attemptId)
    }).catch(() => undefined)
  }
  /** One ticket-key lookup per attempt; a rejection or malformed key is null, and a found key restamps the attempt's threads. */
  private lookup(entry: Entry, folder: string, attemptId: string): void {
    const key = JSON.stringify([folder, attemptId])
    let lookup = this.ticketKeys.get(key)
    if (lookup === undefined) {
      lookup = Promise.resolve()
        .then(() => this.deps.ticketKeyOfAttempt?.(folder, attemptId) ?? null)
        .then(value => ticketKeySchema.safeParse(value).success ? value : null, () => null)
      this.ticketKeys.set(key, lookup)
      void lookup.then(value => { this.resolvedKeys.set(key, value) })
    }
    void lookup.then(value => { if (value !== null) this.restamp(entry, attemptId) }).catch(() => undefined)
  }
  /** Re-upserts the attempt's threads and their requests with their new identity, and re-pushes an affected prompt. */
  private restamp(entry: Entry, attemptId: string): void {
    const { chat } = entry, state = this.callsignStates.get(chat.id)
    if (!state || this.deleting.has(chat.id) || this.deps.store.getChat(chat) === null) return
    const current = this.entries.get(chat.id) ?? entry
    for (const [threadId, bound] of state.attempts) if (bound === attemptId) this.restampThread(current, state, threadId)
    current.prompts?.update(this.stampedPrompts(current))
  }
  private restampThread(entry: Entry, state: Callsigns, threadId: string): void {
    const thread = state.threads.get(threadId)
    if (!thread) return
    const callsign = this.threadCallsign(entry, threadId, thread.label)
    if (JSON.stringify(callsign) === JSON.stringify(thread.callsign ?? null)) return
    this.emit(entry, { type: 'item', item: thread })
    for (const request of state.requests.values()) if (request.threadId === threadId) this.emit(entry, { type: 'item', item: request })
  }
  private clearPrompts(entry: Entry): void {
    entry.claude.pending.clear()
    entry.omp.pending = []
    entry.codex.pending.clear()
    entry.acp.pending.clear()
    entry.prompts?.clear()
  }
  /** Fails every request still awaiting its reply: the process that would answer is exiting or stopped. */
  private failRequests(entry: Entry): void {
    for (const request of entry.requests.values()) {
      clearTimeout(request.timer)
      request.reject(new DomainError('cancelled', 'The agent stopped before it answered.'))
    }
    entry.requests.clear()
  }
  private settleRequest(entry: Entry, result: CommandResultEvent): void {
    const request = entry.requests.get(result.id)
    if (!request) return
    entry.requests.delete(result.id)
    clearTimeout(request.timer)
    if (result.ok) request.resolve(result.data)
    else request.reject(new DomainError('operation_unavailable', 'The agent refused the request.'))
  }
  /** A live OMP session that has finished initializing and is neither stopping nor ending. */
  private ompLive(entry: Entry | undefined): entry is Entry {
    return entry?.process !== undefined && entry.protocol === 'omp' && entry.omp.initialized && !entry.cancelled && !entry.ending
  }
  /** A live Codex session whose thread is ready and that is neither stopping nor ending. */
  private codexLive(entry: Entry | undefined): entry is Entry {
    return entry?.process !== undefined && entry.protocol === 'codex' && entry.codex.ready && !entry.cancelled && !entry.ending
  }
  /** A live Antigravity session that has answered `session/new` or `session/resume` and is neither stopping nor ending. */
  private acpLive(entry: Entry | undefined): entry is Entry {
    return entry?.process !== undefined && entry.protocol === 'antigravity' && entry.acp.ready && !entry.cancelled && !entry.ending
  }
  antigravityModelList(ref: ChatRef): ChatModelOption[] | null {
    const entry = this.entries.get(this.chatFor(ref).id)
    return this.acpLive(entry) ? entry.acp.catalog : null
  }
  ompRequest(ref: ChatRef, type: 'get_available_models' | 'get_state' | 'computer_status' | 'session_info'): Promise<unknown> | null {
    const entry = this.entries.get(this.chatFor(ref).id)
    return this.ompLive(entry) ? this.request(entry, { type, id: randomUUID() }) : null
  }
  codexModelList(ref: ChatRef): Promise<unknown[]> | null {
    const entry = this.entries.get(this.chatFor(ref).id)
    if (!this.codexLive(entry)) return null
    const listing = entry.codex.models.done
    const encoded = encodeCodexCommand({ type: 'list_models' }, entry.codex, this.now())
    this.write(entry, encoded.lines)
    entry.codex = encoded.state
    return this.awaitReply(entry, `codex-models:${randomUUID()}`, listing) as Promise<unknown[]>
  }
  /** Settles each `codexModelList` waiting on a listing that has now finished: with its models, or its refusal. */
  private settleCodexModels(entry: Entry): void {
    const { done, data, error } = entry.codex.models
    for (const [id, request] of entry.requests) {
      if (request.listing === undefined || request.listing >= done) continue
      entry.requests.delete(id)
      clearTimeout(request.timer)
      if (error === null) request.resolve(data)
      else request.reject(new DomainError('operation_unavailable', `Codex could not list its models: ${error}`))
    }
  }
  /** Writes main's own request to the live session and resolves with its reply's `data`; see `ompRequest`. */
  private request(entry: Entry, command: OmpRequest): Promise<unknown> {
    const encoded = encodeOmpCommand(command, entry.omp, this.now())
    this.write(entry, encoded.lines)
    entry.omp = encoded.state
    return this.awaitReply(entry, command.id)
  }
  /** A reply main awaits under `id`, failed after `OMP_REQUEST_TIMEOUT_MS`; `listing` marks a Codex `model/list` one. */
  private awaitReply(entry: Entry, id: string, listing?: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.requests.delete(id)
        reject(new DomainError('timeout', `The agent did not answer within ${OMP_REQUEST_TIMEOUT_MS / 1000} seconds.`))
      }, OMP_REQUEST_TIMEOUT_MS)
      timer.unref()
      entry.requests.set(id, { resolve, reject, timer, ...(listing === undefined ? {} : { listing }) })
    })
  }
  async setModel(ref: ChatRef, choice: AgentChatModelChoice, catalog: () => Promise<readonly ChatModelOption[]>): Promise<AgentChatSnapshot> {
    const chat = this.chatFor(ref), kind = this.deps.agentFor(chat.agent)?.kind
    if (kind !== 'omp' && kind !== 'codex' && kind !== 'antigravity') throw new DomainError('unsupported_agent', 'Only a Skitarii, Codex or Antigravity chat can switch its model.')
    if (this.modelSwitches.has(chat.id)) throw new DomainError('busy', 'The chat is already switching its model.')
    this.modelSwitches.add(chat.id)
    try {
      // A Codex or Antigravity chat keeps the bare model id (Antigravity's is the base value: the wire id adds the effort).
      const to = kind === 'omp' ? `${choice.provider}/${choice.modelId}` : choice.modelId, option = catalogChoice(await catalog(), choice, to)
      this.assertOpen(chat)
      if (this.deps.terminalLive(chat)) throw new DomainError('busy_elsewhere', 'The chat is running in its terminal.')
      await this.applySwitch(ref, choice, option, to)
    } finally {
      this.modelSwitches.delete(chat.id)
      this.tellTransfer(chat.id)
    }
    // Read once the switch is over: a snapshot taken during it says the chat may not move.
    return this.snapshot(ref)
  }
  /** A stopped chat switches its record; a live Skitarii or Codex session its own way; a starting or stopping one not at all. */
  private async applySwitch(ref: ChatRef, choice: AgentChatModelChoice, option: ChatModelOption, to: string): Promise<void> {
    const chat = this.chatFor(ref), entry = this.entries.get(chat.id)
    if (entry?.process === undefined && !this.startingEntries.has(chat.id)) this.switchStored(chat, choice, option, to)
    else if (this.ompLive(entry)) await this.switchLive(entry, choice, to)
    else if (this.codexLive(entry)) this.switchCodex(entry, choice, option)
    else if (this.acpLive(entry)) this.switchAcp(entry, choice, option)
    else throw new DomainError('busy', 'The chat is starting or stopping.')
  }
  /**
   * A live Codex session takes the bare model id and effort from its next `turn/start` (a running turn keeps its own);
   * nothing is written now. The record keeps both for a relaunch, as `switchStored` would.
   */
  private switchCodex(entry: Entry, choice: AgentChatModelChoice, option: ChatModelOption): void {
    const kept = entry.chat.thinking && option.efforts.includes(entry.chat.thinking) ? entry.chat.thinking : null
    const from = entry.chat.model, thinking = choice.effort ?? kept
    const encoded = encodeCodexCommand({ type: 'set_model', model: option.id, ...(thinking === null ? {} : { effort: thinking }) }, entry.codex, this.now())
    entry.codex = encoded.state
    this.update(entry, { model: option.id, thinking })
    if (from !== option.id) this.emit(entry, { type: 'item', item: this.modelChange(from, option.id) })
  }
  /**
   * A live Antigravity session gets `session/set_model` with the wire id rebuilt from the base model and its effort
   * (`acpProtocol.ts`); a model or effort its catalog lacks sends nothing. The record keeps both, which the next start
   * applies once its session answers (`applyAcpModel`).
   */
  private switchAcp(entry: Entry, choice: AgentChatModelChoice, option: ChatModelOption): void {
    const kept = entry.chat.thinking && option.efforts.includes(entry.chat.thinking) ? entry.chat.thinking : null
    const from = entry.chat.model, thinking = choice.effort ?? kept
    const encoded = encodeAcpCommand({ type: 'set_model', modelId: option.id, ...(thinking === null ? {} : { effort: thinking }) }, entry.acp, this.now())
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
    this.update(entry, { model: option.id, thinking })
    if (from !== option.id) this.emit(entry, { type: 'item', item: this.modelChange(from, option.id) })
  }
  /**
   * `set_model`, then `set_thinking_level` with an effort, each awaited; a refused model changes nothing. `get_state`
   * then reads the session back; the model the reply confirmed stands if it cannot. A refused effort keeps the switched
   * model and is reported after it is recorded.
   */
  private async switchLive(entry: Entry, choice: AgentChatModelChoice, to: string): Promise<void> {
    const from = entry.omp.model ?? entry.chat.model
    await this.request(entry, { type: 'set_model', id: randomUUID(), provider: choice.provider, modelId: choice.modelId })
    entry.omp.model = to
    let refused: unknown
    if (choice.effort !== undefined) {
      try {
        await this.request(entry, { type: 'set_thinking_level', id: randomUUID(), level: choice.effort })
        entry.omp.thinking = choice.effort
      } catch (error) { refused = error }
    }
    if (this.ompLive(entry)) await this.request(entry, { type: 'get_state', id: randomUUID() }).catch(() => undefined)
    this.update(entry, { model: to, thinking: entry.omp.thinking })
    if (from !== to) this.emit(entry, { type: 'item', item: this.modelChange(from, to) })
    if (refused !== undefined) throw refused
  }
  /** A chat without a live session: only its record, read by its next launch; a kept level the new model lacks is dropped. */
  private switchStored(chat: ChatRecord, choice: AgentChatModelChoice, option: ChatModelOption, to: string): void {
    const kept = chat.thinking && option.efforts.includes(chat.thinking) ? chat.thinking : null
    const updated = this.deps.store.updateChat(chat, { model: to, thinking: choice.effort ?? kept })
    const entry = this.entries.get(chat.id)
    if (entry) entry.chat = updated
    this.deps.onChatChanged?.(updated)
    if (chat.model === to) return
    const item = this.modelChange(chat.model, to)
    this.deps.store.appendItems(updated, [item])
    this.deps.push(mask({ type: 'item', folder: updated.folder, chatId: updated.id, item }))
  }
  /** To or from Unattended restarts agy, which would end desktop control; one being started would run in the other mode. */
  private assertModeKeepsControl(chat: ChatRecord, mode: ChatPermissionMode): void {
    const from = chat.permissionMode ?? 'auto'
    if (from === mode || (from !== 'unattended' && mode !== 'unattended') || this.deps.holdsDesktopControl?.(chat.id) !== true) return
    throw new DomainError('busy', 'The chat holds desktop control; stop desktop control before switching to or from Unattended.')
  }
  async setMode(ref: ChatRef, mode: ChatPermissionMode): Promise<AgentChatSnapshot> {
    const chat = this.chatFor(ref)
    if (this.deps.agentFor(chat.agent)?.kind !== 'antigravity') throw new DomainError('unsupported_agent', 'Only an Antigravity chat has a permission mode to switch.')
    if (this.modeSwitches.has(chat.id)) throw new DomainError('busy', 'The chat is already switching its mode.')
    this.assertModeKeepsControl(chat, mode)
    this.modeSwitches.add(chat.id)
    let inPlace: boolean
    try {
      this.assertOpen(chat)
      if (this.deps.terminalLive(chat)) throw new DomainError('busy_elsewhere', 'The chat is running in its terminal.')
      inPlace = await this.applyMode(ref, mode)
    } finally {
      this.modeSwitches.delete(chat.id)
      this.tellTransfer(chat.id)
    }
    // An in-place switch is answered by agy after this returns: the snapshot already says the mode asked for.
    return inPlace ? { ...this.snapshot(ref), mode } : this.snapshot(ref)
  }
  /**
   * A stopped chat stores the mode its next launch asks for; a live one switches in place (true) or, around unattended,
   * restarts (false).
   */
  private async applyMode(ref: ChatRef, mode: ChatPermissionMode): Promise<boolean> {
    const chat = this.chatFor(ref), entry = this.entries.get(chat.id)
    if (entry?.process === undefined && !this.startingEntries.has(chat.id)) { this.storeMode(chat, mode); return false }
    if (!this.acpLive(entry)) throw new DomainError('busy', 'The chat is starting or stopping.')
    const from = chat.permissionMode ?? 'auto'
    if (from === mode) return false
    if (from === 'unattended' || mode === 'unattended') { await this.relaunchForMode(entry, mode); return false }
    this.switchAcpMode(entry, mode)
    return true
  }
  private storeMode(chat: ChatRecord, mode: ChatPermissionMode): void {
    const updated = this.deps.store.updateChat(chat, { permissionMode: mode })
    const entry = this.entries.get(chat.id)
    if (entry) entry.chat = updated
    this.deps.onChatChanged?.(updated)
  }
  /** Between agy's own modes: `session/set_mode`, refused (nothing sent, nothing stored) when the session does not offer the mode. */
  private switchAcpMode(entry: Entry, mode: ChatPermissionMode): void {
    if (!entry.acp.modes.includes(mode)) throw new DomainError('invalid_input', `This Antigravity session does not offer the ${mode} mode.`)
    const encoded = encodeAcpCommand({ type: 'set_mode', modeId: mode }, entry.acp, this.now())
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
    this.update(entry, { permissionMode: mode })
  }
  /**
   * Unattended is agy's skip-permissions flag on argv: the chat, idle and with nothing pending or queued, stores the mode,
   * stops its process and starts it again, which resumes the same session (and applies the stored model). A cult member
   * is never restarted: its supervisor reads the exit as the member leaving, and a Magos leaving fails the run.
   */
  private async relaunchForMode(entry: Entry, mode: ChatPermissionMode): Promise<void> {
    if (entry.chat.cultRunId !== undefined) throw new DomainError('unsupported', 'A cult member cannot switch to or from Unattended: that restarts it, which would end its service.')
    const { acp } = entry
    if (acp.turnActive || acp.queue.length > 0 || acp.pending.size > 0 || entry.status !== 'idle') {
      throw new DomainError('busy', 'Switching to or from Unattended restarts Antigravity: wait for the chat to be idle, or stop it first.')
    }
    const ref = { folder: entry.chat.folder, id: entry.chat.id }
    this.update(entry, { permissionMode: mode })
    await this.stopEntry(entry)
    await this.start(ref)
  }
  async transfer(ref: ChatRef, target: AgentChatTransfer, checkModel: CheckModelChoice): Promise<AgentChatSnapshot> {
    const chat = this.chatFor(ref)
    const refusal = this.moveRefusal(chat)
    if (refusal !== null) throw refusal
    const host = this.targetHost(chat, target.agent)
    this.assertOpen(chat)
    // Held before anything awaits: every other start, switch and move of the chat is refused until this one settles.
    this.moves.add(chat.id)
    try {
      const to = await this.moveTarget(chat, host, target, checkModel)
      // What the move does not hold off (the chat's terminal, its desktop control) may have started meanwhile.
      const current = this.chatFor(ref), changed = this.controlRefusal(current) ?? this.idleRefusal(current)
      if (changed !== null) throw changed
      await this.move(ref, to)
    } finally {
      this.moves.delete(chat.id)
      this.tellTransfer(chat.id)
    }
    return this.snapshot(ref)
  }
  async otherHost(ref: ChatRef): Promise<{ agent: AgentView; kept: boolean } | null> {
    const chat = this.chatFor(ref)
    const id = otherHostId(this.deps.agentFor(chat.agent)?.kind)
    const agent = id === null ? null : this.deps.agentFor(id)
    if (id === null || agent === null || agent.kind !== id) return null
    const auth = await this.deps.checkAuth(id, await this.currentPath(agent))
    return auth.state === 'signed_out' ? null : { agent, kept: chat.hostSessions?.[agent.id] !== undefined }
  }
  /** Why the chat cannot move now, whatever the target (the snapshot's `transfer`); null when it can. */
  private moveRefusal(chat: ChatRecord): DomainError | null {
    const kind = this.deps.agentFor(chat.agent)?.kind
    if (kind !== 'omp' && kind !== 'antigravity') return new DomainError('unsupported_agent', 'Only a Skitarii or Antigravity chat moves to another host.')
    if (chat.surface !== 'gui') return new DomainError('unsupported', 'A chat moves to another host only from the GUI: switch it back from the terminal first.')
    return placeRefusal(chat) ?? this.switchRefusal(chat) ?? this.controlRefusal(chat) ?? this.idleRefusal(chat)
  }
  /** Another move, or a surface, model or mode switch, under way. */
  private switchRefusal(chat: ChatRecord): DomainError | null {
    if (this.moves.has(chat.id)) return new DomainError('busy', 'The chat is moving to another host.')
    const switching = [this.switching, this.confirming, this.modelSwitches, this.modeSwitches].some(held => held.has(chat.id))
    return switching ? new DomainError('busy', 'The chat is switching its surface, model or mode.') : null
  }
  /** The move would stop the process that controls the desktop. */
  private controlRefusal(chat: ChatRecord): DomainError | null {
    return this.deps.holdsDesktopControl?.(chat.id) === true
      ? new DomainError('busy', 'The chat holds desktop control; stop desktop control before moving it to another host.') : null
  }
  /** The chat's own work: its terminal, a start, queued messages, a pending prompt or a running turn. */
  private idleRefusal(chat: ChatRecord): DomainError | null {
    if (this.deps.terminalLive(chat)) return new DomainError('busy_elsewhere', 'The chat is running in its terminal.')
    if (this.startingEntries.has(chat.id)) return new DomainError('busy', TURN_RUNNING)
    const entry = this.entries.get(chat.id)
    return entry?.process === undefined || entry.ending ? null : liveRefusal(entry)
  }
  /** The target: the connected other one of Skitarii and Antigravity. */
  private targetHost(chat: ChatRecord, agentId: AgentId): MoveHost {
    const agent = this.deps.agentFor(agentId)
    const kind = agent?.kind ?? (isBuiltInAgentKind(agentId) ? agentId : 'custom')
    if (kind !== 'omp' && kind !== 'antigravity') throw new DomainError('unsupported_agent', 'A chat moves only between Skitarii and Antigravity.')
    if (kind === this.deps.agentFor(chat.agent)?.kind) throw new DomainError('invalid_input', `The chat already runs on ${AGENT_DEFINITIONS[kind].displayName}.`)
    if (agent === null) throw new DomainError('no_agent', `${AGENT_DEFINITIONS[kind].displayName} is not connected.`)
    return { agent, kind }
  }
  /** The checks that wait: a Magos's run, the target's sign-in, and its model. */
  private async moveTarget(chat: ChatRecord, host: MoveHost, target: AgentChatTransfer, checkModel: CheckModelChoice): Promise<MoveTarget> {
    await this.assertRunFinished(chat)
    const auth = await this.deps.checkAuth(host.kind, await this.currentPath(host.agent))
    if (auth.state === 'signed_out') throw new DomainError('no_agent', `${host.agent.displayName} is not signed in: ${auth.reason}`)
    const kept = chat.hostSessions?.[host.agent.id], choice = targetChoice(target, kept)
    await checkModel(host.agent.id, choice)
    return { agent: host.agent, ...choice, kept }
  }
  private async assertRunFinished(chat: ChatRecord): Promise<void> {
    if (chat.role !== 'orchestrator' || chat.runId === undefined || chat.folder === null) return
    const run = await this.deps.runs.getRun(chat.folder, chat.runId)
    if (run !== null && ACTIVE_RUN_STATES.includes(run.state)) throw new DomainError('run_active', "A run's Magos stays on its host until the run has finished.")
  }
  /**
   * Stops the process (its close and grant revocation awaited, so no two processes own the chat and the old grant is
   * gone before the target's is issued), keeps the leaving host's session, switches the record to the target's kept one
   * and starts it. No turn is written: the handoff waits for the person's next message (`send`).
   */
  private async move(ref: ChatRef, to: MoveTarget): Promise<void> {
    await this.stop(ref)
    const before = this.chatFor(ref)
    this.saveRecord(before, { agent: to.agent.id, model: to.model, thinking: to.thinking, sessionId: to.kept?.sessionId ?? null,
      sessionStarted: to.kept?.sessionStarted ?? false, hostSessions: this.withHostSeen(before) })
    const started = await this.startMoved(ref)
    if (!started.ok) await this.moveFailed(ref, before, to.agent, started.detail)
    this.appendItem(this.chatFor(ref), { kind: 'host_change', id: `host:${randomUUID()}`, at: this.now(), from: before.agent, to: to.agent.id, model: to.model })
  }
  /** The move's own start: `ok` once the target's process runs, else the reason its start reported. */
  private async startMoved(ref: ChatRef): Promise<{ ok: true } | { ok: false; detail: string | undefined }> {
    const starting = this.begin(ref, {}, true), entry = this.startingEntries.get(ref.id)
    try {
      const result = await starting
      return 'code' in result || !this.isRunning(ref.id) ? { ok: false, detail: entry?.statusDetail } : { ok: true }
    } catch (error) {
      return { ok: false, detail: message(error) }
    }
  }
  /** A target that did not start: nothing of it left running, the record back on the source host, and an error item. */
  private async moveFailed(ref: ChatRef, before: ChatRecord, target: AgentView, detail: string | undefined): Promise<never> {
    const text = `${target.displayName} did not start${detail ? ` (${detail})` : ''}, so the chat stays on the host it was on.`
    try {
      await this.stop(ref)
    } finally {
      // A chat stored before moves had no `hostSessions`: an empty one reads the same (no host kept, nothing handed off).
      const chat = this.saveRecord(this.chatFor(ref), { agent: before.agent, model: before.model, thinking: before.thinking ?? null,
        sessionId: before.sessionId, sessionStarted: before.sessionStarted === true, hostSessions: before.hostSessions ?? {} })
      this.appendItem(chat, { kind: 'error', id: `host:${randomUUID()}`, at: this.now(), message: text, code: 'host_change_failed' })
    }
    throw new DomainError('operation_unavailable', text)
  }
  /** Stores and pushes an item no process reported. */
  private appendItem(chat: ChatRecord, item: ChatItem): void {
    this.deps.store.appendItems(chat, [item])
    this.deps.push(mask({ type: 'item', folder: chat.folder, chatId: chat.id, item }))
  }
  private modelChange(from: string | null, to: string): Extract<ChatItem, { kind: 'model_change' }> {
    return { kind: 'model_change', id: `model:${randomUUID()}`, at: this.now(), from, to }
  }
  private tracked<T>(work: Promise<T>): Promise<T> {
    this.cleanup.add(work)
    void work.then(() => this.cleanup.delete(work), () => this.cleanup.delete(work))
    return work
  }
  private revoke(ids: readonly string[]): Promise<void> {
    return this.tracked(Promise.all(ids.map(id => this.deps.revokeChatGrant(id))).then(() => undefined))
  }
  private folder(chat: ChatRecord): string {
    return chat.folder === null ? ensureScratchFolder(this.deps.userData, chat.id) : resolveLaunchFolder({ folder: chat.folder }, this.deps.folders)
  }
  /** `moving`: the caller is the host move's own start, which a move in flight lets through. */
  private assertOpen(chat: ChatRecord, moving = false): void {
    if (this.closing || this.deleting.has(chat.id)) throw new Error('The chat is stopping.')
    if (chat.folder !== null && this.releasing.has(chat.folder)) throw new Error("The chat's folder is being untracked.")
    if (this.switching.has(chat.id)) throw new DomainError('busy', 'The chat is switching surfaces.')
    if (!moving && this.moves.has(chat.id)) throw new DomainError('busy', 'The chat is moving to another host.')
  }
  /** Snapshot the launch's owner and authority separately: a world stays the cwd, never the grant target. */
  private launchLocation(entry: Entry) {
    const { chat } = entry
    const folder = this.folder(chat)
    if (chat.folder === null) return { folder, reach: reachTargets(folder, this.deps.reachFolders()) }
    return { folder, reach: entry.worldMembers === undefined ? undefined
      : reachTargets(ensureScratchFolder(this.deps.userData, chat.id), entry.worldMembers) }
  }
  private assertFolder(entry: Entry): void {
    const folder = this.folder(entry.chat)
    if (!entry.worldMembers?.length) return
    const current = forgeReachFolders(folder, this.deps.reachFolders())
    if (entry.worldMembers.some(member => this.releasing.has(member) || !current?.includes(member))) {
      throw new Error('A member of this Forge World is no longer available to the chat.')
    }
  }
  private assertCurrent(entry: Entry): void {
    this.assertOpen(entry.chat, entry.moving === true)
    if (entry.cancelled) throw new Error('The chat start was cancelled.')
    this.assertFolder(entry)
    if (this.deps.terminalLive(entry.chat)) throw new Error('The chat is running in a terminal.')
  }
  private async pauseRun(folder: string, runId: string): Promise<void> {
    const run = await this.deps.runs.getRun(folder, runId)
    if (run?.state === 'running' || run?.state === 'paused') {
      await this.deps.runs.pauseRun(folder, { runId, reason: SIGNED_OUT_PAUSE_REASON })
    }
  }
  private async pauseIfSignedOut(entry: Entry): Promise<void> {
    const chat = entry.chat
    if (this.closing || chat.runId === undefined || chat.folder === null) return
    // agy's own sign-in refusal is proof enough, though the chat was stopped for it.
    if (entry.signedOut !== undefined) { await this.pauseRun(chat.folder, chat.runId); return }
    if (entry.cancelled) return
    const found = this.deps.agentFor(chat.agent)
    if (!found || found.kind === 'custom') return
    const auth = await this.deps.checkAuth(found.kind, await this.currentPath(found))
    if (!this.closing && auth.state === 'signed_out') await this.pauseRun(chat.folder, chat.runId)
  }
  /** The agent's program as installed now (`currentCodexPath`); its stored path when main wires no resolver. */
  private currentPath(agent: AgentView): Promise<string> {
    return this.deps.currentCodexPath?.(agent) ?? Promise.resolve(agent.executablePath)
  }
  private revokeEntry(entry: Entry): Promise<void> {
    entry.revoking ??= this.revoke(entry.grantIds.splice(0))
    return entry.revoking
  }
  private cleanupEntry(entry: Entry): Promise<void> {
    if (entry.cleanup) return entry.cleanup
    const child = entry.process
    const revoke = this.revokeEntry(entry)
    // Defer invocation so even a synchronous close callback sees the installed composite barrier.
    entry.transportStopped = Promise.resolve().then(() => child?.stop())
    if (!child) void revoke.then(entry.completeClose, entry.rejectClose)
    entry.cleanup = Promise.all([entry.transportStopped, entry.closed, revoke, this.dropDmClient(entry)]).then(() => {
      entry.cleanupComplete = true
      entry.process = undefined
    })
    return entry.cleanup
  }
  /** Removes the launch's descriptor once; never rejects. */
  private dropDmClient(entry: Entry): Promise<void> {
    const path = entry.dmClient
    entry.dmClient = undefined
    return path === undefined ? Promise.resolve() : removeDmClientDescriptor(path).catch(() => undefined)
  }
  /**
   * The transport's stop bounds itself (`AgentProcess.stop`: tree killed at 3 s, settled by 5 s), so it is awaited and
   * never raced: a second 5 s bound started beside it ties that one, and on a loaded runner the outer timer won the
   * tie and failed a stop whose kill was landing. The rest of the cleanup (close notification, grant revocation) runs
   * from the start and is bounded from the moment the stop settles.
   */
  private async boundedCleanup(entry: Entry): Promise<void> {
    const cleanup = this.cleanupEntry(entry)
    // A revocation can fail while the stop runs; that failure is awaited (and rethrown) below, not lost.
    void cleanup.catch(() => undefined)
    // A failed stop is reported through `cleanup`, which joins it.
    await entry.transportStopped?.catch(() => undefined)
    await boundedShutdown(cleanup)
  }
  private awaitCleanup(entry: Entry): Promise<void> {
    if (entry.cleanupComplete) return entry.cleanup!
    entry.stopResult ??= this.boundedCleanup(entry).catch(error => {
      this.clearPrompts(entry)
      this.emit(entry, { type: 'status', status: 'failed', detail: message(error) })
      throw error
    })
    return entry.stopResult
  }
  private ended(entry: Entry, exit: AgentProcessExit): Promise<void> {
    if (entry.ending) return entry.ending
    this.clearInterrupt(entry)
    this.clearPrompts(entry)
    this.failRequests(entry)
    if (entry.protocol === 'antigravity') {
      const ended = acpProcessEnded(entry.acp, this.now())
      entry.acp = ended.state
      for (const event of ended.events) this.emit(entry, event)
    }
    this.resetStall(entry)
    entry.release?.()
    entry.release = undefined
    entry.admit()
    entry.ending = (async () => {
      await this.revokeEntry(entry)
      const { status, detail } = this.exitStatus(entry, exit)
      if (entry.queued) this.emit(entry, { type: 'queued', count: 0 })
      this.emit(entry, { type: 'status', status, ...(detail ? { detail } : {}) })
    })()
    void entry.ending.then(entry.completeClose, entry.rejectClose)
    // Told once per process, after `ending` is set, so a listener already sees the chat not running.
    this.tell(this.exitListeners, entry.chat.id)
    this.tell(this.chatExitListeners, entry.chat)
    // Natural close can precede the transport's retained process-tree cleanup.
    void this.awaitCleanup(entry).catch(() => undefined)
    // Auth may require user/network time; it must never hold process shutdown open.
    void entry.ending.then(() => this.pauseIfSignedOut(entry)).catch(() => undefined)
    return entry.ending
  }
  /**
   * The status an exit leaves: an interrupt that timed out fails, agy's sign-in refusal is `signed_out`, otherwise by
   * exit code with the stderr tail (masked, at most 2 KiB, agy's without an offloaded image's path or the live computer
   * server's name; Codex's own detail rule).
   */
  private exitStatus(entry: Entry, exit: AgentProcessExit): { status: AgentChatSnapshot['status']; detail?: string } {
    if (entry.interruptFailure) return { status: 'failed', detail: entry.interruptFailure }
    if (entry.signedOut !== undefined) return { status: 'signed_out', detail: entry.signedOut.detail }
    const stderr = entry.protocol === 'antigravity' ? withoutComputerServer(entry.acp, withoutOffload(exit.stderr)) : exit.stderr
    const detail = entry.protocol === 'codex' ? codexStderrDetail(stderr) : Buffer.from(mask(stderr)).subarray(-2048).toString('utf8')
    return { status: exit.code === 0 || entry.cancelled ? 'exited' : 'failed', detail }
  }
  private stopEntry(entry: Entry): Promise<void> {
    this.clearInterrupt(entry)
    this.resetStall(entry)
    entry.cancelled = true
    entry.cancel()
    this.clearPrompts(entry)
    this.failRequests(entry)
    entry.release?.()
    entry.release = undefined
    return this.awaitCleanup(entry)
  }
  private write(entry: Entry, lines: readonly string[]): void {
    for (const line of lines) if (!entry.process?.write(line)) throw new Error('The agent exited before accepting input.')
  }
  private ompLine(entry: Entry, raw: string): void {
    const result = translateOmpLine(raw, entry.omp, this.now())
    entry.omp = result.state
    for (const event of result.events) this.emit(entry, event)
    entry.prompts?.update(this.stampedPrompts(entry))
    for (const event of result.internalEvents) {
      if (event.type === 'thread_claim') this.claim(entry, event)
      else this.settleRequest(entry, event)
    }
    this.storeToolImages(entry, result.blobs.map(blob => ({ itemId: blob.itemId, bytes: Buffer.from(blob.base64, 'base64') })))
    // A submitted ask form's answer to OMP's next request of it (`ompAskForm.ts`).
    this.write(entry, result.lines)
    let frame: unknown
    try { frame = JSON.parse(raw) } catch { return }
    const init = initLines(frame, entry.omp, randomUUID)
    entry.omp = init.state
    this.write(entry, init.lines)
    // Admitted once the start's own get_state has answered, so the start's snapshot carries the session's model.
    if (entry.omp.initialized && ![...entry.omp.commands.values()].some(command => command.type === 'get_state' && !command.awaited)) entry.admit()
  }
  private consumeClaudeQueue(entry: Entry, events: OmpEvent[], mainStarted: boolean): void {
    if (entry.turnActive || entry.queued === 0) return
    // A valid terminal result can be the only evidence of an output-free queued turn.
    const ended = events.some(event => event.type === 'status' && event.status === 'idle')
    if (!mainStarted && !ended) return
    entry.turnActive = true
    // The CLI's explicit result count already describes the queue after this turn.
    if (!events.some(event => event.type === 'queued')) this.emit(entry, { type: 'queued', count: entry.queued - 1 })
    if (!ended) this.emit(entry, { type: 'status', status: 'busy' })
  }
  private ingestAllowances(readings: readonly AllowanceReading[]): void {
    for (const reading of readings) {
      try {
        this.deps.allowances?.ingest(reading)
      } catch {
        this.deps.log?.('allowance reading was not recorded')
      }
    }
  }
  private claudeLine(entry: Entry, raw: string): void {
    const result = translateClaudeLine(raw, entry.claude, this.now())
    const mainStarted = result.state.activeMessages.get(null) !== entry.claude.activeMessages.get(null)
      || result.events.some(startsMainTurn)
    entry.claude = result.state
    this.consumeClaudeQueue(entry, result.events, mainStarted)
    for (const event of result.events) this.emit(entry, event)
    this.ingestAllowances(result.allowances)
    entry.prompts?.update(this.stampedPrompts(entry))
    for (const claim of result.internalEvents) this.claim(entry, claim)
    this.storeToolImages(entry, result.blobs.map(blob => ({ itemId: blob.itemId, bytes: Buffer.from(blob.base64, 'base64') })))
    if (entry.claude.initialized) entry.admit()
    else if (result.events.some(event => event.type === 'status' && event.status === 'failed')) {
      entry.rejectReady(new Error('The agent rejected protocol initialization.'))
    }
  }
  /**
   * Records what each running total adds to the thread's last one. A total before any turn of this process is a resumed
   * thread's history: only a base. A refused row leaves the base as it was, so the next total makes up for it.
   */
  private recordCodexUsage(entry: Entry, events: readonly CodexUsageEvent[]): void {
    for (const event of events) {
      const previous = entry.codexTotals.get(event.threadId)
      try {
        if (previous !== undefined || entry.codex.turnStarted) this.recordCodexDelta(entry, event, previous)
        entry.codexTotals.set(event.threadId, event.total)
      } catch {
        this.deps.log?.('codex usage was not recorded')
      }
    }
  }
  private recordCodexDelta({ chat, codex }: Entry, { threadId, turnId, total }: CodexUsageEvent, previous: UsageBreakdown | undefined): void {
    const delta = cumulativeDeltas(previous === undefined ? [total] : [previous, total]).at(-1)
    if (!delta?.total) return
    this.deps.usage?.record({
      ...usageFieldsOf(delta), at: this.now(), folder: chat.folder, chatId: chat.id, epicId: chat.epicId ?? null, runId: chat.runId ?? null,
      attemptId: null, ticketKey: null, cardId: chat.cardId ?? null, host: 'codex', source: 'chat_stream', model: codex.model,
      billing: 'unknown', dedupeKey: `codex:${threadId}:${turnId}:${total.total}`
    })
  }
  /**
   * Codex's replies and requests owed (`lines`) are written at once. The chat is admitted only once the `thread/start` or
   * `thread/resume` response gave the thread id, which is then the chat's stored session: a later start resumes it.
   */
  private codexLine(entry: Entry, raw: string): void {
    const result = translateCodexLine(raw, entry.codex, this.now())
    entry.codex = result.state
    this.settleCodexModels(entry)
    this.write(entry, result.lines)
    for (const event of result.events) this.emit(entry, event)
    this.ingestAllowances(result.allowances)
    this.recordCodexUsage(entry, result.internalEvents)
    entry.prompts?.update(this.stampedPrompts(entry))
    const { threadId } = entry.codex
    if (entry.codex.ready && threadId !== null && threadId !== entry.chat.sessionId) this.update(entry, { sessionId: threadId, sessionStarted: true })
    if (entry.codex.ready) { entry.admit(); return }
    const failed = result.events.find(event => event.type === 'status' && event.status === 'failed')
    if (failed?.type === 'status') entry.rejectReady(new Error(failed.detail ?? 'Codex refused to start the thread.'))
  }
  /**
   * agy's replies owed (`lines`) are written at once. Once `session/new` or `session/resume` answered, its session id is
   * the chat's stored session (a later start resumes it) and the chat's mode is applied; the start is admitted once no
   * `session/set_mode` awaits its answer. agy's sign-in refusal ends the process `signed_out` (`acpSignedOut`).
   */
  private acpLine(entry: Entry, raw: string): void {
    const wasReady = entry.acp.ready, wasTurn = entry.acp.turnActive
    const result = translateAcpLine(raw, entry.acp, this.now())
    entry.acp = result.state
    this.write(entry, result.lines)
    for (const event of result.events) this.emit(entry, event)
    if (entry.computer !== undefined) this.allowComputerTools(entry, result.events)
    entry.prompts?.update(this.stampedPrompts(entry))
    for (const claim of result.internalEvents) this.claim(entry, claim)
    this.storeToolImages(entry, result.blobs.map(blob => ({ itemId: blob.itemId, bytes: Buffer.from(blob.base64, 'base64') })))
    // A Stop whose turn ended and let a queued prompt start reports busy, never idle: its deadline is met all the same.
    if (wasTurn && result.events.some(isStatus('busy'))) this.clearInterrupt(entry)
    const signedOut = result.events.find(isStatus('signed_out'))
    if (signedOut) this.acpSignedOut(entry, signedOut.detail, wasReady)
    else if (entry.acp.ready) this.acpReady(entry, wasReady)
    else this.acpStartFailed(entry, result.events.find(isStatus('failed'))?.detail)
  }
  /**
   * Answers each request that just arrived and that desktop control already allows (`DesktopControl.allowsTool`), before it
   * is published as pending: the person sees only its record, which names desktop control as what decided it.
   */
  private allowComputerTools(entry: Entry, arrived: readonly OmpEvent[]): void {
    const { chat, generation } = entry
    for (const event of arrived) {
      if (event.type !== 'item' || event.item.kind !== 'approval_request') continue
      const promptId = event.item.requestId, rawInput = entry.acp.pending.get(promptId)?.rawInput
      if (this.deps.desktopAllowsTool?.({ folder: chat.folder, chatId: chat.id, generation, rawInput }) === true) this.allowForDesktopControl(entry, promptId)
    }
  }
  private allowForDesktopControl(entry: Entry, promptId: string): void {
    const encoded = encodeAcpCommand({ type: 'answer', promptId, optionId: 'allow_once' }, entry.acp, this.now())
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
    for (const event of encoded.events) {
      this.emit(entry, event.type === 'item' && event.item.kind === 'approval_decision' ? { ...event, item: { ...event.item, decidedBy: 'desktop_control' } } : event)
    }
  }
  private acpReady(entry: Entry, wasReady: boolean): void {
    const { sessionId } = entry.acp
    if (sessionId !== null && sessionId !== entry.chat.sessionId) this.update(entry, { sessionId, sessionStarted: true })
    if (!wasReady) { this.applyAcpMode(entry); this.applyAcpModel(entry) }
    if (![...entry.acp.sent.values()].some(sent => sent.method === 'session/set_mode')) entry.admit()
  }
  /** A start agy refused (any error but sign-in) fails; `detail` undefined: no failure yet. */
  private acpStartFailed(entry: Entry, detail: string | undefined): void {
    if (detail !== undefined) entry.rejectReady(new Error(detail))
  }
  /**
   * The chat's mode once the session answers: `session/set_mode` only when it differs from the session's own and the
   * session offers it. Otherwise (or when agy refuses it) the session keeps its own mode, which the snapshot reports.
   */
  private applyAcpMode(entry: Entry): void {
    const wanted = entry.acpMode
    if (wanted === null || entry.acp.mode === wanted || !entry.acp.modes.includes(wanted)) return
    const encoded = encodeAcpCommand({ type: 'set_mode', modeId: wanted }, entry.acp, this.now())
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
  }
  /**
   * The chat's stored model and effort once the session answers: `session/set_model` with them, so a restarted process (or
   * a resumed session, which agy may start on its own default) runs on the choice the chat made. A chat with no stored
   * model, or one the session's catalog does not list, sends nothing.
   */
  private applyAcpModel(entry: Entry): void {
    const { model, thinking } = entry.chat
    if (model === null) return
    const encoded = encodeAcpCommand({ type: 'set_model', modelId: model, ...(thinking === null ? {} : { effort: thinking }) }, entry.acp, this.now())
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
  }
  /**
   * agy refused for sign-in (-32000): its process ends with the chat `signed_out` (`exitStatus`) and its run is paused
   * (`pauseIfSignedOut`). A start is admitted, so `runStart` ends the process and answers its snapshot.
   */
  private acpSignedOut(entry: Entry, detail: string | undefined, started: boolean): void {
    entry.signedOut = { detail }
    if (!started) { entry.admit(); return }
    void this.stopEntry(entry).catch(() => undefined) // stopEntry publishes a failed shutdown.
  }
  /**
   * Keeps each tool image (a tool result's, or a desktop-control screenshot) in the chat's image store, in arrival
   * order, then upserts its tool_call item (as last shown) with the image. Bytes the store refuses are dropped, and the
   * item notes it.
   */
  private storeToolImages(entry: Entry, images: readonly ToolImageBytes[]): void {
    if (!images.length) return
    const ref = imagesRef(entry.chat)
    entry.imageWork = this.tracked((entry.imageWork ?? Promise.resolve()).then(async () => {
      const touched = new Set<string>()
      for (const image of images) {
        const held = entry.toolImages.get(image.itemId) ?? { images: [], invalid: false }
        entry.toolImages.set(image.itemId, held)
        touched.add(image.itemId)
        if (held.images.length >= IMAGES_PER_ITEM) continue
        try { held.images.push(await this.deps.chatImages.putToolImage(ref, image.bytes)) }
        catch { held.invalid = true }
      }
      if (this.deleting.has(entry.chat.id) || this.deps.store.getChat(entry.chat) === null) return
      for (const id of touched) {
        const item = entry.toolCalls.get(id)
        if (item) this.emit(entry, { type: 'item', item })
      }
    }).catch(() => undefined))
  }
  private line(entry: Entry, raw: string): void {
    if (entry.cancelled || entry.ending) return
    // Any stdout line ends the silent span; one is started again below while the chat stays due.
    this.resetStall(entry)
    try {
      this.translate(entry, raw)
      // Internal translator events contain authority. They never enter emit/store/IPC.
    } catch (error) {
      this.emit(entry, { type: 'status', status: 'failed', detail: message(error) })
      void this.stopEntry(entry).catch(() => undefined) // stopEntry publishes a failed shutdown.
    }
    this.watchStall(entry)
  }
  /** One stdout line through the entry's translator; OMP and Claude report their session id in their state. */
  private translate(entry: Entry, raw: string): void {
    if (entry.protocol === 'codex') { this.codexLine(entry, raw); return }
    if (entry.protocol === 'antigravity') { this.acpLine(entry, raw); return }
    if (entry.protocol === 'omp') this.ompLine(entry, raw)
    else this.claudeLine(entry, raw)
    const state = entry.protocol === 'omp' ? entry.omp : entry.claude
    if (state.sessionId && state.sessionId !== entry.chat.sessionId) this.update(entry, { sessionId: state.sessionId, sessionStarted: true })
  }
  /** Ends the silent span: a stdout line, a non-busy status, a pending prompt, exit or stop. */
  private resetStall(entry: Entry): void {
    clearTimeout(entry.stallTimer)
    entry.stallTimer = undefined
    entry.stallReported = false
  }
  /** A run's Magos chat (orchestrator with a run), running, busy and with no prompt waiting on the person. */
  private stallDue(entry: Entry): boolean {
    const { chat } = entry
    return chat.role === 'orchestrator' && chat.runId !== undefined && entry.status === 'busy'
      && !entry.prompts?.snapshot() && !entry.cancelled && !entry.ending
  }
  /**
   * Starts a silent span when the chat is due and no span is running or reported; ends it otherwise. The timer never
   * holds the process open.
   */
  private watchStall(entry: Entry): void {
    const { chat } = entry, onAttention = this.deps.onAttention
    if (onAttention === undefined || !this.stallDue(entry)) { this.resetStall(entry); return }
    if (entry.stallTimer || entry.stallReported) return
    const since = Date.now()
    entry.stallTimer = setTimeout(() => {
      entry.stallTimer = undefined
      entry.stallReported = true
      try { onAttention({ kind: 'run_stalled', ref: { folder: chat.folder, id: chat.id }, silentMs: Date.now() - since }) }
      catch { /* A notifier failure never reaches the session. */ }
    }, STALL_NOTIFY_MS)
    entry.stallTimer.unref()
  }
  private watch(entry: Entry): void {
    const every = this.deps.timers?.repeat ?? repeat
    const release = this.deps.keepAwake?.() ?? (() => undefined)
    const stopFolder = every(() => {
      try { this.assertFolder(entry) } catch (error) {
        this.emit(entry, { type: 'status', status: 'failed', detail: message(error) })
        void this.stopEntry(entry).catch(() => undefined) // stopEntry publishes a failed shutdown.
      }
    }, 60_000)
    const stopRenew = every(() => {
      void this.tracked(Promise.all(entry.grantIds.map(id => this.deps.renewChatGrant(id))))
    }, 3_600_000)
    entry.release = () => { stopFolder(); stopRenew(); release() }
  }
  /**
   * A tooling repair chat's launch check, the terminal's (`verifiedStartDirectory`): its live caller guard answers the
   * code checkout it runs in, and without one the start is refused with the guard's own text before anything launches.
   * Undefined for every other chat.
   */
  private async repairCheckout(entry: Entry): Promise<string | undefined> {
    const { chat } = entry
    if (chat.repairIncidentId === undefined) return undefined
    const verify = this.deps.assertRecoveryLaunch
    if (verify === undefined) throw new Error('Repair startup authority is unavailable.')
    const checkout = await this.step(entry, Promise.resolve(verify(chat)))
    if (typeof checkout !== 'string') throw new Error('The repair checkout is unavailable.')
    return checkout
  }
  private async startFiles(entry: Entry, folder: string, reach: ReachTarget[] | undefined, repairCheckout: string | undefined): Promise<TerminalFiles> {
    const { chat } = entry, { deps } = this
    const cli = deps.cliFor(reach === undefined ? folder : null)
    const gamedev = reach === undefined ? await this.step(entry, deps.gamedevFor(folder)) : undefined
    // A cult member starts only with the rules its launcher wrote in its own agent folder (`cultMemberHost.ts`): a missing file fails the start.
    const cultRules = chat.cultRunId === undefined ? {} : { cultRules: await this.step(entry, readCultRules(deps.userData, chat.id, entry.protocol === 'antigravity' ? 'antigravity' : 'omp')) }
    const paths = await this.step(entry, writeTerminalFiles({ userData: deps.userData, chatId: chat.id, platform: deps.platform,
      folder, cli, role: chat.role, allowSave: chat.allowSave, orchestratesRun: chat.runId !== undefined,
      nameFirstPrompt: chat.titleStatus === 'pending', skitariiMail: launchHasMailbox(entry.protocol, chat.folder, reach), mcpBridge: entry.protocol === 'antigravity' && reach === undefined,
      transferEpicId: chat.transferEpicId, cardId: chat.cardId, conversation: chat.conversation, gamedev, reach, ...cultRules, ...hostSessionsKindOf(entry.protocol) }))
    // The chat's session manifest is there before its agent runs; a child's start also lists it with its parent.
    await this.step(entry, this.refreshHostSessions(entry))
    if (entry.protocol === 'claude') return { ...paths, claudeSettings: await this.step(entry, writeClaudeSettings({
      userData: deps.userData, chatId: chat.id, platform: deps.platform, folder, cli, repairCheckout, home: homedir(), tmp: tmpdir(),
      ...(reach === undefined ? {} : { projectless: true as const }) })) }
    // Codex and Antigravity need no settings or extension files: Codex's containment is on argv, and both take their
    // instructions over the protocol.
    if (entry.protocol === 'codex' || entry.protocol === 'antigravity') return paths
    return { ...paths, omp: { ...await this.step(entry, this.ompOverlay(entry)), extension: deps.ompExtension } }
  }
  /** Only a desktop-control launch writes the computer-use overlay; every other start rewrites the default one. */
  private ompOverlay({ chat, computer }: Entry): Promise<OmpFiles> {
    const omp = ompComputer(computer)
    return omp ? omp.writeOverlay(chat.role) : writeOmpFiles(this.deps.userData, chat.id, { fresh: false, role: chat.role })
  }
  private async issue(entry: Entry, agent: AgentView, cwd: string, reach: ReachTarget[] | undefined) {
    const { chat } = entry, { deps } = this
    // A cult Magos stays out of the run-ownership Save exception, as on the terminal path (`GrantOptions.runSave`).
    const grant = { role: chat.role, allowSave: chat.allowSave, label: `${agent.displayName} · ${chat.title}`.slice(0, 120),
      ...(chat.cultRunId === undefined ? {} : { cultMember: true }), ...(chat.cultRole === 'magos' ? { runSave: false } : {}) }
    const identity = { ...mailboxChat(chat), kind: agent.kind }
    const issuing = reach === undefined
      ? deps.issueChatCli(cwd, grant, identity).then(value => ({ cli: value.cli, grantIds: [value.grantId], endpointId: value.endpointId }))
      : (reach.length ? deps.issueReachCli(reach, grant, chat.folder ?? undefined, chat.folder === null ? undefined : identity)
        : Promise.resolve({ cli: deps.cliFor(null), grantIds: [] })).then(value => ({ ...value, endpointId: null }))
    const issued = issuing.then(async value => {
      if (entry.cancelled || this.closing) { await this.revoke(value.grantIds); throw new Error('The chat start was cancelled.') }
      entry.grantIds = value.grantIds
      return value
    })
    // Untracking a world member waits for start: let a late issue finish revoking before its workspace is closed.
    return entry.worldMembers?.length ? issued : this.step(entry, issued)
  }
  /**
   * Writes the launch's descriptor by the terminal's rule (`writeLaunchDmClient`) once its grant is issued and before the
   * spawn, naming `generation`, which its grants are then bound to. A start cancelled meanwhile removes it again.
   */
  private async withDmClient(entry: Entry, paths: TerminalFiles, input: {
    cwd: string; reach: ReachTarget[] | undefined; generation: string; issued: { cli: DarkMechanicusCli; endpointId: string | null }
  }): Promise<TerminalFiles> {
    const { chat } = entry, { deps } = this
    if (paths.omp === undefined && entry.protocol !== 'antigravity') return paths
    const dmClient = await this.step(entry, writeLaunchDmClient({
      userData: deps.userData, platform: deps.platform, kind: entry.protocol, chatId: chat.id, chatFolder: chat.folder, folder: input.cwd,
      generation: input.generation, cli: input.issued.cli, endpointId: input.issued.endpointId, reach: input.reach,
      ...(chat.cultRole === undefined ? {} : { cultRole: chat.cultRole }),
      ...(chat.parentChatId === undefined ? {} : { parentChatId: chat.parentChatId }),
      ...(entry.computer === undefined ? {} : { computer: true })
    }).then(async path => {
      if (path !== null && (entry.cancelled || this.closing)) { await removeDmClientDescriptor(path); throw new Error('The chat start was cancelled.') }
      if (path !== null) entry.dmClient = path
      return path
    }))
    if (dmClient === null) return paths
    if (entry.protocol === 'antigravity') entry.globalBridge = deps.nativeBridge !== undefined && await this.step(entry, deps.nativeBridge.registered())
    // An Antigravity launch's descriptor is its chat bridge's (`agentChatLaunch.ts`); an OMP launch's, its mail client's.
    return paths.omp === undefined ? { ...paths, antigravity: { dmClient } } : { ...paths, omp: { ...paths.omp, dmClient } }
  }
  private launch(entry: Entry, input: {
    agent: AgentView; folder: string; repairCheckout: string | undefined; reach: ReachTarget[] | undefined
    paths: TerminalFiles; grant: DarkMechanicusCli; firstMessage?: string
  }): AgentChatLaunchSpec {
    const { agent, folder, repairCheckout, reach, paths, grant, firstMessage } = input
    const { chat } = entry, { deps } = this
    const found = paths.omp ? ompSessionId(paths.omp.sessionDir) : null
    const sessionStarted = this.sessionStarted(chat, agent, found, repairCheckout ?? folder)
    return agentChatLaunch({ chat: { ...chat, sessionId: found ?? chat.sessionId, sessionStarted, kickoffSent: chat.kickoffSent === true },
      agent, folder, grant, paths, platform: deps.platform, env: deps.env,
      newSessionId: deps.newSessionId ?? randomUUID, kickoff: firstMessage ?? null, reach, ...(repairCheckout === undefined ? {} : { repairCheckout }), ...(entry.globalBridge === true ? { globalBridge: true as const } : {}),
      // Only an OMP desktop-control launch has one: its TEMP and TMP name the computer folder its overlay writer made.
      computer: ompComputer(entry.computer), computerServer: antigravityComputer(entry.computer)?.serverName })
  }
  /**
   * Whether the launch resumes: OMP when its session directory holds a session; Codex and Antigravity once a session id
   * is stored (that id is what a later launch resumes); Claude when its stored session's file exists in `cwd`.
   */
  private sessionStarted(chat: ChatRecord, agent: AgentView, found: string | null, cwd: string): boolean {
    if (agent.kind === 'omp') return found !== null
    if (agent.kind === 'codex' || agent.kind === 'antigravity') return chat.sessionId !== null
    return chat.sessionId !== null && claudeSessionExists({ env: this.deps.env, platform: this.deps.platform, folder: cwd, sessionId: chat.sessionId })
  }
  private spawn(entry: Entry, spec: AgentChatLaunchSpec): void {
    entry.todos.clear()
    const child = (this.deps.startProcess ?? startAgentProcess)(spec)
    entry.process = child
    child.onLine(raw => this.line(entry, raw))
    child.onExit(exit => { void this.ended(entry, exit) })
    this.watch(entry)
    if (entry.protocol === 'claude') {
      const init = claudeInitLines(entry.claude, randomUUID())
      entry.claude = init.state
      this.write(entry, init.lines)
    } else if (entry.protocol === 'codex') {
      if (!spec.codexThread) throw new Error('The Codex launch has no thread parameters.')
      const init = codexInitLines(entry.codex, { clientVersion: this.deps.appVersion, thread: spec.codexThread })
      entry.codex = init.state
      this.write(entry, init.lines)
    } else if (entry.protocol === 'antigravity') this.startAcp(entry, spec)
  }
  /** `initialize`, then on its answer `session/new` or `session/resume`; the chat's mode waits for the session's answer. */
  private startAcp(entry: Entry, spec: AgentChatLaunchSpec): void {
    if (!spec.acpSession) throw new Error('The Antigravity launch has no session parameters.')
    const { mode, ...session } = spec.acpSession
    // Unattended is agy's skip-permissions flag on argv; its session keeps agy's default mode.
    entry.acpMode = mode === 'unattended' ? 'default' : mode
    const init = acpInitLines(entry.acp, { clientVersion: this.deps.appVersion, agent: entry.chat.agent, session })
    entry.acp = init.state
    this.write(entry, init.lines)
  }
  private firstTurn(entry: Entry, firstMessage?: string): void {
    const { chat } = entry
    if (chat.kickoffSent || chat.firstPromptDelivery === 'uncertain' || chat.firstPromptDelivery === 'submitted') return
    // Only its supervisor delivers a cult member's kickoff (`cultMemberHost.ts`): any other start of the chat (the Cult
    // page's view of an ended run, a person's message) never sends its stored first prompt, which would brief it as if
    // its run were live.
    const text = chat.cultRunId === undefined ? firstMessage ?? chat.firstPrompt : firstMessage
    if (text === undefined) return
    if (chat.firstPrompt !== undefined) this.update(entry, { firstPromptDelivery: 'uncertain' })
    this.writeTurn(entry, text)
    this.update(entry, { kickoffSent: true, ...(chat.firstPrompt === undefined ? {} : { firstPromptDelivery: 'submitted' }) })
  }
  private encodeTurn(entry: Entry, text: string, turn: readonly TurnImage[]) {
    const sent = turn.length ? { images: [...turn] } : {}
    return entry.protocol === 'claude'
      ? encodeClaudeCommand({ type: 'send', text, uuid: randomUUID(), ...sent }, entry.claude, this.now())
      : encodeOmpCommand({ type: 'send', text, id: randomUUID(), ...sent }, entry.omp, this.now())
  }
  /** `wire`: what the agent is sent, when it differs from the person's `text` (a host move's handoff and then the text). */
  private writeTurn(entry: Entry, text: string, images: TurnImages = { refs: [], turn: [], paths: [] }, wire = text): void {
    if (entry.protocol === 'codex') this.writeCodexTurn(entry, text, images)
    else if (entry.protocol === 'antigravity') this.writeAcpTurn(entry, text, images, wire)
    else this.writeCliTurn(entry, text, images, wire)
  }
  /** An OMP or Claude turn: sent at once, and counted as queued while a turn runs or others wait (Claude reports its queue by its output). */
  private writeCliTurn(entry: Entry, text: string, images: TurnImages, wire: string): void {
    const queued = entry.turnActive || entry.queued > 0
    const encoded = this.encodeTurn(entry, wire, images.turn)
    if (!encoded.lines.length) throw new Error('The agent did not initialize its input protocol.')
    this.write(entry, encoded.lines)
    this.keepState(entry, encoded.state)
    if (!queued) entry.turnActive = true
    for (const event of encoded.events) this.emit(entry, withSentImages(event, images.refs, text))
    if (entry.protocol === 'claude' && queued) this.emit(entry, { type: 'queued', count: entry.queued + 1 })
    if (entry.status !== 'busy') this.emit(entry, { type: 'status', status: 'busy' })
  }
  /**
   * Idle: the turn's `turn/start`. Busy: a `turn/steer` of the running turn (`expectedTurnId`), or, before its id is
   * known, queued; a steer Codex refuses is queued by the translator and sent after `turn/completed`.
   */
  private writeCodexTurn(entry: Entry, text: string, images: TurnImages): void {
    const encoded = encodeCodexCommand({ type: 'send', id: `user:${randomUUID()}`, text, ...(images.paths.length ? { images: images.paths.map(path => ({ path })) } : {}) },
      entry.codex, this.now())
    if (!encoded.events.length) throw new Error('The agent did not initialize its input protocol.')
    this.write(entry, encoded.lines)
    entry.codex = encoded.state
    for (const event of encoded.events) this.emit(entry, withSentImages(event, images.refs, text))
  }
  /**
   * Idle: the turn's `session/prompt`. Busy: queued by the translator and sent once the running turn ends, with `queued`
   * counting it (decision D3: what agy does with a prompt mid-turn is unverified, so none is sent). The turn's
   * user_message is stored at once, naming its images; their bytes go only to agy.
   */
  private writeAcpTurn(entry: Entry, text: string, images: TurnImages, wire: string): void {
    const id = `${entry.acp.namespace}user:${randomUUID()}`
    const encoded = encodeAcpCommand({ type: 'send', id, text: wire, ...(images.turn.length ? { images: images.turn } : {}) }, entry.acp, this.now())
    if (!encoded.events.length) throw new DomainError('invalid_input', 'There is nothing to send.')
    this.write(entry, encoded.lines)
    entry.acp = encoded.state
    this.emit(entry, withSentImages({ type: 'item', item: { kind: 'user_message', id, at: this.now(), text } }, images.refs, text))
    for (const event of encoded.events) this.emit(entry, event)
  }
  private async bind(entry: Entry, generation: string): Promise<void> {
    const { chat } = entry
    for (const id of entry.grantIds) await this.step(entry, Promise.resolve(this.deps.bindChatGrant?.(id, {
      folder: chat.folder, chatId: chat.id, generation, runId: chat.runId, cardId: chat.cardId
    })))
  }
  /** What acts on the desktop runs before the agent that asks it to; a stop ends the wait. */
  private async helperReady(entry: Entry): Promise<void> {
    if (entry.computer !== undefined && 'helperReady' in entry.computer) await this.step(entry, entry.computer.helperReady)
    this.assertCurrent(entry)
  }
  private async runStart(entry: Entry, firstMessage?: string): Promise<StartResult> {
    const { chat } = entry, { deps } = this
    const found = deps.agentFor(chat.agent)
    const gui = GUI_PROTOCOL_KINDS.find(kind => kind === found?.kind)
    if (!found || gui === undefined) throw new Error('This chat has no GUI-capable agent.')
    // Resolved before the sign-in check, so the check and the launch run the program installed now (`currentCodexPath`).
    const executablePath = deps.currentCodexPath === undefined ? found.executablePath : await this.step(entry, deps.currentCodexPath(found))
    const agent = { ...found, kind: gui, executablePath }
    entry.protocol = agent.kind
    entry.prompts = new PendingPrompts({
      publish: prompt => this.pushPending(chat, prompt),
      ...(deps.arbitrate ? { arbitrate: prompt => this.childGate(entry.chat, deps.arbitrate!({ ref: { folder: chat.folder, id: chat.parentChatId ?? chat.id }, chat: entry.chat, agent, prompt,
        // OMP and Codex prompts carry no translator-clipped input record: count them as clipped (neither is arbitrated: `arbitrationRules`).
        inputClipped: entry.protocol === 'claude' ? claudeInputClipped(entry.claude, prompt.id) : true })) } : {}),
      answer: (prompt, verdict) => this.answerEntry(entry, { promptId: prompt.id, optionId: verdict.decision }, { decidedBy: 'magos', reason: verdict.reason }),
      changed: () => { this.pushAttention(entry); this.watchStall(entry) }
    })
    const auth = await this.step(entry, deps.checkAuth(agent.kind, agent.executablePath))
    if (auth.state === 'signed_out') {
      this.emit(entry, { type: 'status', status: 'signed_out', detail: auth.reason })
      return this.snapshot(chat)
    }
    this.assertCurrent(entry)
    const { folder, reach } = this.launchLocation(entry)
    // A repair chat runs in the code checkout its guard answers; its grant, files and descriptor stay on its folder.
    const repairCheckout = await this.repairCheckout(entry)
    this.assertCurrent(entry)
    await this.helperReady(entry)
    // The launch generation, minted before any file: its descriptor and every grant binding name it.
    const generation = entry.generation = randomUUID()
    const files = await this.startFiles(entry, folder, reach, repairCheckout)
    this.assertCurrent(entry)
    const issued = await this.issue(entry, agent, folder, reach)
    this.assertCurrent(entry)
    const paths = await this.withDmClient(entry, files, { cwd: folder, reach, generation, issued })
    this.assertCurrent(entry)
    if (await this.repairCheckout(entry) !== repairCheckout) throw new Error('The repair checkout changed before launch.')
    this.assertCurrent(entry)
    const spec = this.launch(entry, { agent, folder, repairCheckout, reach, paths, grant: issued.cli, firstMessage })
    this.update(entry, { grantIds: issued.grantIds, sessionId: spec.sessionId })
    this.assertCurrent(entry)
    this.spawn(entry, spec)
    await this.bind(entry, generation)
    await this.step(entry, entry.ready)
    if (entry.signedOut !== undefined) return this.endSignedOut(entry)
    this.assertCurrent(entry)
    if (entry.ending) await entry.ending
    else this.launched(entry, firstMessage)
    return this.snapshot(chat)
  }
  /** A start agy refused for sign-in: its process is ended and its grant revoked, and the chat stays `signed_out`. */
  private async endSignedOut(entry: Entry): Promise<StartResult> {
    await this.stopEntry(entry)
    return this.snapshot(entry.chat)
  }
  /** The started launch's first turn, then its `onLaunch` listeners. */
  private launched(entry: Entry, firstMessage?: string): void {
    this.firstTurn(entry, firstMessage)
    this.tell(this.launchListeners, entry.chat.id)
  }
  /** A listener that throws never stands in the way of the exit, launch or turn end it is told of. */
  private tell<T>(listeners: ReadonlySet<(told: T) => void>, told: T): void {
    for (const listener of listeners) {
      try { listener(told) } catch { /* A listener's failure is its own. */ }
    }
  }
  /** Tells the turn-end listeners of a Claude or OMP chat; a Codex or Antigravity turn end is never told. */
  private turnEnded(entry: Entry): void {
    if (entry.protocol === 'claude' || entry.protocol === 'omp') this.tell(this.turnListeners, entry.chat)
  }
  /** A desktop-control launch is the chat's own fresh launch on its own host: never one already starting or running. */
  private assertComputerLaunch(chat: ChatRecord, computer: ComputerLaunch | undefined, reserved: Entry | undefined, previous: Entry | undefined): void {
    if (computer === undefined) return
    if (this.deps.agentFor(chat.agent)?.kind !== ('tempDir' in computer ? 'omp' : 'antigravity')) {
      throw new DomainError('unsupported_agent', 'Desktop control is for Skitarii and Antigravity chats only.')
    }
    if (reserved !== undefined || (previous?.process !== undefined && !previous.ending && !previous.cancelled)) {
      throw new DomainError('busy', 'The chat is already starting or running.')
    }
  }
  start(ref: ChatRef, options: { firstMessage?: string; computer?: ComputerLaunch } = {}): Promise<StartResult> {
    return this.begin(ref, options, false)
  }
  /** `start`, or with `moving` the host move's own start, which the move's hold on the chat lets through. */
  private async begin(ref: ChatRef, options: { firstMessage?: string; computer?: ComputerLaunch }, moving: boolean): Promise<StartResult> {
    const chat = this.chatFor(ref)
    this.assertGuiCapable(chat)
    this.assertParentLive(chat)
    if (this.deps.terminalLive(chat)) return { code: 'busy_elsewhere' }
    this.assertOpen(chat, moving)
    const reserved = this.startingEntries.get(chat.id)
    const previous = this.entries.get(chat.id)
    this.assertComputerLaunch(chat, options.computer, reserved, previous)
    if (reserved?.starting) return reserved.starting
    if (previous?.process && !previous.ending && !previous.cancelled) return this.snapshot(chat)
    const entry = newEntry(chat, previous)
    entry.moving = moving
    entry.computer = options.computer
    this.startingEntries.set(chat.id, entry)
    // Reserve before yielding or publishing, but retain the old owner until its cleanup completes.
    entry.starting = this.beginStart(entry, previous, options.firstMessage).finally(() => {
      this.startingEntries.delete(chat.id)
      entry.starting = undefined
      // A move's start is let through only while it starts; the running entry is held to the chat's other rules.
      entry.moving = false
      this.tellTransfer(chat.id)
    })
    this.emit(entry, { type: 'status', status: 'starting' })
    return entry.starting
  }
  private async beginStart(entry: Entry, previous: Entry | undefined, firstMessage?: string): Promise<StartResult> {
    // Ensure start() installs the shared promise before auth, callbacks or notifications can re-enter.
    await Promise.resolve()
    try {
      if (previous?.cleanup) await this.step(entry, this.awaitCleanup(previous))
      this.assertCurrent(entry)
      entry.chat = this.chatFor(entry.chat)
      const world = entry.chat.folder
      if (world !== null && hasForgeManifest(world)) entry.worldMembers = forgeReachFolders(world, this.deps.reachFolders())
      this.entries.set(entry.chat.id, entry)
      // Seed stored identities and bound attempts' ticket lookups before the process can report threads.
      this.callsigns(entry)
      return await this.runStart(entry, firstMessage)
    } catch (error) {
      await this.stopEntry(entry)
      this.emit(entry, { type: 'status', status: 'failed', detail: message(error) })
      return { ...this.snapshot(entry.chat), status: 'failed' }
    }
  }
  /**
   * The staged images of this chat that `imageIds` name, measured and base64-encoded, with the path each is kept at (a
   * Codex turn names its images by path); any other id is `invalid_input`.
   */
  private async turnImages(chat: ChatRecord, imageIds: readonly string[]): Promise<TurnImages> {
    const refs: ChatImageRef[] = [], turn: TurnImage[] = [], paths: string[] = []
    for (const id of imageIds) {
      const stored = await this.deps.chatImages.read(imagesRef(chat), id)
      const path = this.deps.chatImages.path(imagesRef(chat), id)
      if (stored === null || path === null || stored.mime === 'image/webp') throw new DomainError('invalid_input', 'An image is not staged for this chat.')
      const measured = inspectImageBytes(stored.bytes)
      refs.push({ id, mime: measured.mime, width: measured.width, height: measured.height, bytes: stored.bytes.byteLength })
      turn.push({ mime: measured.mime, base64: Buffer.from(stored.bytes.buffer, stored.bytes.byteOffset, stored.bytes.byteLength).toString('base64') })
      paths.push(path)
    }
    return { refs, turn, paths }
  }
  async send(ref: ChatRef, input: { text: string; imageIds?: readonly string[] }): Promise<void> {
    // Checked before the chat starts: a refused id writes nothing to the agent and stores nothing.
    const images = await this.turnImages(this.chatFor(ref), input.imageIds ?? [])
    const result = await this.start(ref)
    if ('code' in result) throw new Error('The chat is running in a terminal.')
    const entry = this.entries.get(this.chatFor(ref).id)
    if (!entry?.process || entry.ending || entry.cancelled) throw new Error('The agent is not running.')
    this.assertCurrent(entry)
    const handoff = this.handoff(this.chatFor(ref))
    const wire = handoff?.text ? [handoff.text, input.text].filter(Boolean).join('\n\n') : input.text
    this.writeTurn(entry, input.text, images, wire)
    if (handoff === null) return
    // The turn reached the host: it has now seen the transcript through this message.
    const seen = this.chatFor(ref)
    this.saveRecord(seen, { hostSessions: this.withHostSeen(seen) })
  }
  /**
   * What the chat's current host has not seen, as the handoff its next turn starts with (`handoffAfter`): nothing (null)
   * for a chat that never moved, or once its host has seen everything up to its arrival (`host_change` to it).
   */
  private handoff(chat: ChatRecord): { text: string | null } | null {
    if (chat.hostSessions === undefined) return null
    const items = this.deps.store.readTranscript(chat)?.items ?? []
    const arrival = lastArrival(items, chat.agent)
    if (arrival === null) return null
    const fromLabel = this.deps.agentFor(arrival.item.from)?.displayName ?? arrival.item.from
    return handoffAfter(items, arrival.index, chat.hostSessions[chat.agent], { sessionId: chat.sessionId, fromLabel })
  }
  /** The chat's `hostSessions` with its current host's entry as of now: its session, model and the last item it has seen. */
  private withHostSeen(chat: ChatRecord): NonNullable<ChatRecord['hostSessions']> {
    const last = this.deps.store.readTranscript(chat)?.items.at(-1)
    return { ...chat.hostSessions, [chat.agent]: { sessionId: chat.sessionId, ...(chat.sessionStarted === undefined ? {} : { sessionStarted: chat.sessionStarted }),
      model: chat.model, thinking: chat.thinking ?? null, ...(last === undefined ? {} : { seenThroughItemId: last.id }) } }
  }
  /** Writes the record outside a launch's own updates, keeping a live entry's copy current. */
  private saveRecord(chat: ChatRecord, patch: Parameters<ChatStore['updateChat']>[1]): ChatRecord {
    const updated = this.deps.store.updateChat(chat, mask(patch))
    const entry = this.entries.get(chat.id)
    if (entry) entry.chat = updated
    this.deps.onChatChanged?.(updated)
    return updated
  }
  async stageImage(ref: ChatRef, bytes: Uint8Array): Promise<ChatImageRef> {
    return this.deps.chatImages.put(imagesRef(this.chatFor(ref)), bytes)
  }
  async answer(ref: ChatRef, input: AgentChatAnswer): Promise<void> {
    const entry = this.entries.get(this.chatFor(ref).id)
    if (!entry) throw new DomainError('stale_prompt', 'This prompt is no longer pending.')
    // Renderer callers cannot supply decision provenance.
    this.answerEntry(this.promptHolder(entry, input.promptId), input, { decidedBy: 'person' })
  }
  /** The entry holding the prompt: the chat's own, else that of the summoned child it is listed for (`childAttention`). */
  private promptHolder(entry: Entry, promptId: string): Entry {
    const holds = (candidate: Entry) => candidate.prompts?.queue().some(prompt => prompt.id === promptId) === true
    return holds(entry) ? entry : this.childrenOf(entry).find(holds) ?? entry
  }
  /** A summoned child runs only while its parent's process does: nothing starts it again once its parent has ended. */
  private assertParentLive(chat: ChatRecord): void {
    if (chat.parentChatId === undefined) return
    const parent = this.running(chat.parentChatId)
    if (parent === null || parent.cancelled) throw new DomainError('invalid_state', 'The chat that summoned this agent is no longer running.')
  }
  /** A child's prompt awaiting the person names its thread and callsign in its parent, where the notification lands. */
  private childGate(chat: ChatRecord, gate: ArbitrationGate): ArbitrationGate {
    const parentId = chat.parentChatId
    if (parentId === undefined) return gate
    const threadId = childThreadId(chat.id)
    return { ...gate, awaitingPerson: prompt => gate.awaitingPerson({ ...prompt, threadId, callsign: this.childCallsign(parentId, chat.id) }) }
  }
  private answerEntry(entry: Entry, input: AgentChatAnswer,
    provenance: { decidedBy: 'person' } | { decidedBy: 'magos'; reason: string }): void {
    if (!entry.process || entry.cancelled || entry.ending || !entry.prompts || this.entries.get(entry.chat.id) !== entry)
      throw new DomainError('stale_prompt', 'This prompt is no longer pending.')
    this.assertCurrent(entry)
    entry.prompts.answer(input.promptId, () => {
      const encoded = this.encodeAnswer(entry, input)
      if (!encoded.events.some(event => event.type === 'item' && event.item.kind === 'approval_decision'))
        throw new DomainError('invalid_input', 'Choose an offered option and provide a valid answer.')
      this.write(entry, encoded.lines)
      this.keepState(entry, encoded.state)
      for (const event of encoded.events) {
        if (event.type === 'item' && event.item.kind === 'approval_decision') {
          this.emit(entry, { ...event, item: { ...event.item, ...provenance } })
        } else this.emit(entry, event)
      }
      return this.stampedPrompts(entry)
    })
  }
  private encodeAnswer(entry: Entry, input: AgentChatAnswer) {
    if (entry.protocol === 'claude') return encodeClaudeCommand({ type: 'answer', ...input }, entry.claude, this.now())
    if (entry.protocol === 'codex') return encodeCodexCommand({ type: 'answer', ...input }, entry.codex, this.now())
    if (entry.protocol === 'antigravity') return encodeAcpCommand({ type: 'answer', ...input }, entry.acp, this.now())
    return encodeOmpCommand({ type: 'answer', id: randomUUID(), ...input }, entry.omp, this.now())
  }
  /** Keeps an encoded command's state as the entry's protocol state. */
  private keepState(entry: Entry, state: ClaudeProtocolState | OmpState | CodexProtocolState | AcpProtocolState): void {
    if (entry.protocol === 'claude') entry.claude = state as ClaudeProtocolState
    else if (entry.protocol === 'codex') entry.codex = state as CodexProtocolState
    else if (entry.protocol === 'antigravity') entry.acp = state as AcpProtocolState
    else entry.omp = state as OmpState
  }
  private encodeInterrupt(entry: Entry) {
    if (entry.protocol === 'claude') return encodeClaudeCommand({ type: 'interrupt', requestId: randomUUID() }, entry.claude, this.now())
    // Codex: `turn/interrupt` with the active turn id, or held until `turn/started` gives it.
    if (entry.protocol === 'codex') return encodeCodexCommand({ type: 'interrupt' }, entry.codex, this.now())
    // Antigravity: every held request answered cancelled, then `session/cancel` when a turn runs.
    if (entry.protocol === 'antigravity') return encodeAcpCommand({ type: 'interrupt' }, entry.acp, this.now())
    return encodeOmpCommand({ type: 'interrupt', id: randomUUID() }, entry.omp, this.now())
  }
  private clearInterrupt(entry: Entry): void {
    clearTimeout(entry.interruptTimer)
    entry.interruptTimer = undefined
  }
  async interrupt(ref: ChatRef): Promise<void> {
    const chat = this.chatFor(ref)
    this.assertOpen(chat)
    const entry = this.entries.get(chat.id)
    if (!entry?.process || entry.cancelled || entry.ending || !entry.turnActive || entry.interruptTimer) return
    this.assertCurrent(entry)
    const encoded = this.encodeInterrupt(entry)
    this.write(entry, encoded.lines)
    this.keepState(entry, encoded.state)
    // An ACP Stop answers its held requests cancelled: those decisions are recorded and the prompts withdrawn now.
    if (entry.protocol === 'antigravity') this.withdrawAnswered(entry, encoded.events)
    entry.interruptTimer = setTimeout(() => {
      entry.interruptFailure = 'The agent did not end its turn within 5 seconds of interrupt.'
      this.emit(entry, { type: 'status', status: 'failed', detail: entry.interruptFailure })
      // Escalate this retained owner, then join the unchanged close/revocation/transport barrier.
      void entry.process?.stop({ force: true }).catch(() => undefined)
      void this.stopEntry(entry).catch(() => undefined)
    }, 5000)
    entry.interruptTimer.unref()
  }
  /** Records a command's decisions (an ACP Stop's cancelled requests) and withdraws the prompts it answered. */
  private withdrawAnswered(entry: Entry, events: readonly OmpEvent[]): void {
    for (const event of events) this.emit(entry, event)
    entry.prompts?.update(this.stampedPrompts(entry))
  }
  private guiBusy(chat: ChatRecord): boolean {
    if (this.startingEntries.has(chat.id)) return true
    const entry = this.entries.get(chat.id)
    if (!entry || entry.cleanupComplete) return false
    return entry.turnActive || entry.queued > 0 || Boolean(entry.prompts?.snapshot())
  }
  /**
   * Forge setup keeps the terminal's setup-action gate, no-new-session rule and checkout verification; a Forge World
   * merge resolver keeps the terminal's member reach grants and resolver context, which this launch does not give. A
   * tooling repair chat runs here too, through the terminal's live-caller guard and repair checkout (`repairCheckout`).
   */
  private assertGuiCapable(chat: ChatRecord): void {
    if (chat.forgeSetup !== undefined) throw new DomainError('unsupported', 'Forge setup conversations run only in the terminal.')
    if (chat.forgeResolver !== undefined) throw new DomainError('unsupported', 'Forge World merge resolvers run only in the terminal.')
  }
  private assertSurfaceAllowed(chat: ChatRecord, surface: 'gui' | 'terminal'): void {
    // A cult member's surface is its supervisor's (`cultMemberHost.ts`): the person never moves it either way.
    if (chat.cultRunId !== undefined) throw new DomainError('cult_member_surface', 'A cult member runs where its cult supervisor started it.')
    // The terminal would launch OMP outside desktop control's overlay and kill paths (design D §3.3).
    if (surface === 'terminal' && this.deps.holdsDesktopControl?.(chat.id) === true) {
      throw new DomainError('busy', 'The chat holds desktop control; stop desktop control before switching to the terminal.')
    }
    this.assertOpen(chat)
    if (this.confirming.has(chat.id)) throw new DomainError('busy', 'A surface switch is already awaiting confirmation.')
    const agent = this.deps.agentFor(chat.agent)
    if (surface === 'gui') this.assertGuiCapable(chat)
    if (surface === 'gui' && !GUI_PROTOCOL_KINDS.some(kind => kind === agent?.kind)) {
      throw new DomainError('unsupported', 'This agent has no GUI protocol.')
    }
    if (this.guiBusy(chat)) throw new DomainError('busy', 'Wait for the current turn and pending prompts before switching surfaces.')
  }
  /** The terminal generation a switch to the GUI must retire; null when no terminal runs or the terminal is the target. Never inferred idle. */
  private terminalGeneration(chat: ChatRecord, surface: 'gui' | 'terminal'): string | null {
    if (surface === 'terminal') return null
    const generation = this.deps.terminalOwner(chat)
    // A starting or still-retiring terminal has no confirmable owner.
    if (generation === null && this.deps.terminalLive(chat)) throw new DomainError('busy', 'The terminal is starting or still stopping.')
    return generation
  }
  /** Holds only a duplicate-request lock while asking; a missing callback, refusal or failure changes nothing. */
  private async confirmStop(chat: ChatRecord, terminalLive: boolean, confirm?: ConfirmTerminalStop): Promise<void> {
    if (!confirm) {
      throw new DomainError('busy', terminalLive ? 'The terminal is running; stopping it needs explicit confirmation.'
        : 'Switching this Codex chat to the GUI starts a new Codex thread, which needs explicit confirmation.')
    }
    this.confirming.add(chat.id)
    let confirmed: boolean
    try { confirmed = await confirm(chat) } finally { this.confirming.delete(chat.id) }
    if (confirmed !== true) throw new DomainError('cancelled', terminalLive ? 'The terminal was left running.' : 'The chat was left in its terminal.')
  }
  /** An approval names one owner: a replaced, exited or stopping terminal invalidates it. */
  private assertConfirmedOwner(ref: ChatRef, generation: string | null): void {
    const current = this.chatFor(ref)
    this.assertSurfaceAllowed(current, 'gui')
    if (this.deps.terminalOwner(current) !== generation) {
      throw new DomainError('busy', 'The terminal changed while the switch awaited confirmation; nothing was stopped.')
    }
  }
  /** Retires only the owner being replaced: the GUI process for the terminal, or the confirmed terminal generation. */
  private retireOwner(chat: ChatRecord, surface: 'gui' | 'terminal', generation: string | null): Promise<void> {
    if (surface === 'terminal') return this.stop(chat)
    return generation === null ? Promise.resolve() : this.deps.stopTerminal(chat, generation)
  }
  /**
   * Asks before a switch that stops a live terminal, or that starts a new Codex thread for a legacy terminal Codex chat,
   * then checks the confirmed owner is still the one asked about.
   */
  private async confirmSwitch(ref: ChatRef, surface: 'gui' | 'terminal', generation: string | null, confirm?: ConfirmTerminalStop): Promise<void> {
    const chat = this.chatFor(ref)
    if (generation === null && !(surface === 'gui' && startsNewCodexThread(chat, this.deps.agentFor(chat.agent)?.kind))) return
    await this.confirmStop(chat, generation !== null, confirm)
    this.assertConfirmedOwner(ref, generation)
  }
  async setSurface(ref: ChatRef, surface: 'gui' | 'terminal', confirm?: ConfirmTerminalStop): Promise<AgentChatSnapshot> {
    const chat = this.chatFor(ref)
    this.assertSurfaceAllowed(chat, surface)
    if ((chat.surface ?? 'terminal') === surface) return this.snapshot(chat)
    const generation = this.terminalGeneration(chat, surface)
    await this.confirmSwitch(ref, surface, generation, confirm)
    // Reserved synchronously after the final ownership check, through cleanup and persistence.
    this.switching.add(chat.id)
    try {
      await this.retireOwner(chat, surface, generation)
      if (this.closing || this.deleting.has(chat.id)) throw new Error('The chat is stopping.')
      // An earlier owner still fenced by a failed cleanup keeps the terminal live: the GUI must not take over yet.
      if (surface === 'gui' && this.deps.terminalLive(chat)) throw new DomainError('busy', 'An earlier terminal for this chat is still stopping.')
      this.deps.store.updateChat(this.chatFor(ref), { surface })
      this.deps.onChatChanged?.(ref)
    } finally {
      this.switching.delete(chat.id)
      this.tellTransfer(chat.id)
    }
    return this.snapshot(ref)
  }
  async stop(ref: ChatRef): Promise<void> {
    await this.stopChat(this.chatFor(ref), 'chat-stop')
  }
  /** Desktop control's kill of the chats `selects` picks, started before any graceful stop (D §6.3). */
  private endDesktopControl(reason: ChatEndReason, selects: (chat: ChatRecord) => boolean): Promise<void> {
    return this.deps.endDesktopControl?.(reason, selects) ?? Promise.resolve()
  }
  private async stopChat(chat: ChatRecord, reason: ChatEndReason): Promise<void> {
    const id = chat.id
    const killing = this.endDesktopControl(reason, selected => selected.id === id)
    const entries = new Set([this.entries.get(id), this.startingEntries.get(id)])
    const stopping = [...entries].filter((entry): entry is Entry => entry !== undefined)
    await Promise.all(stopping.map(entry => this.stopEntry(entry)))
    await Promise.all(stopping.map(entry => entry.starting))
    await killing
  }
  /** `AgentChatSessions.endChat`: by id, so a member whose record is already gone is still ended. */
  async endChat(chatId: string, options: { force: boolean }): Promise<void> {
    const stopping = [...new Set([this.entries.get(chatId), this.startingEntries.get(chatId)])].filter((entry): entry is Entry => entry !== undefined)
    if (options.force) for (const entry of stopping) if (!entry.ending) void entry.process?.stop({ force: true }).catch(() => undefined)
    await Promise.all(stopping.map(entry => this.stopEntry(entry)))
    await Promise.all(stopping.map(entry => entry.starting))
  }
  async resume(chatId: string): Promise<boolean> {
    const entry = this.entries.get(chatId)
    if (!this.ompLive(entry)) return false
    await this.request(entry, { type: 'resume', id: randomUUID() })
    return true
  }
  /** The chat's process from its spawn until its exit, and not being stopped; null otherwise. */
  private running(chatId: string): Entry | null {
    const entry = this.entries.get(chatId)
    return entry?.process !== undefined && !entry.ending ? entry : null
  }
  generationOf(chatId: string): string | null { return this.running(chatId)?.generation ?? null }
  pidOf(chatId: string): number | null { return this.running(chatId)?.process?.pid ?? null }
  isRunning(chatId: string): boolean { return this.running(chatId) !== null }
  addComputerScreen(chatId: string, bytes: Uint8Array): boolean {
    const entry = this.running(chatId)
    if (entry === null) return false
    let latest: ToolCallItem | undefined, running: ToolCallItem | undefined
    for (const item of entry.toolCalls.values()) {
      if (!SCREEN_TOOLS.has(item.name)) continue
      latest = item
      if (item.status === 'running') running = item
    }
    const item = running ?? latest
    if (item === undefined) return false
    this.storeToolImages(entry, [{ itemId: item.id, bytes }])
    return true
  }
  attachGrant(chatId: string, grantId: string): boolean {
    const entry = this.running(chatId)
    if (entry === null || entry.cancelled) return false
    if (!entry.grantIds.includes(grantId)) entry.grantIds.push(grantId)
    return true
  }
  detachGrant(chatId: string, grantId: string): boolean {
    const entry = this.running(chatId)
    const index = entry === null || entry.cancelled ? -1 : entry.grantIds.indexOf(grantId)
    if (entry === null || index < 0) return false
    entry.grantIds.splice(index, 1)
    return true
  }
  private listen<T>(listeners: Set<(told: T) => void>, listener: (told: T) => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  onExit(listener: (chatId: string) => void): () => void { return this.listen(this.exitListeners, listener) }
  onLaunch(listener: (chatId: string) => void): () => void { return this.listen(this.launchListeners, listener) }
  onIdle(listener: (chatId: string, completed: boolean) => void): () => void {
    this.idleListeners.add(listener)
    return () => { this.idleListeners.delete(listener) }
  }
  onStatus(listener: (chatId: string, status: AgentChatSnapshot['status']) => void): () => void {
    this.statusListeners.add(listener)
    return () => { this.statusListeners.delete(listener) }
  }
  /** A status listener that throws never stands in the way of the status it is told of. */
  private tellStatus(chatId: string, status: AgentChatSnapshot['status']): void {
    for (const listener of this.statusListeners) {
      try { listener(chatId, status) } catch { /* A listener's failure is its own. */ }
    }
  }
  childThread(ref: ChatRef, item: ThreadItem, claimPrompt?: string): void {
    const entry = this.entries.get(this.chatFor(ref).id)
    // Only a parent that ran in this app session can hold a child; a stored running thread reads as failed (`settledItems`).
    if (entry === undefined) return
    this.emit(entry, { type: 'item', item })
    const claim = claimPrompt === undefined ? null : threadClaim(item.id, claimPrompt)
    if (claim !== null) this.claim(entry, claim)
  }
  onTurnEnd(listener: (chat: ChatRecord) => void): () => void { return this.listen(this.turnListeners, listener) }
  onChatExit(listener: (chat: ChatRecord) => void): () => void { return this.listen(this.chatExitListeners, listener) }
  async deleteChat(ref: ChatRef, remove: () => Promise<void>): Promise<void> {
    const chat = this.deps.store.getChat(ref)
    if (chat === null) return remove()
    this.deleting.add(chat.id)
    try {
      await this.stopChat(chat, 'chat-delete')
      // Its summoned children go with it (`chatRecords.ts`): their processes end before their records do.
      await this.stopWhere(candidate => candidate.parentChatId === chat.id, 'chat-delete')
      const owned = [...this.entries.values()].filter(entry => entry.chat.id === chat.id || entry.chat.parentChatId === chat.id)
      // A tool image still being kept lands before the chats' images are removed with them.
      await Promise.all(owned.map(entry => entry.imageWork))
      await remove()
      for (const entry of owned) { this.entries.delete(entry.chat.id); this.callsignStates.delete(entry.chat.id) }
    }
    finally { this.deleting.delete(chat.id) }
  }
  /** Stops the processes and starts of the chats `selects` picks, and waits for their close and revocation. */
  private async stopWhere(selects: (chat: ChatRecord) => boolean, reason: ChatEndReason): Promise<void> {
    const killing = this.endDesktopControl(reason, selects)
    const stopping = [...new Set([...this.entries.values(), ...this.startingEntries.values()])].filter(entry => selects(entry.chat))
    await Promise.all(stopping.map(entry => this.stopEntry(entry)))
    await Promise.all(stopping.map(entry => entry.starting))
    await killing
  }
  async releaseFolder(folder: string, forget: () => unknown, relatedFolders: readonly string[] = []): Promise<void> {
    const affected = new Set([folder, ...relatedFolders])
    for (const path of affected) this.releasing.add(path)
    try {
      const affectedMember = (member: string) => affected.has(member)
      await this.stopWhere(chat => (chat.folder !== null && affected.has(chat.folder))
        || this.startingEntries.get(chat.id)?.worldMembers?.some(affectedMember) === true
        || this.entries.get(chat.id)?.worldMembers?.some(affectedMember) === true, 'untrack')
      await forget()
    } finally {
      for (const path of affected) this.releasing.delete(path)
    }
  }
  endAgent(id: AgentId): Promise<void> {
    return this.stopWhere(chat => chat.agent === id, 'agent-removed')
  }
  dispose(): Promise<void> {
    if (this.disposing) return this.disposing
    this.closing = true
    const killing = this.endDesktopControl('quit', () => true)
    const entries = [...new Set([...this.entries.values(), ...this.startingEntries.values()])]
    this.disposing = (async () => {
      // Each stop is bounded by `awaitCleanup`; one more bound over it would tie the transport's own.
      await Promise.all([killing, ...entries.map(entry => this.stopEntry(entry))])
      await boundedShutdown((async () => {
        await Promise.all(entries.map(entry => entry.starting))
        await Promise.all(this.cleanup)
      })())
    })().catch(error => {
      // A later explicit dispose may observe late cleanup; the failed caller remains rejected.
      this.disposing = undefined
      throw error
    })
    return this.disposing
  }
  isLive(ref: ChatRef): boolean {
    const id = this.chatFor(ref).id
    return this.switching.has(id) || this.startingEntries.has(id) || this.entries.get(id)?.process !== undefined
  }
  busy(): boolean { return this.startingEntries.size > 0 || [...this.entries.values()].some(entry => entry.status === 'busy') }
}

/** The built-in agent a chat of this kind can move to: Skitarii and Antigravity each to the other, no other kind anywhere. */
const otherHostId = (kind: AgentView['kind'] | undefined): 'omp' | 'antigravity' | null => (kind === 'omp' ? 'antigravity' : kind === 'antigravity' ? 'omp' : null)

/** Main owns the process and its authority; attaching/detaching has no lifetime effect. */
export function createAgentChatSessions(deps: AgentChatSessionsDeps): AgentChatSessions {
  const manager = new SessionManager(deps)
  return { start: (ref, options) => manager.start(ref, options), snapshot: ref => manager.snapshot(ref),
    send: (ref, input) => manager.send(ref, input), stageImage: (ref, bytes) => manager.stageImage(ref, bytes),
    interrupt: ref => manager.interrupt(ref), answer: (ref, input) => manager.answer(ref, input),
    stop: ref => manager.stop(ref), deleteChat: (ref, remove) => manager.deleteChat(ref, remove), isLive: ref => manager.isLive(ref),
    releaseFolder: (folder, forget, related) => manager.releaseFolder(folder, forget, related), endAgent: id => manager.endAgent(id),
    setSurface: (ref, surface, confirm) => manager.setSurface(ref, surface, confirm),
    busy: () => manager.busy(), dispose: () => manager.dispose(), attention: folder => manager.attention(folder),
    siteChanged: event => manager.siteChanged(event), desktopControlEnded: event => manager.desktopControlEnded(event),
    desktopControlReleased: ref => manager.desktopControlReleased(ref),
    ompRequest: (ref, type) => manager.ompRequest(ref, type), codexModelList: ref => manager.codexModelList(ref),
    antigravityModelList: ref => manager.antigravityModelList(ref), setMode: (ref, mode) => manager.setMode(ref, mode),
    setModel: (ref, choice, catalog) => manager.setModel(ref, choice, catalog), transfer: (ref, target, checkModel) => manager.transfer(ref, target, checkModel), otherHost: ref => manager.otherHost(ref),
    endChat: (chatId, options) => manager.endChat(chatId, options), resume: chatId => manager.resume(chatId),
    generationOf: chatId => manager.generationOf(chatId), pidOf: chatId => manager.pidOf(chatId), isRunning: chatId => manager.isRunning(chatId),
    addComputerScreen: (chatId, bytes) => manager.addComputerScreen(chatId, bytes),
    attachGrant: (chatId, grantId) => manager.attachGrant(chatId, grantId), detachGrant: (chatId, grantId) => manager.detachGrant(chatId, grantId),
    onExit: listener => manager.onExit(listener), onLaunch: listener => manager.onLaunch(listener), onIdle: listener => manager.onIdle(listener),
    onStatus: listener => manager.onStatus(listener), childThread: (parent, item, claimPrompt) => manager.childThread(parent, item, claimPrompt),
    onTurnEnd: listener => manager.onTurnEnd(listener), onChatExit: listener => manager.onChatExit(listener) }
}
