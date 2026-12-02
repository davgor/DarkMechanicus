/**
 * The Job hunt board of a run as stored (app DB v10: `cult_jobs`, `cult_job_verdicts`, `cult_job_resumes`): each job with
 * its verdicts and resume revisions in the order they were recorded, and the state `jobState` derives from them.
 * Each write is one transaction with its pipeline event (`job_recorded`, `job_kept`, `job_rejected`, `job_withdrawn`,
 * `resume_recorded`, `fact_check_verified`, `fact_check_refuted`).
 * Who may write is the caller's check (`cultCommands.ts`); the board's own rules are checked here.
 *
 * A targeted resume is bound to its bytes: main keeps an immutable copy named by its sha256 (`storeResume`), and a fact
 * check names the sha256 it checked, refused `resume_stale` unless that is the job's latest revision.
 */
import { fail } from '../../core/errors'
import { MAX_EVENT_SUMMARY_CHARS } from '../../shared/cults/cult'
import type { CultRecordFactCheckArgs, CultRecordJobArgs, CultRecordVerdictArgs } from '../../shared/cults/cultControl'
import { type CultJobDetail, type CultJobResumeView, type CultJobVerdictView, type CultJobView, type JobRemote, type JobState, type JobVerdict, type JobVerdictKind, jobState } from '../../shared/cults/jobs'
import { insertEvent, newCultId, requireActiveRun, requireMember, type StoreContext } from './cultRecords'

interface JobRow {
  id: string
  run_id: string
  recorded_by: string
  company: string
  title: string
  url: string
  location: string
  remote: JobRemote
  salary_text: string
  salary_min: number | null
  salary_max: number | null
  currency: string | null
  source: string
  match_rationale: string
  evidence: string
  withdrawn_reason: string | null
  created_at: string
}

interface VerdictRow {
  id: string
  job_id: string
  member_id: string
  kind: JobVerdictKind
  verdict: JobVerdict
  resume_sha256: string | null
  reason: string
  created_at: string
}

interface ResumeRow {
  id: string
  job_id: string
  member_id: string
  revision: number
  sha256: string
  path: string
  change_summary: string
  created_at: string
}

/** A run's jobs, oldest first, each with its verdicts and resumes and where they leave it. */
export function listJobs(ctx: StoreContext, runId: string): CultJobDetail[] {
  const verdicts = ctx.db
    .all<VerdictRow>('SELECT v.* FROM cult_job_verdicts v JOIN cult_jobs j ON j.id = v.job_id WHERE j.run_id = ? ORDER BY v.created_at, v.rowid', runId)
    .map((row): CultJobVerdictView => ({
      id: row.id, jobId: row.job_id, memberId: row.member_id, kind: row.kind, verdict: row.verdict,
      resumeSha256: row.resume_sha256, reason: row.reason, createdAt: row.created_at
    }))
  const resumes = ctx.db
    .all<ResumeRow>('SELECT r.* FROM cult_job_resumes r JOIN cult_jobs j ON j.id = r.job_id WHERE j.run_id = ? ORDER BY r.revision', runId)
    .map((row): CultJobResumeView => ({
      id: row.id, jobId: row.job_id, memberId: row.member_id, revision: row.revision, sha256: row.sha256,
      path: row.path, changeSummary: row.change_summary, createdAt: row.created_at
    }))
  return ctx.db.all<JobRow>('SELECT * FROM cult_jobs WHERE run_id = ? ORDER BY created_at, rowid', runId).map((row) => {
    const job: CultJobView = {
      id: row.id, runId: row.run_id, recordedBy: row.recorded_by, company: row.company, title: row.title, url: row.url,
      location: row.location, remote: row.remote, salaryText: row.salary_text, salaryMin: row.salary_min,
      salaryMax: row.salary_max, currency: row.currency, source: row.source, matchRationale: row.match_rationale,
      evidence: row.evidence, withdrawnReason: row.withdrawn_reason, createdAt: row.created_at
    }
    const own = { verdicts: verdicts.filter((verdict) => verdict.jobId === row.id), resumes: resumes.filter((resume) => resume.jobId === row.id) }
    return { job, state: jobState(job, own.verdicts, own.resumes), ...own }
  })
}

