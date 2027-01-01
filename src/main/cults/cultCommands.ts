/**
 * The cult commands members send over the desktop control pipe (`src/shared/cults/cultControl.ts`), in main. The caller
 * is resolved only from the pipe's bound grant: its chat must be a live member of a run this app supervises, in the
 * run's own folder. A Magos-only operation from an acolyte, an acolyte-only one from the Magos, and every operation
 * from any other chat are refused with `unauthorized`. Arguments never name a run, a role or a sender.
 *
 * Refusals are typed codes the Magos can act on (`CULT_ERROR_CODES`); data rides only on `model_unavailable` (the
 * signed-in model ids), `reports_missing` (the missing council types), `plan_invalid` (validation errors) and
 * `jobs_unsettled` (the unsettled jobs). A run concludes through the council that governs its archetype: Plan Forge
 * (`planForgeCouncil.ts`) or Job hunt (`jobHuntCouncil.ts`); any other run whose cult has required slots refuses to
 * conclude with `reports_missing` until every one of them has reported.
 *
 * The Job hunt board operations (`JOB_HUNT_OPERATIONS`) are `invalid_state` outside a `job_hunt` run; recording a job,
 * a recruiter verdict, a targeted resume or a fact check is the right of one roster slot (`SLOT_OPERATIONS`), and
 * `unauthorized` for every other caller. A resume is read from the run's work dir here (`cultResumeFile.ts`).
 */
import { fail } from '../../core/errors'
import { NamingControlError, type NamingOperation } from '../../shared/agents/chatNaming'
import type { CultAgent, CultMemberView, CultRunView, PetitionInput, SlotCoverage } from '../../shared/cults/cult'
import {
  ACOLYTE_OPERATIONS, type CultAcolytesResult, type CultListJobsResult, type CultOperation, type CultPetitionArgs, type CultRecordFactCheckArgs,
  type CultRecordJobArgs, type CultRecordResumeArgs, type CultRecordSynthesisArgs, type CultRecordVerdictArgs, type CultStatusResult, type CultSummonArgs,
  type CultSummonResult, isCultOperation, JOB_HUNT_OPERATIONS, MAGOS_OPERATIONS, MAX_LISTED_ACOLYTES, MAX_LISTED_JOBS, MAX_LISTED_MODELS, SLOT_OPERATIONS
} from '../../shared/cults/cultControl'
import type { CultJobDetail, CultJobVerdictView, JobState } from '../../shared/cults/jobs'
import { remainingMs } from '../../shared/cults/runState'
import type { NamingControlBinding, NamingDispatcher, NamingOperationContext } from '../naming/controlPipe'
import { newCultId } from './cultRecords'
import type { CultPipeline } from './cultPipeline'
import type { CultStore } from './cultStore'
import { requireRunningRun, type CultSupervisor } from './cultSupervisor'
import { createJobHuntCouncil, type JobHuntCouncil } from './jobHuntCouncil'
import type { PlanForgeCouncil } from './planForgeCouncil'
import type { CultShrines } from './cultShrine'
import { createWorkerType, listWorkerTypes, requireSummonableType, retireWorkerType, type WorkerTypeDeps } from './dynamicWorkerTypes'
import { readResumeFile } from './cultResumeFile'
import { cheapest, type CultModelOption, TIER_RANK } from './ompModels'

interface CultOrderRoute {
  folder: string
  /** On a world route, revalidate each selected grant in the send transaction. */
  grants?: Record<string, string>
}

/** One order: one mailbox message from the sender's own endpoint to each recipient, returning the message ids in order. */
interface CultOrderSend extends CultOrderRoute {
  senderChatId: string
  recipientChatIds: string[]
  orderId: string
  body: string
}

