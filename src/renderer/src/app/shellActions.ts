import type { ChatRecord } from '../../../shared/agents/chat'
import type { CreateChatRequest, SummonChatRequest } from '../../../shared/agents/chatApi'
import type { CreateEpicInput } from '../../../shared/domain/api'
import type {
  AgentId,
  ClaudeCodeConnectRequest,
  FolderPickResult,
  TrackedFolderView
} from '../../../shared/desktop/api'
import type { WorkStatus } from '../../../shared/domain/status'
import type { BoardImportView, EpicConflictChoice, EpicDetailView, StorageMode } from '../../../shared/domain/views'
import { runCommand } from '../api/dm'
import type { Landing, TicketLanding, TicketScorecardLanding } from './landing'
import type { Selection } from './selection'
import {
  describeBoardImport,
  describeClaudeConnect,
  describeEpicConflictChoice,
  describeFlush,
  describeReconcile
} from './shellMessages'
import type { ToastTone } from './toastState'

export type BusyKey = 'initialize' | 'flush' | 'reconcile'

/** A link to a ticket: its epic, the ticket, and the attempt whose Activity tab opens, if one is named. */
type TicketLink = Omit<TicketLanding, 'kind'>

/** A link to a ticket's Scorecard tab: its epic, the ticket, and the run whose grade it reads (null: the newest attempt's run). */
type TicketScorecardLink = Omit<TicketScorecardLanding, 'kind'>

/** Choices on the onboarding screen that shape what Initialize does. */
export interface InitializeOptions {
  /** Where the project's records live: in the repository, or only in the home-directory database. */
  mode: StorageMode
  /** Also write `.mcp.json` so Claude Code can connect. Never set for a database-only project. */
  writeMcpConfig: boolean
  /** Then import the open epics of an old-style `board/` as drafts; the person opts in explicitly. */
  importBoard: boolean
  /** `multi_repo`: set the folder up over its child repositories (database only). Omitted for a single repository. */
  layout?: 'multi_repo'
}

/** The `initializeRepository` input for the onboarding choices; `layout` only for a folder of repositories. */
function initializeInput(options: InitializeOptions): { mode: StorageMode; layout?: 'multi_repo' } {
  return options.layout === undefined ? { mode: options.mode } : { mode: options.mode, layout: options.layout }
}

/** Onboarding connects Claude Code as an orchestrator (it plans and runs epics) that may save, and never replaces an existing entry. */
const ONBOARDING_CONNECTION: ClaudeCodeConnectRequest = { role: 'orchestrator', allowSave: true, replace: false }

/** Everything the actions need from the shell, so they can be exercised without React. */
interface ShellDeps {
  toasts: {
    push(tone: ToastTone, message: string): void
    reportError(error: unknown): void
  }
  folders: {
    pick(mode?: 'forge-world'): Promise<FolderPickResult>
    untrack(path: string): Promise<void>
    reload(): Promise<void>
  }
  /** A folder was just picked or cloned; told before it is selected. */
  arrived(folder: TrackedFolderView): void
  select(selection: Selection): void
  setFolderTab(folderPath: string, tab: 'source'): void
  /** Sets the request the screen opened next should take (a link from a chat), or forgets it (null). */
  land(landing: Landing | null): void
  reveal(path: string, bucket: WorkStatus | null): void
  /** Expands a folder and its Agents block. */
  revealAgents(path: string): void
  chats: {
    /** Resolves with the new chat, or null after reporting why it could not be created. */
    create(request: CreateChatRequest | SummonChatRequest): Promise<ChatRecord | null>
  }
  bucketOf(path: string, epicId: string): WorkStatus | null
  /** Refetch a folder's epic list and storage status. */
  refresh(path: string): void
  setBusy(key: BusyKey, value: boolean): void
  /** The folder Flush and Reconcile apply to. */
  selectedPath: string | null
}

