/**
 * The chat surface of the desktop bridge (`window.dm.chats`): one `chats:*` IPC channel per request
 * and one push channel that tells every window a folder's chats changed. The renderer names folders,
 * chats, agent ids, models, roles, titles and first prompts only; which executable runs and the Dark Mechanicus
 * arguments are decided in the main process. Each chat runs in its terminal (`terminalApi.ts`).
 */
import type { AgentId, CommandResult } from '../desktop/api'
import type { AgentInboxPage } from '../domain/agentMail'
import type { KanbanCardView } from '../domain/kanban'
import type { RunView } from '../domain/views'
import type { ChatItem, ChatRecord, ChatRole, ThinkingLevel } from './chat'

/** Main pushes every `ChatPushEvent` to the window on this channel. */
export const CHAT_EVENT_CHANNEL = 'chats:event'

/** Names one chat: the tracked folder it belongs to (null for a project-less chat) and its id. */
export interface ChatRequestRef {
  folder: string | null
  chatId: string
}

/** Names one OMP chat's mailbox: the tracked folder whose database holds it (a project-less chat has none) and the chat's id. */
export interface ChatMailRef {
  folder: string
  chatId: string
}

export interface CreateChatRequest {
  folder: string
  agent: AgentId
  role: ChatRole
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  /** A Skitarii chat's thinking level (`--thinking`), with a model of its catalog; null (or left out) for its default. */
  thinking?: ThinkingLevel | null
  /** Lets the chat save plans (`--allow-save`); on unless turned off. */
  allowSave?: boolean
  title?: string
  /** Full original first user message: nonblank, at most 32,000 characters, never trimmed. */
  firstPrompt?: string
}

/**
 * Summons an agent with no project: a project-less chat (`folder` null) that runs in its own scratch folder. Its role
 * and Allow save are decided in main: an orchestrator that may save, reaching every tracked folder.
 */
export interface SummonChatRequest {
  folder: null
  agent: AgentId
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  title?: string
  /** Full original first user message: nonblank, at most 32,000 characters, never trimmed. */
  firstPrompt?: string
}

/** Starts a connected agent as the orchestrator of a new run of an epic; the role, Allow save and the chat title are decided in main. */
export interface StartOrchestratorRequest {
  folder: string
  epicId: string
  agent: AgentId
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  /** A Skitarii Magos's thinking level, with a model of its catalog; null (or left out) for its default. */
  thinking?: ThinkingLevel | null
  /** The person's additional instructions from the Start run dialog: non-blank, at most 32,000 characters; appended to the kickoff. */
  instructions?: string
}

/** What starting an orchestrator left behind. The run is queued either way; the chat exists only when its agent was started. */
export interface StartOrchestratorResult {
  run: RunView
  /** The orchestrator chat, whose terminal was started; null when no agent is running the run. */
  chat: ChatRecord | null
  /** Why `chat` is null (or what went wrong with a chat that was kept); the run waits for an orchestrator. Null when it started. */
  problem: string | null
}

/** Starts a connected agent on an authorized Linear transfer of an epic; the role, Allow save and the chat title are decided in main. */
export interface StartTransferChatRequest {
  folder: string
  epicId: string
  agent: AgentId
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  /** A Skitarii chat's thinking level, with a model of its catalog; null (or left out) for its default. */
  thinking?: ThinkingLevel | null
}

/** What starting a transfer chat left behind. The transfer stays authorized either way; the chat exists only when its agent was started. */
export interface StartTransferChatResult {
  /** The transfer chat, whose terminal was started with the transfer kickoff; null when no agent is carrying out the transfer. */
  chat: ChatRecord | null
  /** Why `chat` is null (or what went wrong with a chat that was kept). Null when it started. */
  problem: string | null
}

/**
 * Starts a planner chat bound to an epic; the agent (`pickChatAgent`), role, Allow save, title and kickoff are decided in
 * main. A model (and a Skitarii planner's thinking level) may be named; left out, the agent uses its default.
 */
export interface StartPlannerRequest {
  folder: string
  epicId: string
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  /** A Skitarii planner's thinking level, with a model of its catalog; null (or left out) for its default. */
  thinking?: ThinkingLevel | null
}

