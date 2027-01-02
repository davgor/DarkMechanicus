/**
 * Wires the desktop bridge to Electron: the tracked-folder and agent registries, the Dark Mechanicus source
 * checkout and the cross-repository correction broker, one Workspace per folder, native dialogs, clipboard,
 * external links, the agent chats and their terminals, GitHub sign-in, and the `dm:*`, `sourceCheckout:*`,
 * `corrections:*CrossRepo`, `agents:*`, `chats:*`, `terminals:*`, `git:*` and `github:*` IPC channels. All logic
 * lives in the pure modules beside this file and in `../agents`, `../terminals`, `../git` and `../github`;
 * this one is composition only, so it has no unit tests of its own.
 */
import { createControlPipe, type ControlPipe, type NamingDispatcher } from '../naming/controlPipe'
import { recordDesktopPipe } from '../naming/desktopPipeFile'
import { NamingControlError } from '../../shared/agents/chatNaming'
import { isCultOperation } from '../../shared/cults/cultControl'
import { createCultDispatcher, planTargetRevision, type CultCommandDeps } from '../cults/cultCommands'
import { announcingDispatcher, type CultHandlerDeps, forwardCultEvents, registerCultIpc } from '../cults/cultHandlers'
import { createNamingDispatcher } from '../naming/namingCommands'
import { createChildChatDispatcher } from '../agents/childChatControl'
import { createChildChats, type ChildChats } from '../agents/childChats'
import { isChildOperation } from '../../shared/agents/childChatControl'
import { isComputerOperation } from '../../shared/desktop/desktopActions'
import { createDesktopToolingRecovery, type DesktopToolingRecovery } from '../agents/toolingRecoveryDesktop'
import { createRecoveryIpcHandlers, createRecoveryPush, registerRecoveryIpc } from '../agents/recoveryIpc'
import { existsSync, realpathSync } from 'node:fs'
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  MessageChannelMain,
  net,
  Notification,
  powerSaveBlocker,
  protocol,
  safeStorage,
  shell,
  type IpcMain,
  type OpenDialogOptions,
  type WebContents,
  WebContentsView
} from 'electron'
import { dirname, join, resolve } from 'node:path'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import { nodeFs } from '../../core/repo/nodeFs'
import { resolveHomeDir } from '../../core/repo/storageMode'
import { startTelegram } from '../telegram'
import { startAttentionFeed } from '../notify/attentionFeed'
import { boundForgeRoot, currentForgeTransfer } from '../../core/repo/forgeBinding'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentDownloadProgress, AgentId, AgentView, BuiltInAgentKind, McpConfigView } from '../../shared/desktop/api'
import { isActiveRunState, isLeasedAttemptState } from '../../shared/domain/status'
import { createActivityBindings, type ActivityBindings } from '../agents/activityBindings'
import { createChatGrants, type ChatGrants } from '../agents/chatGrants'
import { createYoloDesktopRuntime } from '../../core/services/yoloFence'
import { createChatHandlers } from '../agents/chatHandlers'
import { createWorkerCatalog, type HostWorkers } from '../agents/workerCatalog'
import type { PlannerAgents } from '../agents/plannerStart'
import { createConversationDeliveries, type ConversationDeliveries } from '../agents/conversationDeliveries'
import { createAgentContextDelivery, type AgentContextDelivery, type BoardContextTransport } from '../agents/agentContextDelivery'
import { createMailTransport, pasteBoardOnSurface, resumeChatOnSurface, type MailTransport } from '../agents/chatSurfaceStart'
import type { ConversationReads } from '../agents/conversationTarget'
import { createAgentMailDesktop, type AgentMailDesktop, type AgentMailDesktopDeps } from '../agents/agentMailDesktop'
import { createChatMailPush, createChatPush, registerChatIpc, registerChatMailIpc, sendToWindows } from '../agents/chatIpc'
import { createEpicChatCleanup, createEpicCleanupHandlers, createEpicPromptMarkers, registerEpicCleanupIpc } from '../agents/epicChatCleanup'
import { createChatRecords, type ChatRecords } from '../agents/chatRecords'
import { createChatMailboxes, type ChatMailboxes } from '../agents/chatMailboxes'
import { forgeReachFolders } from './forgeContext'
import { removeScratchFolder } from '../agents/scratchFolder'
import { createChatStore, nodeChatStoreFs, type ChatRef, type ChatStore } from '../agents/chatStore'
import { listBoundThreads } from '../agents/boundThreads'
import { findBoundTerminal, type GrantBindingReads } from '../agents/grantBindings'
import { createCloneParentStore, createCloner, type Cloner } from '../git/clone'
import { createGitHandlers } from '../git/handlers'
import { sourceControlTarget } from '../git/target'
import { createProgressBroadcaster, registerGitIpc } from '../git/ipc'
import { createGitRunner, type GitRunner } from '../git/runner'
import { createLearningIntegrationLocks } from '../git/learningIntegration'
import { createOperationLocks, type OperationLocks } from '../git/operationLock'
import { createLearningApprovals, type LearningApprovalController } from '../kanban/approveLearningCard'
import { createLearningApprovalHandlers, registerLearningApprovalIpc } from './learningApprovalIpc'
import { mayHavePendingLearningApprovals } from './learningRecoveryProbe'
import { createAccountStore } from '../github/accountStore'
import { createGithubClient, createSessionClient, type GithubClient } from '../github/client'
import { createGhCli, isExecutableFile, runGhProcess } from '../github/ghCli'
import { createGithubHandlers } from '../github/handlers'
import type { HttpFetch } from '../github/http'
import { createGithubBroadcaster, registerGithubIpc } from '../github/ipc'
import { createRepositoryList } from '../github/repositories'
import { createGithubSession, type GithubSession } from '../github/session'
import { logger } from '../logger'
import { createLoginTerminals, type LoginTerminals } from '../terminals/loginTerminals'
import { createKeepAwake } from '../terminals/keepAwake'
import { createNodePtyHost, type PtyHost } from '../terminals/ptyHost'
import { createTerminalHandlers, registerTerminalIpc } from '../terminals/terminalHandlers'
import { removeOmpFolder } from '../terminals/ompSession'
import { removeAntigravityFolder } from '../terminals/terminalFiles'
import { checkModelChoice } from '../agents/modelChoice'
import { skitariiExtensionPath } from '../terminals/ompSkitariiExtension'
import { createTerminalSessions, type TerminalSessions, type TerminalSessionsDeps } from '../terminals/terminalSessions'
import { withHumanWait, withPersonMessages, wireHumanWait, type HumanWaitHost } from '../agentChat/humanWaitHost'
import { createAgentChatSessions, type AgentChatSessions, type AgentChatSessionsDeps } from '../agentChat/agentChatSessions'
import { createAgentChatHandlers, createAgentChatPush, registerAgentChatIpc } from '../agentChat/agentChatIpc'
import { createOmpModels, type OmpModels } from '../agentChat/ompModels'
import { createCodexModels, routeChatModels, type ChatModels } from '../agentChat/codexModels'
import { createAntigravityModels } from '../agentChat/antigravityModels'
import { endingAgentChats, nativeTerminalStopConfirmation, releasingChatOwners, wireAgentChats, type AgentChatAttention, type AgentChatOwnerDeps, type AgentChatWiring, type ArbiterWiring, type DesktopControlHolder } from '../agentChat/agentChatWiring'
import { restartMarkerHook, resumeAfterRestart } from '../agentChat/restartResume'
import { resumeOpenRepairs } from '../agents/repairResume'
import { createDesktopActions } from '../desktopControl/desktopActions'
import { createDesktopControl, nativeDesktopControlConfirmation, type DesktopControl } from '../desktopControl/desktopControl'
import { startDesktopHelper } from '../desktopControl/desktopHelper'
import { sweepComputerFolders } from '../desktopControl/desktopScreens'
import { createMachineOwner } from '../desktopControl/machineOwner'
import { DesktopOverlay } from '../desktopControl/overlayWindows'
import { confirmUnlessLocked, type VoiceLock } from '../desktopControl/lockClassification'
import { setBeforeInstall } from '../autoUpdate'
import { createWorktreeRoots } from '../magos/worktreeRoots'
import { getAgentAuthStatus, getCurrentAgentAuthStatus, readOmpUsageDocument } from './agentAuth'
import { createAllowances, type Allowances } from '../usage/allowances'
import {
  createAgentInstaller,
  installDialogOptions,
  type AgentInstaller,
  type InstallConfirmation
} from './agentInstaller'
import {
  createInstallerFiles,
  createInstallerHttp,
  nodeInstallEnvironment,
  runInstallerProcess
} from './agentInstallerNode'
import { agentDialogOptions, probeAgent, type AgentProbeDeps } from './agentProbe'
import { inspectExecutable, runProcess } from './agentProbeNode'
import { currentCodexPath, locateCodex, locateCodexDesktop, type CodexLocatorDeps } from './codexLocator'
import { openAppDatabase } from './appDatabase'
import { createUsageLedger, type UsageLedger } from '../usage/usageLedger'
import { createUsageReport } from '../usage/usageReport'
import { type ChatUsageDeps, startChatUsage } from '../usage/chatUsage'
import { openSessionSamplesLane } from '../usage/sessionSamplesLane'
import { createAppSettings, type AppSettings } from './appSettings'
import { createAgentRegistry, type AgentRegistry } from './agentRegistry'
import { importLegacyAgents } from './agentRegistryImport'
import { previewBoardRemoval, removeBoardFiles } from './boardRemovalFiles'
import { createCrossRepoCorrectionHandlers, registerCrossRepoCorrectionIpc } from './crossRepoCorrections'
import { createFolderAgentDefaults, type FolderAgentDefaults } from './folderAgentDefaults'
import { createSanctumRegistry, withSanctums, type SanctumRegistry } from '../cults/sanctumRegistry'
import { createCultDocuments, type CultDocuments } from '../cults/cultDocuments'
import { renderResumePdf } from '../cults/resumePdf'
import { createCultStore } from '../cults/cultStore'
import { createCultControl } from '../cults/cultControl'
import { createCultLedger, systemLeftovers } from '../cults/cultLedger'
import { createCultMemberHost } from '../cults/cultMemberHost'
import { createCultLauncher } from '../cults/cultLauncher'
import { createPlanForgeCouncil } from '../cults/planForgeCouncil'
import { createCultSupervisor, type CultSupervisor } from '../cults/cultSupervisor'
import { createCultWake, type CultWake } from '../cults/cultWake'
import { createCultShrines } from '../cults/cultShrine'
import { createShrineLookup, registerShrineProtocol } from '../cults/shrineProtocol'
import { cheapest, createOmpModelCatalog } from '../cults/ompModels'
import { createAntigravityCultModelCatalog } from '../cults/antigravityModels'
import { createFolderRegistry, type FolderRegistry } from './folderRegistry'
import { gamedevPackRoot, readPackSource } from '../gamedev/gamedevPack'
import { createDesktopHandlers, firstPickedDirectory } from './handlers'
import {
  createCustomAgents,
  customAgentApproved,
  customAgentDialogOptions,
  customExecutableDialogOptions,
  type CustomAgentConfirmation,
  type CustomAgents
} from './customAgent'
import { registerDesktopIpc, registerKnowledgeIpc, registerYoloIpc } from './ipc'
import { createYoloHandlers } from './yoloHandlers'
import { createKnowledgeHandlers } from './knowledgeHandlers'
import { registerAttachmentProtocol } from './attachmentProtocol'
import { registerAttachmentOpenIpc } from './attachmentOpenIpc'
import { attachmentWiring, cultHandlers, cultPipeline, endingCults, overFocused } from './cultWiring'
import { createChatImages, type ChatImages } from '../agentChat/chatImages'
import { createChatImageLookup, registerChatImageProtocol } from '../agentChat/chatImageProtocol'
import { createBrowserPush } from '../browser/browserIpc'
import { startBrowser, type BrowserWiring } from '../browser/browserWiring'
import { ticketKeyOfAttempt } from '../magos/arbiterContext'
import { resolveAppUrl } from './navigation'
import { buildCliConfig, type CliLaunch } from './cliConfig'
import { createAntigravityMcp, fileConsent, type AntigravityMcp } from './antigravityMcp'
import { buildMcpConfig, chatBridgeCommand } from './mcpConfig'
import { claudeCodeServer } from './mcpJson'
import { refreshMcpServer, writeMcpServer } from './mcpJsonFile'
import { installClaudeSkills, type SkillDefinition } from './skillInstall'
import { createSourceCheckouts, type SourceCheckouts } from './sourceCheckout'
import { createSourceCheckoutHandlers, registerSourceCheckoutIpc } from './sourceCheckoutIpc'
import { createForgeRepositoryPublisher, publishForgeRepository } from './forgePublish'
import { forgeAgentSessions } from './forgeAgents'
import { cleanupForgeSource } from './forgeCleanup'
import { startForge } from './forgeService'
import { discoverGithubForgeSetup } from './forgeSetupGithub'
import { createWorkspacePool, type WorkspacePool } from './workspacePool'
import { openUtilityWorkspace } from './utilityWorkspace'
import { createChatGamedevGuidance } from '../gamedev/chatGamedevGuidance'
import { createSettingsHandlers, registerSettingsIpc } from './settingsIpc'
import { createUsageHandlers, registerUsageIpc, startUsageChangedPush } from './usageIpc'
import { createNotifier, type NotificationEvent } from '../notify/notifier'
import { createNotifyHandlers, registerNotifyIpc } from '../notify/notifyIpc'
import type { ProjectWorkspace } from './workspaceClient'

/** How often each open desktop session is marked alive. */
const HEARTBEAT_INTERVAL_MS = 15_000

