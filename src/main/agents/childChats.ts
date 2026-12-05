/**
 * Cross-host subagents as ordinary GUI chats: a chat summons a child on Skitarii (OMP) or Antigravity, which is a chat of
 * its own (`parentChatId`) in the parent's folder, run by the GUI session manager like any other, so its protocol,
 * grant, masking, persistence and stop paths are the ones every chat has. The parent's transcript holds one `thread`
 * item per child (`childThreadId`), whose state follows the child and which a single claim token in the prompt binds
 * to its attempt (the manager's thread claim check), so the agent tree, callsigns and needs-you rows see one more thread.
 *
 * A child runs as a worker without Save or a mailbox and cannot summon. It ends with its parent: every exit of the
 * parent's process (Stop, delete, archive, untrack, agent removal, quit) stops its children, whose grants the manager
 * revokes, and the manager starts no child whose parent is not running.
 */
import { DomainError } from '../../core/errors'
import type { AgentChatSnapshot } from '../../shared/agents/agentChat'
import { chatIdSchema, childThreadId, type ChatItem, type ChatRecord, type ThinkingLevel } from '../../shared/agents/chat'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { AgentChatSessions, AgentChatSessionsDeps } from '../agentChat/agentChatSessions'
import type { ChatModels } from '../agentChat/codexModels'
import { connectedAgent } from '../desktop/agentHandlers'
import type { ChatRef, ChatStore } from './chatStore'
import { checkModelChoice } from './modelChoice'

/** The most children one parent may have running at once. */
export const MAX_LIVE_CHILDREN = 8
const PROMPT_MAX_CHARS = 100_000
const LABEL_MAX_CHARS = 120
const WAIT_MAX_SECONDS = 150
const REPLY_MAX_CHARS = 20_000
/** The hosts a child may run on: the two whose GUI chats carry Dark Mechanicus's own tools. */
const CHILD_HOST_KINDS: Partial<Record<AgentView['kind'], true>> = { omp: true, antigravity: true }
type ChildHostKind = 'omp' | 'antigravity'

/** `idle`: its last turn finished and its process waits; `exited` and `failed`: its process ended. */
export type ChildState = 'running' | 'idle' | 'exited' | 'failed'

export interface ChildView {
  chatId: string
  threadId: string
  label: string
  host: AgentId
  state: ChildState
}

export interface SummonInput {
  parent: ChatRef
  host: string
  model?: string | null
  effort?: ThinkingLevel | null
  label: string
  prompt: string
}

/** What `wait` resolves with: the child's state, and once it is no longer running its last reply (null when it has none). */
export type WaitResult = { state: 'running' } | { state: Exclude<ChildState, 'running'>; reply: string | null }

interface ChildInput { parent: ChatRef; child: string }

export interface ChildChats {
  summon(input: SummonInput): Promise<ChildView>
  message(input: ChildInput & { text: string }): Promise<void>
  wait(input: ChildInput & { timeoutSeconds: number }): Promise<WaitResult>
  stop(input: ChildInput): Promise<void>
  list(parent: ChatRef): ChildView[]
  /** Stops following the session manager; the children's processes are the manager's to end. */
  dispose(): void
}

export interface ChildChatsDeps {
  store: Pick<ChatStore, 'createChat' | 'getChat' | 'listChats' | 'readTranscript'>
  sessions: Pick<AgentChatSessions, 'start' | 'send' | 'interrupt' | 'stop' | 'snapshot' | 'isLive' | 'isRunning' | 'onExit' | 'onStatus' | 'childThread'>
  agents: { get(id: AgentId): AgentView | null }
  checkAuth: AgentChatSessionsDeps['checkAuth']
  /** The Skitarii and Codex catalogs `checkModelChoice` reads. */
  models?: Pick<ChatModels, 'catalogModels'>
  now?: () => string
}

type ThreadState = Extract<ChatItem, { kind: 'thread' }>['state']

/** A child summoned in this app session, as its parent's thread follows it. */
interface Child {
  ref: ChatRef
  parent: ChatRef
  label: string
  host: AgentId
  hostKind: ChildHostKind
  /** When its thread item was first written: every rewrite keeps it, so the thread stays where it was. */
  at: string
  state: ChildState
  thread: ThreadState
  /** A turn was sent and has not reported busy yet (`sent`), or is running (`busy`); null otherwise. */
  turn: 'sent' | 'busy' | null
  waiters: Set<(state: ChildState) => void>
}

function refuse(code: ConstructorParameters<typeof DomainError>[0], message: string): never {
  throw new DomainError(code, message)
}

function checkText(text: string, max: number, what: string): string {
  const trimmed = text.trim()
  if (trimmed === '' || text.length > max) refuse('invalid_input', `The ${what} must be 1 to ${max.toLocaleString('en-US')} characters.`)
  return trimmed
}