/** What starting a planner left behind; the chat exists only when its agent was started. */
export interface StartPlannerResult {
  chat: ChatRecord | null
  /** Why `chat` is null (or what went wrong with a chat that was kept). Null when it started. */
  problem: string | null
}

/** Opens an Artis studio in one tracked folder; its role, title and instructions are decided in main. */
export interface StartArtisRequest {
  folder: string
  /** Associates the studio with this folder's epic for display; it does not grant run or planning authority. */
  epicId?: string
  agent: AgentId
  model?: string | null
  thinking?: ThinkingLevel | null
  brief?: string
}

export interface StartArtisResult {
  chat: ChatRecord | null
  problem: string | null
}

/** Plays a Kanban card and starts a connected agent as its orchestrator; the role, Allow save, the chat title and the kickoff are decided in main. */
export interface StartKanbanCardRequest {
  folder: string
  /** A card id (`kc_…`). */
  cardId: string
  agent: AgentId
  /** Null (or left out) lets the agent use its default model. */
  model?: string | null
  /** A Skitarii chat's thinking level, with a model of its catalog; null (or left out) for its default. */
  thinking?: ThinkingLevel | null
  /** The person's additional instructions from the Play dialog: non-blank, at most 32,000 characters; appended to the kickoff. */
  instructions?: string
}

/** What pressing Play left behind. The play is marked either way; the chat exists only when its agent was started. */
export interface StartKanbanCardResult {
  /** The card as Play left it (`playPending` true). */
  card: KanbanCardView
  /** The card's orchestrator chat, whose terminal was started with the card kickoff; null when no agent is carrying the card. */
  chat: ChatRecord | null
  /** Why `chat` is null (or what went wrong with a chat that was kept); pressing Play again starts a new chat. Null when it started. */
  problem: string | null
}

/** Kicks a card in Ready for review back with the person's comment. */
export interface KickBackKanbanCardRequest {
  folder: string
  /** A card id (`kc_…`). */
  cardId: string
  /** Markdown, 1 to 20,000 characters and not blank. */
  comment: string
}

/** What a kick-back left behind: the card is back In progress with a pending play either way. */
export interface KickBackKanbanCardResult {
  card: KanbanCardView
  /** The card's newest chat, whose terminal the comment was pasted into; null when the card has no chat (press Play to start one). */
  chatId: string | null
  /** Why the comment could not be handed to that chat's terminal; null once it was (it is pasted when the CLI's input is live), and when there is no chat. */
  problem: string | null
}

/** A durable board conversation, on an epic or one of its tickets, or on a Kanban card. */
export type ConversationTarget = { epicId: string; ticketId?: string } | { cardId: string }

/** Stores the person's message and delivers it to the agent chat behind its board conversation. */
export interface SendConversationRequest {
  folder: string
  target: ConversationTarget
  /** Markdown, at most 20,000 characters and not blank. */
  body: string
  /** Staged image ids to attach to the durable message. */
  attachments?: string[]
}

/** What storing and attempting to deliver one board message left behind. */
export interface SendConversationResult {
  messageId: string
  chatId: string | null
  state: 'pending' | 'delivered' | 'failed' | 'opened'
  problem: string | null
}

/** Reads current routing and machine-local delivery state for durable board messages. */
export interface ConversationStateRequest {
  folder: string
  target: ConversationTarget
  messageIds: string[]
}

export interface ConversationStateResult {
  chat: { id: string; title: string; via: 'attempt' | 'run' | 'card_play' | 'conversation' } | null
  deliveries: Record<
    string,
    {
      chatId: string | null
      state: SendConversationResult['state']
      problem: string | null
      chatExists: boolean
    }
  >
}

/** Names the epic of a tracked folder whose Linear transfer is asked about. */
export interface TransferChatRequest {
  folder: string
  epicId: string
}

interface RenameChatRequest extends ChatRequestRef {
  /** The new title; trimmed, and never empty. */
  title: string
}

/** A chat and the transcript it stored before chats became terminals (empty for a chat that stored none). */
export interface ChatReadView {
  chat: ChatRecord
  items: ChatItem[]
}

