/**
 * A working `window.dm.cults` for cult renderer tests and the sidebar preview: seeded cults and runs, a model list
 * (or a signed-out reason), recorded changes, each run's pipeline paged as main pages it, and `push` to deliver a
 * `cults:event` as main would.
 */
import { ARCHETYPE_INFO } from '../../../shared/cults/archetypes'
import type { CultDefinitionInput, CultJobBoardEntry, CultJobExportInput, CultJobExportView, CultMemberDetail, CultModelsView, CultPipelineEntry, CultPipelinePage, CultPushEvent, CultRunDetail, CultsApi, StagedDocumentView } from '../../../shared/cults/cultApi'
import type { CultAgent, CultMemberView, CultPetitionView, CultRunView, CultView } from '../../../shared/cults/cult'
import type { CommandResult } from '../../../shared/desktop/api'
import { idleCults } from './idleCults'

const ok = <T>(data: T): Promise<CommandResult<T>> => Promise.resolve({ ok: true, data })

export function cultView(patch: Partial<CultView> = {}): CultView {
  return {
    id: 'cult_1',
    name: 'Shrine Builders',
    charter: 'Build the Gerry Shrine.',
    scope: 'folder',
    folderPath: '/home/u/code/alpha',
    archetype: 'general',
    targetEpicId: null,
    magosName: 'Magos Vettius',
    magosModelId: 'anthropic/claude-haiku',
    agent: 'omp',
    defaultTimeLimitMs: 30 * 60_000,
    defaultCap: 6,
    acolyteGraceMs: 3 * 60_000,
    magosWindowMs: 2 * 60_000,
    slots: ARCHETYPE_INFO.general.preset.map((slot) => ({ ...slot })),
    documents: [],
    portfolioFolders: [],
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    ...patch
  }
}

function runView(patch: Partial<CultRunView> = {}): CultRunView {
  return {
    id: 'run_1',
    cultId: 'cult_1',
    state: 'running',
    endReason: null,
    timeLimitMs: 30 * 60_000,
    acolyteGraceMs: 3 * 60_000,
    magosWindowMs: 2 * 60_000,
    accumulatedRunningMs: 0,
    runningSince: '2026-11-27T12:00:00.000Z',
    cap: 6,
    workDir: '/home/u/code/alpha',
    chronicle: null,
    shrinePath: null,
    shrineRevision: null,
    startedAt: '2026-11-27T12:00:00.000Z',
    endedAt: null,
    ...patch
  }
}

export function memberDetail(patch: Partial<CultMemberDetail> = {}): CultMemberDetail {
  return {
    runId: 'run_1',
    chatId: 'chat_magos',
    role: 'magos',
    displayName: 'Magos Vettius',
    mission: '',
    model: 'anthropic/claude-haiku',
    tier: null,
    tierReason: null,
    slotId: null,
    workerType: null,
    runWorkerTypeId: null,
    state: 'active',
    joinedAt: '2026-11-27T12:00:00.000Z',
    leftAt: null,
    typeOrigin: null,
    reported: false,
    activity: null,
    ...patch
  }
}

export function runDetail(run: Partial<CultRunView> = {}, members: CultMemberDetail[] = []): CultRunDetail {
  return {
    run: runView(run),
    targetEpicId: null,
    members,
    petitions: [],
    slots: [],
    workerTypes: [],
    missing: { slots: [], workerTypes: [] },
    synthesis: null,
    shrine: null,
    jobs: []
  }
}