const FOLDER_DIALOG: OpenDialogOptions = {
  title: 'Choose a repository folder',
  properties: ['openDirectory', 'createDirectory']
}

const CLONE_PARENT_DIALOG: OpenDialogOptions = {
  title: 'Choose the folder to clone repositories into',
  properties: ['openDirectory', 'createDirectory']
}

const SOURCE_CHECKOUT_DIALOG: OpenDialogOptions = {
  title: 'Choose your Dark Mechanicus source checkout (a Git clone of Dark Mechanicus)',
  properties: ['openDirectory']
}

const KNOWLEDGE_DIALOG: OpenDialogOptions = {
  title: 'Choose the overall knowledge repository',
  properties: ['openDirectory']
}

function showOpenDialog(options: OpenDialogOptions): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow()
  const shown = parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
  return shown.then(firstPickedDirectory)
}

function pickDirectory(): Promise<string | null> {
  return showOpenDialog(FOLDER_DIALOG)
}

/** The only place an executable to run is chosen: a native dialog in this process, never the renderer. */
function pickExecutable(kind: BuiltInAgentKind): Promise<string | null> {
  return showOpenDialog(agentDialogOptions(kind, process.platform))
}

/**
 * What running an agent's registered executable needs: the real runner and file check for this platform.
 * No comspec: every launch, check or chat start alike, runs the System32 cmd.exe (`planShimLaunch`).
 */
function agentRunDeps(): AgentProbeDeps {
  return {
    platform: process.platform,
    run: runProcess,
    inspect: inspectExecutable
  }
}

function probeExecutable(kind: BuiltInAgentKind, executablePath: string): ReturnType<typeof probeAgent> {
  return probeAgent(kind, executablePath, agentRunDeps())
}

/** What finding Codex reads of this machine: its PATH, the Codex Desktop package, the install recipe's folder. */
function codexLocatorDeps(): CodexLocatorDeps {
  return { environment: nodeInstallEnvironment(), env: process.env, run: runProcess, inspect: inspectExecutable }
}

/** A Codex Desktop row re-resolved to the installed package (and the row updated) before each sign-in check and launch. */
function codexPathResolver(agents: Pick<AgentRegistry, 'upsert'>): (agent: AgentView) => Promise<string> {
  return (agent) => currentCodexPath(agent, { locateDesktop: () => locateCodexDesktop(codexLocatorDeps()), agents })
}

/**
 * The only place a download is approved: a native message box in this process, which no renderer text
 * or script can answer. Only a click on the first button is a yes.
 */
function confirmInstall(confirmation: InstallConfirmation): Promise<boolean> {
  const options = installDialogOptions(confirmation)
  const parent = BrowserWindow.getFocusedWindow()
  const shown = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  return shown.then(({ response }) => response === 0)
}

async function confirmYolo(detail: string): Promise<boolean> {
  const parent = BrowserWindow.getFocusedWindow()
  if (!parent || parent.isDestroyed()) return false
  const decision = await dialog.showMessageBox(parent, { type: 'warning', title: 'Enable YOLO for this agent?', message: 'Allow this agent to act without further workflow review?', detail, buttons: ['Cancel', 'Enable YOLO'], defaultId: 0, cancelId: 0, noLink: true })
  return decision.response === 1
}

/** Antigravity's global bridge entry: agy's own commands on the connected agy, the native confirmation (Cancel by default), the remembered decline. One for the app. */
let antigravityMcp: AntigravityMcp | undefined
function antigravityMcpFor(agents: Pick<AgentRegistry, 'get'>): AntigravityMcp {
  antigravityMcp ??= createAntigravityMcp({
    agyPath: () => agents.get('antigravity')?.executablePath,
    probe: { platform: process.platform, inspect: inspectExecutable },
    run: runProcess,
    bridge: () => chatBridgeCommand({ packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath() }),
    configFile: join(app.getPath('home'), '.gemini', 'config', 'mcp_config.json'),
    confirm: async (detail) => {
      const parent = BrowserWindow.getFocusedWindow()
      const options = { type: 'question' as const, title: 'Give Antigravity chats native tools?', message: 'Add the Dark Mechanicus server to Antigravity\'s MCP configuration?', detail, buttons: ['Cancel', 'Add the server'], defaultId: 0, cancelId: 0, noLink: true }
      const decision = await (parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
      return decision.response === 1
    },
    consent: fileConsent(join(app.getPath('userData'), 'antigravity-mcp.json')),
    onError: logger.warn.bind(logger, 'Antigravity MCP entry:')
  })
  return antigravityMcp
}

function broadcastDownloadProgress(progress: AgentDownloadProgress): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('agents:downloadProgress', progress)
    }
  }
}

function createInstaller(agents: AgentRegistry, locked: () => boolean): AgentInstaller {
  return createAgentInstaller({
    environment: nodeInstallEnvironment(),
    confirm: confirmUnlessLocked(locked, confirmInstall),
    http: createInstallerHttp(),
    run: runInstallerProcess,
    files: createInstallerFiles(),
    inspect: inspectExecutable,
    probeAgent: probeExecutable,
    agents,
    report: broadcastDownloadProgress
  })
}

/** The only place a custom CLI's program is chosen: a native dialog in this process, never the renderer. */
function pickCustomExecutable(): Promise<string | null> {
  return showOpenDialog(customExecutableDialogOptions(process.platform))
}

/** The only place a custom CLI's command is approved: a native message box; only Run and save with the box ticked is a yes. */
function confirmCustomAgent(confirmation: CustomAgentConfirmation): Promise<boolean> {
  const options = customAgentDialogOptions(confirmation)
  const parent = BrowserWindow.getFocusedWindow()
  const shown = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  return shown.then(customAgentApproved)
}

/** The only place a loosening change to the notification and approval settings is approved: a native message box. */
function confirmNotificationSettings(summary: string): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    title: 'Loosen approval settings?',
    message: 'Allow this change to the Notifications & approvals settings?',
    detail: summary,
    buttons: ['Cancel', 'Allow change'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  }
  const parent = BrowserWindow.getFocusedWindow()
  const shown = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)
  return shown.then(({ response }) => response === 1)
}

function createCustom(agents: AgentRegistry, locked: () => boolean): CustomAgents {
  return createCustomAgents({
    agents,
    pickExecutable: pickCustomExecutable,
    confirm: confirmUnlessLocked(locked, confirmCustomAgent),
    launch: agentRunDeps()
  })
}

/** The MCP launch command for `repoPath`, for this build of the app (packaged or development). */
let dmHome: string | undefined

/**
 * The Dark Mechanicus home directory this machine uses. The headless MCP server resolves it the
 * same way, so both processes find the same database-only projects. Read on first use rather than
 * at module load: this module is imported before `app.whenReady()`, and every other path here is
 * read after it.
 */
function darkMechanicusHome(): string {
  dmHome ??= resolveHomeDir(process.env, app.getPath('home'))
  return dmHome
}

/**
 * How long a chat's grant lasts from its issue, and from each hourly renewal while its terminal runs
 * (`terminalSessions.ts`), so a chat that runs for days keeps its role. It is revoked the moment the
 * terminal ends anyway; the expiry only matters if the app dies first.
 */
const CHAT_GRANT_MINUTES = 12 * 60

/** The `dm` invocation a chat may make, pinned to its folder (to none for a project-less chat). */
function cliConfigFor(repoPath: string | null): CliLaunch {
  return buildCliConfig({
    execPath: process.execPath,
    appPath: app.getAppPath(),
    repoPath,
    dmHome: darkMechanicusHome()
  })
}

function mcpConfigFor(repoPath: string): McpConfigView {
  return buildMcpConfig({
    packaged: app.isPackaged,
    execPath: process.execPath,
    appPath: app.getAppPath(),
    repoPath,
    dmHome: darkMechanicusHome()
  })
}

/** Points each tracked folder's `.mcp.json` entry at this build when the build that wrote it was removed. */
function refreshClaudeCodeEntries(registry: FolderRegistry): void {
  for (const folder of registry.list()) {
    if (folder.available && folder.storageMode === 'repo') {
      refreshMcpServer(folder.path, mcpConfigFor(folder.path), existsSync)
    }
  }
}

/** Main's GitHub session for its sync, clone and pull request code: the account, its token, and an API client bound to them. */
type GithubBridge = Pick<GithubSession, 'getAccount' | 'getToken'> & {
  /** A 401 through it signs the account out (if the rejected token is still the stored one) and returns `auth_required`. */
  client: GithubClient
}

/**
 * What main keeps of the bridge: the chat sessions and chat terminals, which must be disposed before the
 * app exits, `close`, which releases the open workspaces and then `app.sqlite` once they are, and the
 * GitHub session.
 */
interface DesktopBridge {
  chats: { busy: () => boolean; dispose: () => Promise<void> }
  close: () => Promise<void>
  github: GithubBridge
  /** The app-wide usage ledger: the one recorder of every token and cost row. */
  usage: UsageLedger
  /** True while desktop control is on in this or any other Dark Mechanicus window: the IPC guard's lock (D §5.6). */
  locked: () => boolean
  /** Resolves once `locked` rests on a check; the guard waits for it before refusing a locked call at startup. */
  lockSettled: () => Promise<void>
}

/** The desktop's own workspace for a tracked folder; the run commands of a chat never reach a folder that is not tracked. */
function desktopWorkspace(folders: Pick<FolderRegistry, 'resolve'>, workspaces: Pick<WorkspacePool, 'get' | 'background'>, folder: string, background = false): ProjectWorkspace {
  const tracked = folders.resolve(folder)
  if (tracked === null) {
    throw new DomainError('unauthorized', 'That folder is not tracked by Dark Mechanicus.')
  }
  return background ? workspaces.background(tracked) : workspaces.get(tracked)
}

/** Looks an attempt's ticket key up in the desktop workspace of a chat's folder. */
function attemptTicketKeys(folders: Pick<FolderRegistry, 'resolve'>, workspaces: Pick<WorkspacePool, 'get' | 'background'>): (folder: string, attemptId: string) => Promise<string | null> {
  return (folder, attemptId) => ticketKeyOfAttempt(desktopWorkspace(folders, workspaces, folder), attemptId)
}

/** The agent chats: their records, and the terminals (one PTY per chat) over the same store and one set of grants. */
interface ChatProcesses {
  /** The chat records, with deleting a chat also stopping its GUI process and killing its terminal. */
  chats: ChatRecords
  /** What the quit is held for: every chat terminal, every GUI chat process and every sign-in terminal. */
  quit: DesktopBridge['chats']
  /** The chat store, and the terminals, for the `terminals:*` channel. */
  store: ChatStore
  terminals: TerminalSessions
  /** The one GUI session manager, for the `agentChat:*` channels. */
  agentChats: AgentChatSessions
  /** The GUI chats' human waits (the bridge's `wait_for_human`): a person's message ends one. */
  human: Pick<HumanWaitHost, 'personMessage'>
  /** The one desktop-control owner (`agentChat:setDesktopControl`); ended and released first on quit. */
  desktopControl: DesktopControl<WebContents>
  /** The agents' sign-in terminals, for `agents:signIn`. */
  logins: LoginTerminals
  /** Untrack's first step (`DesktopHandlerDeps.releaseFolder`): the folder's terminals and GUI processes stopped, its chat mailboxes suspended. */
  releaseFolder: (folder: string, forget: () => void | Promise<void>, relatedFolders?: readonly string[]) => Promise<void>
  /** A removed agent's chats: their terminals and GUI processes stopped, their grants revoked. */
  endAgent: (id: AgentId) => Promise<void>
  /** The person's side of the chats' mailboxes and its per-folder monitors (`chatMail:*`). */
  mail: AgentMailDesktop
  mailboxes: ChatMailboxes
  suspendChatMail(chat: ChatRecord): Promise<void>
  grants: ChatGrants
  /** Serves the child-chat operations of the control pipe once the GUI session manager exists. */
  setChildChats(service: ChildChats): void
  /** Serves the cult operations of the control pipe once the cult supervisor has started (`startCults`). */
  setCultDispatcher(dispatch: NamingDispatcher): void
  /** The standing cult wake the mail monitor offers undelivered mail to, once the cult supervisor has started. */
  setCultWake(wake: CultWake): void
  deliveries: ConversationDeliveries
  /** The tooling-recovery broker of the control pipe: repair chats' launch authority and their resume at each start. */
  recovery: DesktopToolingRecovery
  contextDelivery: AgentContextDelivery
  resumeChat: (chat: ChatRecord) => Promise<string | null>
}

/** What the chat terminals run over besides the store: the grants and runs of the chats, the tracked folders, the agents. */
interface TerminalDeps {
  grants: Pick<TerminalSessionsDeps, 'issueChatCli' | 'issueReachCli' | 'revokeChatGrant' | 'renewChatGrant' | 'bindChatGrant' | 'onChatChanged' | 'runs'>
  folders: TerminalSessionsDeps['folders']
  gamedevFor: TerminalSessionsDeps['gamedevFor']
  /** What a project-less chat reaches: the tracked folders set up for Dark Mechanicus. */
  reachFolders: TerminalSessionsDeps['reachFolders']
  forgeResolverFolders: NonNullable<TerminalSessionsDeps['forgeResolverFolders']>
  agents: Pick<AgentRegistry, 'get' | 'upsert'>
  beforeContextPaste: NonNullable<TerminalSessionsDeps['beforeContextPaste']>
  assertRecoveryLaunch: NonNullable<TerminalSessionsDeps['assertRecoveryLaunch']>
  assertForgeSetupLaunch: NonNullable<TerminalSessionsDeps['assertForgeSetupLaunch']>
  /** Refuses a terminal start while the GUI owns the chat (`wireAgentChats`). */
  agentChatLive: NonNullable<TerminalSessionsDeps['agentChatLive']>
  /** Antigravity's global bridge entry: asked at a terminal start, read at a GUI launch. */
  antigravityMcp: Pick<AntigravityMcp, 'ensureForTerminal' | 'registered'>
}

