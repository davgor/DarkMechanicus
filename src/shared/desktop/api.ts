/**
 * The desktop bridge exposed by preload as `window.dm`. The renderer calls core commands through
 * one generic, allow-listed channel with the desktop session's permissions; folder management,
 * clipboard, and external links are separate narrow methods.
 */
import type { ChatsApi } from '../agents/chatApi'
import type { CultsApi } from '../cults/cultApi'
import type { AgentChatApi } from '../agents/agentChat'
import type { TerminalColors } from '../agents/terminalColors'
import type { TerminalsApi } from '../agents/terminalApi'
import type { BrowserApi } from '../browser/browserApi'
import type { RecoveryApi } from '../agents/toolingRecovery'
import type { CommandApi, CommandName } from '../domain/api'
import type { DomainErrorShape } from '../domain/errors'
import type { KanbanCardView } from '../domain/kanban'
import type { BoardRemovalResultView, BoardRemovalView, StorageMode } from '../domain/views'
import type { CrossRepoCorrectionsApi } from './crossRepoCorrections'
import type { ForgeSetupApi } from './forgeSetup'
import type { ForgeApi, ForgeWorld } from './forgeWorld'
import type { SettingsApi } from './notificationSettings'
import type { NotificationsApi } from './notifications'
import type { SourceCheckoutApi } from './sourceCheckout'
import type { UsageApi } from './usage'

export interface TrackedFolderView {
  forgeWorld?: ForgeWorld
  forgeParent?: string
  forgeIssue?: boolean
  /** Opaque ticket-store identity. A rebind invalidates any reads for the previous store. */
  projectIdentity?: string
  /** Canonical real path; the registry key. */
  path: string
  /**
   * Opaque key for this folder, kept by main for this run: the host segment of `dm-attachment://` URLs.
   * Random per run, so no path reaches the renderer through an image address.
   */
  attachmentKey: string
  name: string
  /** Path with the home directory abbreviated to `~`. */
  displayPath: string
  initialized: boolean
  /** `repo`: records in the repository. `db`: one database in the Dark Mechanicus home directory. */
  storageMode: StorageMode
  /** False when the folder no longer exists or is unreadable. */
  available: boolean
  addedAt: string
  /**
   * Names of the child Git repositories, for a folder that is not set up and not inside a Git
   * repository (possibly empty); null otherwise.
   */
  childRepositories: string[] | null
}

/** The agents the app knows how to find and sign in (and, all but Autonomous, download); vendor maps are keyed by these. */
export type BuiltInAgentKind = 'claude' | 'codex' | 'cursor' | 'autonomous' | 'omp' | 'antigravity'

/** What an agent is: a built-in vendor CLI, or a custom CLI the person connected. */
type AgentKind = BuiltInAgentKind | 'custom'

/** An agent's id (see `agentIdSchema`): a built-in kind's name, or `cu_` and a ULID for a custom agent. */
export type AgentId = string

export interface AgentView {
  id: AgentId
  kind: AgentKind
  displayName: string
  executablePath: string
  /** Arguments passed before the app's own; empty for built-ins. */
  args: readonly string[]
  /** A built-in CLI's version as its probe read it; null for a custom CLI, which nothing runs to check. */
  version: string | null
  /**
   * A custom CLI saved before chats became terminals with a protocol other than Claude Code's (ACP or Codex
   * app-server): its arguments started a protocol server, so no chat starts it until the person has confirmed
   * them again (Review arguments: an edit, with its native confirmation). False for every other agent.
   */
  needsReview: boolean
  /** `custom`: a custom CLI the person added, with a program they picked and arguments they typed. */
  connectedVia: 'found' | 'downloaded' | 'custom'
  connectedAt: string
  lastProbed: string
}

/** Why a picked executable was refused; each code comes with a specific, human-readable reason. */
export type AgentRefusalCode =
  | 'not_a_file'
  | 'not_executable'
  | 'unsafe_path'
  | 'did_not_start'
  | 'timed_out'
  | 'failed'
  | 'wrong_program'