export interface CultCommandDeps {
  supervisor: Pick<CultSupervisor, 'memberOf' | 'summonAcolyte' | 'dismissAcolyte' | 'petition' | 'concludeRun' | 'concludeMember'>
  cults: Pick<CultStore, 'getCult' | 'listMembers' | 'listPetitions' | 'listReports' | 'slotCoverage' | 'setChronicle' | 'submitReport' | 'recordOrder'
    | 'listJobs' | 'recordJob' | 'recordVerdict' | 'withdrawJob' | 'recordResume' | 'recordFactCheck'> & WorkerTypeDeps['cults']
  /** The cult host's signed-in models, cheapest first (`OmpModelCatalog.list`, `AntigravityCultModelCatalog.list`). */
  models: (agent: CultAgent) => Promise<readonly CultModelOption[]>
  /** One shared mailbox workspace for the Magos and every recipient, or null when there is none. */
  orderRoute?: (run: CultRunView, chatIds: readonly string[]) => Promise<CultOrderRoute | null>
  sendOrder: (order: CultOrderSend) => Promise<string[]>
  /** The run's pipeline (`CultPipeline.exclusive`): an order is sent and recorded inside it, so a pipeline sync never
   * reads its messages before its `order_all` event. Without a pipeline, the order is sent and recorded directly. */
  pipeline?: Pick<CultPipeline, 'exclusive'>
  /** The Plan Forge council (DM-738): the conclusion gate, state and synthesis of the runs it governs. */
  council?: Pick<PlanForgeCouncil, 'governs' | 'status' | 'assertConclusion' | 'recordSynthesis'>
  /** The Job hunt council (DM-1132): the conclusion gate and state of Job hunt runs; one over `cults` by default. */
  jobHunt?: Pick<JobHuntCouncil, 'governs' | 'status' | 'assertConclusion'>
  /** The run Shrines (DM-632): `cult_publish_shrine` is `operation_unavailable` without them. */
  shrines?: Pick<CultShrines, 'publish'>
  /** The target revision a specialist saw when it reported; null when the run has no target. */
  targetRevision?: (run: CultRunView) => Promise<string | null>
  now?: () => string
  /** The folder-access upgrades this member holds in the run (`CultLedger.grants`, kind `folder_access`); none by default. */
  folderGrants?: (runId: string, chatId: string) => readonly { folder: string; tokenFile: string }[]
  onError?: (error: unknown) => void
}

/** The caller: its run and its own live membership. */
interface Caller {
  run: CultRunView
  member: CultMemberView
}

/** The target epic's revisions as main reads them: `getEpic` of the run's folder workspace. */
type TargetEpic = (folder: string, epicId: string) => Promise<{ currentRevisionNumber: number | null; draftRevision: number | null }>

/** The target plan's revisions a specialist saw when it reported (`saved N, draft M`); null for a run without a target. */
export function planTargetRevision(cults: Pick<CultStore, 'getCult'>, epicOf: TargetEpic): NonNullable<CultCommandDeps['targetRevision']> {
  return async (run) => {
    const target = cults.getCult(run.cultId)?.targetEpicId
    if (target == null) return null
    const epic = await epicOf(run.workDir, target)
    return `saved ${epic.currentRevisionNumber ?? 0}, draft ${epic.draftRevision ?? 0}`
  }
}

type Handler = (deps: CultCommandDeps, caller: Caller, args: never, context: NamingOperationContext) => Promise<unknown> | unknown

function resolveCaller(deps: CultCommandDeps, binding: NamingControlBinding, op: CultOperation['op']): Caller {
  const caller = deps.supervisor.memberOf(binding.chatId)
  if (caller === null || binding.folder !== caller.run.workDir) throw new NamingControlError('unauthorized')
  const role = caller.member.role
  if (role !== 'magos' && MAGOS_OPERATIONS.includes(op)) throw new NamingControlError('unauthorized')
  if (role !== 'acolyte' && ACOLYTE_OPERATIONS.includes(op)) throw new NamingControlError('unauthorized')
  if (JOB_HUNT_OPERATIONS.includes(op)) authorizeBoard(deps, caller, op)
  return caller
}

/** A board operation needs a Job hunt run (`invalid_state`) and, for a record, the caller's own slot (`unauthorized`). */
function authorizeBoard(deps: CultCommandDeps, { run, member }: Caller, op: CultOperation['op']): void {
  if (deps.cults.getCult(run.cultId)?.archetype !== 'job_hunt') fail('invalid_state', 'Only a Job hunt run keeps a job board.')
  const slot = SLOT_OPERATIONS[op]
  if (slot !== undefined && member.slotId !== slot) throw new NamingControlError('unauthorized')
}

