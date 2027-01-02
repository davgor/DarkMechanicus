/**
 * Hand-written `window.dm` for epic workspace tests. It answers commands from a mutable scenario
 * (so mutations change what the next load returns) and records every call, letting tests assert
 * on recorded requests and rendered state instead of mock expectations.
 */
import type { ChatsApi, SendConversationRequest } from '../../../../shared/agents/chatApi'
import { FakeAgentChat } from '../../__mocks__/fakeAgentChat'
import { FakeBrowser } from '../../__mocks__/fakeBrowser'
import { FakeSettings } from '../../__mocks__/fakeSettings'
import { FakeNotifications } from '../../__mocks__/fakeNotifications'
import { FakeFirstLaunch } from '../../__mocks__/fakeFirstLaunch'
import type { AttemptTimelineView, RunTimelineView } from '../../../../shared/domain/activity'
import { isGamedevActive } from '../../../../shared/domain/gamedev'
import type { CommandName } from '../../../../shared/domain/api'
import type { DomainErrorShape } from '../../../../shared/domain/errors'
import type {
  AgentAuthStatus,
  AgentDetection,
  AgentDownloadResult,
  AgentFindResult,
  AgentId,
  AgentView,
  ApproveLearningCardRequest,
  ClaudeCodeConnectResult,
  CommandInput,
  CommandOutput,
  CommandResult,
  DmApi,
  FolderPickResult,
  KnowledgeChooseResult,
  KnowledgeStatusView,
  McpConfigView,
  TelegramOptions,
  TelegramStatus,
  TrackedFolderView,
  YoloStatus
} from '../../../../shared/desktop/api'
import type { CapabilityProfile } from '../../../../shared/domain/bundle'
import type { KanbanCardView } from '../../../../shared/domain/kanban'
import { isActiveRunState, isOpenAttemptState } from '../../../../shared/domain/status'
import type {
  AutoRetryView,
  BoardRemovalResultView,
  BoardRemovalView,
  CheckpointView,
  CommentView,
  DeliveryCheckView,
  EpicDetailView,
  EventView,
  GamedevProjectView,
  PlanView,
  ProfileView,
  ProjectView,
  RunView,
  SprintReportView,
  TicketDetailView,
  ValidationReport
} from '../../../../shared/domain/views'
import type { TransferView } from '../../../../shared/domain/transfer'
import { CommandError } from '../../api/dm'
import { FakeChats } from '../../__mocks__/fakeChats'
import { idleCrossRepoCorrections } from '../../__mocks__/idleCrossRepoCorrections'
import { idleSourceCheckout } from '../../__mocks__/idleSourceCheckout'
import { idleRecovery } from '../../__mocks__/idleRecovery'
import { idleTerminals } from '../../__mocks__/idleTerminals'
import { idleUsage } from '../../__mocks__/idleUsage'
import { idleCults } from '../../__mocks__/idleCults'
import type { Runner } from '../runner'
import {
  checkpointView,
  deliveryBundle,
  deliveryCheck,
  draftPlan,
  epicDetail,
  event,
  iso,
  projectView,
  reportView,
  runView,
  savedPlan,
  summaries,
  ticketDetail,
  transferView,
  validation
} from './fixtures'

interface Scenario {
  epic: EpicDetailView
  saved: PlanView | null
  draft: PlanView | null
  run: RunView | null
  checkpoint: CheckpointView | null
  /** Stored sprint reports, answered per run and sprint by getSprintReport. */
  reports: SprintReportView[]
  validation: ValidationReport
  ticket: TicketDetailView
  events: EventView[]
  comments: CommentView[]
  /** Named capability profiles, kept sorted by name like the real listProfiles. */
  profiles: ProfileView[]
  /** The tracked repository's project, with its Definition of Done. */
  project: ProjectView
  /** Where the epic's Linear transfer stands; queueTransfer and cancelTransfer change it as main does. */
  transfer: TransferView
}