/**
 * What finding an agent came to. The renderer only names the kind: the executable is chosen in a
 * native dialog in the main process, so no path ever crosses the bridge from the renderer.
 */
export type AgentFindResult =
  | { outcome: 'connected'; agent: AgentView }
  /** The person closed the file dialog without choosing anything; nothing changed. */
  | { outcome: 'cancelled' }
  /** The pick was not this agent's CLI; nothing was stored. */
  | { outcome: 'refused'; code: AgentRefusalCode; reason: string }

/**
 * Adding a custom CLI: its name and arguments, and nothing else. The program is chosen in main's native
 * file dialog, never sent by the renderer; a payload with any other key (such as a path) is refused.
 * An argument that is exactly `{folder}` becomes the chat's folder each time the CLI starts.
 */
export interface CustomAgentRequest {
  name: string
  args: string[]
}

/**
 * Editing (or reviewing) a custom CLI: its new name and arguments. The program changes only through main's
 * file dialog, which `repick` opens.
 */
export interface CustomAgentUpdate {
  id: AgentId
  name: string
  args: string[]
  repick: boolean
}

/** Why a download left nothing connected; each code comes with a specific reason and, for installer failures, its last output lines. */
export type AgentDownloadFailureCode =
  /** A download of this kind is already running. */
  | 'busy'
  /** There is no install recipe for this operating system or processor. */
  | 'unsupported_platform'
  | 'download_failed'
  /** The installer does not match the checksum the vendor published; it was not run. */
  | 'checksum_mismatch'
  /** The vendor published no checksum where one is required; nothing was downloaded. */
  | 'checksum_unavailable'
  | 'installer_failed'
  /** The installer finished but the CLI is not where the vendor puts it. */
  | 'executable_not_found'
  /** The installed executable did not pass the probe (not that CLI, did not start, timed out). */
  | 'verify_failed'
  | 'unexpected'

/**
 * What downloading an agent came to. The renderer only names the kind: the source, the command and
 * the install location all come from main, and the person confirms them in a native dialog first.
 */
export type AgentDownloadResult =
  /** Installed, probed and stored; `updated` is true when the agent was already connected. */
  | { outcome: 'installed'; agent: AgentView; updated: boolean }
  /** The person declined the confirmation; nothing was fetched or run. */
  | { outcome: 'cancelled' }
  /** Nothing was stored. `output` is the installer's last output lines (empty when it never ran). */
  | { outcome: 'failed'; code: AgentDownloadFailureCode; reason: string; output: string[] }

export type AgentDownloadPhase =
  | 'confirming'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'checking'
  | 'done'
  | 'cancelled'
  | 'failed'

/** One step of a running download, pushed to the renderer as it happens. */
export interface AgentDownloadProgress {
  kind: BuiltInAgentKind
  phase: AgentDownloadPhase
  /** Whole percent when the phase knows it (the download does, from the content length), otherwise null. */
  percent: number | null
}

/**
 * Whether an agent's CLI is signed in, as its own status command says; `unknown` when that cannot be told,
 * `unchecked` when the app has no way to check this CLI's sign-in (a custom CLI), so chats may use it.
 */
export type AgentAuthState = 'signed_in' | 'signed_out' | 'unknown' | 'unchecked'

/** The sign-in state with why. The reason is plain text about the state; it never carries the CLI's output. */
export interface AgentAuthStatus {
  state: AgentAuthState
  reason: string
}

/**
 * Antigravity's global `darkmechanicus` MCP entry (`antigravityMcp.ts`): `registered` runs this app's bridge, `stale` names another
 * command, `absent` is none, `unavailable` says agy's own commands could not tell (`message`). `declined`: the terminal's
 * registration was declined and is not asked again.
 */
export interface AgentMcpView {
  state: 'registered' | 'stale' | 'absent' | 'unavailable'
  declined: boolean
  message: string | null
}

export type AgentMcpAction = 'status' | 'register' | 'remove'

export type CommandInput<K extends CommandName> = Parameters<CommandApi[K]> extends [infer I]
  ? I
  : undefined

