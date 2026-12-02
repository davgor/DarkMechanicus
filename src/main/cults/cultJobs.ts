/**
 * The Job hunt board of a run as stored (app DB v10: `cult_jobs`, `cult_job_verdicts`, `cult_job_resumes`): each job with
 * its verdicts and resume revisions in the order they were recorded, and the state `jobState` derives from them.
 * Runs inside the caller's transaction, if any; opens none.
 */
import { type CultJobDetail, type CultJobResumeView, type CultJobVerdictView, type CultJobView, type JobRemote, type JobVerdict, type JobVerdictKind, jobState } from '../../shared/cults/jobs'
import type { StoreContext } from './cultRecords'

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