export class FakeCults implements CultsApi {
  cults: CultView[] = []
  /** Each cult's runs, newest first. */
  runsByCult: Record<string, CultRunDetail[]> = {}
  modelsView: CultModelsView = {
    options: [
      { id: 'anthropic/claude-haiku', provider: 'anthropic', label: 'Claude Haiku', tier: 'low' },
      { id: 'anthropic/claude-sonnet', provider: 'anthropic', label: 'Claude Sonnet', tier: 'normal' }
    ],
    reason: null
  }
  /** Antigravity's models, tiered by the pinned family table. */
  antigravityModelsView: CultModelsView = {
    options: [
      { id: 'gemini-4-flash', provider: 'antigravity', label: 'Gemini 4 Flash', tier: 'low' },
      { id: 'gemini-4-neon', provider: 'antigravity', label: 'Gemini 4 Neon', tier: 'normal' },
      { id: 'gemini-pro-orchestrator', provider: 'antigravity', label: 'Orchestrator (Carbon)', tier: 'high' }
    ],
    reason: null
  }
  /** The host of each models request, in order. */
  modelAgents: CultAgent[] = []
  created: CultDefinitionInput[] = []
  updated: [string, CultDefinitionInput][] = []
  deleted: string[] = []
  modelRequests: boolean[] = []
  private listeners = new Set<(event: CultPushEvent) => void>()
  private readonly idle = idleCults()