export type CommandOutput<K extends CommandName> = Awaited<ReturnType<CommandApi[K]>>

export type CommandResult<T> = { ok: true; data: T } | { ok: false; error: DomainErrorShape }

/** DM-956: the exact learning card approval the person reviewed: card, submitted attempt and staged drafts hash. */
export interface ApproveLearningCardRequest {
  cardId: string
  attemptId: string
  draftsHash: string
}

export interface McpConfigView {
  command: string
  args: string[]
  env: Record<string, string>
  /** Ready-to-paste `mcpServers` JSON block. */
  json: string
  /** Where this command comes from (packaged app, dev build). */
  note: string
}

/** Roles Claude Code can be connected as from the app. */
export const CLAUDE_CODE_ROLES = ['planner', 'orchestrator'] as const

export type ClaudeCodeRole = (typeof CLAUDE_CODE_ROLES)[number]

/** Writes the `darkmechanicus` server into the repository's `.mcp.json` for Claude Code. */
export interface ClaudeCodeConnectRequest {
  role: ClaudeCodeRole
  /** Adds `--allow-save`, so the agent may call `save_plan`. */
  allowSave: boolean
  /** Replace a different existing `darkmechanicus` entry; without it the entry is reported, not touched. */
  replace: boolean
}

/** What happened to `.mcp.json`. Only created, added and replaced wrote the file. */
export type ClaudeCodeConnectResult =
  | { outcome: 'created' | 'added' | 'replaced' | 'unchanged' }
  /** A different `darkmechanicus` entry is there (pretty JSON); nothing was written. */
  | { outcome: 'conflict'; existing: string }
  /** The file could not be merged (not JSON, or not shaped like an MCP config); it was left untouched. */
  | { outcome: 'invalid'; message: string }

export interface FolderPickResult {
  folder: TrackedFolderView | null
  /** False when the picked folder was already tracked (it is selected instead). */
  added: boolean
}

/** A knowledge layer, lowest precedence first: built into the app, the overall repository, the folder itself. */
export type KnowledgeLayerName = 'builtin' | 'overall' | 'repo'

/** A fact file that could not be used, or a merge problem between layers. */
export interface KnowledgeDiagnosticView {
  layer: KnowledgeLayerName
  path: string
  message: string
}

/** Where the overall knowledge repository stands in Git; `unavailable` says why it could not be read. */
export type KnowledgeRepositoryGitView =
  | { state: 'ok'; branch: string | null; upstream: string | null; ahead: number; behind: number; dirty: boolean }
  | { state: 'unavailable'; reason: string }

/** What the Knowledge card shows for a tracked folder. */
export interface KnowledgeStatusView {
  layers: {
    builtin: { count: number }
    /** `path` is the overall repository `<home>/knowledge.json` names, or null when none is set. */
    overall: { configured: boolean; path: string | null; count: number }
    repo: { path: string; count: number }
  }
  diagnostics: KnowledgeDiagnosticView[]
  /** The overall repository's Git state, or null when none is set. */
  git: KnowledgeRepositoryGitView | null
}

export type KnowledgeChooseResult =
  | { outcome: 'cancelled' }
  /** The picked folder is not a Git work tree (or Git is missing); the pointer is unchanged. */
  | { outcome: 'refused'; reason: string }
  | { outcome: 'set'; repository: string }

export interface YoloStatus {
  live: boolean
  expiresAt: string | null
  audit: { id: number; time: string; grantId: string; sessionId: string; folder: string; runId: string | null; capability: string; command: string; result: string; targetId: string | null; boundCardId: string | null }[]
}

/** What Telegram may receive: how much of each message, and which notice categories. */
export interface TelegramOptions {
  preview: 'masked' | 'generic'
  events: { blocking: boolean; agent: boolean }
}

export interface TelegramStatus extends TelegramOptions {
  configured: boolean
  paired: boolean
  enabled: boolean
  issue: string
}