/** The chat terminals and the sign-in terminals, over one PTY host loaded at the first start (an app where it cannot run still opens). */
function createTerminalProcesses(store: ChatStore, deps: TerminalDeps): Pick<ChatProcesses, 'terminals' | 'logins'> {
  let host: Promise<PtyHost> | undefined
  const base = { host: () => (host ??= createNodePtyHost()), platform: process.platform, env: process.env }
  // While a chat terminal runs the computer stays awake: an agent's job can run for days.
  const awake = createKeepAwake(powerSaveBlocker)
  const terminals = createTerminalSessions({
    ...base,
    store,
    keepAwake: () => awake.hold(),
    agentFor: (id) => deps.agents.get(id),
    folders: deps.folders,
    reachFolders: deps.reachFolders,
    forgeResolverFolders: deps.forgeResolverFolders,
    checkAuth: checkChatAuth,
    currentCodexPath: codexPathResolver(deps.agents),
    cliFor: cliConfigFor,
    gamedevFor: deps.gamedevFor,
    ...deps.grants,
    beforeContextPaste: deps.beforeContextPaste,
    assertRecoveryLaunch: deps.assertRecoveryLaunch,
    assertForgeSetupLaunch: deps.assertForgeSetupLaunch,
    agentChatLive: deps.agentChatLive,
    nativeTools: deps.antigravityMcp,
    userData: app.getPath('userData'),
    ompExtension: skitariiExtensionPath({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath }),
    onError: (error) => {
      logger.error('Chat terminal failed:', error)
    }
  })
  const logins = createLoginTerminals({
    ...base,
    home: app.getPath('home'),
    onError: (error) => {
      logger.error('Sign-in terminal failed:', error)
    }
  })
  return { terminals, logins }
}

function chatRunCommands(folders: Pick<FolderRegistry, 'resolve'>, workspaces: Pick<WorkspacePool, 'get' | 'background'>): TerminalSessionsDeps['runs'] {
  return {
    getRun: async (folder, runId) => desktopWorkspace(folders, workspaces, folder).getRun({ runId }),
    pauseRun: async (folder, input) => desktopWorkspace(folders, workspaces, folder).pauseRun(input)
  }
}

interface ChatProcessOptions {
  /** The sanctum-aware gates (`withSanctums`): tracked folders, then registered cult sanctums. */
  folders: Pick<FolderRegistry, 'resolve' | 'list'>
  sanctums: Pick<SanctumRegistry, 'list'>
  agents: Pick<AgentRegistry, 'get' | 'upsert'>
  workspaces: Pick<WorkspacePool, 'get' | 'background'>
  activity: ActivityBindings
  /** The main store's Notifications & approvals settings, read by the Magos arbiter at each prompt. */
  settings: Pick<AppSettings, 'notifications'>
  /** The OS notifier's `notify`: escalated prompts, questions and stalled Magos chats raise a notification. */
  notify: (event: NotificationEvent) => void
  sourceCheckouts: SourceCheckouts
  assertForgeSetupLaunch: NonNullable<TerminalSessionsDeps['assertForgeSetupLaunch']>
  /** The chats' images (`userData/agents/chat-images`): deleting a chat removes its images with its transcript. */
  chatImages: ChatImages
  /** The sender-guarded registrar (`guardIpc`) the browser panel's `browser:*` channels are registered on. */
  ipc: Pick<IpcMain, 'handle'>
  /** The plan allowance store: the `omp usage` report and the CLIs' own streams. */
  allowances: Allowances
  /** The app-wide usage ledger, which the GUI chats record into. */
  usage: UsageLedger
}
interface ChatQuitOptions {
  grants: ChatGrants
  yoloRuntime: ReturnType<typeof createYoloDesktopRuntime>
  ready: Promise<void>
  pipe(): ControlPipe | null
  /** The chat terminals and GUI chat processes together (`wireAgentChats`). */
  owners: Pick<ChatProcesses['quit'], 'busy' | 'dispose'>
  logins: ChatProcesses['logins']
  /** The agent browser: its pipe and every view close with the chats. */
  browser: Pick<BrowserWiring, 'dispose'>
  desktopControl: Pick<DesktopControl<WebContents>, 'dispose'>
}
function chatQuit({ grants, yoloRuntime, ready, pipe, owners, logins, browser, desktopControl }: ChatQuitOptions): ChatProcesses['quit'] {
  return {
    busy: () => owners.busy() || logins.busy(),
    dispose: async () => {
      // Desktop control ends first: its chat is stopped and the machine-wide owner released before its probe stops.
      await desktopControl.dispose().catch((error: unknown) => logger.error('Desktop control did not end cleanly:', error))
      await Promise.all([
        grants.dispose(), yoloRuntime.dispose(), owners.dispose(), logins.dispose(), browser.dispose(),
        ready.catch(() => {}).then(() => pipe()?.close())
      ])
    }
  }
}

interface PipeDispatchers {
  naming: NamingDispatcher
  children: NamingDispatcher
  /** Refuses every operation of a chat that does not control the desktop. */
  computer: NamingDispatcher
  recovery: () => DesktopToolingRecovery
  cults: () => NamingDispatcher | null
}

/** Routes each control pipe operation: naming, computer use, then cult operations once the supervisor serves them, then repair. */
function pipeDispatcher({ naming, children, computer, recovery, cults }: PipeDispatchers): NamingDispatcher {
  return (operation, context) => {
    if (operation.op === 'name_chat') return naming(operation, context)
    if (isChildOperation(operation.op)) return children(operation, context)
    if (isComputerOperation(operation)) return computer(operation, context)
    if (!isCultOperation(operation.op)) return recovery().dispatch(operation, context)
    const dispatch = cults()
    if (dispatch === null) throw new NamingControlError('operation_unavailable')
    return dispatch(operation, context)
  }
}

/**
 * Starts the control pipe; `listening` gets it once it listens, and its address is recorded for chat launchers that
 * run without `DM_DESKTOP_PIPE` (`desktopPipeFile.ts`). A failed start is logged at once and still rejects; a failed
 * record is only logged, since every chat's own environment still carries the address.
 */
function listenControlPipe(grants: ChatGrants, dispatch: NamingDispatcher, listening: (pipe: ControlPipe) => void): Promise<void> {
  const ready = createControlPipe({ authorize: token => grants.authorizeNaming(token), dispatch }).then(pipe => {
    listening(pipe)
    void recordDesktopPipe(app.getPath('userData'), pipe.address).catch((error: unknown) => logger.error('Could not record the desktop pipe address:', error))
  })
  // Observe startup failure immediately; each attempted chat launch still receives the real rejection.
  void ready.catch((error: unknown) => logger.error('Chat naming transport failed:', error))
  return ready
}

/**
 * The agent browser (`browserWiring.ts`) over the main window found at each use, and its pipe, which the chats' live
 * grants authorize; the chat store, the grants and the chat owners are created after it, so they are reached lazily.
 * Each chat's pending origin prompt goes to the owners' needs-you items and the OS notifier. The panel's `browser:*`
 * channels are registered on `ipc`.
 */
function createChatBrowser(
  { folders, workspaces, activity, chatImages, ipc }: Pick<ChatProcessOptions, 'folders' | 'workspaces' | 'activity' | 'chatImages' | 'ipc'>,
  late: { store: () => ChatStore; grants: () => ChatGrants; owners: () => Pick<AgentChatWiring<TerminalSessions>, 'sitePrompt'> }
): BrowserWiring {
  const browser = startBrowser<WebContentsView>({
    root: join(app.getPath('userData'), 'browser'),
    appUrl: resolveAppUrl(process.env['ELECTRON_RENDERER_URL'], join(__dirname, '../renderer/index.html')),
    registry: folders,
    windows: () => BrowserWindow.getAllWindows(),
    createView: (webPreferences) => new WebContentsView({ webPreferences }),
    authorize: (token) => late.grants().authorizeBrowser(token),
    images: chatImages,
    chatFor: (ref) => late.store().getChat({ folder: ref.folder, id: ref.chatId }),
    bindings: activity,
    ticketKeyOfAttempt: attemptTicketKeys(folders, workspaces),
    push: createBrowserPush(() => BrowserWindow.getAllWindows()),
    onSitePrompt: (event) => late.owners().sitePrompt(event),
    log: (line) => logger.warn(line)
  })
  browser.registerIpc(ipc)
  return browser
}

function desktopChatGamedev(folders: ChatProcessOptions['folders'], workspaces: ChatProcessOptions['workspaces']): NonNullable<TerminalDeps['gamedevFor']> {
  return createChatGamedevGuidance({
    packRoot: gamedevPackRoot({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath }),
    getProject: folder => desktopWorkspace(folders, workspaces, folder).getProject(),
    warn: message => { logger.warn(message) }
  })
}

/**
 * The agent chats (`userData/agents/chats`) with the connected agents, each run in its terminal. When an
 * orchestrator chat's agent turns out to be signed out, the run it orchestrates is paused with the reason
 * `signed_out` through the folder's own desktop workspace: the only session that may give that reason. The chat
 * terminals and the sign-in terminals load node-pty at the first start, so an app where it cannot run still opens.
 * Deleting a chat forgets the bindings old chats stored (`activity`).
 */
function createChatProcesses({ folders, sanctums, agents, workspaces, activity, settings, notify, sourceCheckouts, assertForgeSetupLaunch, chatImages, ipc, allowances, usage }: ChatProcessOptions): ChatProcesses {
  const yoloRuntime = createYoloDesktopRuntime(join(app.getPath('userData'), 'yolo-desktop-instance.json'))
  const browser = createChatBrowser({ folders, workspaces, activity, chatImages, ipc }, { store: () => store, grants: () => grants, owners: () => owners })
  // One store for all: it keeps each folder's index in memory, so two would write over each other's records.
  const store = createChatStore({ root: join(app.getPath('userData'), 'agents', 'chats'), images: chatImages, browser: browser.host })
  const { records, mailboxes } = createMailboxRecords(store, { folders, workspaces, agents, activity })
  const push = createChatPush(() => BrowserWindow.getAllWindows())
  let namingPipe: ControlPipe | null = null, namingReady: Promise<void>
  // Revoked through the workspace each grant was issued in, even after its folder moved.
  const grants = createChatGrants({
    recordWorldMailbox: (owner, member, chatId) => mailboxes.recordRoute(owner, member, chatId),
    workspaceFor: (folder) => desktopWorkspace(folders, workspaces, folder),
    cliFor: cliConfigFor,
    minutes: CHAT_GRANT_MINUTES,
    desktopAddress: () => namingPipe?.address,
    desktopReady: () => namingReady,
    browserAddress: () => browser.address(),
    desktopFence: yoloRuntime.fence,
    yoloReady: () => yoloRuntime.ready,
    log: (line) => logger.warn(line)
  })
  void yoloRuntime.ready.catch((error: unknown) => logger.error('YOLO desktop proof transport failed:', error))
  const { reachFolders, forgeResolverFolders } = chatReachFolders(folders), gamedevFor = desktopChatGamedev(folders, workspaces)
  let recovery: DesktopToolingRecovery, desktopControl: DesktopControl<WebContents> | undefined
  const { owners, terminals, logins, deliveries, contextDelivery, resumeChat, boardTransport, mailTransport } = createChatOwners(store, {
    grants: { ...grants, runs: chatRunCommands(folders, workspaces), onChatChanged: (ref) => push({ type: 'chats_changed', folder: ref.folder, chatId: ref.id }) },
    folders: { trackedFolder: (path) => folders.resolve(path) }, gamedevFor, reachFolders, forgeResolverFolders, agents,
    assertRecoveryLaunch: chat => recovery.assertLaunch(chat), assertForgeSetupLaunch, antigravityMcp: antigravityMcpFor(agents)
  }, push, { claims: guiClaims(folders, workspaces), arbiter: arbiterWiring(folders, workspaces, activity, settings), attention: chatAttention(store, notify), chatImages,
    ...desktopControlHooks(() => desktopControl), allowances, usage })
  desktopControl = startDesktopControl(store, agents, owners.agentChats, event => owners.desktopControl(event))
  recovery = startToolingRecovery(ipc, folders, {
    source: { requireAvailable: sourceCheckouts.requireRecoveryCheckout }, store, agents, terminals, agentChats: owners.agentChats,
    workspace: folder => desktopWorkspace(folders, workspaces, folder), resolveFolder: folder => folders.resolve(folder),
    context: contextDelivery, deliveries, resume: resumeChat
  })
  const humanWait = wireHumanWait(owners.agentChats, { home: darkMechanicusHome, terminals, onError: logger.warn.bind(logger, 'Human wait wake failed:') })
  let cults: NamingDispatcher | null = null, childChats: ChildChats | null = null, cultWake: CultWake | null = null
  const dispatch = pipeDispatcher({ naming: createNamingDispatcher({ store, push }), children: createChildChatDispatcher({ store, chats: () => childChats }),
    computer: createDesktopActions({ control: desktopControl, sessions: owners.agentChats }), recovery: () => recovery, cults: () => cults })
  namingReady = listenControlPipe(grants, withHumanWait(humanWait, dispatch), pipe => { namingPipe = pipe })
  const quit = chatQuit({ grants, yoloRuntime, ready: namingReady, pipe: () => namingPipe, owners, logins, browser, desktopControl })
  const chats = endingAgentChats(records, terminals, owners.agentChats)
  const mail = createChatMail({ folders, sanctums, store, mailboxes, workspaces, contextDelivery, resumeChat, boardTransport, mailTransport, recovery,
    cultWake: { offer: async (folder, chat, messages) => { await cultWake?.offer(folder, chat, messages) } } })
  return { chats, quit, store, terminals, agentChats: owners.agentChats, human: humanWait, desktopControl, logins, mail, mailboxes, grants, deliveries, contextDelivery, resumeChat, recovery,
    setChildChats: service => { childChats = service }, setCultDispatcher: dispatch => { cults = dispatch },
    setCultWake: wake => { cultWake = wake; mailTransport.gateCults(wake) },
    suspendChatMail: async chat => { await mailboxes.suspendChat(chat) }, ...ownerRelease(releasingChatOwners(terminals, owners.agentChats, desktopControl), mailboxes, store) }
}

