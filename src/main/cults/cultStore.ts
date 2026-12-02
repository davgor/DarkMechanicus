/**
 * The cult repository over the app database (`appDatabase.ts`, v5 tables). Cults are app-level, not per folder.
 * Every write is one transaction that also appends its pipeline event, so a crash never leaves a state change
 * without its event or a run ended with petitions still pending. Lifecycle moves are decided by the pure
 * `runState` machine; roster and run worker type rules by `archetypes.ts`. Processes, timers and IPC live elsewhere.
 */
import type { Db } from '../../core/db/database'
import type { DynamicWorkerTypeInput, RunWorkerType } from '../../shared/cults/archetypes'
import type { CultRecordSynthesisArgs } from '../../shared/cults/cultControl'
import type {
  CultEventInput,
  CultEventPage,
  CultEventPageRequest,
  CultEventView,
  CultOrderData,
  CultInput,
  CultMemberView,
  CultPetitionView,
  CultRunView,
  CultView,
  MemberInput,
  MemberUpdate,
  PetitionDecisionInput,
  PetitionInput,
  RunStartInput,
  SlotCoverage,
  SpecialistReportInput,
  SpecialistReportView
} from '../../shared/cults/cult'
import type { RunEvent } from '../../shared/cults/runState'
import * as members from './cultMembers'
import type { WorkerTypeRetirement } from './cultMembers'
import * as petitions from './cultPetitions'
import { findCult, type StoreContext } from './cultRecords'
import * as runs from './cultRuns'
import * as plans from './cultPlanRecords'
import type { FoundingFiles } from './cultRules'
import * as jobs from './cultJobs'
import type { CultJobDetail, JobState } from '../../shared/cults/jobs'
import type { CultRecordFactCheckArgs, CultRecordJobArgs, CultRecordVerdictArgs } from '../../shared/cults/cultControl'

export interface CultStore {
  createCult(input: CultInput): CultView
  /** Replaces the definition; omitted `slots` keep the roster while the archetype is unchanged. A documents or folders change is refused with `run_active` during a run. */
  updateCult(cultId: string, input: CultInput): CultView
  /** Cascades to the cult's documents, runs and everything they hold, then removes its document files; refused while a run is active. */
  deleteCult(cultId: string): void
  getCult(cultId: string): CultView | null
  listCults(): CultView[]
  /** Refused with `active_run_exists` while another run of the cult is active. */
  startRun(cultId: string, input: RunStartInput): CultRunView
  /** Persists one lifecycle move and its event atomically; illegal moves are `invalid_state`. */
  transitionRun(runId: string, event: RunEvent, summary?: string): CultRunView
  setChronicle(runId: string, chronicle: string): CultRunView
  /** The run's Shrine published by `memberName` at its next revision (`shrine_published`). */
  recordShrine(runId: string, shrine: { path: string; memberName: string }): CultRunView
  /** The published file changed: its next revision; null when the run's Shrine is no longer `path`. */
  bumpShrine(runId: string, path: string): CultRunView | null
  /** Who published the run's Shrine and when it last changed; null before any publish. */
  latestShrineEvent(runId: string): { memberName: string | null; at: string } | null
  /** Raises a running or paused run's cap (never lowers it). */
  raiseCap(runId: string, cap: number): CultRunView
  /** The founding documents and portfolio folders the run froze at its start. */
  runFounding(runId: string): FoundingFiles
  getRun(runId: string): CultRunView | null
  /** Newest first. */
  listRuns(cultId?: string): CultRunView[]
  /** Runs not yet ended, for restart reconciliation. */
  activeRunsOnStartup(): CultRunView[]
  addMember(runId: string, input: MemberInput): CultMemberView
  updateMember(runId: string, chatId: string, change: MemberUpdate): CultMemberView
  listMembers(runId: string): CultMemberView[]
  createWorkerType(runId: string, creatorChatId: string, input: DynamicWorkerTypeInput): RunWorkerType
  retireWorkerType(runId: string, typeId: string, retirement: WorkerTypeRetirement): RunWorkerType
  /** Retired types included: completed-run history keeps them. */
  listWorkerTypes(runId: string): RunWorkerType[]
  submitReport(runId: string, input: SpecialistReportInput): SpecialistReportView
  listReports(runId: string): SpecialistReportView[]
  slotCoverage(runId: string): SlotCoverage[]
  createPetition(runId: string, input: PetitionInput, memberName?: string | null): CultPetitionView
  /** `memberName`: the member who raised it, named on the decision's event. */
  decidePetition(petitionId: string, decision: PetitionDecisionInput, memberName?: string | null): CultPetitionView
  getPetition(petitionId: string): CultPetitionView | null
  listPetitions(runId: string): CultPetitionView[]
  appendEvent(runId: string, input: CultEventInput): CultEventView
  /** One `order_all` event with its order id, mailbox message ids and recipients. */
  recordOrder(runId: string, memberName: string, order: CultOrderData): CultEventView
  pageEvents(runId: string, request?: CultEventPageRequest): CultEventPage
  /** Plan Forge: binds the run to its target epic and revisions once (`conflict` on a second binding). */
  bindPlanTarget(runId: string, input: plans.PlanBindingInput): plans.PlanBinding
  getPlanBinding(runId: string): plans.PlanBinding | null
  /** Plan Forge: the Magos's synthesis of the reports, as inert JSON. */
  recordSynthesis(runId: string, memberChatId: string, input: CultRecordSynthesisArgs): plans.SynthesisView
  latestSynthesis(runId: string): plans.SynthesisView | null
  /** Job hunt: the run's job board, oldest job first, each with its verdicts, resumes and derived state. */
  listJobs(runId: string): CultJobDetail[]
  /** Job hunt: a job a member found, with its `job_recorded` event; a URL the run holds is `job_duplicate`. */
  recordJob(runId: string, chatId: string, job: CultRecordJobArgs): { jobId: string }
  /** Job hunt: a recruiter keep or reject with its event; after a reject `job_rejected`, a second keep `verdict_exists`. */
  recordVerdict(runId: string, chatId: string, verdict: CultRecordVerdictArgs): { jobId: string; verdict: 'keep' | 'reject'; state: JobState }
  /** Job hunt: takes a job off the board with a reason and its `job_withdrawn` event. */
  withdrawJob(runId: string, chatId: string, withdrawal: { jobId: string; reason: string }): { jobId: string; state: 'withdrawn' }
  /** Job hunt: the next resume revision of a kept job (`job_not_kept`), its bytes kept as an immutable copy, with its event. */
  recordResume(runId: string, chatId: string, resume: jobs.ResumeInput): { revision: number; sha256: string }
  /** Job hunt: a fact check of the job's latest resume revision, named by its sha256 (`resume_stale` else), with its event. */
  recordFactCheck(runId: string, chatId: string, check: CultRecordFactCheckArgs): { jobId: string; verdict: 'verified' | 'refuted'; state: JobState }
}