export interface ShellActions {
  selectFolder(path: string): void
  selectEpic(path: string, epicId: string): void
  /** Opens a folder's Kanban board in the main area. */
  selectKanban(path: string, cardId?: string): void
  /** Opens a folder's Metrics dashboard in the main area. */
  selectMetrics(path: string): void
  /** Opens a folder's Learnings in the main area, with one learning's detail when named. */
  selectLearnings(path: string, learningId?: string): void
  /** Opens one of a folder's chats in the main area. */
  selectChat(path: string, chatId: string): void
  /**
   * Opens a ticket in its epic's workspace: the ticket's panel, and its Activity tab for the attempt when the link
   * names one. The entry point for links from other screens (a marker or a bound thread in a chat).
   */
  openTicket(path: string, link: TicketLink): void
  /**
   * Opens a chat with one of its threads (a `thread` item's id) expanded, with the threads it is inside, and
   * scrolled into view. The entry point for "Open chat" links from other screens; a thread the chat does not
   * have opens the chat as it is.
   */
  openThread(path: string, chatId: string, threadId: string): void
  /** Opens the folder's Source control Changes list at a Git-reported file. */
  openSourceFile(folderPath: string, absolutePath: string): void
  /** Opens an epic's workspace on its Scorecard (a Metrics dashboard row). */
  openEpicScorecard(path: string, epicId: string): void
  /** Opens an epic's workspace on its Agent tab with the chat that holds the card selected (a clicked notification). */
  openEpicAgent(path: string, epicId: string, chatId: string): void
  /** Opens an epic's workspace on its checkpoint panel (a clicked notification). */
  openEpicCheckpoint(path: string, epicId: string): void
  /** Opens a ticket in its epic's workspace on its Scorecard tab (a Metrics dashboard gap). */
  openTicketScorecard(path: string, link: TicketScorecardLink): void
  /** The screen opened by a link took its request: forget it. */
  landed(): void
  /** Opens the add-agent pane in place of the folder or epic view. */
  openAddAgent(): void
  /** Opens the app Settings screen in place of the folder or epic view. */
  openSettings(): void
  /** Opens the app Settings screen at one of its sections. */
  openSettingsSection(section: string): void
  /** Opens one connected agent's page in place of the folder or epic view. */
  openAgent(id: AgentId): void
  /** Opens a cult's page in place of the folder or epic view; with a member, its comms pane shows that member's terminal. */
  openCult(cultId: string, memberChatId?: string): void
  changed(path: string): void
  track(mode?: 'forge-world'): Promise<void>
  /** A clone finished and main tracks the new folder: reloads the folders and selects it. */
  cloned(folder: TrackedFolderView): Promise<void>
  untrack(path: string): Promise<void>
  initialize(folder: TrackedFolderView, options: InitializeOptions): Promise<void>
  /** Creates a chat in the folder with these settings, and opens it; resolves with it, or null after reporting why it could not be created. */
  createChat(folder: TrackedFolderView, choice: Omit<CreateChatRequest, 'folder'>): Promise<ChatRecord | null>
  /** Creates a project-less chat with the agent and its first prompt, and opens it; resolves with it, or null after reporting why it could not be created. */
  summonChat(agent: AgentId, firstPrompt: string): Promise<ChatRecord | null>
  /** Opens any chat: a folder's in its folder, a project-less one on its own. */
  openChat(chat: ChatRecord): void
  /** Resolves with what the import did, or null after reporting why it failed. */
  importBoard(folder: TrackedFolderView): Promise<BoardImportView | null>
  flush(): Promise<void>
  reconcile(): Promise<void>
  /** Keeps one side of an epic records conflict in the folder, then refreshes it; failures are reported. */
  resolveEpicConflict(folder: TrackedFolderView, epicId: string, keep: EpicConflictChoice): Promise<void>
  /** Resolves with the new epic, or null after reporting why it could not be created. */
  createEpic(folder: TrackedFolderView, input: CreateEpicInput): Promise<EpicDetailView | null>
}

async function guarded<T>(deps: ShellDeps, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work()
  } catch (error) {
    deps.toasts.reportError(error)
    return null
  }
}

/** Runs `work` while the busy flag is on, clearing it whatever happens. */
async function whileBusy(deps: ShellDeps, key: BusyKey, work: () => Promise<void>): Promise<void> {
  deps.setBusy(key, true)
  try {
    await work()
  } finally {
    deps.setBusy(key, false)
  }
}

type SelectionActions = Pick<
  ShellActions,
  'selectFolder' | 'selectEpic' | 'selectKanban' | 'selectMetrics' | 'selectLearnings' | 'selectChat' | 'openAddAgent' | 'openSettings' | 'openAgent' | 'openCult' | 'changed'
>

function showEpic(deps: ShellDeps, path: string, epicId: string): void {
  deps.select({ folderPath: path, epicId })
  deps.reveal(path, deps.bucketOf(path, epicId))
}

function showChat(deps: ShellDeps, path: string, chatId: string): void {
  deps.select({ folderPath: path, epicId: null, chatId })
  deps.revealAgents(path)
}