/** What to look bound threads up by: an attempt (a worker's thread) or a run (its orchestrator), in a tracked folder. */
export type BoundThreadsRequest = { folder: string; attemptId: string } | { folder: string; runId: string }

/**
 * A thread of an old chat bound to an attempt or a run, as the chat stored the binding before chats became
 * terminals: the chat (`folder`, `chatId`) and the thread in it (a `thread` item's id, or null for the chat's main
 * thread) with what it was to the target. Enough to `read` the chat; the stored items are already masked.
 */
export interface BoundThread {
  folder: string
  chatId: string
  threadId: string | null
  role: 'orchestrator' | 'worker'
}

/**
 * A chat was created, renamed or deleted (`chatId` is that chat, `folder` its folder, null for a project-less chat):
 * every window lists that folder's chats, and every chat, again, so none shows a stale list.
 */
export type ChatPushEvent = { type: 'chats_changed'; folder: string | null; chatId: string }

/** A completed epic the person is asked about once: the non-archived chats that worked on it, by title and role. */
export interface EpicCleanupPrompt {
  folder: string
  epicId: string
  epicTitle: string
  chats: { id: string; title: string; role: ChatRole }[]
}

/** What the person chose for an epic's chats: archive them, delete them, or keep them as they are. */
export type EpicCleanupAction = 'archive' | 'delete' | 'keep'

export interface EpicCleanupRequest {
  folder: string
  epicId: string
  action: EpicCleanupAction
  /** The chats the prompt listed; each is handled on its own. Empty for Keep. */
  chatIds: string[]
}

/** One chat's outcome; a failed chat carries its error and the rest are still handled. */
export type EpicCleanupChatResult = { chatId: string; ok: true } | { chatId: string; ok: false; error: string }

/** Main pushes every `ChatMailPushEvent` to the app window on this channel: mailbox metadata only, never a message body. */
export const CHAT_MAIL_EVENT_CHANNEL = 'chatMail:event'


/**
 * The person's view of one OMP chat's mailbox, without any message body. Counts cover retained messages only (expired
 * and deleted ones never count); an acknowledged message is retained `retentionDays` (seven) days after its agent
 * acknowledged it. The person's seen cursor is separate from the agent's acknowledgements.
 */
export interface ChatMailState {
  folder: string
  chatId: string
  humanSeenSeq: number
  /** Retained messages above the person's seen cursor. */
  unseenCount: number
  /** Messages the chat's agent has not acknowledged yet. */
  pendingCount: number
  retainedCount: number
  retentionDays: number
  /** Observed full-body context insertion, separate from acknowledgement and the person's seen cursor. */
  delivery: { pendingCount: number; deliveredCount: number; problem: string | null }
  /** Orders views of the same chat: keep the one with the highest version (snapshots, answers and pushes share one counter). */
  version: number
}

/** Every OMP chat of a tracked folder that has a mailbox, as the person sees it now. */
export interface ChatMailSnapshot {
  folder: string
  chats: ChatMailState[]
}

/** One page of a chat's inbox with bodies: sequences in (afterSeq, throughSeq], at most `limit` (1 to 50). */
export interface ReadChatMailRequest extends ChatMailRef {
  /** The previous page's `nextCursor`; 0 or absent from the start. */
  afterSeq?: number
  /** The first page's `snapshotHighWater`, passed back so later pages skip no arrival. */
  throughSeq?: number
  limit?: number
  unacknowledgedOnly?: boolean
}

/** A page of a chat's inbox with bodies, answered only to the app window that asked; reading acknowledges nothing and marks nothing seen. */
export type ChatMailPage = AgentInboxPage

/** Moves the person's seen cursor up to the highest sequence the window displayed (never a status head). */
export interface MarkChatMailSeenRequest extends ChatMailRef {
  throughSeq: number
}

/** The newest mail a chat received or sent, for its GUI transcript; `limit` 1 to 200 (default 200). */
export interface ChatMailConversationRequest extends ChatMailRef {
  limit?: number
}

