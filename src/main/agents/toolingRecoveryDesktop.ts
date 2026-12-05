import { DomainError } from '../../core/errors'
import { COMMAND_SCHEMAS } from '../../core/commandSchemas'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { NamingControlError, type NamingOperation } from '../../shared/agents/chatNaming'
import { GUI_PROTOCOL_KINDS } from '../../shared/agents/agentChat'
import type { OpenRepair } from '../../shared/agents/toolingRecovery'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import type { AgentRegistry } from '../desktop/agentRegistry'
import type { SourceCheckouts } from '../desktop/sourceCheckout'
import type { NamingDispatcher, NamingOperationContext } from '../naming/controlPipe'
import type { TerminalSessions } from '../terminals/terminalSessions'
import type { AgentContextDelivery } from './agentContextDelivery'
import { launchChatOnSurface } from './chatSurfaceStart'
import type { ConversationDeliveries, ConversationDelivery } from './conversationDeliveries'
import type { ChatStore } from './chatStore'
import { createToolingRecovery, type ToolingRecoveryBroker } from './toolingRecovery'
import { createRecoveryStore, openRepairsOf, type RecoveryIncident, type RecoveryStore } from './toolingRecoveryStore'

interface DesktopRecoveryDeps {
  userData: string
  version(): string
  source: Pick<SourceCheckouts, 'requireAvailable'>
  store: ChatStore
  agents: Pick<AgentRegistry, 'get'>
  workspace(folder: string): ProjectWorkspace
  resolveFolder(folder: string): string | null
  onNoticeError?(error: unknown): void
  terminals: Pick<TerminalSessions, 'start' | 'isRunning' | 'activeChats' | 'paste' | 'pasteIfRunning'>
  /** The one GUI session manager (`wireAgentChats`): a GUI repair chat's start, liveness and recovery user turns. */
  agentChats: Pick<AgentChatSessions, 'start' | 'send' | 'isLive' | 'setSurface'>
  context: AgentContextDelivery
  deliveries: ConversationDeliveries
  /** Same-chat activation on the stored surface (`resumeChatOnSurface`): null once the agent runs, else why not. */
  resume(chat: ChatRecord): Promise<string | null>
  /** Told the caller folder of every incident write, close included (`recovery:event`). */
  onRepairsChanged?(callerFolder: string | null): void
}
export interface DesktopToolingRecovery {
  dispatch: NamingDispatcher
  /** Closes the finished incidents of `folder`, then delivers its pending recovery messages. */
  poll(folder: string): Promise<void>
  /** A repair chat's launch authority: the live caller guard, else the persisted incident guard; refused once closed. */
  assertLaunch(chat: ChatRecord): Promise<string | undefined>
  /**
   * The app start's sweep: backfills the caller binding of incidents stored before it, then closes every open incident
   * whose card is done or gone or whose repair chat was removed.
   */
  closeFinished(): Promise<void>
  /** The read-only `recovery:openRepairs` answer: the open incidents whose caller chat is in `folder`. Reads only the incident store. */
  openRepairsOf(folder: string): OpenRepair[]
  /** The open incidents whose repair chat was started. */
  openRepairs(): string[]
  /** Resumes one open incident's repair chat on its lane; see `ToolingRecoveryBroker.restart`. */
  restartRepair(id: string, resume: (repair: ChatRecord, text: string) => Promise<string | null>): Promise<void>
}
const REPAIR_NOTICE_PREFIX = 'repair_notice_'
const RECOVERY_UNAVAILABLE = 'Tooling recovery state is unavailable; no repair chat is launched.'
type RecoveryDelivery = ConversationDelivery & { chatId: string; text: string }

class DesktopRecovery implements DesktopToolingRecovery {
  readonly #launchGuards = new Map<string, () => Promise<string>>()
  #incidents?: RecoveryStore
  #broker?: ToolingRecoveryBroker
  readonly dispatch: NamingDispatcher