/** The folders a project-less chat reaches, and a Forge World's member folders its resolver may name: tracked, available and set up. */
function chatReachFolders(folders: ChatProcessOptions['folders']): { reachFolders: () => string[]; forgeResolverFolders: (root: string) => string[] } {
  return {
    reachFolders: () => folders.list().flatMap((folder) => (folder.initialized && folder.available ? [folder.path] : [])),
    forgeResolverFolders: root => folders.list().flatMap(folder => folder.forgeParent === root && folder.available && folder.initialized ? [folder.path] : [])
  }
}

/** The GUI chats' view of the one desktop-control owner, which starts after them (`startDesktopControl`): none holds it until then. */
function desktopControlHooks(control: () => DesktopControl<WebContents> | undefined): Pick<Parameters<typeof createChatOwners>[3], 'holdsDesktopControl' | 'desktopAllowsTool' | 'desktopControlOwner' | 'endDesktopControl'> {
  return {
    holdsDesktopControl: chatId => control()?.holds(chatId) ?? false,
    desktopAllowsTool: request => control()?.allowsTool(request) ?? false,
    desktopControlOwner: () => control()?.owner() ?? null,
    endDesktopControl: (reason, selects) => control()?.endDesktopControl(reason, selects) ?? Promise.resolve()
  }
}

type RecoveryOptions = Omit<Parameters<typeof createDesktopToolingRecovery>[0], 'userData' | 'version' | 'onNoticeError' | 'onRepairsChanged'>

/**
 * The tooling-recovery broker of the control pipe, with its read-only `recovery:openRepairs` channel and the
 * `recovery:event` push of every incident write (DM-1113): the channel lists a caller folder's open repairs from the
 * incident store and adds no grant, capability or launch path.
 */
function startToolingRecovery(ipc: Pick<IpcMain, 'handle'>, folders: Pick<FolderRegistry, 'resolve'>, options: RecoveryOptions): DesktopToolingRecovery {
  const push = createRecoveryPush(() => BrowserWindow.getAllWindows())
  const recovery = createDesktopToolingRecovery({ ...options, userData: app.getPath('userData'), version: () => app.getVersion(),
    onNoticeError: error => logger.error('Tooling repair notice failed:', error),
    onRepairsChanged: folder => push({ type: 'repairs_changed', folder })
  })
  registerRecoveryIpc(ipc, createRecoveryIpcHandlers({ registry: folders, repairs: recovery, onUnexpectedError: error => logger.error('Open repairs failed:', error) }))
  return recovery
}

/** Whether a chat agent is signed in: the GUI chats' check, shared with the child-chat service. */
const checkChatAuth: AgentChatSessionsDeps['checkAuth'] = (kind, executablePath) => getAgentAuthStatus(kind, executablePath, agentRunDeps())

/** The child-chat service the control pipe's `summon_agent` family serves, over the GUI session manager. */
function startChildChats({ store, agentChats, agents, chatModels, setChildChats }: {
  store: ChatStore
  agentChats: AgentChatSessions
  agents: Pick<AgentRegistry, 'get'>
  chatModels: ChatModels
  setChildChats: ChatProcesses['setChildChats']
}): ChildChats {
  const service = createChildChats({
    store, sessions: agentChats, agents, models: chatModels, checkAuth: checkChatAuth
  })
  setChildChats(service)
  return service
}

/** What owns a chat's live process (`wireAgentChats`): the terminals with their context delivery, and the GUI manager. */
interface ChatOwners extends ContextTerminals {
  owners: AgentChatWiring<TerminalSessions>
}

/** The terminals first, with a lazy GUI liveness check, then the one GUI session manager over their ownership. */
function createChatOwners(
  store: ChatStore, options: Omit<TerminalDeps, 'beforeContextPaste' | 'agentChatLive'>, push: ReturnType<typeof createChatPush>,
  gui: { claims: GuiClaimDeps; arbiter: ArbiterWiring; attention: AgentChatAttention; chatImages: ChatImages; desktopControlOwner: () => DesktopControlHolder | null } & Pick<AgentChatSessionsDeps, 'holdsDesktopControl' | 'desktopAllowsTool' | 'endDesktopControl'> & { allowances: Allowances; usage: UsageLedger }
): ChatOwners {
  let context: ContextTerminals | undefined
  let agentChats: AgentChatSessions | undefined
  const owners = wireAgentChats({
    terminalsFactory: agentChatLive => {
      context = createContextTerminals(store, { ...options, agentChatLive }, push, () => {
        if (agentChats === undefined) throw new Error('The GUI chats were not created.')
        return agentChats
      })
      return context.terminals
    },
    agentChatsFactory: owned => createGuiChats(store, { grants: options.grants, folders: options.folders, gamedevFor: options.gamedevFor, reachFolders: options.reachFolders, agents: options.agents, assertRecoveryLaunch: options.assertRecoveryLaunch, antigravityMcp: options.antigravityMcp }, owned, { ...gui.claims, chatImages: gui.chatImages, holdsDesktopControl: gui.holdsDesktopControl, desktopAllowsTool: gui.desktopAllowsTool, endDesktopControl: gui.endDesktopControl, allowances: gui.allowances, usage: gui.usage }),
    push,
    arbiter: gui.arbiter,
    attention: gui.attention,
    desktopControlOwner: gui.desktopControlOwner
  })
  if (context === undefined) throw new Error('The chat terminals were not created.')
  agentChats = owners.agentChats
  return { ...context, owners }
}

/** Attention events of the Magos gate and the GUI chats go to the OS notifier, named after the stored chat. */
function chatAttention(store: ChatStore, notify: (event: NotificationEvent) => void): AgentChatAttention {
  return { notify, chat: ref => store.getChat(ref), onError: error => logger.error('Attention notification failed:', error) }
}

/**
 * The OS notifier over Electron's `Notification`, the app windows and main's notification settings, and the guarded
 * `notifications:raise` channel the renderer reports run events on.
 */
function startNotifications(
  ipc: Pick<IpcMain, 'handle'>, registry: Pick<FolderRegistry, 'resolve'>, pool: Pick<WorkspacePool, 'get'>, settings: Pick<AppSettings, 'notifications'>
): ReturnType<typeof createNotifier> {
  const notifier = createNotifier({
    Notification, windows: () => BrowserWindow.getAllWindows(), settings: () => settings.notifications(), push: sendToWindows,
    logger, now: () => Date.now()
  })
  registerNotifyIpc(ipc, createNotifyHandlers({
    registry, workspaces: pool, notify: event => notifier.notify(event),
    onUnexpectedError: (error) => {
      logger.error('Notification request failed:', error)
    }
  }))
  return notifier
}

/** How GUI chats verify a worker's claim token; the bindings and ticket-key lookup come with the Magos wiring. */
type GuiClaimDeps = Pick<AgentChatSessionsDeps, 'verifyAttemptClaim'>

/** The one GUI session manager over the same store, grants, agents and repair launch guard as the terminals, and the terminals' ownership. */
function createGuiChats(
  store: ChatStore,
  deps: Pick<TerminalDeps, 'grants' | 'folders' | 'gamedevFor' | 'reachFolders' | 'agents' | 'assertRecoveryLaunch' | 'antigravityMcp'>,
  owned: AgentChatOwnerDeps,
  /** The thread claim checks, the one chat image store (`startDesktopBridge`) and desktop control's hold on a chat and its kill. */
  gui: GuiClaimDeps & Pick<AgentChatSessionsDeps, 'chatImages' | 'holdsDesktopControl' | 'desktopAllowsTool' | 'endDesktopControl'> & { allowances: Allowances; usage: UsageLedger }
): AgentChatSessions {
  const awake = createKeepAwake(powerSaveBlocker)
  return createAgentChatSessions({
    ...deps.grants,
    ...owned,
    ...gui,
    store,
    log: message => { logger.warn(message) },
    agentFor: (id) => deps.agents.get(id),
    assertRecoveryLaunch: deps.assertRecoveryLaunch,
    nativeBridge: deps.antigravityMcp,
    folders: deps.folders,
    reachFolders: deps.reachFolders,
    checkAuth: checkChatAuth,
    currentCodexPath: codexPathResolver(deps.agents),
    cliFor: cliConfigFor,
    gamedevFor: deps.gamedevFor,
    keepAwake: () => awake.hold(),
    userData: app.getPath('userData'),
    ompExtension: skitariiExtensionPath({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath }),
    platform: process.platform,
    env: process.env,
    appVersion: app.getVersion(),
    push: createAgentChatPush(() => BrowserWindow.getAllWindows())
  })
}

/** The one Skitarii model catalog service: `agentChat:models` and Start run's worker catalog share its cache. */
function skitariiModels(sessions: AgentChatSessions, agents: Pick<AgentRegistry, 'get'>, store: Pick<ChatStore, 'getChat'>): OmpModels {
  return createOmpModels({
    sessions, agentFor: id => agents.get(id), chatAgent: ref => store.getChat(ref)?.agent ?? null,
    run: runProcess, platform: process.platform, env: process.env
  })
}

/**
 * The model catalogs `agentChat:models`, `setModel` and new chats' model checks read: a Codex chat's from its live
 * `model/list` (and the last list kept per agent), an Antigravity chat's from its live `session/new` or a zero-turn catalog
 * session, every other from the Skitarii service, which refuses non-OMP agents.
 */
function chatModelCatalogs(sessions: AgentChatSessions, agents: Pick<AgentRegistry, 'get'>, store: Pick<ChatStore, 'getChat'>, omp: OmpModels): ChatModels {
  const deps = { agentFor: (id: AgentId) => agents.get(id), chatAgent: (ref: ChatRef) => store.getChat(ref)?.agent ?? null }
  return routeChatModels({
    codex: createCodexModels({ ...deps, sessions, log: line => logger.debug(line) }), omp,
    antigravity: createAntigravityModels({ ...deps, sessions, platform: process.platform, env: process.env })
  }, deps)
}

/**
 * Serves `agentChat:*` over the one GUI session manager, and Skitarii model catalogs (`agentChat:models`) from a live
 * chat's session or the registered OMP executable (`models`, shared with Start run's worker catalog). Only an explicit
 * `agentChat:setSurface` from the app window may stop a live terminal, after the native confirmation modal to that
 * window; no other path passes one. Evidence from a chat's images goes through the folder's own desktop workspace.
 * `registry` is the sanctum-aware gates: a cult member's GUI chat lives in its run's work folder, which may be a sanctum.
 */
function startAgentChats(
  ipc: Pick<IpcMain, 'handle'>,
  registry: Pick<FolderRegistry, 'resolve'>,
  sessions: AgentChatSessions,
  { models, store, workspaces, chatImages, agents, human, desktopControl }: {
    human: Pick<HumanWaitHost, 'personMessage'>
    models: ChatModels
    store: Pick<ChatStore, 'getChat'>
    workspaces: Pick<WorkspacePool, 'get' | 'background'>
    chatImages: Pick<ChatImages, 'read'>
    agents: Pick<AgentRegistry, 'get'>
    desktopControl: DesktopControl<WebContents>
  }
): void {
  const confirmTerminalStop = nativeTerminalStopConfirmation<WebContents, BrowserWindow>({
    windowFor: senderWindow,
    showMessageBox: (window, options) => dialog.showMessageBox(window, options),
    agentKind: chat => agents.get(chat.agent)?.kind
  })
  const handlers = createAgentChatHandlers({
    registry, confirmTerminalStop, models, checkModel: (agentId, choice) => checkModelChoice({ agents, models }, agentId, choice),
    sessions: withPersonMessages(sessions, human), desktopControl,
    evidence: { chats: store, chatImages, workspace: folder => desktopWorkspace(registry, workspaces, folder) },
    onUnexpectedError: (error) => {
      logger.error('Agent chat request failed:', error)
    }
  })
  registerAgentChatIpc(ipc, handlers, event => event.sender)
}

/** The live app window whose contents sent a request; null when it is gone. */
function senderWindow(sender: WebContents): BrowserWindow | null {
  const window = BrowserWindow.fromWebContents(sender)
  return window === null || window.isDestroyed() ? null : window
}

/**
 * The one desktop-control owner over the GUI chats. The machine-wide owner (its mutex probe spawns PowerShell) exists
 * only on Windows; elsewhere every enable is refused. The confirmation is modal to the requesting window. Each change
 * is pushed to every window and handed to `changed` (the wiring's end notification and needs-you item).
 */