/** A side of a mail card: a callsign from the chat records, or the mailbox's stored name for a chat outside the epic. */
export interface ChatMailParty {
  label: string
  kind: 'callsign' | 'name'
}

/** One mail card of a GUI transcript: plain text from another agent, its body masked; never a stored chat item. */
export interface ChatMailEntry {
  id: string
  direction: 'received' | 'sent'
  /** A received message's sequence in this chat's mailbox (what `markSeen` takes); null for a sent one. */
  seq: number | null
  from: ChatMailParty
  to: ChatMailParty
  inReplyTo: string | null
  /** When the recipient's mailbox accepted it: the card's place in the transcript. */
  acceptedAt: string
  body: string
}

/** A chat's mail cards, oldest first; answered only to the app window that asked, and it acknowledges and marks nothing. */
export interface ChatMailConversation {
  entries: ChatMailEntry[]
  /** Older retained mail exists than the oldest card here. */
  hasEarlier: boolean
}


/** A chat's mailbox state changed, or the chat no longer has a mailbox (deleted). Metadata only. */
export type ChatMailPushEvent =
  | { type: 'mail_state'; state: ChatMailState }
  | { type: 'mail_removed'; folder: string; chatId: string; version: number }

/**
 * The person's side of OMP chats' mailboxes (`window.dm.chats.mail`): one `chatMail:*` invoke per method. Chats are
 * named by tracked folder and chat id; main derives the mailbox from the chat record and never takes an endpoint id.
 * Errors: `unauthorized` (folder not tracked, or not the app window), `invalid_input` (malformed request, or a seen
 * sequence this window was not shown), `not_found` (no such chat, not an OMP chat, or its mailbox is deleted),
 * `conflict` (stale wake revision or a reused nonce), `invalid_state` (mailbox not open).
 */
export interface ChatMailApi {
  /** Every mailbox of the folder now (the catch-up at start or after a missed push); keeps the folder's monitor polling until untrack or quit. */
  snapshot(folder: string): Promise<CommandResult<ChatMailSnapshot>>
  state(request: ChatMailRef): Promise<CommandResult<ChatMailState>>
  /** One page with bodies; neither acknowledges for the agent nor marks seen. */
  read(request: ReadChatMailRequest): Promise<CommandResult<ChatMailPage>>
  /** The chat's received and sent mail, newest `limit` of both, oldest first; lets `markSeen` reach the received ones shown. */
  conversation(request: ChatMailConversationRequest): Promise<CommandResult<ChatMailConversation>>
  /** Forward only; the state after it. A message arriving meanwhile stays unseen. */
  markSeen(request: MarkChatMailSeenRequest): Promise<CommandResult<ChatMailState>>
  /** Subscribes to metadata pushes for monitored folders; returns the unsubscribe function. */
  onEvent(listener: (event: ChatMailPushEvent) => void): () => void
}