export interface DmApi {
  forge?: ForgeApi
  forgeSetup?: ForgeSetupApi
  setTelegramEnabled(enabled: boolean): Promise<void>
  telegramStatus(): Promise<TelegramStatus>
  setTelegramOptions(options: TelegramOptions): Promise<void>
  pairTelegram(): Promise<string>
  /** Agent chats run by the main process: the `chats:*` channels and their push channel. */
  chats: ChatsApi
  /** Cults and their live runs: the `cults:*` channels and their `cults:event` push. */
  cults: CultsApi
  /** Structured CLI chats: validated `agentChat:*` requests and events. */
  agentChat: AgentChatApi
  /** The chat's in-app browser: validated `browser:*` requests and `browser:event` state pushes. */
  browser: BrowserApi
  /** Read-only open repairs per caller folder: `recovery:openRepairs` and its `recovery:event` change push. */
  recovery: RecoveryApi
  /** Chat terminals: `terminals:attach`, and the port main posts for a running one. */
  terminals: TerminalsApi
  /** The local Dark Mechanicus source checkout: the `sourceCheckout:*` channels. */
  sourceCheckout: SourceCheckoutApi
  /** Corrective work a folder's retro asks of the chosen Dark Mechanicus checkout: the `corrections:*CrossRepo` channels. */
  crossRepoCorrections: CrossRepoCorrectionsApi
  /** The "Notifications & approvals" settings main owns: the `settings:*Notifications` channels. */
  settings: SettingsApi
  /** Token and cost summaries and plan allowances: the `usage:*` channels and the `usage_changed` push. */
  usage: UsageApi
  listFolders(): Promise<TrackedFolderView[]>
  onFoldersChanged?(receive: () => void): () => void
  pickFolder(mode?: 'forge-world'): Promise<FolderPickResult>
  untrackFolder(path: string): Promise<TrackedFolderView[]>
  /** Opens the authorized folder/code checkout; expectedPath detects a stale displayed mapping, never grants access. */
  openTrackedFolder(folder: string, expectedPath?: string): Promise<CommandResult<null>>
  /** Main resolves the live identity and obtains a native person decision; no affirmative payload is accepted. */
  yolo(folder: string, grantId: string, action: 'enable' | 'revoke' | 'inspect'): Promise<YoloStatus>
  command<K extends CommandName>(
    folder: string,
    name: K,
    input: CommandInput<K>
  ): Promise<CommandResult<CommandOutput<K>>>
  /**
   * DM-956: the person's one approval of a sprint learning card in Ready for review: the exact reviewed card, attempt
   * and staged drafts hash. Main integrates every repository, then approves the card to Done and publishes its
   * learnings; resolves to the Done card. A conflict leaves the card in Ready for review and publishes nothing.
   */
  approveLearningCard(folder: string, input: ApproveLearningCardRequest): Promise<CommandResult<KanbanCardView>>
  /** Version tag of the bundled gamedev pack, or null if its source metadata cannot be read. */
  getGamedevPackVersion(): Promise<string | null>
  getMcpConfig(folder: string): Promise<McpConfigView>
  installSkills(folder: string): Promise<{ written: string[] }>
  connectClaudeCode(folder: string, request: ClaudeCodeConnectRequest): Promise<ClaudeCodeConnectResult>
  /** What removing the old board workflow (`board/`, board-only skills) would delete; changes nothing. */
  previewBoardRemoval(folder: string): Promise<BoardRemovalView>
  /** Deletes the confirmed files that are still files to remove, then the folders left empty; never commits. */
  removeBoardFiles(folder: string, paths: string[]): Promise<BoardRemovalResultView>
  copyText(text: string): Promise<void>
  openExternal(url: string): Promise<boolean>
  /** DM-1139: opens a stored PDF or Markdown attachment in the system viewer (`attachments:openExternal`); refuses images. */
  openAttachment(folderKey: string, attachmentId: string): Promise<CommandResult<null>>
  /** Connected agents, at most one per id. */
  listAgents(): Promise<AgentView[]>
  /**
   * Opens a native file dialog for the built-in kind, verifies the picked executable is that agent's CLI,
   * and connects it. Takes the kind only; the renderer never supplies a path to run.
   */
  findAgent(kind: BuiltInAgentKind): Promise<AgentFindResult>
  /**
   * Forgets the connection of the agent with this id (never uninstalls the CLI) and returns the remaining
   * agents. A malformed id is refused with `invalid_input`, one that is not connected with `not_found`.
   */
  removeAgent(id: AgentId): Promise<AgentView[]>
  /**
   * Installs the built-in kind's CLI from its vendor's official source and connects it. Takes the kind only:
   * main owns the URL, the command and the location, shows them in a native confirmation first, and
   * fetches or runs nothing until the person confirms. Running it again updates an installed agent.
   */
  downloadAgent(kind: BuiltInAgentKind): Promise<AgentDownloadResult>
  /** Subscribes to the progress of downloads; returns the unsubscribe function. */
  onAgentDownloadProgress(listener: (progress: AgentDownloadProgress) => void): () => void
  /**
   * Asks the connected CLI's own status command whether it is signed in. Takes the agent id only; the
   * app reads no credential and keeps nothing of the command's output. Refuses a malformed id
   * (`invalid_input`) or one that is not connected (`not_found`) before anything runs.
   */
  agentStatus(id: AgentId): Promise<AgentAuthStatus>
  /**
   * The native-tools entry of an Antigravity agent in agy's own MCP configuration: its state, or after `register` (one native
   * confirmation first; Cancel changes nothing) or `remove` (agy's own commands, no shell) the state that followed. Takes the
   * agent id and the action word only.
   */
  agentMcp(id: AgentId, action: AgentMcpAction): Promise<AgentMcpView>
  /**
   * The default agent id of a tracked folder (canonicalized, so a symlink reads its target's), or null.
   * An untracked folder is refused with `unauthorized`.
   */
  folderDefaultAgent(folder: string): Promise<AgentId | null>
  /**
   * The colors of OMP's active theme for the pane of an OMP chat (`docs/design/chat-shells.md`, "Theme"), or null when
   * there is none to show. Takes nothing: main reads OMP's `config.yml` and the one theme file it names, and returns only
   * `#rrggbb` strings. Called each time an OMP chat is opened.
   */
  ompTerminalTheme(): Promise<TerminalColors | null>
  /**
   * Sets (or, with null, clears) a tracked folder's default agent and returns it. An untracked folder is
   * refused with `unauthorized`, a malformed id with `invalid_input` and one that is not connected with `not_found`.
   */
  setFolderDefaultAgent(request: { folder: string; agentId: AgentId | null }): Promise<AgentId | null>
  /**
   * Adds a custom CLI: main opens a native file dialog for its program, checks the name and arguments, and
   * shows the exact command in a native confirmation. Only then is it stored, as `cu_…`, with no protocol
   * and nothing run to check it. A payload with a path or any other key is refused with `invalid_input`,
   * a name another custom CLI has with `conflict`.
   */
  addCustomAgent(request: CustomAgentRequest): Promise<AgentFindResult>
  /**
   * Edits a custom CLI's name and arguments (and, with `repick`, its program, through main's file dialog),
   * with the same checks and confirmation as adding it. A confirmed edit is also the review a custom CLI
   * marked `needsReview` waits for: it clears the mark.
   */
  updateCustomAgent(request: CustomAgentUpdate): Promise<AgentFindResult>
  /** The knowledge layers of a tracked folder and the overall repository's Git state. An untracked folder is refused with `unauthorized`. */
  knowledgeStatus(folder: string): Promise<KnowledgeStatusView>
  /**
   * Opens a native folder picker and points the overall knowledge layer at the picked Git work tree. Takes nothing:
   * the path comes only from the dialog, so an agent driving the renderer cannot set it to a folder of its choosing.
   */
  chooseKnowledgeRepository(): Promise<KnowledgeChooseResult>
  /** Removes `<home>/knowledge.json`, so no overall repository is set. */
  clearKnowledgeRepository(): Promise<void>
  /** OS notifications: `notifications:raise` for a run event the renderer observed, and `notifications:navigate` pushes. */
  notifications: NotificationsApi
}