const isLive = (member: CultMemberView): boolean => member.state === 'joining' || member.state === 'active'
const workerTypeOf = (member: CultMemberView): string | null => member.workerType ?? member.runWorkerTypeId
const missingSlots = (slots: readonly SlotCoverage[]): string[] =>
  slots.filter((slot) => slot.required && slot.reportCount === 0).map((slot) => slot.slotId)

function reportedChats(deps: CultCommandDeps, runId: string): Set<string> {
  return new Set(deps.cults.listReports(runId).map((report) => report.memberChatId))
}

/** The state of the council that governs the run, under its archetype's key; null under the other. */
async function councilStatus(deps: CultCommandDeps, run: CultRunView): Promise<Pick<CultStatusResult, 'planForge' | 'jobHunt'>> {
  return { planForge: (await deps.council?.status(run)) ?? null, jobHunt: (await deps.jobHunt?.status(run)) ?? null }
}

async function status(deps: CultCommandDeps, { run, member }: Caller): Promise<CultStatusResult> {
  const members = deps.cults.listMembers(run.id)
  const magos = members.find((candidate) => candidate.role === 'magos' && isLive(candidate))
  const pending = deps.cults.listPetitions(run.id).filter((petition) => petition.state === 'pending')
  return {
    name: member.displayName,
    role: member.role,
    magosName: magos?.displayName ?? deps.cults.getCult(run.cultId)?.magosName ?? '',
    state: run.state,
    remainingMs: remainingMs(run, (deps.now ?? (() => new Date().toISOString()))()),
    cap: run.cap,
    liveAcolytes: members.filter((candidate) => candidate.role === 'acolyte' && isLive(candidate)).length,
    pendingPetitions: pending.slice(0, 64).map((petition) => ({ id: petition.id, kind: petition.kind })),
    workerType: workerTypeOf(member),
    slotId: member.slotId,
    reported: reportedChats(deps, run.id).has(member.chatId),
    missingSlots: missingSlots(deps.cults.slotCoverage(run.id)),
    folderAccess: (deps.folderGrants?.(run.id, member.chatId) ?? []).slice(0, 64).map(({ folder, tokenFile }) => ({
      folder, tokenFile, usage: `dm --repo ${JSON.stringify(folder)} --token-file ${JSON.stringify(tokenFile)} <command>`
    })),
    ...(await councilStatus(deps, run))
  }
}

/** The model a summon runs on: the cheapest signed-in one by default; a higher tier needs a reason. */
async function summonModel(deps: CultCommandDeps, agent: CultAgent, args: CultSummonArgs): Promise<CultModelOption> {
  const options = await deps.models(agent)
  const base = cheapest(options)
  const chosen = args.model === undefined ? base : options.find((option) => option.id === args.model)
  if (chosen == null) {
    throw new NamingControlError('model_unavailable', { available: options.slice(0, MAX_LISTED_MODELS).map((option) => option.id) })
  }
  const above = base === null || TIER_RANK[chosen.tier] > TIER_RANK[base.tier]
  if (above && (args.tierReason ?? '').trim() === '') fail('tier_reason_required', 'A model above the cheapest tier needs a tierReason.')
  return chosen
}

async function summon(deps: CultCommandDeps, { run }: Caller, args: CultSummonArgs): Promise<CultSummonResult> {
  requireSummonableType(deps, run, args.workerTypeId)
  const model = await summonModel(deps, (deps.cults.getCult(run.cultId) ?? fail('not_found', `No cult ${run.cultId}.`)).agent, args)
  const member = await deps.supervisor.summonAcolyte(run.id, {
    ...(args.name === undefined ? {} : { name: args.name }),
    mission: args.mission, model: model.id, tier: model.tier, tierReason: args.tierReason ?? null,
    slotId: args.slotId ?? null, runWorkerTypeId: args.workerTypeId ?? null
  })
  return {
    summoned: member.displayName, model: member.model, tier: member.tier, tierReason: member.tierReason,
    slotId: member.slotId, workerType: workerTypeOf(member)
  }
}