/** The child's state as the manager reports its chat, for a child this app session did not summon. */
function snapshotState(status: AgentChatSnapshot['status']): ChildState {
  if (status === 'starting' || status === 'busy') return 'running'
  if (status === 'idle') return 'idle'
  return status === 'exited' ? 'exited' : 'failed'
}

class ChildChatManager implements ChildChats {
  private readonly children = new Map<string, Child>()
  private readonly unsubscribe: Array<() => void>

  constructor(private readonly deps: ChildChatsDeps) {
    this.unsubscribe = [
      deps.sessions.onStatus((chatId, status) => this.followStatus(chatId, status)),
      deps.sessions.onExit(chatId => this.parentExited(chatId))
    ]
  }

  private now(): string { return this.deps.now?.() ?? new Date().toISOString() }

  /** The summoning chat: a running chat that is neither a child nor a cult member. */
  private summoner(ref: ChatRef): ChatRecord {
    const chat = this.deps.store.getChat(ref) ?? refuse('not_found', 'The summoning chat no longer exists.')
    if (chat.parentChatId !== undefined) refuse('unsupported', 'A summoned agent cannot summon agents of its own.')
    if (chat.cultRunId !== undefined) refuse('unsupported', 'A cult member cannot summon agents.')
    if (!this.deps.sessions.isRunning(chat.id)) refuse('invalid_state', 'The summoning chat is not running.')
    return chat
  }

  /** A connected, signed-in Skitarii or Antigravity agent. */
  private async host(id: string): Promise<AgentView> {
    const agent = connectedAgent(this.deps.agents, id)
    if (CHILD_HOST_KINDS[agent.kind] !== true) refuse('unsupported_agent', `${agent.displayName} cannot host a summoned agent: choose Skitarii or Antigravity.`)
    const auth = await this.deps.checkAuth(agent.kind as 'omp' | 'antigravity', agent.executablePath)
    if (auth.state !== 'signed_in') refuse('no_agent', `${agent.displayName} is not signed in. Sign in under Agents first.`)
    return agent
  }

  private liveChildren(parentId: string): number {
    return [...this.children.values()].filter(child => child.parent.id === parentId && this.deps.sessions.isLive(child.ref)).length
  }

  async summon(input: SummonInput): Promise<ChildView> {
    this.summoner(input.parent)
    const label = checkText(input.label, LABEL_MAX_CHARS, 'label')
    checkText(input.prompt, PROMPT_MAX_CHARS, 'prompt')
    const agent = await this.host(input.host)
    await checkModelChoice({ agents: this.deps.agents, models: this.deps.models }, agent.id, { model: input.model ?? null, thinking: input.effort ?? null })
    // Checked again after the awaits, and from here on nothing yields until the child's start is reserved.
    const parent = this.summoner(input.parent)
    if (this.liveChildren(parent.id) >= MAX_LIVE_CHILDREN) refuse('capacity_exceeded', `A chat can run at most ${MAX_LIVE_CHILDREN} summoned agents at once; stop one first.`)
    const child = this.create(parent, agent, input, label)
    const started = this.deps.sessions.start(child.ref, { firstMessage: input.prompt })
    await started
    // The parent ended while the child started: its exit stopped what had begun, and this ends the rest.
    if (!this.deps.sessions.isRunning(parent.id)) await this.deps.sessions.stop(child.ref)
    return this.view(child)
  }

  /** The child's record, its tracking and its thread in the parent (bound by a single claim token in the prompt). */
  private create(parent: ChatRecord, agent: AgentView, input: SummonInput, label: string): Child {
    const chat = this.deps.store.createChat({
      folder: parent.folder, agent: agent.id, model: input.model ?? null, ...(input.effort == null ? {} : { thinking: input.effort }),
      role: 'worker', allowSave: false, surface: 'gui', title: label, parentChatId: parent.id,
      ...(parent.epicId === undefined ? {} : { epicId: parent.epicId }), ...(parent.runId === undefined ? {} : { runId: parent.runId })
    })
    const child: Child = { ref: { folder: chat.folder, id: chat.id }, parent: { folder: parent.folder, id: parent.id }, label, host: agent.id, hostKind: agent.kind as ChildHostKind,
      at: this.now(), state: 'running', thread: 'running', turn: 'sent', waiters: new Set() }
    this.children.set(chat.id, child)
    this.deps.sessions.childThread(child.parent, this.threadItem(child), input.prompt)
    return child
  }

  private threadItem(child: Child): Extract<ChatItem, { kind: 'thread' }> {
    return { id: childThreadId(child.ref.id), at: child.at, kind: 'thread', parentItemId: null, label: child.label, state: child.thread, childChatId: child.ref.id, childHost: child.hostKind }
  }

  /** The parent's child named `id`, as its record says; any other chat is not found. */
  private own(input: ChildInput): ChatRecord {
    const parent = this.deps.store.getChat(input.parent)
    const chat = parent === null || !chatIdSchema.safeParse(input.child).success ? null : this.deps.store.getChat({ folder: parent.folder, id: input.child })
    if (chat === null || parent === null || chat.parentChatId !== parent.id) refuse('not_found', `This chat summoned no agent with the id ${input.child}.`)
    return chat
  }