/** Going anywhere the person chose forgets a request no screen has taken yet. */
function selectionActions(deps: ShellDeps): SelectionActions {
  return {
    selectFolder: (path) => {
      deps.land(null)
      deps.select({ folderPath: path, epicId: null })
      deps.reveal(path, null)
    },
    selectEpic: (path, epicId) => {
      deps.land(null)
      showEpic(deps, path, epicId)
    },
    selectKanban: (path, cardId) => {
      deps.land(null)
      deps.select({ folderPath: path, epicId: null, kanban: true, ...(cardId === undefined ? {} : { kanbanCardId: cardId }) })
      deps.reveal(path, null)
    },
    selectMetrics: (path) => {
      deps.land(null)
      deps.select({ folderPath: path, epicId: null, metrics: true })
      deps.reveal(path, null)
    },
    selectLearnings: (path, learningId) => {
      deps.land(null)
      deps.select({ folderPath: path, epicId: null, learnings: true, ...(learningId === undefined ? {} : { learningId }) })
      deps.reveal(path, null)
    },
    selectChat: (path, chatId) => {
      deps.land(null)
      showChat(deps, path, chatId)
    },
    // The folder stays selected underneath, so removing an agent lands back on it.
    openAddAgent: () => {
      deps.land(null)
      deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'add' } })
    },
    openAgent: (agent) => {
      deps.land(null)
      deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'agent', agent } })
    },
    openSettings: () => {
      deps.land(null)
      deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'settings' } })
    },
    openCult: (cultId, memberChatId) => {
      deps.land(null)
      deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'cult', cultId, ...(memberChatId === undefined ? {} : { memberChatId }) } })
    },
    changed: (path) => deps.refresh(path)
  }
}

type LinkActions = 'openTicket' | 'openSettingsSection' | 'openThread' | 'openSourceFile' | 'openEpicScorecard' | 'openEpicAgent' | 'openEpicCheckpoint' | 'openTicketScorecard' | 'landed'

/** Links from one screen to another: the screen is opened, then asked for what the link points at. */
function linkActions(deps: ShellDeps): Pick<ShellActions, LinkActions> {
  return {
    openSourceFile: (folderPath, absolutePath) => {
      deps.setFolderTab(folderPath, 'source')
      deps.select({ folderPath, epicId: null })
      deps.reveal(folderPath, null)
      deps.land({ kind: 'sourceFile', folderPath, absolutePath })
    },
    openSettingsSection: (section) => {
      deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'settings' } })
      deps.land({ kind: 'settings', section })
    },
    openTicket: (path, link) => {
      showEpic(deps, path, link.epicId)
      deps.land({ kind: 'ticket', ...link })
    },
    openThread: (path, chatId, threadId) => {
      showChat(deps, path, chatId)
      deps.land({ kind: 'thread', chatId, threadId })
    },
    openEpicScorecard: (path, epicId) => {
      showEpic(deps, path, epicId)
      deps.land({ kind: 'epicScorecard', epicId })
    },
    openEpicAgent: (path, epicId, chatId) => {
      showEpic(deps, path, epicId)
      deps.land({ kind: 'epicAgent', epicId, chatId })
    },
    openEpicCheckpoint: (path, epicId) => {
      showEpic(deps, path, epicId)
      deps.land({ kind: 'epicCheckpoint', epicId })
    },
    openTicketScorecard: (path, link) => {
      showEpic(deps, path, link.epicId)
      deps.land({ kind: 'ticketScorecard', ...link })
    },
    landed: () => deps.land(null)
  }
}

function folderActions(deps: ShellDeps, selectFolder: (path: string) => void): Pick<ShellActions, 'track' | 'cloned' | 'untrack'> {
  return {
    track: async (mode) => {
      await guarded(deps, async () => {
        const { folder, added } = await deps.folders.pick(mode)
        if (folder === null) return
        deps.arrived(folder)
        selectFolder(folder.path)
        if (!added) deps.toasts.push('info', `${folder.name} is already tracked.`)
      })
    },
    cloned: async (folder) => {
      await guarded(deps, () => deps.folders.reload())
      deps.arrived(folder)
      selectFolder(folder.path)
    },
    untrack: async (path) => {
      await guarded(deps, () => deps.folders.untrack(path))
    }
  }
}

