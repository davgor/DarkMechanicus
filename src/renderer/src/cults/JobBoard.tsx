/**
 * The Job hunt board (the comms pane's Jobs tab, and each past run's read-only copy): the run's jobs from `cults:jobs`,
 * grouped Ready, In progress, Rejected and Withdrawn. Each row names the job, where and how it is worked, its salary
 * text, its source and a link opened in the system browser (`window.dm.openExternal`, through `SafeLink`). Expanding a
 * row shows the match rationale, evidence, the recruiter's reason, the fact check and the change summary, with the
 * latest targeted resume read from main's stored copy and rendered by `Markdown` (raw HTML in it stays text). Every
 * other field is the members' own text, shown as inert text. A live board loads again whenever the run's snapshot
 * (the `cults:event` push) changes its jobs.
 */
import { useEffect, useState } from 'react'
import type { CultJobBoardEntry } from '../../../shared/cults/cultApi'
import type { CultJobDetail, CultJobVerdictView, JobRemote, JobState } from '../../../shared/cults/jobs'
import { Markdown, SafeLink } from '../markdown/Markdown'
import './jobBoard.css'

interface JobGroup {
  id: 'ready' | 'progress' | 'rejected' | 'withdrawn'
  label: string
  states: readonly JobState[]
}

const GROUPS: readonly JobGroup[] = [
  { id: 'ready', label: 'Ready', states: ['ready'] },
  { id: 'progress', label: 'In progress', states: ['candidate', 'resume_pending', 'fact_check_pending', 'refuted'] },
  { id: 'rejected', label: 'Rejected', states: ['rejected'] },
  { id: 'withdrawn', label: 'Withdrawn', states: ['withdrawn'] }
]

const STATE_TEXT: Readonly<Record<JobState, string>> = {
  ready: 'Ready',
  candidate: 'Awaiting the recruiter',
  resume_pending: 'Kept: resume pending',
  fact_check_pending: 'Fact check pending',
  refuted: 'Fact check refuted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn'
}

const REMOTE_TEXT: Readonly<Record<JobRemote, string>> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'Onsite', unknown: 'Remote unknown' }

const countOf = (jobs: readonly Pick<CultJobDetail, 'state'>[], group: JobGroup): number => jobs.filter((job) => group.states.includes(job.state)).length

/** The Jobs tab's label: its name and the count in each group, read out as words. */
export function JobsTabLabel({ jobs }: { jobs: readonly Pick<CultJobDetail, 'state'>[] }): JSX.Element {
  const counts = GROUPS.map((group) => [group.label, countOf(jobs, group)] as const)
  return (
    <>
      Jobs
      <span className="cult-jobs-counts" aria-label={counts.map(([label, count]) => `${count} ${label.toLowerCase()}`).join(', ')}>
        {counts.map(([label, count]) => <span key={label} className="badge" title={label}>{count}</span>)}
      </span>
    </>
  )
}

type Board = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; jobs: CultJobBoardEntry[] }

/** What in a snapshot's jobs changes the board: a job, its state, or a verdict or resume added to it. */
const boardKey = (jobs: readonly CultJobDetail[]): string =>
  jobs.map((job) => `${job.job.id}:${job.state}:${job.verdicts.length}:${job.resumes.length}`).join('|')

/** The run's board from `cults:jobs`, loaded again each time `key` changes. */
function useJobBoard(runId: string, key: string): Board {
  const [board, setBoard] = useState<Board>({ status: 'loading' })
  useEffect(() => {
    let current = true
    window.dm.cults.jobs(runId).then(
      (result) => current && setBoard(result.ok ? { status: 'ready', jobs: result.data } : { status: 'error', message: result.error.message }),
      (error: unknown) => current && setBoard({ status: 'error', message: error instanceof Error ? error.message : String(error) })
    )
    return () => {
      current = false
    }
  }, [runId, key])
  return board
}

interface JobBoardProps {
  runId: string
  /** The jobs of the run's latest snapshot: a change to them loads the board again. */
  jobs: readonly CultJobDetail[]
  /** A past run's board: loaded once, never refreshed. */
  readOnly?: boolean
}