/** One job on the board of the run, or `not_found`. */
function requireJob(ctx: StoreContext, runId: string, jobId: string): CultJobDetail {
  return listJobs(ctx, runId).find((entry) => entry.job.id === jobId) ?? fail('not_found', `No job ${jobId} in this run.`)
}

/** Records a job the member found; a URL the run already holds is `job_duplicate`. */
export function recordJob(ctx: StoreContext, runId: string, chatId: string, job: CultRecordJobArgs): { jobId: string } {
  return ctx.db.tx(() => {
    requireActiveRun(ctx.db, runId)
    const member = requireMember(ctx.db, runId, chatId)
    if (ctx.db.get('SELECT 1 FROM cult_jobs WHERE run_id = ? AND url = ?', runId, job.url) !== undefined) fail('job_duplicate', 'This run already holds that URL.')
    const id = newCultId('cj')
    const at = ctx.now()
    ctx.db.run(
      `INSERT INTO cult_jobs (id, run_id, recorded_by, company, title, url, location, remote, salary_text, salary_min, salary_max,
         currency, source, match_rationale, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, runId, chatId, job.company, job.title, job.url, job.location, job.remote, job.salaryText, job.salaryMin ?? null,
      job.salaryMax ?? null, job.currency ?? null, job.source, job.matchRationale, job.evidence, at
    )
    insertEvent(ctx.db, { runId, kind: 'job_recorded', memberName: member.display_name, summary: `${member.display_name} recorded ${job.title} at ${job.company}.`, at })
    return { jobId: id }
  })
}

/** A recruiter's keep or reject: any verdict after a reject is `job_rejected`, a second keep `verdict_exists`. */
export function recordVerdict(ctx: StoreContext, runId: string, chatId: string, args: CultRecordVerdictArgs): { jobId: string; verdict: 'keep' | 'reject'; state: JobState } {
  return ctx.db.tx(() => {
    requireActiveRun(ctx.db, runId)
    const member = requireMember(ctx.db, runId, chatId)
    const { job, verdicts } = requireJob(ctx, runId, args.jobId)
    if (job.withdrawnReason !== null) fail('invalid_state', 'That job was withdrawn.')
    const recruiter = verdicts.filter((verdict) => verdict.kind === 'recruiter')
    if (recruiter.some((verdict) => verdict.verdict === 'reject')) fail('job_rejected', 'The recruiter rejected that job.')
    if (args.verdict === 'keep' && recruiter.length > 0) fail('verdict_exists', 'The recruiter already kept that job.')
    const at = ctx.now()
    ctx.db.run(
      "INSERT INTO cult_job_verdicts (id, job_id, member_id, kind, verdict, reason, created_at) VALUES (?, ?, ?, 'recruiter', ?, ?, ?)",
      newCultId('cv'), job.id, chatId, args.verdict, args.reason, at
    )
    const kind = args.verdict === 'keep' ? 'job_kept' : 'job_rejected'
    const summary = `${member.display_name} ${args.verdict === 'keep' ? 'kept' : 'rejected'} ${job.title} at ${job.company}: ${args.reason}`
    insertEvent(ctx.db, { runId, kind, memberName: member.display_name, summary: summary.slice(0, MAX_EVENT_SUMMARY_CHARS), at })
    return { jobId: job.id, verdict: args.verdict, state: requireJob(ctx, runId, job.id).state }
  })
}

/** Takes a job off the board with a reason; withdrawing it again is `invalid_state`. */
export function withdrawJob(ctx: StoreContext, runId: string, chatId: string, args: { jobId: string; reason: string }): { jobId: string; state: 'withdrawn' } {
  return ctx.db.tx(() => {
    requireActiveRun(ctx.db, runId)
    const member = requireMember(ctx.db, runId, chatId)
    const { job } = requireJob(ctx, runId, args.jobId)
    if (job.withdrawnReason !== null) fail('invalid_state', 'That job was already withdrawn.')
    const at = ctx.now()
    ctx.db.run('UPDATE cult_jobs SET withdrawn_reason = ? WHERE id = ?', args.reason, job.id)
    const summary = `${member.display_name} withdrew ${job.title} at ${job.company}: ${args.reason}`
    insertEvent(ctx.db, { runId, kind: 'job_withdrawn', memberName: member.display_name, summary: summary.slice(0, MAX_EVENT_SUMMARY_CHARS), at })
    return { jobId: job.id, state: 'withdrawn' as const }
  })
}

/** A targeted resume as main read it from the work dir, for one job. */
export interface ResumeInput {
  jobId: string
  bytes: Uint8Array
  changeSummary: string
}

/** A job that takes a resume or a fact check: standing (`invalid_state`), not rejected; `notKept` when no keep stands. */
function requireKept(detail: CultJobDetail, notKept: 'job_not_kept' | 'job_rejected'): void {
  if (detail.job.withdrawnReason !== null) fail('invalid_state', 'That job was withdrawn.')
  const recruiter = detail.verdicts.filter((verdict) => verdict.kind === 'recruiter')
  if (recruiter.some((verdict) => verdict.verdict === 'reject')) fail(notKept, 'The recruiter rejected that job.')
  if (!recruiter.some((verdict) => verdict.verdict === 'keep')) fail('job_not_kept', 'The recruiter has not kept that job.')
}

/**
 * Records the next resume revision of a kept job (`job_not_kept` otherwise): its bytes are kept as an immutable copy
 * under the cult's documents, named by their sha256, with a `resume_recorded` event.
 */
export function recordResume(ctx: StoreContext, runId: string, chatId: string, input: ResumeInput): { revision: number; sha256: string } {
  const documents = ctx.documents ?? fail('internal', 'No document store keeps targeted resumes.')
  return ctx.db.tx(() => {
    const run = requireActiveRun(ctx.db, runId)
    const member = requireMember(ctx.db, runId, chatId)
    const detail = requireJob(ctx, runId, input.jobId)
    requireKept(detail, 'job_not_kept')
    const revision = (detail.resumes.at(-1)?.revision ?? 0) + 1
    const stored = documents.storeResume(run.cult_id, runId, input.bytes)
    const at = ctx.now()
    ctx.db.run(
      'INSERT INTO cult_job_resumes (id, job_id, member_id, revision, sha256, path, change_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newCultId('cv'), detail.job.id, chatId, revision, stored.sha256, stored.path, input.changeSummary, at
    )
    const { job } = detail
    const summary = `${member.display_name} recorded resume revision ${revision} (${stored.sha256.slice(0, 12)}) for ${job.title} at ${job.company}.`
    insertEvent(ctx.db, { runId, kind: 'resume_recorded', memberName: member.display_name, summary: summary.slice(0, MAX_EVENT_SUMMARY_CHARS), at })
    return { revision, sha256: stored.sha256 }
  })
}

/** The Fact Checker's verdict on the job's latest resume revision, named by its sha256; any other sha is `resume_stale`. */
export function recordFactCheck(ctx: StoreContext, runId: string, chatId: string, args: CultRecordFactCheckArgs): { jobId: string; verdict: 'verified' | 'refuted'; state: JobState } {
  return ctx.db.tx(() => {
    requireActiveRun(ctx.db, runId)
    const member = requireMember(ctx.db, runId, chatId)
    const detail = requireJob(ctx, runId, args.jobId)
    requireKept(detail, 'job_rejected')
    const latest = detail.resumes.at(-1)
    if (latest?.sha256 !== args.resumeSha256) fail('resume_stale', 'That sha256 is not the job\'s latest resume revision.')
    const at = ctx.now()
    ctx.db.run(
      "INSERT INTO cult_job_verdicts (id, job_id, member_id, kind, verdict, resume_sha256, reason, created_at) VALUES (?, ?, ?, 'fact_check', ?, ?, ?, ?)",
      newCultId('cv'), detail.job.id, chatId, args.verdict, latest.sha256, args.findings, at
    )
    const { job } = detail
    const summary = `${member.display_name} ${args.verdict} resume revision ${latest.revision} for ${job.title} at ${job.company}: ${args.findings}`
    insertEvent(ctx.db, { runId, kind: `fact_check_${args.verdict}`, memberName: member.display_name, summary: summary.slice(0, MAX_EVENT_SUMMARY_CHARS), at })
    return { jobId: job.id, verdict: args.verdict, state: requireJob(ctx, runId, job.id).state }
  })
}
