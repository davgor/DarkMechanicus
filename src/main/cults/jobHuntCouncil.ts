/**
 * The Job hunt council (DM-1132): the gate a Job hunt run passes before its Magos may conclude it, beside the Plan Forge
 * council (`planForgeCouncil.ts`) behind the same interface; `cultCommands.ts` picks the council that governs the run.
 *
 * - **Coverage.** Every required roster slot (`job_hunter`, `disgruntled_recruiter`, `outsourcing_recruiter`) and every
 *   active Magos-created type marked `requiredForConclusion` needs a report: else `reports_missing`.
 * - **Settled board.** No job may stand `candidate`, `resume_pending`, `fact_check_pending` or `refuted`: else
 *   `jobs_unsettled`, carrying up to 20 of them as `{jobId, state}`. The Magos settles each with a verdict, a resume, a
 *   fact check or `cult_withdraw_job`. A board of only ready, rejected and withdrawn jobs, or none, may conclude.
 *
 * Each refusal leaves the run running; time expiry and Stop end it regardless. Binding and synthesis are not part of it.
 */
import { fail } from '../../core/errors'
import { NamingControlError } from '../../shared/agents/chatNaming'
import type { CultMemberView, CultRunView } from '../../shared/cults/cult'
import type { CultRecordSynthesisArgs, JobHuntStatus } from '../../shared/cults/cultControl'
import { countJobs, type JobState } from '../../shared/cults/jobs'
import type { CultStore } from './cultStore'

interface JobHuntCouncilDeps {
  cults: Pick<CultStore, 'getCult' | 'listReports' | 'listWorkerTypes' | 'slotCoverage' | 'listJobs'>
}

export interface JobHuntCouncil {
  /** True for a Job hunt run: only those pass this gate. */
  governs(run: CultRunView): boolean
  /** Nothing to bind: a Job hunt run has no target. */
  bind(run: CultRunView): Promise<void>
  /** The missing reports and the board's counts by state; null for a run it does not govern. */
  status(run: CultRunView): Promise<JobHuntStatus | null>
  /** Throws `reports_missing` or `jobs_unsettled` unless the run may conclude. */
  assertConclusion(run: CultRunView): Promise<void>
  /** A Job hunt run records no synthesis: always `invalid_state`. */
  recordSynthesis(run: CultRunView, magos: CultMemberView, args: CultRecordSynthesisArgs): never
}

/** How many unsettled jobs a `jobs_unsettled` refusal carries. */
const MAX_UNSETTLED_JOBS = 20
const UNSETTLED: readonly JobState[] = ['candidate', 'resume_pending', 'fact_check_pending', 'refuted']

function missingReports(deps: JobHuntCouncilDeps, run: CultRunView): Pick<JobHuntStatus, 'missingFixed' | 'missingCreated'> {
  const reported = new Set(deps.cults.listReports(run.id).flatMap((report) => (report.runWorkerTypeId === null ? [] : [report.runWorkerTypeId])))
  const created = deps.cults.listWorkerTypes(run.id).filter((type) => type.requiredForConclusion && type.retiredAt === null)
  return {
    missingFixed: deps.cults.slotCoverage(run.id).filter((slot) => slot.required && slot.reportCount === 0).map((slot) => slot.slotId),
    missingCreated: created.filter((type) => !reported.has(type.id)).map((type) => type.id)
  }
}

function assertConclusion(deps: JobHuntCouncilDeps, run: CultRunView): void {
  const { missingFixed, missingCreated } = missingReports(deps, run)
  if (missingFixed.length + missingCreated.length > 0) throw new NamingControlError('reports_missing', { missingFixed, missingCreated })
  const unsettled = deps.cults.listJobs(run.id).filter((entry) => UNSETTLED.includes(entry.state))
  if (unsettled.length > 0) {
    const unsettledJobs = unsettled.slice(0, MAX_UNSETTLED_JOBS).map((entry) => ({ jobId: entry.job.id, state: entry.state }))
    throw new NamingControlError('jobs_unsettled', { unsettledJobs })
  }
}

export function createJobHuntCouncil(deps: JobHuntCouncilDeps): JobHuntCouncil {
  const governs = (run: CultRunView): boolean => deps.cults.getCult(run.cultId)?.archetype === 'job_hunt'
  return {
    governs,
    bind: async () => {},
    async status(run) {
      if (!governs(run)) return null
      return { ...missingReports(deps, run), jobCounts: countJobs(deps.cults.listJobs(run.id)) }
    },
    async assertConclusion(run) {
      assertConclusion(deps, run)
    },
    recordSynthesis: () => fail('invalid_state', 'Only a Plan Forge run records a synthesis.')
  }
}