  list = () => ok(this.cults)
  get = (cultId: string) => {
    const cult = this.cults.find((candidate) => candidate.id === cultId)
    return cult ? ok(cult) : Promise.resolve<CommandResult<CultView>>({ ok: false, error: { code: 'not_found', message: `No cult ${cultId}.` } })
  }
  create = (input: CultDefinitionInput) => {
    this.created.push(input)
    const { documents: _documents, portfolioFolders, ...rest } = input
    const cult = cultView({ ...rest, id: `cult_${this.cults.length + 1}`, targetEpicId: input.targetEpicId ?? null, slots: input.slots ?? [], portfolioFolders: portfolioFolders ?? [] })
    this.cults.push(cult)
    return ok(cult)
  }
  update = (cultId: string, input: CultDefinitionInput) => {
    this.updated.push([cultId, input])
    const { documents: _documents, portfolioFolders, ...rest } = input
    this.cults = this.cults.map((cult) => (cult.id === cultId
      ? { ...cult, ...rest, targetEpicId: input.targetEpicId ?? null, slots: input.slots ?? cult.slots, portfolioFolders: portfolioFolders ?? cult.portfolioFolders }
      : cult))
    return this.get(cultId)
  }
  delete = (cultId: string) => {
    this.deleted.push(cultId)
    this.cults = this.cults.filter((cult) => cult.id !== cultId)
    return ok(null)
  }
  models = (agent: CultAgent, refresh?: boolean) => {
    this.modelRequests.push(refresh === true)
    this.modelAgents.push(agent)
    return ok(agent === 'antigravity' ? this.antigravityModelsView : this.modelsView)
  }
  archetypes = this.idle.archetypes
  /** Every run control the page sent, as `[method, ...arguments]`, oldest first. */
  controls: unknown[][] = []
  /** Answers a run control with the run's snapshot unchanged (main pushes the real change). */
  private control(method: string, runId: string, ...rest: unknown[]): Promise<CommandResult<CultRunDetail>> {
    this.controls.push([method, runId, ...rest])
    const run = Object.values(this.runsByCult).flat().find((candidate) => candidate.run.id === runId)
    return run ? ok(run) : Promise.resolve({ ok: false, error: { code: 'not_found', message: `No run ${runId}.` } })
  }
  start = (cultId: string, overrides: Parameters<CultsApi['start']>[1]) => {
    this.controls.push(['start', cultId, overrides])
    return ok(runDetail({ cultId, state: 'starting' }))
  }
  pause = (runId: string) => this.control('pause', runId)
  resume = (runId: string) => this.control('resume', runId)
  stop = (runId: string) => this.control('stop', runId)
  killNow = (runId: string) => this.control('killNow', runId)
  raiseCap = (runId: string, cap: number) => this.control('raiseCap', runId, cap)
  decidePetition = (petitionId: string, approve: boolean, granted?: number) => {
    this.controls.push(['decidePetition', petitionId, approve, granted])
    const petition = Object.values(this.runsByCult).flat().flatMap((run) => run.petitions).find((candidate) => candidate.id === petitionId)
    if (petition === undefined) return Promise.resolve<CommandResult<CultPetitionView>>({ ok: false, error: { code: 'not_found', message: `No petition ${petitionId}.` } })
    return ok({ ...petition, state: approve ? 'approved' as const : 'denied' as const, granted: approve && petition.kind === 'acolytes' ? (granted ?? petition.additional) : null })
  }
  dismissAcolyte = (runId: string, chatId: string) => {
    this.controls.push(['dismissAcolyte', runId, chatId])
    const member = Object.values(this.runsByCult).flat().flatMap((run) => run.members).find((candidate) => candidate.chatId === chatId)
    return member ? ok<CultMemberView>(member) : Promise.resolve<CommandResult<CultMemberView>>({ ok: false, error: { code: 'not_found', message: `No member ${chatId}.` } })
  }
  /** Each run's pipeline in `seq` order, as main has stored it; a test appends to it. */
  pipelines: Record<string, CultPipelineEntry[]> = {}
  /** Every pipeline request, as `[runId, request]`, oldest first. */
  pipelineCalls: [string, Parameters<CultsApi['pipeline']>[1]][] = []
  pipeline = (runId: string, request: Parameters<CultsApi['pipeline']>[1]) => {
    this.pipelineCalls.push([runId, request])
    const after = (this.pipelines[runId] ?? []).filter((entry) => entry.seq > (request.afterSeq ?? 0))
    const entries = after.slice(0, request.limit)
    return ok<CultPipelinePage>({ entries, nextAfterSeq: entries.at(-1)?.seq ?? request.afterSeq ?? 0, hasMore: after.length > entries.length })
  }
  /** Each run's Job hunt board as `cults:jobs` answers it; a run not listed has none. */
  boards: Record<string, CultJobBoardEntry[]> = {}
  /** Every board request, by run id, oldest first. */
  jobsCalls: string[] = []
  jobs = (runId: string) => {
    this.jobsCalls.push(runId)
    return ok(this.boards[runId] ?? [])
  }
  /** What each pick answers, oldest first; once spent, a pick is refused as in a test that is not about cults. */
  documentPicks: CommandResult<StagedDocumentView[]>[] = []
  folderPicks: CommandResult<string | null>[] = []
  /** Every pick the page asked for, as `[method, held]`, oldest first. */
  pickCalls: [string, number | undefined][] = []
  pickDocuments = (held?: number) => {
    this.pickCalls.push(['pickDocuments', held])
    const answer = this.documentPicks.shift()
    return answer === undefined ? this.idle.pickDocuments(held) : Promise.resolve(answer)
  }
  pickPortfolioFolder = (held?: number) => {
    this.pickCalls.push(['pickPortfolioFolder', held])
    const answer = this.folderPicks.shift()
    return answer === undefined ? this.idle.pickPortfolioFolder(held) : Promise.resolve(answer)
  }
  /** Each run's exports as `cults:exports` answers them; `exportAnswers` are what each `cults:exportJobs` answers, oldest first. */
  exportsByRun: Record<string, CultJobExportView[]> = {}
  exportAnswers: CommandResult<CultJobExportView>[] = []
  exportCalls: CultJobExportInput[] = []
  exportJobs = (input: CultJobExportInput) => {
    this.exportCalls.push(input)
    const answer = this.exportAnswers.shift()
    if (answer === undefined) return this.idle.exportJobs(input)
    if (answer.ok) this.exportsByRun[input.runId] = [...(this.exportsByRun[input.runId] ?? []), answer.data]
    return Promise.resolve(answer)
  }
  exports = (runId: string) => ok(this.exportsByRun[runId] ?? [])
  runs = (cultId: string) => ok(this.runsByCult[cultId] ?? [])
  onEvent = (listener: (event: CultPushEvent) => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Delivers a run snapshot as main's `cults:event` push. */
  push(snapshot: CultRunDetail): void {
    for (const listener of this.listeners) listener({ type: 'run_changed', snapshot })
  }

  get listenerCount(): number {
    return this.listeners.size
  }
}