interface RecordedCall {
  name: CommandName
  input: unknown
}

type Handler = (input: never) => unknown

export function scenario(patch: Partial<Scenario> = {}): Scenario {
  return {
    epic: epicDetail(),
    saved: savedPlan(),
    draft: null,
    run: runView(),
    checkpoint: checkpointView({ report: null }),
    reports: [],
    validation: validation(),
    ticket: ticketDetail(),
    events: [event(1, 'attempt.claimed'), event(2, 'attempt.failed', { payload: { reason: '2 tests failed' } })],
    comments: [],
    profiles: [],
    project: projectView(),
    transfer: transferView(),
    ...patch
  }
}

/** Sprint 1's latest delivery check: on main and released, but the installed app is older than the release. */
const STALE_INSTALL = deliveryCheck(1, [
  { name: 'On target branch', status: 'passed', detail: 'abc1234 is on main' },
  { name: 'Release contains it', status: 'passed', detail: 'v0.50.0 contains abc1234' },
  { name: 'Installed app version', status: 'failed', detail: '0.49.0 is older than 0.50.0' }
])

/**
 * Seeds over a plan whose Sprint 1 declares delivery to main with a release and an installed-version check:
 * `draft` opens a draft of that plan; `run` is in Sprint 2 with Sprint 1's failed delivery check holding its claims;
 * `checkpoint` waits at Sprint 2's checkpoint, Sprint 2 delivering too, with that check as the previous delivery
 * (its report carries no changes or checks, so one 1280×800 screen shows the gate's note beside that section).
 */
export function deliveryScenario(stage: 'draft' | 'run' | 'checkpoint'): Scenario {
  if (stage === 'draft') {
    return scenario({
      epic: epicDetail({ hasDraft: true }),
      saved: savedPlan({ bundle: deliveryBundle() }),
      draft: draftPlan({ bundle: deliveryBundle(), changes: [] })
    })
  }
  if (stage === 'run') {
    return scenario({ saved: savedPlan({ bundle: deliveryBundle() }), run: runView({ deliveries: [STALE_INSTALL] }) })
  }
  const report = reportView()
  return scenario({
    saved: savedPlan({ bundle: deliveryBundle([1, 2]) }),
    run: runView({ state: 'awaiting_checkpoint', deliveries: [STALE_INSTALL] }),
    checkpoint: checkpointView({ report: { ...report, report: { ...report.report, changes: { files: [], commits: [] }, checks: [] } } })
  })
}

export class FakeBackend implements DmApi {
  async setTelegramEnabled(_enabled: boolean) {}
  async telegramStatus(): Promise<TelegramStatus> {
    return { enabled: false, configured: false, paired: false, issue: '', preview: 'masked', events: { blocking: true, agent: true } }
  }
  async setTelegramOptions(_options: TelegramOptions) {}
  async pairTelegram() { return 'pair-code' }
  /** Chat calls use the in-memory fake; tests can seed routes or replace it. */
  chats: ChatsApi
  cults = idleCults()
  terminals = idleTerminals()
  agentChat = new FakeAgentChat()
  browser = new FakeBrowser()
  sourceCheckout = idleSourceCheckout()
  recovery = idleRecovery()
  crossRepoCorrections = idleCrossRepoCorrections()
  settings = new FakeSettings()
  firstLaunch = new FakeFirstLaunch()
  usage = idleUsage()
  notifications = new FakeNotifications()
  yolo(): Promise<YoloStatus> {
    return Promise.resolve({ live: false, expiresAt: null, audit: [] })
  }
  readonly calls: RecordedCall[] = []
  readonly opened: string[] = []
  /** Every text put on the clipboard, oldest first. */
  readonly copied: string[] = []
  /** Queued failures per command, consumed one per call. */
  readonly failures: Partial<Record<CommandName, DomainErrorShape[]>> = {}
  /** Promises a command waits on before answering (to observe in-flight states). */
  readonly gates: Partial<Record<CommandName, Promise<void>>> = {}
  readonly handlers: Partial<Record<CommandName, Handler>>