export function JobBoard({ runId, jobs, readOnly = false }: JobBoardProps): JSX.Element {
  const board = useJobBoard(runId, readOnly ? '' : boardKey(jobs))
  if (board.status === 'loading') return <p className="cult-empty-note" role="status">Loading the job board…</p>
  if (board.status === 'error') return <p className="cult-refusal" role="alert">{board.message}</p>
  return (
    <div className="cult-jobs" data-slot={readOnly ? 'past-jobs' : 'jobs'}>
      {GROUPS.map((group) => {
        const members = board.jobs.filter((job) => group.states.includes(job.state))
        return (
          <section key={group.id} className="cult-jobs-group" aria-label={group.label} data-group={group.id}>
            <h3 className="cult-jobs-heading">{group.label} <span className="badge">{members.length}</span></h3>
            {members.length === 0 ? <p className="cult-empty-note">None.</p> : (
              <ul className="cult-jobs-list">{members.map((entry) => <JobRow key={entry.job.id} entry={entry} />)}</ul>
            )}
          </section>
        )
      })}
    </div>
  )
}

const recruiterOf = (entry: CultJobDetail): CultJobVerdictView | undefined => entry.verdicts.filter((verdict) => verdict.kind === 'recruiter').at(-1)

/** Why the job left the board, shown on its row: the recruiter's reject or the finder's withdrawal. */
function closingReason(entry: CultJobDetail): string | null {
  if (entry.state === 'withdrawn') return entry.job.withdrawnReason
  if (entry.state === 'rejected') return recruiterOf(entry)?.reason ?? null
  return null
}

function JobRow({ entry }: { entry: CultJobBoardEntry }): JSX.Element {
  const [open, setOpen] = useState(false)
  const { job } = entry
  const reason = closingReason(entry)
  const detailsId = `cult-job-${job.id}`
  return (
    <li className="cult-job" data-job-id={job.id} data-state={entry.state}>
      <div className="cult-job-head">
        <span className="cult-job-title">{`${job.title} at ${job.company}`}</span>
        <span className="badge">{STATE_TEXT[entry.state]}</span>
      </div>
      <div className="cult-job-meta">
        <span>{`${job.location} · ${REMOTE_TEXT[job.remote]}`}</span>
        {job.salaryText === '' ? null : <span>{job.salaryText}</span>}
        <span>{job.source}</span>
        <SafeLink href={job.url}>Open posting</SafeLink>
      </div>
      {reason === null ? null : <p className="cult-job-reason"><strong>{entry.state === 'rejected' ? 'Recruiter: ' : 'Withdrawn: '}</strong>{reason}</p>}
      <button type="button" className="cult-job-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
        {open ? 'Hide details' : 'Show details'}
      </button>
      {open ? <JobDetails id={detailsId} entry={entry} /> : null}
    </li>
  )
}

/** One labelled field of a job's details, its text inert. */
function Field({ label, text }: { label: string; text: string }): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd>{text}</dd>
    </>
  )
}

function JobDetails({ id, entry }: { id: string; entry: CultJobBoardEntry }): JSX.Element {
  const recruiter = recruiterOf(entry)
  const latest = entry.resumes.at(-1)
  const check = latest === undefined ? undefined : entry.verdicts.filter((verdict) => verdict.kind === 'fact_check' && verdict.resumeSha256 === latest.sha256).at(-1)
  return (
    <div id={id} className="cult-job-details">
      <dl className="cult-job-fields">
        <Field label="Match rationale" text={entry.job.matchRationale} />
        <Field label="Evidence" text={entry.job.evidence} />
        <Field label="Recruiter" text={recruiter === undefined ? 'No verdict yet.' : `${recruiter.verdict === 'keep' ? 'Kept' : 'Rejected'}: ${recruiter.reason}`} />
        <Field label="Fact check" text={check === undefined ? 'Not checked yet.' : `${check.verdict === 'verified' ? 'Verified' : 'Refuted'}: ${check.reason}`} />
        {latest === undefined ? null : <Field label={`Changes in revision ${latest.revision}`} text={latest.changeSummary} />}
      </dl>
      <ResumePreview entry={entry} />
    </div>
  )
}

/** The latest targeted resume, from main's stored copy, rendered as Markdown. */
function ResumePreview({ entry }: { entry: CultJobBoardEntry }): JSX.Element {
  const latest = entry.resumes.at(-1)
  if (latest === undefined) return <p className="cult-empty-note">No targeted resume yet.</p>
  return (
    <section className="cult-job-resume" aria-label={`Resume revision ${latest.revision}`}>
      <h4>{`Resume · revision ${latest.revision} · ${latest.sha256.slice(0, 12)}`}</h4>
      {entry.resumeText === null ? <p className="cult-refusal">The stored resume could not be read.</p> : <Markdown source={entry.resumeText} />}
    </section>
  )
}