/** The Job hunt board's half of the store (`cultJobs.ts`). */
function jobBoard(ctx: StoreContext): Pick<CultStore, 'listJobs' | 'recordJob' | 'recordVerdict' | 'withdrawJob' | 'recordResume' | 'recordFactCheck'> {
  return {
    listJobs: (runId) => jobs.listJobs(ctx, runId),
    recordJob: (runId, chatId, job) => jobs.recordJob(ctx, runId, chatId, job),
    recordVerdict: (runId, chatId, verdict) => jobs.recordVerdict(ctx, runId, chatId, verdict),
    withdrawJob: (runId, chatId, withdrawal) => jobs.withdrawJob(ctx, runId, chatId, withdrawal),
    recordResume: (runId, chatId, resume) => jobs.recordResume(ctx, runId, chatId, resume),
    recordFactCheck: (runId, chatId, check) => jobs.recordFactCheck(ctx, runId, chatId, check)
  }
}

export function createCultStore(options: { db: Db; now?: () => string; documents?: StoreContext['documents'] }): CultStore {
  const ctx: StoreContext = {
    db: options.db,
    now: options.now ?? (() => new Date().toISOString()),
    ...(options.documents === undefined ? {} : { documents: options.documents })
  }
  return {
    createCult: (input) => runs.createCult(ctx, input),
    updateCult: (cultId, input) => runs.updateCult(ctx, cultId, input),
    deleteCult: (cultId) => runs.deleteCult(ctx, cultId),
    getCult: (cultId) => findCult(ctx.db, cultId),
    listCults: () => runs.listCults(ctx),
    startRun: (cultId, input) => runs.startRun(ctx, cultId, input),
    transitionRun: (runId, event, summary) => runs.transitionRun(ctx, runId, event, summary),
    setChronicle: (runId, chronicle) => runs.setChronicle(ctx, runId, chronicle),
    recordShrine: (runId, shrine) => runs.recordShrine(ctx, runId, shrine),
    bumpShrine: (runId, path) => runs.bumpShrine(ctx, runId, path),
    latestShrineEvent: (runId) => runs.latestShrineEvent(ctx, runId),
    raiseCap: (runId, cap) => runs.raiseCap(ctx, runId, cap),
    getRun: (runId) => runs.getRun(ctx, runId),
    runFounding: (runId) => runs.runFounding(ctx, runId),
    listRuns: (cultId) => runs.listRuns(ctx, cultId),
    activeRunsOnStartup: () => runs.activeRunsOnStartup(ctx),
    addMember: (runId, input) => members.addMember(ctx, runId, input),
    updateMember: (runId, chatId, change) => members.updateMember(ctx, runId, chatId, change),
    listMembers: (runId) => members.listMembers(ctx, runId),
    createWorkerType: (runId, creatorChatId, input) => members.createWorkerType(ctx, runId, creatorChatId, input),
    retireWorkerType: (runId, typeId, retirement) => members.retireWorkerType(ctx, runId, typeId, retirement),
    listWorkerTypes: (runId) => members.listWorkerTypes(ctx, runId),
    submitReport: (runId, input) => members.submitReport(ctx, runId, input),
    listReports: (runId) => members.listReports(ctx, runId),
    slotCoverage: (runId) => members.slotCoverage(ctx, runId),
    createPetition: (runId, input, memberName) => petitions.createPetition(ctx, runId, input, memberName ?? null),
    decidePetition: (petitionId, decision, memberName) => petitions.decidePetition(ctx, petitionId, decision, memberName ?? null),
    getPetition: (petitionId) => petitions.getPetition(ctx, petitionId),
    listPetitions: (runId) => petitions.listPetitions(ctx, runId),
    appendEvent: (runId, input) => petitions.appendEvent(ctx, runId, input),
    recordOrder: (runId, memberName, order) => petitions.recordOrder(ctx, runId, memberName, order),
    pageEvents: (runId, request) => petitions.pageEvents(ctx, runId, request),
    bindPlanTarget: (runId, input) => plans.bindPlanTarget(ctx, runId, input),
    getPlanBinding: (runId) => plans.getPlanBinding(ctx, runId),
    recordSynthesis: (runId, memberChatId, input) => plans.recordSynthesis(ctx, runId, memberChatId, input),
    latestSynthesis: (runId) => plans.latestSynthesis(ctx, runId),
    ...jobBoard(ctx)
  }
}