/** Every CommandApi method the renderer may invoke. Main rejects anything else. */
const DESKTOP_COMMANDS = [
  'getCapabilities',
  'getProject',
  'standardizeProjectWork',
  'setDeliveryStandards',
  'setDefinitionOfDone',
  'setGamedevSkills',
  'rescanRepositories',
  'initializeRepository',
  'getStorageStatus',
  'switchStorageMode',
  'flushPortableState',
  'reconcileRepository',
  'resolveEpicConflict',
  'searchHistory',
  'listBranchEpics',
  'backupDatabase',
  'listSessions',
  'issueGrant',
  'listGrants',
  'revokeGrant',
  'listSavePermissionRequests',
  'decideSavePermission',
  'listEpics',
  'createEpic',
  'getEpic',
  'setEpicStatus',
  'setEpicBranch',
  'deleteEpic',
  'previewBoardImport',
  'importBoard',
  'getPlan',
  'openDraft',
  'updatePlanDraft',
  'validatePlan',
  'savePlan',
  'discardPlanDraft',
  'listRevisions',
  'listTickets',
  'getTicket',
  'setTicketStatus',
  'deleteTicket',
  'uploadAttachment',
  'addComment',
  'listComments',
  'createKanbanCard',
  'updateKanbanCard',
  'listKanbanCards',
  'getKanbanOpenCount',
  'getKanbanCard',
  'listKanbanMessages',
  'playKanbanCard',
  'approveKanbanCard',
  'kickBackKanbanCard',
  'deleteKanbanCard',
  'listProfiles',
  'getProfile',
  'saveProfile',
  // Published learnings: the person reads, retires and replaces them; agents only read them.
  'listLearnings',
  'getLearning',
  'getStagedLearningDrafts',
  'retireLearning',
  'replaceLearning',
  'queueRun',
  'getRun',
  'getReadyTickets',
  'acceptAttempt',
  'rejectAttempt',
  'reconcileAttempt',
  'pauseRun',
  'resumeRun',
  'cancelRun',
  'takeoverRun',
  'adoptRevision',
  // The person's waiver of a sprint's delivery check (human-only; agents record checks with record_delivery instead).
  'waiveDelivery',
  // SPACE measurement: the run's usage and budgets, the scorecard reads (core read models, unchanged), and the person's
  // own inputs. Ratings, rescue time and defect records are recorded only here; a budget is a draft edit `savePlan` freezes.
  'getRunMetrics',
  'getPlannedBaselines',
  'getTicketGrade',
  'getSprintGrade',
  'getRunGrade',
  'getEpicGrade',
  'getReportScorecard',
  'reassessReportScorecard',
  'getSpaceSignals',
  'getTicketPerformance',
  'getEscapedDefects',
  'getRunEfficiency',
  'getRunTiming',
  'getMetricsSummary',
  'getGradingPolicy',
  'recordHumanFeedback',
  'recordEscapedDefects',
  'setTicketBudget',
  'redraftNextSprint',
  // Corrective work from a retro's experiments: the person previews it and creates it as draft work to review and save.
  'previewCorrections',
  'createCorrections',
  'getSprintReport',
  'getRetroFindings',
  'getExperiment',
  'getCheckpoint',
  'approveCheckpoint',
  'advanceSprint',
  'approveAndAdvance',
  'approveWithRedraft',
  'authorizeAutoContinue',
  'grantRetry',
  // The person marks an orchestrator retry as read; `retryTicket` is the orchestrator's alone, never the desktop's.
  'acknowledgeAutoRetry',
  'listEvents',
  'getEventHead',
  'getAttemptTimeline',
  'getRunTimeline',
  // The person authorizes or withdraws a Linear transfer; an agent carries it out, so the rest are not here.
  'getTransfer',
  'queueTransfer',
  'cancelTransfer'
] as const satisfies readonly CommandName[]

export type DesktopCommandName = (typeof DESKTOP_COMMANDS)[number]

export { DESKTOP_COMMANDS }