function startDesktopControl(store: ChatStore, agents: Pick<AgentRegistry, 'get'>, sessions: AgentChatSessions,
  changed: AgentChatWiring<TerminalSessions>['desktopControl']): DesktopControl<WebContents> {
  const userData = app.getPath('userData')
  const push = createAgentChatPush(() => BrowserWindow.getAllWindows())
  // Built with the chat owners, before the bridge resumes or launches any chat: no screenshot a crashed desktop-control
  // session left behind survives a start (D §5.7 step 4).
  sweepComputerFolders(userData, line => logger.warn(line))
  const confirm = nativeDesktopControlConfirmation<WebContents, BrowserWindow>({ windowFor: senderWindow, showMessageBox: (window, options) => dialog.showMessageBox(window, options) })
  const control: DesktopControl<WebContents> = createDesktopControl<WebContents>({
    platform: process.platform, userData, store, agentFor: id => agents.get(id), sessions,
    machine: process.platform === 'win32' ? createMachineOwner({ userData, log: line => logger.warn(line) }) : null,
    overlay: new DesktopOverlay(), startHelper: () => startDesktopHelper(),
    // An owner that appeared after the enable's checks (another window took control meanwhile) refuses the dialog too.
    confirm: confirmUnlessLocked(() => control.locked(), confirm),
    push: event => {
      push(event)
      if (event.type === 'desktop_control') changed(event)
    },
    log: line => logger.warn(line)
  })
  return control
}

/** The chat terminals and sign-in terminals with the context delivery that serves board messages through them. */
interface ContextTerminals extends Pick<ChatProcesses, 'terminals' | 'logins' | 'deliveries' | 'contextDelivery' | 'resumeChat'> {
  boardTransport: BoardContextTransport
  mailTransport: MailTransport
}

/**
 * The same observer, ledger and same-chat transport serve board messages, peer monitoring and native input. Delivery
 * wakes a chat and gives it a pending body on its stored surface (`resumeChatOnSurface`, `pasteBoardOnSurface`)
 * through `agentChats`, the GUI manager built after the terminals: a GUI chat never gets a PTY.
 */
function createContextTerminals(
  store: ChatStore, options: Omit<Parameters<typeof createTerminalProcesses>[1], 'beforeContextPaste'>,
  push: ReturnType<typeof createChatPush>, agentChats: () => Pick<AgentChatSessions, 'start' | 'send'>
): ContextTerminals {
  const userData = app.getPath('userData')
  const deliveries = createConversationDeliveries({
    userData, onChanged: (folder, chatId) => push({ type: 'chats_changed', folder, chatId })
  })
  const agentKind = (chat: ChatRecord): AgentView['kind'] => options.agents.get(chat.agent)?.kind ?? 'custom'
  const contextDelivery = createAgentContextDelivery({ userData, deliveries, agentKind })
  const { terminals, logins } = createTerminalProcesses(store, {
    ...options, beforeContextPaste: (chat, messageId, content) => contextDelivery.reserveBoardInput(chat, messageId, content)
  })
  const resumeChat = (chat: ChatRecord): Promise<string | null> => resumeChatOnSurface({ terminals, agentChats: agentChats() }, chat)
  const boardTransport: BoardContextTransport = {
    resolveFolder: (folder) => options.folders.trackedFolder(folder),
    getChat: (ref) => store.getChat(ref),
    resume: resumeChat,
    paste: (chat, message) => pasteBoardOnSurface({
      terminals, agentChats: agentChats(), agentKind, reserveBoardInput: (recipient, id, content) => contextDelivery.reserveBoardInput(recipient, id, content)
    }, chat, message)
  }
  const mailTransport: MailTransport = createMailTransport({ agentKind, agentChats, terminals, delivery: contextDelivery })
  return { terminals, logins, deliveries, contextDelivery, resumeChat, boardTransport, mailTransport }
}

/**
 * The chat records over `store` with their mailboxes, provisioned, bound, suspended and deleted as the person through
 * each folder's own desktop workspace; deleting an OMP chat removes its own folder, and a project-less chat its scratch folder.
 */
function createMailboxRecords(
  store: ChatStore,
  deps: { folders: Pick<FolderRegistry, 'resolve' | 'list'>; workspaces: Pick<WorkspacePool, 'get' | 'background'>; agents: Pick<AgentRegistry, 'get'>; activity: ActivityBindings }
): { records: ChatRecords; mailboxes: ChatMailboxes } {
  const userData = app.getPath('userData')
  const mailboxes = createChatMailboxes({
    workspaceFor: (folder, background) => desktopWorkspace(deps.folders, deps.workspaces, folder, background),
    membersFor: folder => forgeReachFolders(folder, deps.folders.list().filter(member => member.initialized && member.available).map(member => member.path)),
    store,
    ledger: { file: join(userData, 'agents', 'mailboxes.jsonl'), fs: nodeChatStoreFs },
    log: (line) => {
      logger.warn(line)
    }
  })
  const records = createChatRecords({
    store,
    activity: deps.activity,
    agentFor: (id) => deps.agents.get(id),
    removeOmpFolder: (id) => removeOmpFolder(userData, id),
    removeAntigravityFolder: (id) => removeAntigravityFolder(userData, id),
    removeScratch: (id) => removeScratchFolder(userData, id),
    mailboxes,
    onError: (error) => {
      logger.error('Finishing a chat deletion failed:', error)
    }
  })
  return { records, mailboxes }
}

/**
 * Both owners of the chats' processes released together (`releasingChatOwners`): a removed agent's, and an untracked
 * folder's, whose desktop control ends first and whose chat mailboxes are then suspended before `forget`.
 */
function ownerRelease(
  owners: Pick<ChatProcesses, 'releaseFolder' | 'endAgent'>, mailboxes: ChatMailboxes, store: ChatStore
): Pick<ChatProcesses, 'releaseFolder' | 'endAgent'> {
  return {
    endAgent: owners.endAgent,
    releaseFolder: (folder, forget, relatedFolders = []) =>
      owners.releaseFolder(folder, async () => {
        for (const path of [folder, ...relatedFolders]) await mailboxes.suspendFolder(path, store.listChats(path))
        await forget()
      }, relatedFolders)
  }
}

/** The desktop's own workspaces, one per tracked folder, opened on first use; an error in one is logged with its folder. */
function openDesktopPool(): WorkspacePool {
  const home = darkMechanicusHome()
  const packRoot = gamedevPackRoot({ packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath })
  return createWorkspacePool({
    open: generation => openUtilityWorkspace(generation, home, {
      version: app.getVersion(), packaged: app.isPackaged, gamedevPackRoot: packRoot
    }),
    canonical: path => boundForgeRoot(nodeFs, home, realpathSync.native(path)),
    authority: currentForgeTransfer,
    onError: (path, error) => logger.error('Workspace error for ' + path, error),
    slowLog: logger
  })
}

/** GUI chats bind their threads to attempts whose claim token the folder's own project verifies, read-only. */
function guiClaims(folders: Pick<FolderRegistry, 'resolve'>, workspaces: Pick<WorkspacePool, 'get' | 'background'>): GuiClaimDeps {
  return {
    // The token stays in main and the project's utility process; it is never logged.
    verifyAttemptClaim: (folder, token) => desktopWorkspace(folders, workspaces, folder).call('claimedAttempt', token)
  }
}

/**
 * The Magos arbiter over the main settings and each tracked folder's own desktop workspace: verified thread bindings in
 * `activity`, the folder's registered worktrees as allowed roots, and fresh working folders under
 * `<userData>/agents/arbiter`. Its attention events go to the OS notifier through `wireAgentChats`.
 */
function arbiterWiring(
  folders: Pick<FolderRegistry, 'resolve'>, workspaces: Pick<WorkspacePool, 'get' | 'background'>, activity: ActivityBindings,
  settings: Pick<AppSettings, 'notifications'>
): ArbiterWiring {
  const worktrees = createWorktreeRoots()
  return {
    settings: () => settings.notifications(),
    arbiterReads: folder => desktopWorkspace(folders, workspaces, folder),
    bindings: activity,
    allowedRoots: folder => worktrees.rootsOf(folder),
    platform: process.platform,
    env: process.env,
    arbiterRoot: join(app.getPath('userData'), 'agents', 'arbiter'),
    log: logger
  }
}

/** The command layer's timelines through the desktop's own workspace, for finding the chat an attempt or a run is bound to by grant. */
function grantReads(workspaces: Pick<WorkspacePool, 'get' | 'background'>): GrantBindingReads {
  return {
    attemptTimeline: async (folder, attemptId) => workspaces.get(folder).getAttemptTimeline({ attemptId }),
    runTimeline: async (folder, runId, sinceSeq) => workspaces.get(folder).getRunTimeline({ runId, sinceSeq })
  }
}

/** The command-layer execution state used by board-conversation routing. */
function conversationReads(workspaces: Pick<WorkspacePool, 'get' | 'background'>): ConversationReads {
  return {
    openAttemptId: async (folder, epicId, ticketId) => {
      const ticket = await workspaces.get(folder).getTicket({ epicId, ticketId, view: 'saved' })
      return ticket.attempts.find((attempt) => !attempt.superseded && isLeasedAttemptState(attempt.state))?.id ?? null
    },
    activeRunId: async (folder, epicId) => {
      const workspace = workspaces.get(folder)
      const summary = (await workspace.getEpic({ epicId })).run
      if (summary === null || !isActiveRunState(summary.state)) return null
      const run = await workspace.getRun({ runId: summary.id })
      return run !== null && isActiveRunState(run.state) ? run.id : null
    }
  }
}

/** What the `chats:*` channels run over: the tracked folders, the connected agents, the chats and their terminals, the workspaces and the bindings old chats stored. */
interface ChatServices {
  folders: Pick<FolderRegistry, 'resolve' | 'list'>
  agents: Pick<AgentRegistry, 'get' | 'list' | 'upsert'>
  chats: ChatRecords
  store: ChatStore
  terminals: TerminalSessions
  /** The one GUI session manager `createChatProcesses` wired; never a second one. */
  agentChats: AgentChatSessions
  workspaces: Pick<WorkspacePool, 'get' | 'background'>
  activity: ActivityBindings
  mail: AgentMailDesktop
  folderDefaults: Pick<FolderAgentDefaults, 'get'>
  deliveries: ConversationDeliveries
  contextDelivery: AgentContextDelivery
  resumeChat: (chat: ChatRecord) => Promise<string | null>
  /** Skitarii model catalogs, for the worker catalog Start run writes for a Skitarii Magos. */
  ompModels: Pick<OmpModels, 'catalogModels'>
  /** Every chat model catalog (`chatModelCatalogs`), which new chats' models and thinking levels are checked against. */
  chatModels: Pick<ChatModels, 'catalogModels'>
  /** Suspends an archived chat's mailbox (the epic chat cleanup's Archive). */
  suspendChatMail: (chat: ChatRecord) => Promise<void>
  /** The desktop-local app database: the epic chat cleanup's "already asked" markers live here, never in a project. */
  appDb: Db
  /** Desktop control's lock and owner: board messages to any chat but the owner are refused while it is on. */
  voiceLock: VoiceLock
}

/** One host as another host's Magos worker catalog sees it: the connected agent, its sign-in state and its model catalog. */
function hostWorkers(kind: 'antigravity' | 'omp', agents: Pick<AgentRegistry, 'get' | 'list' | 'upsert'>, models: Pick<ChatModels, 'catalogModels'>): HostWorkers {
  return {
    agent: () => agents.list().find(agent => agent.kind === kind) ?? null,
    signedIn: async agent => (await getCurrentAgentAuthStatus({ ...agent, kind }, codexPathResolver(agents), agentRunDeps())).state === 'signed_in',
    models
  }
}

/** The connected agents with their sign-in state, for Start planner; a custom CLI has no sign-in check, so pickChatAgent treats it as not signed in. */
function plannerAgents(agents: Pick<AgentRegistry, 'list' | 'upsert'>): PlannerAgents {
  return {
    list: () => agents.list(),
    checkAuth: async (agent) => agent.kind === 'custom'
      ? { state: 'unchecked', reason: 'A custom CLI has no sign-in check.' }
      : getCurrentAgentAuthStatus({ ...agent, kind: agent.kind }, codexPathResolver(agents), agentRunDeps())
  }
}

/** Serves the `chats:*` and `chatMail:*` channels over the chat records; Start run starts the orchestrator chat's terminal. */
function startChats(ipc: Pick<IpcMain, 'handle'>, services: ChatServices): void {
  const { folders, agents, chats, store, terminals, agentChats, workspaces, activity, folderDefaults, deliveries, contextDelivery, resumeChat, ompModels, chatModels, voiceLock } = services
  const reads = conversationReads(workspaces)
  const handlers = createChatHandlers({
    registry: folders,
    agents,
    chats,
    terminals,
    agentChats,
    plannerAgents: plannerAgents(agents),
    workerCatalog: createWorkerCatalog({ userData: app.getPath('userData'), models: ompModels, agentFor: id => agents.get(id), antigravity: hostWorkers('antigravity', agents, chatModels), skitarii: hostWorkers('omp', agents, ompModels) }),
    // New chats' Skitarii and Codex models are checked against the same catalogs (and caches) as agentChat:models.
    models: chatModels,
    voiceLock,
    // Every window hears of a chat created, renamed or deleted, so none keeps a stale list.
    push: createChatPush(() => BrowserWindow.getAllWindows()),
    boundThreads: (folder, target) => listBoundThreads(activity, folder, target),
    boundTerminal: (folder, target) => findBoundTerminal({ reads: grantReads(workspaces), store }, folder, target),
    conversation: {
      workspace: (folder) => workspaces.get(folder),
      reads,
      deliveries,
      contextDelivery,
      resume: resumeChat,
      defaultAgent: (folder) => folderDefaults.get(folder)
    },
    // The same desktop commands the Start run button runs, through the folder's own workspace.
    runs: {
      getEpic: (folder, epicId) => workspaces.get(folder).getEpic({ epicId }),
      queueRun: (folder, epicId) => workspaces.get(folder).queueRun({ epicId })
    },
    // The transfer the Transfer to Linear button authorized, read through the folder's own workspace.
    transfers: {
      getEpic: (folder, epicId) => workspaces.get(folder).getEpic({ epicId }),
      getTransfer: (folder, epicId) => workspaces.get(folder).getTransfer({ epicId })
    },
    // The same Play and Kick back commands as the board, run as the person through the folder's own workspace.
    kanban: {
      play: (folder, cardId) => workspaces.get(folder).playKanbanCard({ cardId }),
      kickBack: (folder, input) => workspaces.get(folder).kickBackKanbanCard(input),
      branch: async (folder) => (await workspaces.get(folder).getStorageStatus()).branch.current
    },
    onUnexpectedError: (error) => {
      logger.error('Chat request failed:', error)
    }
  })
  registerChatIpc(ipc, handlers)
  registerChatMailIpc(ipc, services.mail.handlers)
  startEpicChatCleanup(ipc, services)
}

