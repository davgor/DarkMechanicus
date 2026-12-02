/**
 * The Job hunt board: the jobs a run's Job hunter records, the verdicts the recruiters and the Fact Checker give them,
 * and the targeted resume revisions the Outsourcing recruiter writes. Inputs are zod schemas (validated at the store
 * boundary); views are plain data; `jobState` derives where a job stands from its rows alone. No Node imports, so the
 * renderer can share it.
 */
import { z } from 'zod'

export const JOB_REMOTE_KINDS = ['remote', 'hybrid', 'onsite', 'unknown'] as const
export type JobRemote = (typeof JOB_REMOTE_KINDS)[number]

const JOB_VERDICT_KINDS = ['recruiter', 'fact_check'] as const
export type JobVerdictKind = (typeof JOB_VERDICT_KINDS)[number]

const RECRUITER_VERDICTS = ['keep', 'reject'] as const
const FACT_CHECK_VERDICTS = ['verified', 'refuted'] as const
export type JobVerdict = (typeof RECRUITER_VERDICTS)[number] | (typeof FACT_CHECK_VERDICTS)[number]

/**
 * Where a job stands, in the order `jobState` decides it: withdrawn by its finder, rejected by a recruiter (final),
 * waiting for a recruiter, kept without a targeted resume, its latest resume not fact-checked, that check refuted, or
 * verified and ready.
 */
export const JOB_STATES = ['withdrawn', 'rejected', 'candidate', 'resume_pending', 'fact_check_pending', 'refuted', 'ready'] as const
export type JobState = (typeof JOB_STATES)[number]

/** How many of a run's jobs stand in each state, every state present. */
export function countJobs(jobs: readonly Pick<CultJobDetail, 'state'>[]): Record<JobState, number> {
  const counts = Object.fromEntries(JOB_STATES.map((state) => [state, 0])) as Record<JobState, number>
  for (const job of jobs) counts[job.state] += 1
  return counts
}

const text = (max: number) => z.string().trim().min(1).max(max)
const SHA256 = /^[0-9a-f]{64}$/
const salary = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable().default(null)

/** A job the Job hunter records: inert text, its salary range in whole units when the posting states one. */
export const jobInputSchema = z
  .object({
    company: text(200),
    title: text(200),
    url: z.url({ protocol: /^https?$/ }).max(2000),
    location: text(200),
    remote: z.enum(JOB_REMOTE_KINDS),
    salaryText: z.string().trim().max(200),
    salaryMin: salary,
    salaryMax: salary,
    currency: z.string().regex(/^[A-Z]{3}$/).nullable().default(null),
    source: text(500),
    matchRationale: text(4000),
    evidence: text(8000)
  })
  .refine((job) => job.salaryMin === null || job.salaryMax === null || job.salaryMin <= job.salaryMax, {
    path: ['salaryMax'],
    message: 'The salary maximum is below its minimum.'
  })

/** A recruiter keeps or rejects a job; a Fact Checker verifies or refutes one resume revision, named by its hash. */
export const jobVerdictInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('recruiter'), verdict: z.enum(RECRUITER_VERDICTS), reason: text(4000) }),
  z.object({ kind: z.literal('fact_check'), verdict: z.enum(FACT_CHECK_VERDICTS), resumeSha256: z.string().regex(SHA256), reason: text(4000) })
])

/** A targeted resume revision: the file main wrote, its hash, and what changed from the founding resume. */
export const jobResumeInputSchema = z.object({
  path: z.string().min(1).max(4096),
  sha256: z.string().regex(SHA256),
  changeSummary: text(4000)
})

export interface CultJobView {
  id: string
  runId: string
  /** The member (chat id) who recorded it. */
  recordedBy: string
  company: string
  title: string
  url: string
  location: string
  remote: JobRemote
  salaryText: string
  salaryMin: number | null
  salaryMax: number | null
  currency: string | null
  source: string
  matchRationale: string
  evidence: string
  /** Why its finder withdrew it; null while it stands. */
  withdrawnReason: string | null
  createdAt: string
}

export interface CultJobVerdictView {
  id: string
  jobId: string
  memberId: string
  kind: JobVerdictKind
  verdict: JobVerdict
  /** The resume revision a fact check judged; null for a recruiter verdict. */
  resumeSha256: string | null
  reason: string
  createdAt: string
}

export interface CultJobResumeView {
  id: string
  jobId: string
  memberId: string
  /** 1, 2, … per job; the highest is the current resume. */
  revision: number
  sha256: string
  path: string
  changeSummary: string
  createdAt: string
}

/** A job on the board with everything said about it and where that leaves it. */
export interface CultJobDetail {
  job: CultJobView
  state: JobState
  verdicts: CultJobVerdictView[]
  resumes: CultJobResumeView[]
}

/**
 * Where a job stands. A recruiter reject is final, whatever keep follows it. A fact check counts only for the
 * resume revision it names, so a new revision makes an earlier verification stale (`fact_check_pending`); of several
 * checks on that revision the newest (by `createdAt`, the later in order on a tie) decides.
 */
export function jobState(
  job: Pick<CultJobView, 'withdrawnReason'>,
  verdicts: readonly Pick<CultJobVerdictView, 'kind' | 'verdict' | 'resumeSha256' | 'createdAt'>[],
  resumes: readonly Pick<CultJobResumeView, 'revision' | 'sha256'>[]
): JobState {
  if (job.withdrawnReason !== null) return 'withdrawn'
  const recruiter = verdicts.filter((verdict) => verdict.kind === 'recruiter')
  if (recruiter.some((verdict) => verdict.verdict === 'reject')) return 'rejected'
  if (recruiter.length === 0) return 'candidate'
  const latest = resumes.reduce<(typeof resumes)[number] | undefined>((top, resume) => (top === undefined || resume.revision > top.revision ? resume : top), undefined)
  if (latest === undefined) return 'resume_pending'
  const check = verdicts
    .filter((verdict) => verdict.kind === 'fact_check' && verdict.resumeSha256 === latest.sha256)
    .reduce<(typeof verdicts)[number] | undefined>((top, verdict) => (top === undefined || verdict.createdAt >= top.createdAt ? verdict : top), undefined)
  if (check === undefined) return 'fact_check_pending'
  return check.verdict === 'verified' ? 'ready' : 'refuted'
}
