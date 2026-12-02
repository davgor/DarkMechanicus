/**
 * A Job hunt board for renderer tests and the Cult page preview: one job in each state `jobState` derives, with the
 * verdicts, resume revisions and stored resume text `cults:jobs` answers.
 */
import type { CultJobBoardEntry } from '../../../shared/cults/cultApi'
import { jobState, type CultJobResumeView, type CultJobVerdictView, type CultJobView, type JobVerdict } from '../../../shared/cults/jobs'

const AT = '2026-11-27T12:00:00.000Z'
const SHA = (n: number): string => n.toString(16).padStart(64, '0')

/** The targeted resume of the ready job: Markdown the board renders through `Markdown`. */
const READY_RESUME = [
  '# David Gorden',
  'Staff engineer: **ten years** of Electron and TypeScript platform work.',
  '',
  '## Experience',
  '- Led the desktop platform team at Forge World (2019-2026).',
  '- Shipped a [plugin runtime](https://example.com/plugins) used by 40 teams.'
].join('\n')

function job(n: number, patch: Partial<CultJobView>): CultJobView {
  return {
    id: `cj_${n}`, runId: 'run_1', recordedBy: 'job_hunter', company: 'Acme', title: 'Staff Engineer', url: `https://jobs.example/acme/${n}`,
    location: 'Remote (US)', remote: 'remote', salaryText: '$180k-$220k', salaryMin: 180_000, salaryMax: 220_000, currency: 'USD',
    source: 'Acme careers page', matchRationale: 'Remote, over the salary floor, Electron platform work.',
    evidence: 'The posting names Electron, TypeScript and a $180k-$220k band.', withdrawnReason: null, createdAt: AT, ...patch
  }
}

/** A recruiter's keep or reject, or a Fact Checker's verdict on the resume named by `resumeSha256`. */
function verdict(jobId: string, value: JobVerdict, reason: string, resumeSha256: string | null = null): CultJobVerdictView {
  const kind = value === 'keep' || value === 'reject' ? 'recruiter' : 'fact_check'
  return { id: `cv_${jobId}_${value}`, jobId, memberId: kind === 'recruiter' ? 'disgruntled_recruiter' : 'fact_checker', kind, verdict: value, resumeSha256, reason, createdAt: AT }
}

function resume(jobId: string, revision: number, sha256: string, changeSummary: string): CultJobResumeView {
  return { id: `cr_${jobId}_${revision}`, jobId, memberId: 'outsourcing_recruiter', revision, sha256, path: `/data/cult-documents/ct/runs/run_1/resumes/${sha256}.md`, changeSummary, createdAt: AT }
}

function entry(view: CultJobView, verdicts: CultJobVerdictView[], resumes: CultJobResumeView[], resumeText: string | null): CultJobBoardEntry {
  return { job: view, state: jobState(view, verdicts, resumes), verdicts, resumes, resumeText }
}

const KEEP = 'Remote and over the floor; the team ships desktop software.'

/** One job in each of the seven states, oldest first; `resumeText` replaces the ready job's resume (null: unreadable). */
export function jobBoardFixture(resumeText: string | null = READY_RESUME): CultJobBoardEntry[] {
  const ready = job(1, { company: 'Acme', title: 'Staff Engineer' })
  const refuted = job(5, { company: 'Initech', title: 'Senior Engineer', location: 'Austin, TX', remote: 'hybrid', salaryText: '$160k' })
  const pending = job(4, { company: 'Hooli', title: 'Platform Engineer', location: 'Remote (EU)', salaryText: '' })
  return [
    entry(ready, [verdict('cj_1', 'keep', KEEP), verdict('cj_1', 'verified', 'Every claim matches the founding resume.', SHA(1))],
      [resume('cj_1', 1, SHA(1), 'Led with the Electron platform work and the plugin runtime.')], resumeText),
    entry(job(2, { company: 'Globex', title: 'Desktop Engineer', location: 'Springfield', remote: 'onsite' }), [], [], null),
    entry(job(3, { company: 'Umbrella', title: 'Tools Engineer' }), [verdict('cj_3', 'keep', KEEP)], [], null),
    entry(pending, [verdict('cj_4', 'keep', KEEP)], [resume('cj_4', 1, SHA(4), 'Moved the Go services first.')], '# Hooli resume'),
    entry(refuted, [verdict('cj_5', 'keep', KEEP), verdict('cj_5', 'refuted', 'Claims Kubernetes leadership the founding resume never mentions.', SHA(5))],
      [resume('cj_5', 1, SHA(5), 'Added Kubernetes leadership.')], '# Initech resume'),
    entry(job(6, { company: 'Soylent', title: 'Principal Engineer', location: 'New York, NY', remote: 'onsite' }),
      [verdict('cj_6', 'reject', 'Onsite five days a week in New York; the charter asks for remote.')], [], null),
    entry(job(7, { company: 'Vandelay', title: 'Staff Engineer', withdrawnReason: 'The posting was taken down.' }), [], [], null)
  ]
}

/** A ready job with a verified resume, for the export states. */
function readyJob(n: number, company: string, title: string): CultJobBoardEntry {
  const id = `cj_${n}`
  return entry(job(n, { company, title }), [verdict(id, 'keep', KEEP), verdict(id, 'verified', 'Every claim matches the founding resume.', SHA(n))],
    [resume(id, 1, SHA(n), 'Led with the platform work.')], `# ${company} resume`)
}

/** `jobBoardFixture` with two more ready jobs: three ready, `cj_1`, `cj_8` and `cj_9`. */
export function exportBoardFixture(): CultJobBoardEntry[] {
  return [...jobBoardFixture(), readyJob(8, 'Wayne Enterprises', 'Desktop Platform Lead'), readyJob(9, 'Stark Industries', 'Senior TypeScript Engineer')]
}
