/**
 * What the epic workspace needs from the shell to start a run with an agent and to show which chat
 * is orchestrating it: the connected agents (only signed-in ones can be chosen), the folder's chats,
 * and the shell's navigation. A run started with an agent opens its orchestrator chat, whose terminal
 * main has started (the CLI may ask the person something there first, such as Claude Code's folder
 * trust); otherwise the workspace stays on the epic, and the shell opens a chat or the add-agent pane
 * only when the person follows a link.
 */
import type { ChatRecord, ThinkingLevel } from '../../../shared/agents/chat'
import type { StartOrchestratorResult, StartTransferChatResult } from '../../../shared/agents/chatApi'
import type { AgentAuthStatus, AgentId, AgentView } from '../../../shared/desktop/api'
import type { RunView } from '../../../shared/domain/views'
import type { AgentStatuses } from '../agents/useAgents'
import { epicChats } from './epicAgentsView'

/** The agent and model that will orchestrate a run; a null model is the agent's default. */
export interface StartRunChoice {
  agent: AgentId
  model: string | null
  /** A Skitarii model's effort, chosen with it from the catalog; absent for the default. */
  thinking?: ThinkingLevel
  /** The person's additional instructions for a run's orchestrator, trimmed and not blank; absent when none were typed. */
  instructions?: string
}

/** Queues the run and starts the chosen agent as its orchestrator; throws a `CommandError` when nothing was queued. */
export type StartOrchestrator = (choice: StartRunChoice) => Promise<StartOrchestratorResult>

/**
 * The chat bridge of the epic's Linear transfer, bound to its folder and epic. Each throws a `CommandError` when
 * main refuses: starting a chat before the person authorized the transfer, or reading a prompt for none.
 */
export interface TransferChats {
  /** Starts the chosen agent on the authorized transfer in a chat of this folder. */
  start(choice: StartRunChoice): Promise<StartTransferChatResult>
  /** The newest chat started for the epic's transfer, or null. */
  find(): Promise<ChatRecord | null>
  /** The transfer kickoff, for an agent the person starts elsewhere. */
  prompt(): Promise<string>
  /** Puts text on the clipboard. */
  copy(text: string): Promise<void>
}

export interface OrchestrationHost {
  /** The connected agents with their sign-in states, as the Agents screens show them. */
  agents: readonly AgentView[]
  statuses: AgentStatuses
  /** The folder's chats; the one orchestrating a run is the one that recorded the run's id. */
  chats: readonly ChatRecord[]
  /** A chat was created for a run: the shell fetches the folder's chats again, resolving once they are listed. */
  onChatsChanged(): Promise<void>
  /** Opens the add-agent pane. */
  onAddAgent(): void
  /** A sign-in prompt asked an agent's state itself: the shell shows what it found. */
  onAgentStatus(id: AgentId, status: AgentAuthStatus): void
  /** Opens a chat; with a thread (a `thread` item's id) the chat opens with that thread expanded and scrolled into view. */
  onOpenChat(chatId: string, threadId?: string): void
  /** Opens a chat of another folder in its own folder's page: an epic's Techmarine lives in the source folder. */
  onOpenChatIn(folder: string, chatId: string): void
  /** Opens this folder's Source control at a Git-reported file. */
  onOpenSourceFile(absolutePath: string): void
}

/** The chat Dark Mechanicus started to orchestrate the run, if there is one. */
export function orchestratingChat(chats: readonly ChatRecord[], run: RunView): ChatRecord | null {
  return chats.find((chat) => chat.runId === run.id) ?? null
}

/** The folder's chat `chatId` runs in the GUI, so its link reads Open chat; false for a terminal or unknown chat. */
export function isGuiChat(chats: readonly ChatRecord[], chatId: string): boolean {
  return chats.some((chat) => chat.id === chatId && chat.surface === 'gui')
}

/**
 * The Agent tab lists chat `chatId` among the epic's chats, so an Open chat link can land there; any other folder chat
 * (one found by grant or by a board conversation that is not bound to the epic) is opened by the shell instead.
 */
export function isEpicChat(chats: readonly ChatRecord[], run: RunView | null, epicId: string, chatId: string): boolean {
  return epicChats(chats, run, epicId).some((chat) => chat.id === chatId)
}
