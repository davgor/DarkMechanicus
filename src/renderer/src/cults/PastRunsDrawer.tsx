/**
 * The Past runs drawer: each ended run with when it started, its end reason, how long it lasted, its chronicle and its
 * Shrine (the compact `ShrinePanel`, with Enlarge). The
 * chronicle is the Magos's own text, so it is rendered as inert text (React escapes it; nothing is parsed as HTML or
 * Markdown). Each run shows its pipeline read-only (`PipelinePanel` without live updates), opened on request, and a Job
 * hunt run its job board read-only (`JobBoard`, loaded once when opened).
 */
import { useState } from 'react'
import type { CultRunDetail } from '../../../shared/cults/cultApi'
import { Button } from '../components/Button'
import { END_TEXT, runDuration } from './cultPageModel'
import { JobBoard } from './JobBoard'
import { PipelinePanel } from './PipelinePanel'
import { ShrinePanel } from './ShrinePanel'

interface PastRunsProps {
  runs: readonly CultRunDetail[]
  /** A Job hunt cult: each run also offers its job board. */
  jobHunt: boolean
  onClose(): void
}

/** A past run's job board, mounted (and so loaded) only once its disclosure is opened. */
function PastJobs({ detail }: { detail: CultRunDetail }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <details className="cult-past-pipeline-toggle" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Jobs</summary>
      {open ? <JobBoard runId={detail.run.id} jobs={detail.jobs} readOnly /> : null}
    </details>
  )
}

export function PastRunsDrawer({ runs, jobHunt, onClose }: PastRunsProps): JSX.Element {
  return (
    <aside className="cult-past-drawer" aria-label="Past runs" onKeyDown={(event) => event.key === 'Escape' && onClose()}>
      <header className="cult-past-head">
        <h2>Past runs</h2>
        <Button size="sm" variant="ghost" icon="close" aria-label="Close past runs" onClick={onClose} />
      </header>
      {runs.length === 0 ? <p className="cult-empty-note">No run of this cult has ended yet.</p> : (
        <ol className="cult-past-runs">
          {runs.map((detail) => {
            const { run } = detail
            return (
            <li key={run.id} className="cult-past-run">
              <div className="cult-past-meta">
                <span className="mono">{new Date(run.startedAt).toLocaleString()}</span>
                <span className="badge">{run.endReason === null ? 'Ended' : END_TEXT[run.endReason]}</span>
                <span className="mono">{runDuration(run)}</span>
              </div>
              <div className="cult-past-record">
                {run.chronicle === null ? <p className="cult-empty-note">No chronicle was written.</p> : <p className="cult-chronicle">{run.chronicle}</p>}
                <div className="cult-past-shrine"><ShrinePanel runId={run.id} shrine={detail.shrine} compact /></div>
              </div>
              <details className="cult-past-pipeline-toggle">
                <summary>Pipeline</summary>
                <div className="cult-past-pipeline" data-slot="past-pipeline" data-run-id={run.id}><PipelinePanel run={detail} live={null} /></div>
              </details>
              {jobHunt ? <PastJobs detail={detail} /> : null}
            </li>
            )
          })}
        </ol>
      )}
    </aside>
  )
}