/** The epic chat cleanup prompt's channels (`epicChatCleanup.ts`); its "already asked" markers live in the app database. */
function startEpicChatCleanup(ipc: Pick<IpcMain, 'handle'>, { folders, store, chats, agentChats, terminals, workspaces, suspendChatMail, appDb }: ChatServices): void {
  const onUnexpectedError = (error: unknown): void => logger.error('Epic chat cleanup failed:', error)
  const cleanup = createEpicChatCleanup({
    folders, store, chats,
    // Archive stops the GUI process and the terminal like a delete, but keeps the record (marked archived).
    stop: (ref, then) => agentChats.deleteChat(ref, () => terminals.deleteChat(ref, then)),
    suspendMail: suspendChatMail,
    // Background reads: asking every tracked folder never takes a screen slot or evicts a foreground owner.
    epics: folder => workspaces.background(folder).listEpics(),
    // A run the project does not have (deleted, or another project's) is no epic's; any other failure is thrown, so the
    // epic is asked about again next time instead of being marked asked.
    runEpic: async (folder, runId) => {
      try {
        return (await workspaces.background(folder).getRun({ runId }))?.epicId ?? null
      } catch (error) {
        if (error instanceof DomainError && error.code === 'not_found') return null
        throw error
      }
    },
    markers: createEpicPromptMarkers(appDb),
    push: createChatPush(() => BrowserWindow.getAllWindows()),
    onUnexpectedError
  })
  registerEpicCleanupIpc(ipc, createEpicCleanupHandlers(cleanup, { onUnexpectedError }))
}

/** What `terminals:attach` and `agents:signIn` run over. */
interface TerminalServices {
  folders: Pick<FolderRegistry, 'resolve'>
  agents: Pick<AgentRegistry, 'get'>
  store: ChatStore
  terminals: TerminalSessions
  logins: LoginTerminals
  /** Desktop control's lock: terminal and sign-in input frames are dropped while it is on. */
  locked: () => boolean
}

/** Serves `terminals:attach` over the chat terminals and `agents:signIn` over the sign-in terminals, posting each running one's port to its frame. */
function startTerminals(ipc: Pick<IpcMain, 'handle'>, services: TerminalServices): void {
  const handlers = createTerminalHandlers({
    registry: services.folders,
    store: services.store,
    sessions: services.terminals,
    agents: services.agents,
    logins: services.logins,
    locked: services.locked,
    channel: () => {
      const { port1, port2 } = new MessageChannelMain()
      return { local: port1, remote: port2 }
    },
    onUnexpectedError: (error) => {
      logger.error('Terminal request failed:', error)
    }
  })
  registerTerminalIpc(ipc, handlers)
}

/** Heartbeats open workspaces; the returned close releases them first and then the app-wide database. */
function runLifecycle(pool: WorkspacePool, appDb: Db): () => Promise<void> {
  const timer = setInterval(() => pool.heartbeatAll(), HEARTBEAT_INTERVAL_MS)
  timer.unref()
  return async () => {
    clearInterval(timer)
    await pool.closeAll()
    appDb.close()
  }
}

/** Moves the legacy JSON agent list into the app database once, then opens the SQL-backed registry. */
function openAgentRegistry(appDb: Db): AgentRegistry {
  importLegacyAgents({
    db: appDb,
    file: join(app.getPath('userData'), 'agents.json'),
    log: (line) => {
      logger.warn(line)
    }
  })
  return createAgentRegistry({ db: appDb })
}

/** Clones into the folder kept in `userData/clone.json`, chosen only with the native dialog, and tracks each finished clone. */
function startClones(forge: Pick<ReturnType<typeof startForge>, 'openProject' | 'openWorld'>, folders: Pick<FolderRegistry, 'track'>, runner: GitRunner, github: GithubBridge): Cloner {
  return createCloner({
    runner,
    session: github,
    parents: createCloneParentStore({
      file: join(app.getPath('userData'), 'clone.json'),
      pickDirectory: () => showOpenDialog(CLONE_PARENT_DIALOG)
    }),
    registry: folders, openProject: forge.openProject, openWorld: forge.openWorld,
    onProgress: createProgressBroadcaster(() => BrowserWindow.getAllWindows())
  })
}

/**
 * Serves the `git:*` channels over the real git runner, for the tracked folders only, and clones into the folder
 * chosen with the native dialog. Network operations authenticate with the GitHub session (in main: the token never
 * reaches a window) and broadcast their progress; pull requests are read through the session's API client. Returns
 * the runner and the per-repository operation locks, shared with learning approval (DM-956).
 */
function startGit(forge: Pick<ReturnType<typeof startForge>, 'openProject' | 'openWorld'>, ipc: Pick<IpcMain, 'handle'>, folders: Pick<FolderRegistry, 'resolve' | 'track' | 'list'>, github: GithubBridge): SharedGit {
  const runner = createGitRunner()
  const operations = createOperationLocks(runner)
  registerGitIpc(
    ipc,
    createGitHandlers({
      registry: folders,
      clones: startClones(forge, folders, runner, github),
      runner,
      operations,
      trashItem: (path) => shell.trashItem(path),
      openPath: (path) => shell.openPath(path),
      session: { getAccount: github.getAccount, getToken: github.getToken },
      client: github.client,
      onProgress: createProgressBroadcaster(() => BrowserWindow.getAllWindows()),
      onUnexpectedError: (error) => {
        logger.error('Git request failed:', error)
      }
    })
  )
  return { runner, operations }
}

/** The one Git runner and Source control operation locks main's Git work shares. */
interface SharedGit {
  runner: GitRunner
  operations: OperationLocks
}

/**
 * DM-956: the `dm:approveLearningCard` channel over the shared runner and locks, through each tracked folder's own
 * desktop workspace. At startup each available, set-up folder recovers the approvals this machine left in progress;
 * DM-983: only a folder whose database holds such an approval opens its workspace for it.
 */
function startLearningApprovals(ipc: Pick<IpcMain, 'handle'>, registry: Pick<FolderRegistry, 'resolve' | 'list'>, pool: WorkspacePool, git: SharedGit): LearningApprovalController {
  const approvals = createLearningApprovals({
    resolve: (folder) => registry.resolve(folder),
    workspace: (folder) => pool.get(folder),
    git: { ...git, cards: createLearningIntegrationLocks() }
  })
  registerLearningApprovalIpc(ipc, createLearningApprovalHandlers(approvals))
  const home = darkMechanicusHome()
  for (const folder of registry.list()) {
    if (!folder.initialized || !folder.available || !mayHavePendingLearningApprovals(folder.path, home)) continue
    approvals.recover(folder.path).catch((error: unknown) => logger.error('Learning approval recovery failed for ' + folder.path, error))
  }
  return approvals
}

/** GitHub sign-in first, then the git channels that use its session; returns the session for main's other code. */
/** GitHub calls go through Chromium's network stack, which follows the system proxy settings. */
const githubFetch: HttpFetch = (url, request) => net.fetch(url, request)

/**
 * Serves the `github:*` channels: sign-in with this computer's GitHub CLI login, the account kept in
 * `userData/github-account.json` with its token encrypted by `safeStorage`, and the account's repositories.
 * Returns the main-side GitHub session.
 */
function startGithub(ipc: Pick<IpcMain, 'handle'>): GithubBridge {
  const broadcast = createGithubBroadcaster(() => BrowserWindow.getAllWindows())
  const crypto = {
    // On Linux without a keyring, safeStorage "encrypts" with a fixed password (`basic_text`): that is plain text in disguise.
    isAvailable: () =>
      safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
    encrypt: (text: string) => safeStorage.encryptString(text),
    decrypt: (data: Buffer) => safeStorage.decryptString(data)
  }
  const store = createAccountStore({ file: join(app.getPath('userData'), 'github-account.json'), crypto })
  const session = createGithubSession({ store, onAccountChanged: broadcast.accountChanged })
  // gh is looked up on every sign-in, so one installed while the app runs is found.
  const gh = createGhCli({ run: runGhProcess, env: process.env, platform: process.platform, exists: isExecutableFile })
  const client = createSessionClient(session, { fetch: githubFetch, appVersion: app.getVersion() })
  const repositories = createRepositoryList({ client, session })
  const handlers = createGithubHandlers({
    session,
    readGhToken: (signal) => gh.readGhToken(signal),
    // A fresh token is not stored yet, so a 401 here has no account to sign out.
    fetchUser: (token) => createGithubClient({ fetch: githubFetch, getToken: () => token, appVersion: app.getVersion(), onUnauthorized: () => undefined }).getUser(),
    onUnexpectedError: (error) => {
      logger.error('GitHub request failed:', error)
    },
    listRepositories: (refresh) => repositories.list(refresh)
  })
  registerGithubIpc(ipc, handlers)
  return { getAccount: session.getAccount, getToken: session.getToken, client }
}
/**
 * Serves stored images to the window (`dm-attachment:`), each read through its folder's own workspace, and opens stored
 * documents in the system viewer over the same lookup (`attachments:openExternal`, DM-1139).
 */
function startAttachmentProtocol(ipc: Pick<IpcMain, 'handle'>, registry: FolderRegistry, pool: WorkspacePool): void {
  const { lookup, open } = attachmentWiring(registry, pool, (path) => shell.openPath(path))
  registerAttachmentProtocol(protocol, lookup)
  registerAttachmentOpenIpc(ipc, open)
}

/**
 * Serves the chats' images to the window (`dm-chat-image:`), each through the folder its per-run key names. Only the
 * default session's `protocol` gets the handler: a browser partition must never reach the chats' images.
 */
function startChatImageProtocol(registry: FolderRegistry, chatImages: ChatImages): void {
  registerChatImageProtocol(
    protocol,
    createChatImageLookup({ pathForKey: (key) => registry.pathForKey(key), read: (ref, id) => chatImages.read(ref, id) })
  )
}

/**
 * The installed app's own folders: the one holding the executable and `resources/`, and on macOS the `.app` bundle.
 * None in development, where the app runs from a source checkout that may well be the one chosen.
 */
function installedAppDirs(): string[] {
  if (!app.isPackaged) {
    return []
  }
  const bundle = process.platform === 'darwin' ? resolve(process.resourcesPath, '..', '..') : dirname(process.resourcesPath)
  return [dirname(process.execPath), bundle]
}

/**
 * Serves the `sourceCheckout:*` channels over `userData/source-checkout.json` (the checkout is chosen with the native
 * dialog) and returns the store, whose `requireAvailable` gates every write to the checkout.
 */
function startSourceCheckout(ipc: Pick<IpcMain, 'handle'>, registry: FolderRegistry): SourceCheckouts {
  const checkouts = createSourceCheckouts({
    file: join(app.getPath('userData'), 'source-checkout.json'),
    homeDir: app.getPath('home'),
    dmHome: darkMechanicusHome(),
    registry,
    installedAppDirs
  })
  registerSourceCheckoutIpc(
    ipc,
    createSourceCheckoutHandlers({ checkouts, registry,
      pickDirectory: (defaultPath) => showOpenDialog({ ...SOURCE_CHECKOUT_DIALOG, defaultPath }) })
  )
  return checkouts
}

/** Serves the `corrections:*CrossRepo` channels: corrective work a tracked folder's retro asks of the chosen checkout. */
function startCrossRepoCorrections(ipc: Pick<IpcMain, 'handle'>, registry: FolderRegistry, pool: WorkspacePool, checkouts: SourceCheckouts): void {
  const handlers = createCrossRepoCorrectionHandlers({
    registry,
    pool,
    checkouts,
    onUnexpectedError: (error) => {
      logger.error('Cross-repository correction failed:', error)
    }
  })
  registerCrossRepoCorrectionIpc(ipc, handlers)
}

/**
 * The person's inbox and seen cursor, plus automatic same-chat context delivery, through each folder's held desktop
 * workspace. The unconditional monitor also resumes durable pending board messages after a restart.
 */
function createChatMail(services: {
  folders: Pick<FolderRegistry, 'resolve' | 'list'>
  /** The registered sanctums, swept with the tracked folders (`docs/design/cults.md`, section 5). */
  sanctums: Pick<SanctumRegistry, 'list'>
  store: ChatStore
  mailboxes: ChatMailboxes
  workspaces: Pick<WorkspacePool, 'get' | 'background'>
  contextDelivery: AgentContextDelivery
  resumeChat: (chat: ChatRecord) => Promise<string | null>
  boardTransport: BoardContextTransport
  mailTransport: MailTransport
  recovery: { poll(folder: string): Promise<void> }
  cultWake: NonNullable<AgentMailDesktopDeps['cultWake']>
}): AgentMailDesktop {
  return createAgentMailDesktop({
    registry: services.folders,
    store: services.store,
    routedChats: async (member, background) => {
      const tracked = services.folders.list()
      const parent = tracked.find(folder => folder.path === member)?.forgeParent
      const world = tracked.find(folder => folder.path === parent && folder.available && (folder.forgeWorld || folder.forgeIssue))
      if (world === undefined) return []
      const routes = await Promise.all(services.store.listChats(world.path).map(async chat =>
        (await services.mailboxes.routes(chat, member, background)).map(route => ({ ...chat, endpointId: route.endpointId }))))
      return routes.flat()
    },
    folders: () => [...services.folders.list().flatMap((folder) => folder.initialized && folder.available ? [folder.path] : []), ...services.sanctums.list()],
    workspaceFor: (folder, background) => desktopWorkspace(services.folders, services.workspaces, folder, background),
    delivery: { hasMessage: (chat, message) => services.contextDelivery.hasMessage(chat, message), resume: services.resumeChat, mail: services.mailTransport },
    cultWake: services.cultWake,
    board: { poll: async (folder) => {
      await services.contextDelivery.reconcileBoard(folder, services.boardTransport)
      await services.recovery.poll(folder)
    } },
    push: createChatMailPush(() => BrowserWindow.getAllWindows()),
    onUnexpectedError: (error) => {
      logger.error('Chat mail request failed:', error)
    }
  })
}