/** Runs `work` for the selected folder, if any, reporting failures as toasts. */
async function onSelectedFolder(deps: ShellDeps, work: (path: string) => Promise<void>): Promise<void> {
  const path = deps.selectedPath
  if (path !== null) {
    await guarded(deps, () => work(path))
  }
}

/** Imports the folder's old-style board as draft epics, then refreshes its epics and says what happened. */
function importBoard(deps: ShellDeps, folder: TrackedFolderView): Promise<BoardImportView | null> {
  return guarded(deps, async () => {
    const result = await runCommand(folder.path, 'importBoard', {})
    deps.refresh(folder.path)
    const notice = describeBoardImport(result)
    deps.toasts.push(notice.tone, notice.message)
    return result
  })
}

function repositoryActions(
  deps: ShellDeps
): Pick<ShellActions, 'initialize' | 'importBoard' | 'flush' | 'reconcile' | 'resolveEpicConflict'> {
  return {
    initialize: (folder, options) =>
      whileBusy(deps, 'initialize', async () => {
        const initialized = await guarded(deps, async () => {
          await runCommand(folder.path, 'initializeRepository', initializeInput(options))
          await deps.folders.reload()
          deps.refresh(folder.path)
          deps.toasts.push('success', `Initialized ${folder.name}.`)
          return true
        })
        if (initialized === true && options.writeMcpConfig) {
          await guarded(deps, async () => {
            const notice = describeClaudeConnect(await window.dm.connectClaudeCode(folder.path, ONBOARDING_CONNECTION))
            deps.toasts.push(notice.tone, notice.message)
          })
        }
        if (initialized === true && options.importBoard) {
          await importBoard(deps, folder)
        }
      }),
    importBoard: (folder) => importBoard(deps, folder),
    flush: () =>
      onSelectedFolder(deps, (path) =>
        whileBusy(deps, 'flush', async () => {
          const notice = describeFlush(await runCommand(path, 'flushPortableState', undefined))
          deps.toasts.push(notice.tone, notice.message)
          deps.refresh(path)
        })
      ),
    reconcile: () =>
      onSelectedFolder(deps, (path) =>
        whileBusy(deps, 'reconcile', async () => {
          const notice = describeReconcile(await runCommand(path, 'reconcileRepository', undefined))
          deps.toasts.push(notice.tone, notice.message)
          deps.refresh(path)
        })
      ),
    resolveEpicConflict: async (folder, epicId, keep) => {
      await guarded(deps, async () => {
        const result = await runCommand(folder.path, 'resolveEpicConflict', { epicId, keep })
        const notice = describeEpicConflictChoice(result)
        deps.toasts.push(notice.tone, notice.message)
        deps.refresh(folder.path)
      })
    }
  }
}

function epicActions(
  deps: ShellDeps,
  selectEpic: (path: string, epicId: string) => void
): Pick<ShellActions, 'createEpic'> {
  return {
    createEpic: (folder, input) =>
      guarded(deps, async () => {
        const epic = await runCommand(folder.path, 'createEpic', input)
        deps.refresh(folder.path)
        selectEpic(folder.path, epic.id)
        return epic
      })
  }
}

function chatActions(deps: ShellDeps, selection: SelectionActions): Pick<ShellActions, 'createChat' | 'summonChat' | 'openChat'> {
  // The folder stays selected underneath, so closing a project-less chat lands back on it.
  const showProjectless = (chatId: string): void => {
    deps.land(null)
    deps.select({ folderPath: deps.selectedPath, epicId: null, agentPane: { kind: 'chat', chatId } })
  }
  return {
    createChat: async (folder, choice) => {
      const chat = await deps.chats.create({ folder: folder.path, ...choice })
      if (chat !== null) {
        selection.selectChat(folder.path, chat.id)
      }
      return chat
    },
    summonChat: async (agent, firstPrompt) => {
      const chat = await deps.chats.create({ folder: null, agent, model: null, firstPrompt })
      if (chat !== null) {
        showProjectless(chat.id)
      }
      return chat
    },
    openChat: (chat) => {
      if (chat.folder === null) {
        showProjectless(chat.id)
      } else {
        selection.selectChat(chat.folder, chat.id)
      }
    }
  }
}

export function createShellActions(deps: ShellDeps): ShellActions {
  const selection = selectionActions(deps)
  return {
    ...selection,
    ...linkActions(deps),
    ...chatActions(deps, selection),
    ...folderActions(deps, selection.selectFolder),
    ...repositoryActions(deps),
    ...epicActions(deps, selection.selectEpic)
  }
}