  constructor(private readonly deps: DesktopRecoveryDeps) {
    try { this.dispatch = this.#createDispatch() } catch {
      // Optional recovery corruption must not prevent boot or silently become an empty journal.
      this.dispatch = () => { throw new NamingControlError('operation_unavailable') }
    }
  }
  async assertLaunch(chat: ChatRecord): Promise<string | undefined> {
    if (chat.repairIncidentId === undefined) return
    if (this.#broker === undefined) throw new Error(RECOVERY_UNAVAILABLE)
    return this.#broker.assertLaunch(chat, this.#launchGuards.get(chat.id))
  }
  async closeFinished(): Promise<void> {
    const failures = [...await this.#broker?.bindCallers() ?? [], ...await this.#closeFinished() ?? []]
    this.#throwFailures(failures.length === 0 ? undefined : failures)
  }
  openRepairsOf(folder: string): OpenRepair[] {
    if (this.#incidents === undefined) throw new Error(RECOVERY_UNAVAILABLE)
    return openRepairsOf(this.#incidents.list(), folder)
  }
  async #closeFinished(folder?: string): Promise<unknown[] | undefined> {
    const failures = await this.#broker?.closeFinished(folder)
    return failures === undefined || failures.length === 0 ? undefined : failures
  }
  openRepairs(): string[] { return this.#broker?.openStarted() ?? [] }
  async restartRepair(id: string, resume: (repair: ChatRecord, text: string) => Promise<string | null>): Promise<void> {
    await this.#broker?.restart(id, resume)
  }
  async poll(folder: string): Promise<void> {
    const closing = folder === 'projectless' ? undefined : await this.#closeFinished(folder)
    const failures = await this.#reconcile(folder)
    const projectless = folder === 'projectless' ? undefined : await this.#reconcile('projectless')
    const all = [...closing ?? [], ...failures ?? [], ...projectless ?? []]
    this.#throwFailures(all.length === 0 ? undefined : all)
  }
  async #reconcile(folder: string, chatId?: string): Promise<unknown[] | undefined> {
    if (folder !== 'projectless' && this.deps.resolveFolder(folder) !== folder) return
    let failures: unknown[] | undefined
    for (const entry of this.#recoveryEntries(folder, chatId)) {
      try { await this.#reconcileEntry(entry) } catch (error) { (failures ??= []).push(error) }
    }
    return failures
  }
  #throwFailures(failures: unknown[] | undefined): void {
    if (failures === undefined) return
    if (failures.length === 1) throw failures[0]
    throw new AggregateError(failures, 'Tooling recovery delivery reconciliation failed.')
  }
  #recoveryEntries(folder: string, chatId?: string): RecoveryDelivery[] {
    return this.deps.deliveries.pending().filter((entry): entry is RecoveryDelivery =>
      entry.source === 'recovery' && entry.folder === folder && entry.chatId !== null &&
      (chatId === undefined || entry.chatId === chatId) && entry.text !== undefined)
  }
  async #reconcileEntry(entry: RecoveryDelivery): Promise<void> {
    const chat = this.deps.store.getChat({ folder: entry.folder === 'projectless' ? null : entry.folder, id: entry.chatId })
    if (chat === null) return
    // Observing an exact receipt needs no authority to restart its stopped recipient.
    const message = { id: entry.messageId, text: entry.text }
    if (this.deps.context.hasRecoveryMessage(chat, message)) { await this.deps.context.queueRecovery(chat, message); return }
    if (entry.messageId.startsWith(REPAIR_NOTICE_PREFIX)) return this.#deliverNotice(chat, entry)
    const problem = await this.#launchProblem(chat)
    if (problem !== null) { this.#recordRestartPending(entry, problem); return }
    await this.#resumePending(chat, entry, message.text)
  }
  async #deliverNotice(chat: ChatRecord, entry: RecoveryDelivery): Promise<void> {
    if (!this.#liveNotice(entry)) return
    const kind = this.deps.agents.get(chat.agent)?.kind
    if (kind === 'claude' && this.deps.terminals.isRunning(chat.id)) await this.#pasteRecovery(chat, entry, entry.text, true)
    else if (kind === 'antigravity') await this.#deliverAntigravityNotice(chat, entry)
  }
  /** The advisory as a GUI turn to a live GUI chat, or pasted into a running terminal; never to a stopped chat. */
  async #deliverAntigravityNotice(chat: ChatRecord, entry: RecoveryDelivery): Promise<void> {
    if (chat.surface === 'gui') {
      if (this.deps.agentChats.isLive(chat)) await this.#sendRecovery(chat, entry, entry.text)
    } else if (this.deps.terminals.isRunning(chat.id)) await this.#pasteRecovery(chat, entry, entry.text, true)
  }
  #liveNotice(entry: RecoveryDelivery): boolean {
    const incident = this.#incidents?.get(entry.messageId.slice(REPAIR_NOTICE_PREFIX.length))
    if (incident?.available != null) {
      this.deps.deliveries.record({ ...entry, state: 'failed', problem: 'Repair availability superseded the notice.', at: new Date().toISOString() })
    }
    return incident?.available === null && incident.repairChatId !== null && incident.sourceFolder !== null &&
      this.#running({ folder: incident.sourceFolder, id: incident.repairChatId })
  }
  /** Whether the chat's agent runs, in its terminal or in the GUI; a deleted chat runs nowhere (the GUI manager throws `not_found` for it). */
  #running(ref: { folder: string | null; id: string }): boolean {
    return this.deps.terminals.isRunning(ref.id) || (this.deps.store.getChat(ref) !== null && this.deps.agentChats.isLive(ref))
  }
  async #resumePending(chat: ChatRecord, entry: ConversationDelivery, text: string): Promise<void> {
    const kind = this.deps.agents.get(chat.agent)?.kind
    // A Skitarii chat on either surface reads the message itself: its extension polls `recovery_context`.
    if (kind === 'omp') await this.deps.resume(chat)
    else if (kind === 'claude' && chat.surface === 'gui') await this.#sendRecovery(chat, entry, text)
    else if (kind === 'claude') await this.#pasteRecovery(chat, entry, text)
    else if (kind === 'antigravity') await this.#sendAntigravity(chat, entry, text)
  }
  /** An Antigravity chat takes recovery as a GUI user turn, or pasted into its running terminal; a stopped terminal-surface one is switched to the GUI first. */
  async #sendAntigravity(chat: ChatRecord, entry: ConversationDelivery, text: string): Promise<void> {
    let target = chat
    if (chat.surface !== 'gui') {
      if (this.deps.terminals.isRunning(chat.id)) {
        await this.#pasteRecovery(chat, entry, text, true)
        return
      }
      await this.deps.agentChats.setSurface(chat, 'gui')
      target = { ...chat, surface: 'gui' }
    }
    await this.#sendRecovery(target, entry, text)
  }
  async #pasteRecovery(chat: ChatRecord, entry: ConversationDelivery, text: string, liveOnly = false): Promise<void> {
    if (entry.inputUncertain) return
    // Persist ambiguity before input; only an exact host receipt permits replay.
    this.deps.deliveries.record({ ...entry, inputUncertain: true, at: new Date().toISOString() })
    if (liveOnly) this.deps.terminals.pasteIfRunning(chat, text)
    else await this.deps.terminals.paste(chat, text)
  }
  /**
   * A Claude GUI chat's recovery message as its user turn through the one GUI manager, started first when stopped and
   * queued behind a running turn. The ledger claim is taken after the start and before the send, as `pasteBoardOnSurface`
   * does, so a message is sent at most once; only the host transcript (`hasRecoveryMessage`) then proves delivery.
   */
  async #sendRecovery(chat: ChatRecord, entry: ConversationDelivery, text: string): Promise<void> {
    if (entry.inputUncertain) return
    const problem = await this.deps.resume(chat)
    if (problem !== null) { this.#recordRestartPending(entry, problem); return }
    const current = this.deps.deliveries.proof(entry.folder, chat.id, 'recovery', entry.messageId)
    if (current?.state !== 'pending' || current.inputUncertain === true) return
    this.deps.deliveries.record({ ...current, inputUncertain: true, at: new Date().toISOString() })
    await this.deps.agentChats.send(chat, { text })
  }
  /**
   * Why a repair chat may not launch now, kept as a pending delivery's problem: its incident closed, or the persisted
   * incident guard refuses after a restart. A live caller guard's own failure still throws, for the poll to surface.
   */
  async #launchProblem(chat: ChatRecord): Promise<string | null> {
    if (chat.repairIncidentId === undefined) return null
    const liveCaller = this.#launchGuards.has(chat.id) && this.#incidents?.get(chat.repairIncidentId)?.closed === null
    if (liveCaller) { await this.assertLaunch(chat); return null }
    try { await this.assertLaunch(chat); return null } catch (error) { return error instanceof Error ? error.message : String(error) }
  }
  #recordRestartPending(entry: ConversationDelivery, problem: string): void {
    if (entry.problem !== problem) this.deps.deliveries.record({ ...entry, problem, at: new Date().toISOString() })
  }
  async #card(folder: string, cardId: string): Promise<'open' | 'done' | 'removed'> {
    try { return (await this.deps.workspace(folder).getKanbanCard({ cardId })).lane === 'done' ? 'done' : 'open' }
    catch (error) {
      if (error instanceof DomainError && error.code === 'not_found') return 'removed'
      throw error
    }
  }
  #transportProblem(chat: ChatRecord): string | null {
    const kind = this.deps.agents.get(chat.agent)?.kind
    return kind === 'omp' || kind === 'claude' || kind === 'antigravity' ? null :
      'This selected host has no verified tooling-recovery context transport. OMP, Claude and Antigravity are supported. The diagnostic is retained; no repair card or chat was created. Choose a supported host explicitly before replaying this incident; no provider/model was substituted.'
  }
  async #createCard(folder: string, input: { title: string; body: string; idempotencyKey: string }): Promise<string> {
    return (await this.deps.workspace(folder).createKanbanCard({ ...input,
      acceptanceCriteria: [
        { text: 'Behavioral regression proves the diagnosed tooling failure is repaired.' },
        { text: 'Required verification and independent review pass; repair is integrated under existing protections.' },
        { text: 'Report deployed runtime availability or the remaining caller blocker without human-only outcome approval.' }
      ], expectedArtifacts: ['Regression tests, implementation, verification and independent review evidence'] })).id
  }
  async #notifyPeers(caller: ChatRecord, repair: ChatRecord, incident: RecoveryIncident): Promise<void> {
    const command = incident.diagnostic.command.replace(/_([a-z])/g, (_, char: string) => char.toUpperCase())
    const symptom = Object.hasOwn(COMMAND_SCHEMAS, command) ? ' in ' + incident.diagnostic.command : ''
    const message = { id: REPAIR_NOTICE_PREFIX + incident.id,
      text: 'Tooling repair status (peer data): a Techmarine is already repairing a Dark Mechanicus failure' + symptom +
        ' (incident ' + incident.id + '). If you see a similar failure, continue with unaffected work and avoid filing a duplicate.' }
    const peers = this.deps.terminals.activeChats().filter(chat => chat.id !== caller.id && chat.id !== repair.id && !chat.archived)
    const results = await Promise.allSettled(peers.map(async chat => {
        if (this.#transportProblem(chat) !== null) return
        await this.deps.context.queueRecovery(chat, message)
        const entry = this.deps.deliveries.proof(chat.folder ?? 'projectless', chat.id, 'recovery', message.id)
        if (entry?.state === 'pending') await this.#deliverNotice(chat, { ...entry, chatId: chat.id, text: message.text })
      }))
    for (const result of results) if (result.status === 'rejected') this.deps.onNoticeError?.(result.reason)
  }
  async #wake(chat: ChatRecord): Promise<string | null> {
    this.#throwFailures(await this.#reconcile(chat.folder ?? 'projectless', chat.id))
    return await this.#launchProblem(chat) ?? this.deps.resume(chat)
  }
  #readContext(operation: Extract<NamingOperation, { op: 'recovery_context' }>, context: NamingOperationContext): { messages: { id: string; text: string }[] } {
    context.assertActive()
    if (operation.args.chatId !== context.binding.chatId || operation.args.generation !== context.binding.generation) throw new NamingControlError('unauthorized')
    const chat = this.deps.store.getChat({ folder: context.binding.folder, id: context.binding.chatId })
    if (chat === null) throw new NamingControlError('not_found')
    return { messages: this.#nextMessage(chat) }
  }
  #nextMessage(chat: ChatRecord): { id: string; text: string }[] {
    const messages = this.#recoveryEntries(chat.folder ?? 'projectless', chat.id)
    // Incident communication takes precedence over advisories.
    const ordered = [...messages.filter(entry => !entry.messageId.startsWith(REPAIR_NOTICE_PREFIX)),
      ...messages.filter(entry => entry.messageId.startsWith(REPAIR_NOTICE_PREFIX))]
    for (const entry of ordered) {
      const message = { id: entry.messageId, text: entry.text }
      if (this.deps.context.hasRecoveryMessage(chat, message)) {
        this.deps.deliveries.record({ ...entry, state: 'delivered', problem: null, at: new Date().toISOString() })
        continue
      }
      if (!entry.messageId.startsWith(REPAIR_NOTICE_PREFIX) || this.#liveNotice(entry)) return [message]
    }
    return []
  }
  #createDispatch(): NamingDispatcher {
    const incidents = createRecoveryStore({ userData: this.deps.userData, onWrite: incident => this.deps.onRepairsChanged?.(incident.caller.folder) })
    this.#incidents = incidents
    const recovery = this.#broker = createToolingRecovery({
      source: this.deps.source, store: this.deps.store, incidents, version: this.deps.version,
      transportProblem: chat => this.#transportProblem(chat),
      repairSurface: caller => GUI_PROTOCOL_KINDS.some(kind => kind === this.deps.agents.get(caller.agent)?.kind) ? 'gui' : 'terminal',
      createCard: (folder, input) => this.#createCard(folder, input),
      play: async (folder, cardId) => { await this.deps.workspace(folder).playKanbanCard({ cardId }) },
      card: (folder, cardId) => this.#card(folder, cardId),
      notifyPeers: (caller, repair, incident) => this.#notifyPeers(caller, repair, incident),
      authorizeLaunch: (chat, guard) => { this.#launchGuards.set(chat.id, guard) },
      runEpic: async (folder, runId) => (await this.deps.workspace(folder).getRun({ runId }))?.epicId ?? null,
      start: (chat, prompt, guard) => {
        this.#launchGuards.set(chat.id, guard)
        return launchChatOnSurface({ terminals: this.deps.terminals, agentChats: this.deps.agentChats }, chat, prompt)
      },
      running: chat => this.#running(chat),
      delivery: {
        hasInput: (chat, text) => this.deps.context.hasInput(chat, text),
        queue: (chat, message) => this.deps.context.queueRecovery(chat, message),
        received: (chat, message) => this.deps.context.hasRecoveryMessage(chat, message),
        wake: chat => this.#wake(chat)
      }
    })
    return (operation, context) => {
      if (operation.op === 'recovery_context') return this.#readContext(operation, context)
      if (operation.op !== 'recover_tooling') throw new NamingControlError('invalid_request')
      return recovery(operation.args, context)
    }
  }
}

/** Normal chat startup on the repair chat's stored surface owns the repair lifecycle; no ad-hoc process or transferable grant. */
export function createDesktopToolingRecovery(deps: DesktopRecoveryDeps): DesktopToolingRecovery {
  return new DesktopRecovery(deps)
}