/** The quit with chat usage collected until it begins, on this process's environment and the built session reader. */
function collectingUsage(deps: Omit<ChatUsageDeps, 'userData' | 'env' | 'platform' | 'reader' | 'now' | 'log'>, quit: DesktopBridge['chats']): DesktopBridge['chats'] {
  const reader = openSessionSamplesLane(join(__dirname, 'sessionSamplesWorker.js'))
  return startChatUsage({ ...deps, userData: app.getPath('userData'), env: process.env, platform: process.platform, reader, now: Date.now, log: logger }, quit)
}

/** The bridge's quit and close with the mail monitors stopped first: before the chats are disposed and before any workspace closes. */
function stoppingMailFirst(mail: AgentMailDesktop, chats: DesktopBridge['chats'], close: () => Promise<void>): Pick<DesktopBridge, 'chats' | 'close'> {
  return {
    chats: {
      busy: chats.busy,
      dispose: () => {
        mail.dispose()
        return chats.dispose()
      }
    },
    close: async () => {
      mail.dispose()
      await close()
    }
  }
}

/**
 * DM-956: the quit also waits for learning approvals: they keep it busy, and disposing aborts every approval at once
 * and waits for each workflow and every Git process it started to exit, alongside the chats.
 */
function drainingApprovals(chats: DesktopBridge['chats'], approvals: LearningApprovalController): DesktopBridge['chats'] {
  return {
    busy: () => chats.busy() || approvals.busy(),
    dispose: async () => {
      await Promise.all([chats.dispose(), approvals.dispose()])
    }
  }
}

/** What the cult runs are supervised over: the chat processes' records, GUI chat sessions and grants, the sanctum-aware gates. */
interface CultServiceDeps {
  appDb: Db
  registry: FolderRegistry
  gates: FolderRegistry
  sanctums: SanctumRegistry
  agents: AgentRegistry
  pool: WorkspacePool
  processes: Pick<ChatProcesses, 'chats' | 'store' | 'agentChats' | 'grants' | 'mailboxes' | 'setCultDispatcher' | 'setCultWake'>
  /** The chat model catalogs (`chatModelCatalogs`): an Antigravity cult's models are its catalog. */
  chatModels: ChatModels
  ipc: Pick<IpcMain, 'handle'>
}

/** The `cults:*` channels over the supervisor, the store and the launcher, and the `cults:event` push of every run change. */
function serveCults(deps: CultServiceDeps, services: Pick<CultHandlerDeps, 'cults' | 'supervisor' | 'launcher' | 'models' | 'pipeline' | 'documents'>): void {
  const handlers = cultHandlers({
    appDb: deps.appDb, registry: deps.registry, renderPdf: (markdown) => renderResumePdf(markdown),
    gateWorkspace: (folder) => desktopWorkspace(deps.gates, deps.pool, folder),
    // The person's own export, through the tracked folder's desktop commands; a sanctum is never a target.
    folderWorkspace: (folder) => desktopWorkspace(deps.registry, deps.pool, folder)
  }, services)
  registerCultIpc(deps.ipc, handlers)
  forwardCultEvents(services, () => BrowserWindow.getAllWindows())
}

/** Each host's cult model catalog, over the connected agent of its kind. */
function cultModelCatalogs(deps: Pick<CultServiceDeps, 'agents' | 'chatModels'>): CultHandlerDeps['models'] {
  return {
    omp: createOmpModelCatalog({
      ompPath: () => deps.agents.list().find((agent) => agent.kind === 'omp')?.executablePath ?? null, deps: agentRunDeps()
    }),
    antigravity: createAntigravityCultModelCatalog({
      agent: () => deps.agents.list().find((agent) => agent.kind === 'antigravity') ?? null,
      catalogModels: deps.chatModels.catalogModels
    })
  }
}

/** World chats have a mailbox in each reachable project, never one in the world root. Pick one shared route
 * before dispatch: one transaction sends the whole order, and a failed send is never retried in another project. */
function cultOrders({ processes: { store, mailboxes }, gates, pool }: CultServiceDeps): Pick<CultCommandDeps, 'orderRoute' | 'sendOrder'> {
  return {
    orderRoute: async (run, chatIds) => {
      const chats: ChatRecord[] = []
      for (const id of chatIds) {
        const chat = store.getChat({ folder: run.workDir, id })
        if (chat?.cultRunId !== run.id) return null
        chats.push(chat)
      }
      const [sender, ...recipients] = chats
      const members = chats.map(({ id, grantIds }) => ({ id, grantIds }))
      for (const { folder } of await mailboxes.routes(sender!)) {
        const routes = await Promise.all(recipients.map(chat => mailboxes.routes(chat, folder)))
        if (!routes.every(list => list.some(route => route.folder === folder))) continue
        if (folder === run.workDir) return { folder }
        const grants = await desktopWorkspace(gates, pool, folder).call('cultOrderGrants', members)
        if (grants) return { folder, grants }
      }
      return null
    },
    sendOrder: (order) => desktopWorkspace(gates, pool, order.folder).call('sendCultOrder', order)
  }
}

/**
 * The cult supervisor (`docs/design/cults.md`, section 3): runs left active by a crash are marked interrupted at once,
 * and the processes and upgrades they left ended. Every member runs as a GUI chat (`cultMemberHost.ts`): the Magos
 * interactive, acolytes watch-only, no terminals.
 */
function startCults(deps: CultServiceDeps): CultSupervisor {
  const userData = app.getPath('userData')
  const documents = foundingDocuments(userData)
  const cults = createCultStore({ db: deps.appDb, documents })
  const { chats, store, agentChats, grants } = deps.processes
  const host = createCultMemberHost({ userData, sessions: agentChats, onError: logger.error.bind(logger, 'Cult member shutdown failed:') })
  const control = createCultControl({ userData, epochOf: (chatId) => host.generationOf(chatId), host })
  const models = cultModelCatalogs(deps)
  const council = createPlanForgeCouncil({
    cults, workspaceFor: (folder) => desktopWorkspace(deps.gates, deps.pool, folder),
    grantIdsOf: (run, chatId) => store.getChat({ folder: run.workDir, id: chatId })?.grantIds ?? []
  })
  const launcher = createCultLauncher({
    cults, documents, folders: deps.registry, sanctums: deps.sanctums, chats, host, control, userData, dmHome: darkMechanicusHome(),
    workspaceFor: (folder) => desktopWorkspace(deps.gates, deps.pool, folder),
    closeWorkspace: (folder) => deps.pool.close(folder),
    cheapestModel: async (agent) => cheapest((await models[agent].list()).options)?.id ?? null,
    bindTarget: (run) => council.bind(run), onError: (error) => logger.error('Cult member shutdown request failed:', error)
  })
  const ledger = createCultLedger({ userData })
  const supervisor = createCultSupervisor({
    cults, launcher, host, control, ledger, grants, chatStore: store, userData,
    revokeGrantIn: async (folder, grantId) => {
      await desktopWorkspace(deps.gates, deps.pool, folder).revokeGrant({ grantId })
    },
    folders: deps.registry, leftovers: systemLeftovers(),
    onError: (error) => logger.error('Cult supervision failed:', error)
  })
  void supervisor.reconcileOnStartup().catch((error: unknown) => logger.error('Cult startup recovery failed:', error))
  deps.processes.setCultWake(createCultWake({
    userData, supervisor, chats: store, epochOf: (chatId) => host.generationOf(chatId), host,
    onError: (error) => logger.error('Cult wake failed:', error)
  }))
  const shrines = createCultShrines({ cults, supervisor, onError: (error) => logger.error('Cult Shrine watch failed:', error) })
  registerShrineProtocol(protocol, createShrineLookup((runId) => cults.getRun(runId)))
  const pipeline = cultPipeline(deps.appDb, cults, deps.processes.store, (folder) => desktopWorkspace(deps.gates, deps.pool, folder))
  deps.processes.setCultDispatcher(announcingDispatcher(createCultDispatcher({
    supervisor, cults, council, shrines, pipeline,
    models: async (agent) => (await models[agent].list()).options,
    ...cultOrders(deps),
    targetRevision: planTargetRevision(cults, (folder, epicId) => desktopWorkspace(deps.gates, deps.pool, folder).getEpic({ epicId })),
    folderGrants: (runId, chatId) => ledger.grants().flatMap((grant) =>
      grant.runId === runId && grant.chatId === chatId && grant.kind === 'folder_access' && grant.tokenFile !== null ? [{ folder: grant.folder, tokenFile: grant.tokenFile }] : []),
  }), supervisor))
  serveCults(deps, { cults, supervisor, launcher, models, pipeline, documents })
  // Quitting ends every run (which stops its Shrine watch), then closes what is left.
  return { ...supervisor, dispose: async () => { await supervisor.dispose(); shrines.dispose() } }
}

/**
 * Founding documents live outside every sanctum; unclaimed staged files from an earlier start are pruned here. The
 * native dialog opens over the focused window when there is one.
 */
function foundingDocuments(userData: string): CultDocuments {
  return createCultDocuments({
    userData,
    dialog: overFocused(() => BrowserWindow.getFocusedWindow(), {
      parented: (parent, options) => dialog.showOpenDialog(parent, options), alone: (options) => dialog.showOpenDialog(options)
    })
  })
}

/** Serves the `knowledge:*` channels: layer status for a tracked folder, and the overall repository chosen only with the native picker. */
function startKnowledge(ipc: Pick<IpcMain, 'handle'>, registry: Pick<FolderRegistry, 'resolve' | 'storageMode'>): void {
  registerKnowledgeIpc(
    ipc,
    createKnowledgeHandlers({
      registry,
      dmHome: darkMechanicusHome(),
      fs: nodeFs,
      gitRunner: createGitRunner(),
      pickKnowledgeRepository: () => showOpenDialog(KNOWLEDGE_DIALOG)
    })
  )
}

/** The tracked folders, kept in `userData/folders.json`. */
function openFolderRegistry(): FolderRegistry {
  return createFolderRegistry({
    file: join(app.getPath('userData'), 'folders.json'),
    homeDir: app.getPath('home'),
    dmHome: darkMechanicusHome()
  })
}

/**
 * Registers the `dm:*`, `sourceCheckout:*`, `corrections:*CrossRepo`, `agents:*`, `knowledge:*`, `chats:*`, `chatMail:*`,
 * `terminals:*`, `git:*` and `github:*` IPC handlers on `ipc` (the sender-guarded registrar from `guardIpc`) and the
 * background heartbeat/shutdown for open workspaces.
 */
function telegramLifecycle(ipc: Pick<IpcMain, 'handle'>, registry: FolderRegistry, pool: WorkspacePool, appDb: Db) {
  const stopTelegram = startTelegram(ipc, darkMechanicusHome())
  // Polls as background work, so it never takes a workspace process from the screen.
  const stopAttentionFeed = startAttentionFeed({
    folders: () => registry.list().filter(folder => folder.initialized && folder.available).map(folder => folder.path),
    workspace: folder => desktopWorkspace(registry, pool, folder, true), home: darkMechanicusHome()
  })
  const closeStores = runLifecycle(pool, appDb)
  return async () => { stopAttentionFeed(); stopTelegram(); await closeStores() }
}

type ForgeBridgeOptions = Pick<ChatProcesses, 'chats' | 'store' | 'terminals' | 'agentChats' | 'contextDelivery' | 'suspendChatMail'> & {
  registry: FolderRegistry
  pool: WorkspacePool
  github: GithubBridge
  skills: readonly SkillDefinition[]
  agents: AgentRegistry
  folderDefaults: ReturnType<typeof createFolderAgentDefaults>
}

function startForgeBridge(ipc: Pick<IpcMain, 'handle'>, options: ForgeBridgeOptions) {
  const { registry, pool, github, skills } = options
  const onRenameRetry = (code: string, file: string): void => logger.info(`Forge file rename refused (${code}) for ${file}; trying again.`)
  return startForge(ipc, {
    registry, pool, session: github, home: darkMechanicusHome(), pickDirectory, cleanup: source => cleanupForgeSource(source, skills, onRenameRetry),
    onRenameRetry, syncLog: logger,
    onFoldersChanged: () => {
      for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send('forge:foldersChanged')
    },
    publish: name => publishForgeRepository(name, github.getToken(), net.fetch.bind(net)),
    provisioning: {
      journal: join(app.getPath('userData'), 'forge', 'provisioning.json'),
      publisher: createForgeRepositoryPublisher(github, githubFetch),
      discover: repository => discoverGithubForgeSetup(repository, github, (url, request) => net.fetch(url, request))
    },
    setup: forgeSetupChatOptions(options),
    ...forgeAgentSessions({
      ...options,
      checkAuth: async id => {
        const agent = options.agents.get(id)
        return agent === null || agent.kind === 'custom' || agent.needsReview ? 'unchecked' :
          (await getCurrentAgentAuthStatus({ ...agent, kind: agent.kind }, codexPathResolver(options.agents), agentRunDeps())).state
      },
      beforeArchive: options.suspendChatMail,
      onError: error => logger.error('Forge resolver start failed:', error)
    })
  })
}