  async message(input: ChildInput & { text: string }): Promise<void> {
    const chat = this.own(input)
    const text = checkText(input.text, PROMPT_MAX_CHARS, 'message')
    const child = this.children.get(chat.id)
    if (child !== undefined) {
      // A turn sent while one runs is queued by the agent: the running turn's end is the one awaited.
      child.turn = child.turn === 'busy' ? 'busy' : 'sent'
      this.settle(child, 'running')
    }
    await this.deps.sessions.send(chat, { text })
  }

  async wait(input: ChildInput & { timeoutSeconds: number }): Promise<WaitResult> {
    const { timeoutSeconds } = input
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > WAIT_MAX_SECONDS) {
      refuse('invalid_input', `The wait must be a whole number of seconds from 1 to ${WAIT_MAX_SECONDS}.`)
    }
    const chat = this.own(input), child = this.children.get(chat.id)
    const state = child?.state ?? snapshotState(this.deps.sessions.snapshot(chat).status)
    if (child === undefined || state !== 'running') return this.result(chat, state)
    // The repository's ES library predates Promise.withResolvers.
    return new Promise(resolve => {
      const done = (settled: ChildState) => { clearTimeout(timer); child.waiters.delete(done); resolve(this.result(chat, settled)) }
      const timer = setTimeout(() => { child.waiters.delete(done); resolve({ state: 'running' }) }, timeoutSeconds * 1000)
      timer.unref()
      child.waiters.add(done)
    })
  }

  /** The child's last reply on its own thread, masked and cut to `REPLY_MAX_CHARS`. */
  private result(chat: ChatRef, state: ChildState): WaitResult {
    if (state === 'running') return { state }
    const items = this.deps.store.readTranscript(chat)?.items ?? []
    const last = [...items].reverse().find(item => item.kind === 'assistant_text' && item.threadId === undefined)
    return { state, reply: last?.kind === 'assistant_text' ? mask(last.text).slice(0, REPLY_MAX_CHARS) : null }
  }

  async stop(input: ChildInput): Promise<void> {
    const chat = this.own(input)
    if (this.deps.sessions.snapshot(chat).status === 'busy') await this.deps.sessions.interrupt(chat)
    await this.deps.sessions.stop(chat)
  }

  list(parentRef: ChatRef): ChildView[] {
    const parent = this.deps.store.getChat(parentRef) ?? refuse('not_found', 'The summoning chat no longer exists.')
    return this.deps.store.listChats(parent.folder).filter(chat => chat.parentChatId === parent.id).map(chat => {
      const child = this.children.get(chat.id)
      return { chatId: chat.id, threadId: childThreadId(chat.id), label: chat.title, host: chat.agent,
        state: child?.state ?? snapshotState(this.deps.sessions.snapshot(chat).status) }
    })
  }

  private view(child: Child): ChildView {
    return { chatId: child.ref.id, threadId: childThreadId(child.ref.id), label: child.label, host: child.host, state: child.state }
  }

  /**
   * A turn's busy marks the child running; idle after its turn ran, idle (its thread done); a failure, or an exit before
   * its turn finished, failed. The idle a starting session reports before its first turn is not a turn's end.
   */
  private followStatus(chatId: string, status: AgentChatSnapshot['status']): void {
    const child = this.children.get(chatId)
    if (child === undefined || status === 'starting') return
    if (status === 'busy') { child.turn = 'busy'; this.settle(child, 'running'); return }
    if (status === 'idle') {
      if (child.turn !== 'busy') return
      child.turn = null
      this.settle(child, 'idle')
      return
    }
    child.turn = null
    this.settle(child, status === 'exited' ? 'exited' : 'failed')
  }

  /** Records the child's state, tells its waiters once it stops running, and rewrites its thread when that changed. */
  private settle(child: Child, state: ChildState): void {
    const thread: ThreadState = state === 'running' ? 'running' : state === 'failed' || (state === 'exited' && child.state !== 'idle') ? 'failed' : 'done'
    child.state = state
    if (state !== 'running') for (const waiter of child.waiters) waiter(state)
    if (thread === child.thread) return
    child.thread = thread
    // A parent deleted meanwhile has no transcript to write; its children were stopped with it.
    if (this.deps.store.getChat(child.parent) !== null) this.deps.sessions.childThread(child.parent, this.threadItem(child))
  }

  /** Every exit of a parent's process ends its children; the manager revokes their grants as each one ends. */
  private parentExited(chatId: string): void {
    for (const child of this.children.values()) {
      if (child.parent.id === chatId) void this.deps.sessions.stop(child.ref).catch(() => undefined)
    }
  }

  dispose(): void {
    for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe()
  }
}

export function createChildChats(deps: ChildChatsDeps): ChildChats {
  return new ChildChatManager(deps)
}