export interface ChatsApi {
  /** A tracked folder's chats, most recently updated first. */
  list(folder: string): Promise<CommandResult<ChatRecord[]>>
  /**
   * Every chat that is not deleted: each tracked folder's (by its canonical path) and the project-less ones (`folder`
   * null), most recently updated first. A folder that is no longer tracked contributes none.
   */
  listAll(): Promise<CommandResult<ChatRecord[]>>
  /** Creates a chat in a tracked folder, or a project-less chat (`SummonChatRequest`), which nothing starts yet. */
  create(request: CreateChatRequest | SummonChatRequest): Promise<CommandResult<ChatRecord>>
  /**
   * Queues a run of the epic, creates an orchestrator chat for it with Allow save off, records the run's
   * id on the chat and starts its terminal. A failure after the run is queued is reported in the
   * result (the run is still queued); a failure before it is an error and nothing was created.
   */
  startOrchestrator(request: StartOrchestratorRequest): Promise<CommandResult<StartOrchestratorResult>>
  /**
   * Creates an orchestrator chat for the epic's Linear transfer with Allow save off, records the epic's id on
   * the chat and starts its terminal with the transfer kickoff. Refused, with nothing started, unless the person
   * authorized the transfer (queued) or it is in progress. A failure once the chat is asked for is reported in the result.
   */
  startTransferChat(request: StartTransferChatRequest): Promise<CommandResult<StartTransferChatResult>>
  /**
   * Creates a planner chat bound to the epic with Allow save on, with the signed-in agent `pickChatAgent` picks, and
   * starts it on its surface with a kickoff naming the epic. Refused, with nothing created, for an unknown epic or
   * when no agent is signed in (`no_agent`).
   */
  startPlanner(request: StartPlannerRequest): Promise<CommandResult<StartPlannerResult>>
  /** Starts a top-level Artis studio chat with no epic, run or Allow save binding. */
  startArtis(request: StartArtisRequest): Promise<CommandResult<StartArtisResult>>
  /**
   * Plays the Kanban card, creates an orchestrator chat for it with Allow save off, records the card's id on
   * the chat and starts its terminal with the card kickoff. A card that cannot be played is an error and nothing
   * was created; a failure after the play is reported in the result (the play stays pending, so Play again starts
   * a new chat).
   */
  startKanbanCard(request: StartKanbanCardRequest): Promise<CommandResult<StartKanbanCardResult>>
  /**
   * Kicks the card back to In progress with the comment, then pastes the comment into the terminal of the card's
   * newest chat, starting it again (a resume, with no kickoff) when it is stopped, so its agent claims the card again.
   */
  kickBackKanbanCard(request: KickBackKanbanCardRequest): Promise<CommandResult<KickBackKanbanCardResult>>
  /** Stores the person's board message first, then delivers it to an existing agent chat or opens a bound conversation chat. */
  sendConversationMessage(request: SendConversationRequest): Promise<CommandResult<SendConversationResult>>
  /** Resolves the chat currently behind a board conversation and reads local delivery entries for the requested messages. */
  conversationState(request: ConversationStateRequest): Promise<CommandResult<ConversationStateResult>>
  /** The most recently updated chat started for the epic's transfer, across app restarts; null when there is none. */
  findTransferChat(request: TransferChatRequest): Promise<CommandResult<ChatRecord | null>>
  /** The transfer kickoff, the same first input a transfer chat's terminal gets, for an agent the person starts elsewhere. */
  transferPrompt(request: TransferChatRequest): Promise<CommandResult<string>>
  /**
   * The chat and its stored transcript, read-only: nothing is started or written. A stored request no decision
   * was stored for comes back cancelled, and calls and threads left running come back cancelled or failed.
   */
  read(request: ChatRequestRef): Promise<CommandResult<ChatReadView>>
  /**
   * The threads of old chats of that folder bound to one attempt or run, in the order bound: a worker's
   * thread, or the chat that orchestrated. None while nothing is bound.
   */
  boundThreads(request: BoundThreadsRequest): Promise<CommandResult<BoundThread[]>>
  /**
   * The id of the chat of that folder whose terminal the attempt or run is bound to by grant: the chat that was
   * issued the grant of the session that claimed the attempt (or started the run). Null while none is; asking
   * again later may find one, once that session has acted.
   */
  boundTerminal(request: BoundThreadsRequest): Promise<CommandResult<string | null>>
  /** Changes the chat's title and returns the updated chat. */
  rename(request: RenameChatRequest): Promise<CommandResult<ChatRecord>>
  /** Ends the chat's terminal (revoking its grants) and removes the chat and its transcript from the app-wide store, and a project-less chat's scratch folder. */
  delete(request: ChatRequestRef): Promise<CommandResult<null>>
  /** The completed epics still to be asked about (each once), with their associated non-archived chats; oldest first. */
  epicCleanups(): Promise<CommandResult<EpicCleanupPrompt[]>>
  /** Archives or deletes the epic's listed chats (Keep changes none) and marks the epic asked; one result per chat. */
  cleanUpEpic(request: EpicCleanupRequest): Promise<CommandResult<EpicCleanupChatResult[]>>
  /** Subscribes to pushed chat events; returns the unsubscribe function. */
  onEvent(listener: (event: ChatPushEvent) => void): () => void
  /** The person's view of OMP chats' mailboxes: inbox, seen cursor, wake credit and metadata pushes. */
  mail: ChatMailApi
}