async function dismiss(deps: CultCommandDeps, { run }: Caller, args: { name: string }): Promise<{ dismissed: string }> {
  requireRunningRun(run)
  const wanted = args.name.trim().toLowerCase()
  const acolyte = deps.cults.listMembers(run.id).find((member) => member.role === 'acolyte' && isLive(member) && member.displayName.toLowerCase() === wanted)
  if (acolyte === undefined) fail('not_found', `No live acolyte named ${args.name}.`)
  const dismissed = await deps.supervisor.dismissAcolyte(run.id, acolyte.chatId)
  return { dismissed: dismissed.displayName }
}

/** Live acolytes first, then those that left, most recent first (a member that left always has `leftAt`: `cult_members` CHECK). */
function listed(members: readonly CultMemberView[]): CultMemberView[] {
  const acolytes = members.filter((member) => member.role === 'acolyte')
  const left = acolytes.filter((member) => !isLive(member)).sort((a, b) => b.leftAt!.localeCompare(a.leftAt!))
  return [...acolytes.filter(isLive), ...left].slice(0, MAX_LISTED_ACOLYTES)
}

function listAcolytes(deps: CultCommandDeps, { run }: Caller): CultAcolytesResult {
  const members = deps.cults.listMembers(run.id)
  const reported = reportedChats(deps, run.id)
  const names = new Map(members.map((member) => [member.chatId, member.displayName]))
  const slots = deps.cults.slotCoverage(run.id)
  return {
    acolytes: listed(members).map((member) => ({
      name: member.displayName, model: member.model, tier: member.tier, state: member.state,
      workerType: workerTypeOf(member), slotId: member.slotId, reported: reported.has(member.chatId)
    })),
    slots: slots.map((slot) => ({
      slotId: slot.slotId, workerType: slot.workerType, required: slot.required,
      holder: names.get(slot.liveMemberChatIds[0] ?? '') ?? null, reported: slot.reportCount > 0
    })),
    missingSlots: missingSlots(slots)
  }
}

function petitionInput(args: CultPetitionArgs): PetitionInput {
  if (args.kind === 'acolytes') return { kind: 'acolytes', additional: args.additional ?? 0, reason: args.reason }
  if (args.kind === 'folder_access') return { kind: 'folder_access', folderPath: args.folder ?? '', reason: args.reason }
  return { kind: 'allow_save', reason: args.reason }
}

function petition(deps: CultCommandDeps, { run, member }: Caller, args: CultPetitionArgs) {
  const created = deps.supervisor.petition(run.id, petitionInput(args), member.chatId)
  return { petitionId: created.id, kind: created.kind, state: 'pending' as const }
}

async function orderAll(deps: CultCommandDeps, { run, member }: Caller, args: { body: string }, context: NamingOperationContext) {
  requireRunningRun(run)
  const liveAcolytes = () => deps.cults.listMembers(run.id).filter((candidate) => candidate.role === 'acolyte' && isLive(candidate))
  const acolytes = liveAcolytes()
  if (acolytes.length === 0) fail('no_acolytes', 'The run has no live acolytes to order.')
  const orderId = newCultId('co')
  const recipients = acolytes.map((acolyte) => acolyte.displayName)
  const send = async (): Promise<void> => {
    const recipientChatIds = acolytes.map((acolyte) => acolyte.chatId)
    const route = deps.orderRoute ? await deps.orderRoute(run, [member.chatId, ...recipientChatIds]) : { folder: run.workDir }
    // A queued order or a world mailbox lookup can outlive the request, the run or its original roster.
    await context.verifyActive?.()
    context.assertActive()
    const current = resolveCaller(deps, context.binding, 'cult_order_all')
    if (current.run.id !== run.id) throw new NamingControlError('unauthorized')
    requireRunningRun(current.run)
    const live = liveAcolytes()
    if (live.length !== acolytes.length || live.some((chat, i) => chat.chatId !== recipientChatIds[i])) {
      fail('invalid_state', 'The live roster changed before dispatch.')
    }
    if (!route) fail('invalid_state', 'The Magos and all live acolytes need a shared mailbox project.')
    const messageIds = await deps.sendOrder({
      ...route, senderChatId: member.chatId, recipientChatIds, orderId, body: args.body
    })
    deps.cults.recordOrder(run.id, member.displayName, {
      orderId, messageIds, recipients, ...(route.folder === run.workDir ? {} : { routedBody: args.body })
    })
  }
  await (deps.pipeline === undefined ? send() : deps.pipeline.exclusive(run.id, send))
  return { orderId, recipients }
}