  constructor(readonly state: Scenario = scenario()) {
    const chats = new FakeChats()
    chats.storeConversationMessage = (request: SendConversationRequest) => {
      if ('cardId' in request.target) return null
      return addComment(state, { epicId: request.target.epicId, ticketId: request.target.ticketId, body: request.body }).id
    }
    this.chats = chats
    this.handlers = defaultHandlers(state)
  }

  readonly runner: Runner = async <K extends CommandName>(name: K, input: CommandInput<K>): Promise<CommandOutput<K>> => {
    const result = await this.command('/repo', name, input)
    if (result.ok) {
      return result.data
    }
    throw new CommandError(result.error)
  }

  /** Queues one failure for the command; `details` is what the core's error carries beside its message. */
  fail(name: CommandName, code: DomainErrorShape['code'], message: string, details?: Record<string, unknown>): void {
    const shape: DomainErrorShape = details === undefined ? { code, message } : { code, message, details }
    this.failures[name] = [...(this.failures[name] ?? []), shape]
  }

  names(): string[] {
    return this.calls.map((call) => call.name)
  }

  inputs(name: CommandName): unknown[] {
    return this.calls.filter((call) => call.name === name).map((call) => call.input)
  }

  async command<K extends CommandName>(_folder: string, name: K, input: CommandInput<K>): Promise<CommandResult<CommandOutput<K>>> {
    this.calls.push({ name, input })
    await this.gates[name]
    const failure = this.failures[name]?.shift()
    if (failure) {
      return { ok: false, error: failure }
    }
    const handler = this.handlers[name] as ((value: CommandInput<K>) => unknown) | undefined
    if (!handler) {
      return { ok: false, error: { code: 'internal', message: `No fake for ${name}` } }
    }
    try {
      return { ok: true, data: handler(input) as CommandOutput<K> }
    } catch (error) {
      return { ok: false, error: { code: 'not_found', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  /** DM-956: recorded like a command; answers through `failures`/`handlers` under the `approveKanbanCard` name. */
  approveLearningCard(folder: string, input: ApproveLearningCardRequest): Promise<CommandResult<KanbanCardView>> {
    return this.command(folder, 'approveKanbanCard', { cardId: input.cardId }) as Promise<CommandResult<KanbanCardView>>
  }

  listFolders(): Promise<TrackedFolderView[]> {
    return Promise.resolve([])
  }

  pickFolder(): Promise<FolderPickResult> {
    return Promise.resolve({ folder: null, added: false })
  }

  untrackFolder(): Promise<TrackedFolderView[]> {
    return Promise.resolve([])
  }

  getGamedevPackVersion(): Promise<string | null> {
    return Promise.resolve('v2.0.0')
  }

  getMcpConfig(): Promise<McpConfigView> {
    return Promise.resolve({ command: 'dm', args: [], env: {}, json: '{}', note: '' })
  }

  installSkills(): Promise<{ written: string[] }> {
    return Promise.resolve({ written: [] })
  }

  connectClaudeCode(): Promise<ClaudeCodeConnectResult> {
    return Promise.resolve({ outcome: 'unchanged' })
  }

  previewBoardRemoval(): Promise<BoardRemovalView> {
    return Promise.resolve({ remove: [], kept: [], editByHand: [] })
  }

  removeBoardFiles(): Promise<BoardRemovalResultView> {
    return Promise.resolve({ removed: [], removedFolders: [], kept: [], editByHand: [] })
  }

  copyText(text: string): Promise<void> {
    this.copied.push(text)
    return Promise.resolve()
  }

  openTrackedFolder(): Promise<CommandResult<null>> {
    return Promise.resolve({ ok: true, data: null })
  }

  openExternal(url: string): Promise<boolean> {
    this.opened.push(url)
    return Promise.resolve(true)
  }

  openAttachment(): Promise<CommandResult<null>> {
    return Promise.resolve({ ok: true, data: null })
  }

  listAgents(): Promise<AgentView[]> {
    return Promise.resolve([])
  }

  findAgent(): Promise<AgentFindResult> {
    return Promise.resolve({ outcome: 'cancelled' })
  }

  detectAgents(): Promise<AgentDetection[]> {
    return Promise.resolve([])
  }

  connectDetectedAgent(): Promise<AgentView> {
    return Promise.reject(new Error('fakeBackend has no detected agent to connect'))
  }

  removeAgent(): Promise<AgentView[]> {
    return Promise.resolve([])
  }

  addCustomAgent(): Promise<AgentFindResult> {
    return Promise.resolve({ outcome: 'cancelled' })
  }

  updateCustomAgent(): Promise<AgentFindResult> {
    return Promise.resolve({ outcome: 'cancelled' })
  }

  downloadAgent(): Promise<AgentDownloadResult> {
    return Promise.resolve({ outcome: 'cancelled' })
  }

  onAgentDownloadProgress(): () => void {
    return () => undefined
  }

  agentStatus(): Promise<AgentAuthStatus> {
    return Promise.resolve({ state: 'unknown', reason: 'Not connected yet.' })
  }

  ompTerminalTheme(): Promise<null> {
    return Promise.resolve(null)
  }

  folderDefaultAgent(): Promise<AgentId | null> {
    return Promise.resolve(null)
  }

  setFolderDefaultAgent(): Promise<AgentId | null> {
    return Promise.resolve(null)
  }

  knowledgeStatus(): Promise<KnowledgeStatusView> {
    return Promise.resolve({
      layers: { builtin: { count: 0 }, overall: { configured: false, path: null, count: 0 }, repo: { path: '', count: 0 } },
      diagnostics: [],
      git: null
    })
  }

  chooseKnowledgeRepository(): Promise<KnowledgeChooseResult> {
    return Promise.resolve({ outcome: 'cancelled' })
  }

  clearKnowledgeRepository(): Promise<void> {
    return Promise.resolve()
  }
}

function notFound(message: string): never {
  throw new Error(message)
}

function planOf(state: Scenario, view: 'saved' | 'draft'): PlanView {
  return (view === 'draft' ? state.draft : state.saved) ?? notFound(`No ${view} plan`)
}

/** An explicit revision id reads that saved revision (numbered from its `rv_<n>` id). */
function pinnedPlanOf(state: Scenario, input: { view: 'saved' | 'draft'; revisionId?: string }): PlanView {
  const plan = planOf(state, input.view)
  if (input.revisionId === undefined || input.revisionId === plan.revisionId) {
    return plan
  }
  const revisionNumber = Number.parseInt(input.revisionId.replace('rv_', ''), 10)
  return { ...plan, revisionId: input.revisionId, revisionNumber, contentHash: `hash-${revisionNumber}` }
}

function ticketOf(state: Scenario, input: { ticketId: string; view: 'saved' | 'draft' }): TicketDetailView {
  if (input.ticketId === state.ticket.ticket.id && input.view === state.ticket.view) {
    return state.ticket
  }
  const plan = planOf(state, input.view)
  const content = plan.bundle.tickets.find((item) => item.id === input.ticketId) ?? notFound('No ticket')
  return ticketDetail({ view: input.view, ticket: content, execution: null, attempts: [], readOnly: false, readOnlyReason: null })
}

/** Same paging semantics as the core `listEvents`: events after `sinceSeq` of the given ticket (when named), at most `limit`. */
function eventsPage(events: EventView[], input: { sinceSeq?: number; limit?: number; ticketId?: string }): unknown {
  const since = input.sinceSeq ?? 0
  const page = events
    .filter((item) => item.seq > since && (input.ticketId === undefined || item.ticketId === input.ticketId))
    .slice(0, input.limit ?? 200)
  return { events: page, cursor: page[page.length - 1]?.seq ?? since }
}

function openDraft(state: Scenario): PlanView {
  state.draft = state.draft ?? draftPlan({ changes: [] })
  state.epic = { ...state.epic, hasDraft: true, draftRevision: state.draft.draftRevision }
  return state.draft
}

function updateDraft(state: Scenario): unknown {
  const draft = openDraft(state)
  state.draft = { ...draft, draftRevision: (draft.draftRevision ?? 0) + 1 }
  state.epic = { ...state.epic, draftChanged: true }
  return { epicId: state.epic.id, draftRevision: state.draft.draftRevision, refMap: { new: 'tk_new' }, validation: state.validation }
}

function save(state: Scenario): unknown {
  const number = (state.epic.currentRevisionNumber ?? 0) + 1
  state.saved = savedPlan({ revisionId: `rv_${number}`, revisionNumber: number })
  state.draft = null
  state.epic = {
    ...state.epic,
    hasDraft: false,
    draftChanged: false,
    currentRevisionId: `rv_${number}`,
    currentRevisionNumber: number
  }
  return { status: 'saved', epicId: state.epic.id, revisionId: `rv_${number}`, revisionNumber: number, contentHash: 'h', error: null }
}

/** New comments are signed by the desktop session and dated NOW, like the real command. */
function addComment(state: Scenario, input: { epicId: string; ticketId?: string; body: string }): CommentView {
  const created: CommentView = {
    id: `cm_new_${state.comments.length + 1}`,
    epicId: input.epicId,
    ticketId: input.ticketId ?? null,
    body: input.body,
    author: { role: 'desktop', label: 'Desktop' },
    createdAt: iso(0)
  }
  state.comments = [...state.comments, created]
  return created
}

/** Saves a new revision without the ticket, like the real one-step delete. */
function deleteTicket(state: Scenario, ticketId: string): unknown {
  const result = save(state)
  const saved = state.saved ?? notFound('No saved plan')
  const tickets = saved.bundle.tickets.filter((item) => item.id !== ticketId)
  state.saved = { ...saved, bundle: { ...saved.bundle, tickets } }
  return result
}

function deleteEpic(state: Scenario): unknown {
  return { epicId: state.epic.id, title: state.epic.title, removedRuns: 1, removedPaths: [`.darkmechanicus/epics/${state.epic.id}`] }
}

function discard(state: Scenario): unknown {
  state.draft = null
  state.epic = { ...state.epic, hasDraft: false, draftRevision: null, draftChanged: false }
  return { discarded: true }
}

function updateRun(state: Scenario, patch: Partial<RunView>): RunView {
  state.run = { ...(state.run ?? runView()), ...patch }
  return state.run
}

/** Saves the draft as the next revision, adopts it into the run and advances it to Sprint 3, like the real five steps. */
function approveWithRedraft(state: Scenario): unknown {
  const number = (state.epic.currentRevisionNumber ?? 0) + 1
  const revisionId = `rv_${number}`
  save(state)
  const run = updateRun(state, { state: 'running', activeSprintId: 'sp_3', activeSprintOrdinal: 3, revisionId, revisionNumber: number })
  return {
    save: { status: 'saved', revisionId, revisionNumber: number },
    adoption: { revisionId, kept: [], superseded: [], freshBudget: [] },
    approval: { id: 'ap_1', runId: run.id, sprintId: 'sp_2', reportId: 'sr_1', issuedAt: iso(0) },
    advance: { outcome: 'advanced', activeSprintId: 'sp_3' },
    run
  }
}

/** Authorizes a transfer the way main does: refused while one is open, otherwise queued afresh from the saved plan. */
function queueTransfer(state: Scenario): TransferView {
  if (state.transfer.status === 'queued' || state.transfer.status === 'in_progress') {
    throw new Error('A transfer of this epic is already open. Cancel it before queuing another.')
  }
  state.transfer = transferView('queued')
  return state.transfer
}

/** Withdraws the authorization: the recorded items are cleared, as main does. */
function cancelTransfer(state: Scenario): TransferView {
  if (state.transfer.status !== 'queued' && state.transfer.status !== 'in_progress') {
    throw new Error('This epic has no open transfer to cancel.')
  }
  state.transfer = transferView('canceled')
  return state.transfer
}

/** Records that the person read an orchestrator retry, the first time only, as the core does; nothing else changes. */
function acknowledgeAutoRetry(state: Scenario, input: { runId: string; ticketId: string; number: number }): AutoRetryView {
  const retry =
    state.ticket.autoRetries.find((item) => item.runId === input.runId && item.ticketId === input.ticketId && item.number === input.number) ??
    notFound('No orchestrator retry')
  const acknowledged = { ...retry, acknowledgedAt: retry.acknowledgedAt ?? iso(0) }
  state.ticket = { ...state.ticket, autoRetries: state.ticket.autoRetries.map((item) => (item === retry ? acknowledged : item)) }
  return acknowledged
}

function runHandlers(state: Scenario): Partial<Record<CommandName, Handler>> {
  return {
    approveWithRedraft: () => approveWithRedraft(state),
    getRun: () => state.run,
    getRunTimeline: () => idleTimeline(state),
    getAttemptTimeline: (input: { attemptId: string }) => idleAttemptTimeline(state, input.attemptId),
    getCheckpoint: () => state.checkpoint ?? notFound('No checkpoint'),
    getSprintReport: (input: { runId: string; sprintId?: string }) =>
      state.reports.find((item) => item.runId === input.runId && item.sprintId === input.sprintId) ?? null,
    queueRun: () => updateRun(state, { state: 'queued', activeSprintOrdinal: null }),
    pauseRun: () => updateRun(state, { state: 'paused' }),
    resumeRun: () => updateRun(state, { state: 'running' }),
    cancelRun: () => updateRun(state, { state: 'canceled' }),
    takeoverRun: () => updateRun(state, { ownedByThisMachine: true, state: 'paused' }),
    adoptRevision: (input: { revisionId: string }) => updateRun(state, { revisionId: input.revisionId }),
    authorizeAutoContinue: (input: { enabled: boolean }) => updateRun(state, { autoContinue: input.enabled }),
    grantRetry: () => updateRun(state, { state: 'running' }),
    acknowledgeAutoRetry: (input: { runId: string; ticketId: string; number: number }) => acknowledgeAutoRetry(state, input),
    approveAndAdvance: () => updateRun(state, { state: 'running', activeSprintOrdinal: 3 }),
    waiveDelivery: (input: { sprintId: string; reason: string }) => waiveDelivery(state, input),
    acceptAttempt: () => state.ticket.attempts[0],
    rejectAttempt: () => state.ticket.attempts[0],
    reconcileAttempt: () => state.ticket.attempts[0]
  }
}

/** Records the person's waiver as the run's next delivery record, as the core does. */
function waiveDelivery(state: Scenario, input: { sprintId: string; reason: string }): DeliveryCheckView {
  const run = state.run ?? runView()
  const waiver: DeliveryCheckView = {
    id: `dc_${run.deliveries.length + 1}`,
    runId: run.id,
    sprintId: input.sprintId,
    number: run.deliveries.length + 1,
    kind: 'waiver',
    commit: null,
    releaseTag: null,
    releaseVersion: null,
    installedVersion: null,
    checks: [],
    reasons: [],
    reason: input.reason.trim(),
    passed: true,
    recordedBy: null,
    createdAt: iso(0)
  }
  updateRun(state, { deliveries: [...run.deliveries, waiver] })
  return waiver
}

interface SaveProfileRequest {
  name: string
  description?: string
  capability: CapabilityProfile
}

/** Stores the profile as the real command would (revision checks are the core's job, not the fake's). */
function saveProfile(state: Scenario, input: SaveProfileRequest): ProfileView {
  const previous = state.profiles.find((item) => item.name === input.name)
  const saved: ProfileView = {
    name: input.name,
    description: input.description ?? '',
    capability: input.capability,
    revision: (previous?.revision ?? 0) + 1,
    updatedAt: '2026-09-30T12:00:00.000Z'
  }
  state.profiles = [...state.profiles.filter((item) => item.name !== input.name), saved].sort((a, b) => (a.name < b.name ? -1 : 1))
  return saved
}

function saveGamedev({ project }: Scenario, { setting, repo }: CommandInput<'setGamedevSkills'>): ProjectView {
  const update = (view: GamedevProjectView): GamedevProjectView =>
    ({ ...view, setting, active: isGamedevActive(setting, view.detected) })
  if (repo === undefined && project.repositories === null) {
    project.gamedev = update(project.gamedev)
  } else {
    const entry = project.repositories?.find((candidate) => candidate.name === repo) ?? notFound(`No repository ${repo}`)
    entry.gamedev = update(entry.gamedev)
  }
  return project
}

function defaultHandlers(state: Scenario): Partial<Record<CommandName, Handler>> {
  return {
    getEpic: () => state.epic,
    getPlan: (input: { view: 'saved' | 'draft'; revisionId?: string }) => pinnedPlanOf(state, input),
    listTickets: (input: { view: 'saved' | 'draft' }) => summaries(planOf(state, input.view).bundle),
    validatePlan: () => state.validation,
    getTicket: (input: { ticketId: string; view: 'saved' | 'draft' }) => ticketOf(state, input),
    listEvents: (input: { sinceSeq?: number; limit?: number; ticketId?: string }) => eventsPage(state.events, input),
    openDraft: () => openDraft(state),
    updatePlanDraft: () => updateDraft(state),
    savePlan: () => save(state),
    discardPlanDraft: () => discard(state),
    deleteTicket: (input: { ticketId: string }) => deleteTicket(state, input.ticketId),
    deleteEpic: () => deleteEpic(state),
    listComments: (input: { ticketId?: string }) =>
      state.comments.filter((item) => input.ticketId === undefined || item.ticketId === input.ticketId),
    addComment: (input: { epicId: string; ticketId?: string; body: string }) => addComment(state, input),
    getProject: () => state.project,
    setGamedevSkills: (input: CommandInput<'setGamedevSkills'>) => saveGamedev(state, input),
    listProfiles: () => state.profiles,
    saveProfile: (input: SaveProfileRequest) => saveProfile(state, input),
    getTransfer: () => state.transfer,
    queueTransfer: () => queueTransfer(state),
    cancelTransfer: () => cancelTransfer(state),
    ...runHandlers(state)
  }
}

/** What an attempt's Activity tab finds when a test says nothing about it: the attempt with no activity recorded yet. */
function idleAttemptTimeline(state: Scenario, attemptId: string): AttemptTimelineView {
  const run = state.run ?? notFound('No run')
  const found = run.attempts.find((item) => item.id === attemptId) ?? notFound('No attempt')
  const isLive = isOpenAttemptState(found.state)
  return { attemptId, runId: run.id, ticketId: found.ticketId, state: found.state, isLive, cursor: 0, entries: [], sessions: [] }
}

/** What the run feed finds when a test says nothing about it: a run with no activity yet. */
function idleTimeline(state: Scenario): RunTimelineView {
  const run = state.run ?? notFound('No run')
  return { runId: run.id, epicId: run.epicId, state: run.state, isLive: isActiveRunState(run.state), cursor: 0, groups: [] }
}