function forgeSetupChatOptions(
  { registry, pool, agents, folderDefaults, store, chats, terminals, contextDelivery }: ForgeBridgeOptions
): NonNullable<Parameters<typeof startForge>[1]['setup']> {
  const push = createChatPush(() => BrowserWindow.getAllWindows())
  const directory = join(app.getPath('userData'), 'forge')
  return {
    file: join(directory, 'onboarding.json'),
    scratch: join(directory, 'onboarding'),
    preferred: target => folderDefaults.get(target.member) ?? folderDefaults.get(target.root),
    agent: id => {
      const configured = agents.get(id)
      return configured === null || configured.needsReview ? null :
        JSON.stringify([configured.id, configured.kind, configured.executablePath, configured.version, configured.args])
    },
    getStandards: async member => (await desktopWorkspace(registry, pool, member).getProject()).deliveryStandards,
    getChat: ref => store.getChat(ref),
    findChat: (member, tag) => store.listChats(member).find(chat =>
      chat.forgeSetup?.intentId === tag.intentId && chat.forgeSetup.stepId === tag.stepId && chat.forgeSetup.mode === tag.mode),
    createChat: async request => chats.createChat(request),
    start: (chat, authorization) => terminals.start(chat, { kickoff: chat.firstPrompt!, forgeSetupAuthorization: authorization }),
    hasInput: (chat, text, cwd) => contextDelivery.hasInput({ ...chat, folder: cwd }, text),
    running: chatId => terminals.isRunning(chatId),
    announce: chat => push({ type: 'chats_changed', folder: chat.folder, chatId: chat.id })
  }
}

type BridgeHandlerOptions = Pick<ForgeBridgeOptions, 'registry' | 'pool' | 'agents' | 'folderDefaults' | 'skills'> &
  Pick<ChatProcesses, 'releaseFolder' | 'endAgent' | 'mail' | 'logins'> & {
    forge: ReturnType<typeof startForgeBridge>
    installer: ReturnType<typeof createInstaller>
    locked: () => boolean
  }

function bridgeHandlers(options: BridgeHandlerOptions) {
  const { registry, pool, releaseFolder, endAgent, mail, agents, folderDefaults, forge, installer, logins, skills, locked } = options
  const folderRunner = createGitRunner()
  return createDesktopHandlers({
    registry,
    pool,
    releaseFolder,
    stopMailMonitor: (folder) => mail.stopFolder(folder),
    agents,
    folderDefaults,
    pickDirectory: async (mode) => {
      const source = await pickDirectory()
      if (!source) return null
      return mode === 'forge-world' ? forge.openWorld(source) : forge.openProject(source)
    },
    pickExecutable,
    locateCodex: () => locateCodex(codexLocatorDeps()),
    probeAgent: probeExecutable,
    antigravityMcp: antigravityMcpFor(agents),
    installAgent: (kind) => installer.download(kind),
    checkAuth: (agent) => getCurrentAgentAuthStatus(agent, codexPathResolver(agents), agentRunDeps()),
    customAgents: createCustom(agents, locked),
    locked,
    // Removing an agent ends its chats' terminals and GUI processes, and its sign-in terminal.
    endAgentSessions: async (id) => {
      await Promise.all([endAgent(id), logins.endAgent(id)])
    },
    writeClipboard: (text) => clipboard.writeText(text),
    openExternal: (url) => shell.openExternal(url),
    folderTarget: tracked => sourceControlTarget(tracked, folderRunner, registry.list()),
    openPath: path => shell.openPath(path),
    gamedevPackVersion: () => readPackSource(gamedevPackRoot({
      packaged: app.isPackaged, appPath: app.getAppPath(), resourcesPath: process.resourcesPath
    }))?.tag ?? null,
    mcpConfig: mcpConfigFor,
    installSkills: (repoPath) => ({ written: installClaudeSkills(repoPath, skills) }),
    connectClaudeCode: (repoPath, { role, allowSave, replace }) =>
      writeMcpServer(repoPath, claudeCodeServer(mcpConfigFor(repoPath), { role, allowSave }), { replace }),
    previewBoardRemoval: (repoPath) => previewBoardRemoval(repoPath),
    removeBoardFiles: (repoPath, confirmed) => removeBoardFiles(repoPath, confirmed),
    onUnexpectedError: (error) => {
      logger.error('Desktop command failed:', error)
    }
  })
}

/**
 * Restart resume: Restart now lists each live run's Magos chat in `userData/agents/restart-resume.json`, beside the
 * chat store; this start consumes the marker and, after an update, resumes each one that still qualifies on its session.
 * Every start, not only an update, also resumes each open tooling incident's started Techmarine chat on its session.
 */
function startRestartResume({ registry, pool, store, terminals, agentChats, recovery }: {
  registry: Pick<FolderRegistry, 'resolve' | 'list'>; pool: Pick<WorkspacePool, 'get' | 'background'>
  store: ChatStore; terminals: Pick<TerminalSessions, 'isLive'>; agentChats: AgentChatSessions; recovery: DesktopToolingRecovery
}): void {
  const file = join(app.getPath('userData'), 'agents', 'restart-resume.json')
  setBeforeInstall(restartMarkerHook({
    file, version: () => app.getVersion(), now: () => new Date(), folders: () => registry.list().map(folder => folder.path), store,
    live: ref => agentChats.isLive(ref) || terminals.isLive(ref), log: logger
  }))
  const runs = chatRunCommands(registry, pool)
  void resumeAfterRestart({
    file, version: app.getVersion(), now: Date.now(), trackedFolder: folder => registry.resolve(folder), store,
    runActive: async (folder, runId) => {
      const run = await runs.getRun(folder, runId)
      return run !== null && isActiveRunState(run.state)
    },
    sessions: agentChats, log: logger
  })
  void resumeOpenRepairs({ recovery, sessions: agentChats, terminals, log: logger })
}

/** The settings channels over the main store's settings; an unexpected failure is logged. */
function startSettings(ipc: Pick<IpcMain, 'handle'>, settings: AppSettings): void {
  registerSettingsIpc(ipc, createSettingsHandlers({
    settings,
    onUnexpectedError: (error) => {
      logger.error('Settings request failed:', error)
    }
  }))
}

/**
 * Desktop control's lock for what is built before its owner: the native confirmations (D §5.6 rule 3), the human-only
 * commands and the IPC guard. The owner starts with the chats, before any IPC is registered; until then it reads locked.
 * `settled` resolves once the lock rests on a check (`DesktopControl.settled`), which the IPC guard waits for.
 */
type LockSource = Pick<DesktopControl<WebContents>, 'locked' | 'settled'>
function desktopLock(): { locked: () => boolean; settled: () => Promise<void>; bind(control: LockSource): void } {
  let control: LockSource | null = null
  return {
    locked: () => control === null || control.locked(),
    settled: () => control?.settled() ?? Promise.resolve(),
    bind: next => { control = next }
  }
}

/** Keeps the OMP usage allowance readings in the app database and refreshes them once at start. */
function startAllowances(db: Db, agents: AgentRegistry): Allowances {
  const allowances = createAllowances({
    db,
    readOmpUsage: async () => {
      const executablePath = agents.list().find(agent => agent.kind === 'omp')?.executablePath ?? null
      return executablePath === null ? null : readOmpUsageDocument(executablePath, agentRunDeps())
    },
    log: message => { logger.warn(message) }
  })
  void allowances.refresh()
  return allowances
}

/** The `usage:*` channels over the one usage ledger and the allowances, and their change push until the returned stop. */
function startUsage(ipc: Pick<IpcMain, 'handle'>, { ledger, allowances, agents, folders, pool }: {
  ledger: UsageLedger; allowances: Allowances; agents: Pick<AgentRegistry, 'list'>; folders: Pick<FolderRegistry, 'resolve' | 'list'>; pool: WorkspacePool
}): () => void {
  const report = createUsageReport({ ledger, agents, folders, listEpics: async folder => desktopWorkspace(folders, pool, folder).listEpics() })
  registerUsageIpc(ipc, createUsageHandlers({
    report, allowances,
    onUnexpectedError: (error) => {
      logger.error('Usage request failed:', error)
    }
  }))
  return startUsageChangedPush({ ledger, allowances, windows: () => BrowserWindow.getAllWindows() })
}

export function startDesktopBridge(skills: readonly SkillDefinition[], ipc: Pick<IpcMain, 'handle'>): DesktopBridge {
  const appDb = openAppDatabase(app.getPath('userData')), usage = createUsageLedger({ db: appDb, log: logger })
  const registry = openFolderRegistry()
  // Cult sanctums pass the untracked-folder gates through `gates.resolve`; Folders, reach and forge lists stay registry-only.
  // The cult launcher (`startCults`) prepares and starts runs over these same sanctums.
  const sanctums = createSanctumRegistry({ userData: app.getPath('userData') }), gates = withSanctums(registry, sanctums)
  const agents = openAgentRegistry(appDb), allowances = startAllowances(appDb, agents)
  const lock = desktopLock(), installer = createInstaller(agents, lock.locked)
  const pool = openDesktopPool(), folderDefaults = createFolderAgentDefaults({ db: appDb })
  // Which threads of old chats acted on which runs and attempts, as they stored it next to the chats.
  const activity = createActivityBindings({ file: join(app.getPath('userData'), 'agents', 'activity-bindings.jsonl') })
  const sourceCheckouts = startSourceCheckout(ipc, registry)
  const settings = createAppSettings({ db: appDb, confirm: confirmUnlessLocked(lock.locked, confirmNotificationSettings), logger }), notifier = startNotifications(ipc, registry, pool, settings)
  let verifySetup: TerminalSessionsDeps['assertForgeSetupLaunch']
  const chatImages = createChatImages({ root: join(app.getPath('userData'), 'agents', 'chat-images') })
  const { chats, quit, store, terminals, agentChats, human, desktopControl, logins, mail, mailboxes, grants, deliveries, contextDelivery, resumeChat, recovery, releaseFolder, endAgent, suspendChatMail, setChildChats, setCultDispatcher, setCultWake } = createChatProcesses({
    folders: gates, sanctums, agents, workspaces: pool, activity, settings, notify: event => notifier.notify(event), sourceCheckouts, chatImages, ipc, allowances, usage,
    assertForgeSetupLaunch: (chat, authorization) => {
      if (verifySetup === undefined) throw new Error('Forge setup launch authority is unavailable.')
      return verifySetup(chat, authorization)
    }
  })
  lock.bind(desktopControl)
  const github = startGithub(ipc)
  const forge = startForgeBridge(ipc, { registry, pool, github, skills, store, chats, terminals, agentChats, agents, folderDefaults, contextDelivery, suspendChatMail })
  verifySetup = forge.assertSetupLaunch
  const approvals = startLearningApprovals(ipc, registry, pool, startGit(forge, ipc, registry, github))
  const releasing: ChatProcesses['releaseFolder'] = (folder, forget, related = []) =>
    releaseFolder(folder, async () => { await approvals.release([folder, ...related]); await forget() }, related)
  const handlers = bridgeHandlers({ registry: gates, pool, releaseFolder: releasing, endAgent, mail, agents, folderDefaults, forge, installer, logins, skills, locked: lock.locked })
  registerDesktopIpc(ipc, handlers)
  startSettings(ipc, settings)
  const stopUsagePush = startUsage(ipc, { ledger: usage, allowances, agents, folders: gates, pool })
  registerYoloIpc(ipc, createYoloHandlers({ registry, grants, confirm: confirmUnlessLocked(lock.locked, confirmYolo) }))
  startCrossRepoCorrections(ipc, registry, pool, sourceCheckouts)
  startKnowledge(ipc, registry)
  startAttachmentProtocol(ipc, registry, pool)
  startChatImageProtocol(registry, chatImages)
  refreshClaudeCodeEntries(registry)
  const close = telegramLifecycle(ipc, registry, pool, appDb)
  const ompModels = skitariiModels(agentChats, agents, store), chatModels = chatModelCatalogs(agentChats, agents, store, ompModels), childChats = startChildChats({ store, agentChats, agents, chatModels, setChildChats })
  startChats(ipc, { folders: gates, agents, chats, store, terminals, agentChats, workspaces: pool, activity, mail, folderDefaults, deliveries, contextDelivery, resumeChat, ompModels, chatModels, suspendChatMail, appDb, voiceLock: desktopControl })
  startTerminals(ipc, { folders: gates, agents, store, terminals, logins, locked: lock.locked })
  startAgentChats(ipc, gates, agentChats, { models: chatModels, store, workspaces: pool, chatImages, agents, human, desktopControl })
  startRestartResume({ registry, pool, store, terminals, agentChats, recovery })
  const cults = startCults({ appDb, registry, gates, sanctums, agents, pool, ipc, processes: { chats, store, agentChats, grants, mailboxes, setCultDispatcher, setCultWake }, chatModels })
  const stores = async (): Promise<void> => { childChats.dispose(); notifier.dispose(); stopUsagePush(); await approvals.dispose(); await forge.stop(); await close() }
  const ending = collectingUsage({ ledger: usage, folders: registry, sanctums, agents, store, terminals, agentChats, ticketKeyOfAttempt: attemptTicketKeys(gates, pool) }, drainingApprovals(endingCults(quit, cults), approvals))
  return { ...stoppingMailFirst(mail, ending, stores), github, usage, locked: lock.locked, lockSettled: lock.settled }
}