/** Without a council: every required roster slot must have reported. */
function assertReportsIn(deps: CultCommandDeps, run: CultRunView): void {
  const missing = missingSlots(deps.cults.slotCoverage(run.id))
  if (missing.length > 0) fail('reports_missing', `Required slots without a report: ${missing.join(', ')}.`)
}

async function concludeRun(deps: CultCommandDeps, { run }: Caller, args: { chronicle: string }) {
  if (run.state === 'ended') fail('run_ending', 'The cult run has ended.')
  const council = [deps.council, deps.jobHunt].find((candidate) => candidate?.governs(run) === true)
  if (council === undefined) assertReportsIn(deps, run)
  else await council.assertConclusion(run)
  deps.cults.setChronicle(run.id, args.chronicle)
  await deps.supervisor.concludeRun(run.id)
  return { concluding: 'run' as const }
}

/**
 * An acolyte's final report: a slot holder's, or a run worker type holder's, is its specialist report, tagged with the
 * target revision it saw; then its service ends, after this reply.
 */
async function concludeService(deps: CultCommandDeps, { run, member }: Caller, args: { report: string }) {
  if (run.state === 'paused') fail('run_paused', 'The cult run is paused.')
  if (run.state === 'ended') fail('run_ending', 'The cult run has ended.')
  let reportStored = false
  if (member.slotId !== null || member.runWorkerTypeId !== null) {
    const targetRevision = (await deps.targetRevision?.(run)) ?? null
    const of = { slotId: member.slotId, runWorkerTypeId: member.runWorkerTypeId }
    deps.cults.submitReport(run.id, { memberChatId: member.chatId, ...of, text: args.report, targetRevision })
    reportStored = true
  }
  setImmediate(() => void deps.supervisor.concludeMember(run.id, member.chatId).catch(deps.onError ?? (() => {})))
  return { concluding: 'service' as const, reportStored }
}

/** The Magos's Plan Forge synthesis of its latest draft edit: accepted and rejected recommendations, each with a reason. */
function recordSynthesis(deps: CultCommandDeps, { run, member }: Caller, args: CultRecordSynthesisArgs) {
  requireRunningRun(run)
  if (deps.council?.governs(run) !== true) fail('invalid_state', 'Only a Plan Forge run records a synthesis.')
  return deps.council.recordSynthesis(run, member, args)
}

/** A member publishes one file of the run's work dir as its Shrine; main checks it (`cultShrine.ts`). */
function publishShrine(deps: CultCommandDeps, { run, member }: Caller, args: { path: string }) {
  if (deps.shrines === undefined) throw new NamingControlError('operation_unavailable')
  return deps.shrines.publish(run, member, args.path)
}

/** The Job hunter records a job it found. */
function recordJob(deps: CultCommandDeps, { run, member }: Caller, args: CultRecordJobArgs) {
  requireRunningRun(run)
  return deps.cults.recordJob(run.id, member.chatId, args)
}

/** The Disgruntled Recruiter keeps or rejects a job. */
function recordVerdict(deps: CultCommandDeps, { run, member }: Caller, args: CultRecordVerdictArgs) {
  requireRunningRun(run)
  return deps.cults.recordVerdict(run.id, member.chatId, args)
}

/** The Magos takes a job off the board. */
function withdrawJob(deps: CultCommandDeps, { run, member }: Caller, args: { jobId: string; reason: string }) {
  requireRunningRun(run)
  return deps.cults.withdrawJob(run.id, member.chatId, args)
}

/** The Outsourcing recruiter records a targeted resume: main reads the work-dir file once and stores those bytes. */
async function recordResume(deps: CultCommandDeps, { run, member }: Caller, args: CultRecordResumeArgs) {
  requireRunningRun(run)
  const bytes = await readResumeFile(run.workDir, args.path)
  return deps.cults.recordResume(run.id, member.chatId, { jobId: args.jobId, bytes, changeSummary: args.changeSummary })
}

/** The Fact Checker verifies or refutes the job's latest resume revision, named by its sha256. */
function recordFactCheck(deps: CultCommandDeps, { run, member }: Caller, args: CultRecordFactCheckArgs) {
  requireRunningRun(run)
  return deps.cults.recordFactCheck(run.id, member.chatId, args)
}

/** A listed verdict's reason is at most this long; the whole board is read with the desktop's Jobs tab. */
const LISTED_REASON_CHARS = 500
/** The listed board stops before its JSON passes this, under the cult reply bound. */
const LISTED_JOBS_BYTES = 24 * 1024

function latestVerdict(verdicts: readonly CultJobVerdictView[], kind: CultJobVerdictView['kind']) {
  const latest = verdicts.filter((verdict) => verdict.kind === kind).at(-1)
  if (latest === undefined) return null
  const base = { kind, verdict: latest.verdict, reason: latest.reason.slice(0, LISTED_REASON_CHARS), at: latest.createdAt }
  return kind === 'fact_check' ? { ...base, resumeSha256: latest.resumeSha256 ?? '' } : base
}

function listedJob({ job, state, verdicts, resumes }: CultJobDetail): CultListJobsResult['jobs'][number] {
  const resume = resumes.at(-1)
  return {
    jobId: job.id, company: job.company, title: job.title, url: job.url, state,
    recruiter: latestVerdict(verdicts, 'recruiter'), factCheck: latestVerdict(verdicts, 'fact_check') as CultListJobsResult['jobs'][number]['factCheck'],
    resume: resume === undefined ? null : { revision: resume.revision, sha256: resume.sha256, changeSummary: resume.changeSummary.slice(0, LISTED_REASON_CHARS) },
    withdrawnReason: job.withdrawnReason
  }
}

/** The run's board, oldest first, or the jobs in one state; it stops at `MAX_LISTED_JOBS` or the reply's byte budget. */
function listJobs(deps: CultCommandDeps, { run }: Caller, args: { state?: JobState }): CultListJobsResult {
  const board = deps.cults.listJobs(run.id).filter((entry) => args.state === undefined || entry.state === args.state)
  const jobs: CultListJobsResult['jobs'] = []
  let bytes = 0
  for (const entry of board.slice(0, MAX_LISTED_JOBS)) {
    const listed = listedJob(entry)
    bytes += Buffer.byteLength(JSON.stringify(listed))
    if (bytes > LISTED_JOBS_BYTES) break
    jobs.push(listed)
  }
  return { jobs, total: board.length, truncated: jobs.length < board.length }
}

const HANDLERS: Readonly<Record<CultOperation['op'], Handler>> = {
  cult_status: status,
  cult_summon_acolyte: summon,
  cult_dismiss_acolyte: dismiss,
  cult_list_acolytes: listAcolytes,
  cult_petition: petition,
  cult_order_all: orderAll,
  cult_conclude_run: concludeRun,
  cult_conclude_service: concludeService,
  cult_create_worker_type: createWorkerType,
  cult_list_worker_types: listWorkerTypes,
  cult_retire_worker_type: retireWorkerType,
  cult_record_synthesis: recordSynthesis,
  cult_publish_shrine: publishShrine,
  cult_record_job: recordJob,
  cult_record_verdict: recordVerdict,
  cult_withdraw_job: withdrawJob,
  cult_list_jobs: listJobs,
  cult_record_resume: recordResume,
  cult_record_fact_check: recordFactCheck
}

/** The pipe dispatcher for cult operations; any other operation is not its to serve. */
export function createCultDispatcher(given: CultCommandDeps): NamingDispatcher {
  const deps: CultCommandDeps = { ...given, jobHunt: given.jobHunt ?? createJobHuntCouncil({ cults: given.cults }) }
  return async (operation: NamingOperation, context) => {
    if (!isCultOperation(operation.op)) throw new NamingControlError('operation_unavailable')
    const cult = operation as CultOperation
    const caller = resolveCaller(deps, context.binding, cult.op)
    context.assertActive()
    return HANDLERS[cult.op](deps, caller, cult.args as never, context)
  }
}
