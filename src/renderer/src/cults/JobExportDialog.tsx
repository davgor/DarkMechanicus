/**
 * Export to epic on the Job hunt board: the button (enabled while a ready job is not exported yet) and its dialog, which
 * picks a tracked folder, an optional epic title (empty: the service's default) and the ready, unexported jobs, all
 * checked. A repo-mode folder shows the PII warning, which does not block. `cults:exportJobs` answers the new epic,
 * opened through the shell's epic navigation, or an error, which names the epic when one was already created.
 */
import { useEffect, useState, type FormEvent } from 'react'
import type { CultJobBoardEntry, CultJobExportView } from '../../../shared/cults/cultApi'
import type { TrackedFolderView } from '../../../shared/desktop/api'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'

const PII_WARNING = "Resumes are written into this folder's Git repository and pushed with it. Use a private or database-mode folder for personal data."

/** The jobs that may be exported: ready, and held by no saved export. */
export function exportableJobs(jobs: readonly CultJobBoardEntry[], exported: ReadonlyMap<string, CultJobExportView>): CultJobBoardEntry[] {
  return jobs.filter((entry) => entry.state === 'ready' && !exported.has(entry.job.id))
}

interface JobExportProps {
  runId: string
  /** The ready, unexported jobs. */
  jobs: readonly CultJobBoardEntry[]
  /** An export finished: the board loads its exports again. */
  onExported(): void
  onOpenEpic?(folder: string, epicId: string): void
}

/** The board's Export to epic button and, once pressed, its dialog. */
export function JobExport(props: JobExportProps): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="cult-jobs-export">
      <Button variant="primary" size="sm" disabled={props.jobs.length === 0} onClick={() => setOpen(true)}>Export to epic</Button>
      {open ? <JobExportDialog {...props} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}

type Outcome = { status: 'idle' } | { status: 'busy' } | { status: 'done'; view: CultJobExportView } | { status: 'failed'; message: string; epicId: string | null }

function useFolders(): { folders: TrackedFolderView[]; loaded: boolean } {
  const [state, setState] = useState<{ folders: TrackedFolderView[]; loaded: boolean }>({ folders: [], loaded: false })
  useEffect(() => {
    let current = true
    void window.dm.listFolders().then((folders) => current && setState({ folders, loaded: true }), () => current && setState({ folders: [], loaded: true }))
    return () => {
      current = false
    }
  }, [])
  return state
}

function useExport(runId: string, onExported: () => void) {
  const [outcome, setOutcome] = useState<Outcome>({ status: 'idle' })
  const run = async (folderPath: string, jobIds: string[], title: string): Promise<void> => {
    setOutcome({ status: 'busy' })
    const trimmed = title.trim()
    const result = await window.dm.cults.exportJobs({ runId, folderPath, jobIds, ...(trimmed === '' ? {} : { title: trimmed }) })
    if (result.ok) {
      setOutcome({ status: 'done', view: result.data })
      onExported()
    } else {
      // `already_exported`, or a failure after the epic was created, names that epic.
      const epicId = result.error.details?.epicId
      setOutcome({ status: 'failed', message: result.error.message, epicId: typeof epicId === 'string' ? epicId : null })
    }
  }
  return { outcome, run }
}

function JobExportDialog({ runId, jobs, onExported, onOpenEpic, onClose }: JobExportProps & { onClose(): void }): JSX.Element {
  const { folders, loaded } = useFolders()
  const [folderPath, setFolderPath] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(jobs.map((entry) => entry.job.id)))
  const { outcome, run } = useExport(runId, onExported)
  const folder = folders.find((candidate) => candidate.path === folderPath) ?? folders[0]
  const open = (epicId: string): void => {
    if (folder !== undefined) onOpenEpic?.(folder.path, epicId)
    onClose()
  }
  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (folder !== undefined && checked.size > 0) void run(folder.path, jobs.map((entry) => entry.job.id).filter((id) => checked.has(id)), title)
  }
  const toggle = (id: string): void => setChecked((ids) => (ids.has(id) ? new Set([...ids].filter((kept) => kept !== id)) : new Set([...ids, id])))
  if (outcome.status === 'done') return <ExportDone view={outcome.view} onOpen={open} onClose={onClose} />
  return (
    <Dialog title="Export to epic" onClose={onClose}
      actions={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" form="cult-job-export" busy={outcome.status === 'busy'} disabled={folder === undefined || checked.size === 0}>Export</Button>
      </>}>
      <form id="cult-job-export" className="form cult-job-export" onSubmit={submit}>
        <FolderSelect folders={folders} loaded={loaded} value={folder} onChange={setFolderPath} />
        <label className="field">
          <span className="field-label">Epic title</span>
          <input className="input" value={title} maxLength={200} placeholder="Default from the service" onChange={(event) => setTitle(event.target.value)} />
        </label>
        <JobChecklist jobs={jobs} checked={checked} onToggle={toggle} />
        {outcome.status === 'failed' ? <ExportFailure message={outcome.message} epicId={outcome.epicId} onOpen={open} /> : null}
      </form>
    </Dialog>
  )
}

function FolderSelect({ folders, loaded, value, onChange }: { folders: readonly TrackedFolderView[]; loaded: boolean; value: TrackedFolderView | undefined; onChange(path: string): void }): JSX.Element {
  if (loaded && folders.length === 0) return <p className="form-error" role="alert">Track a folder to export jobs into.</p>
  return (
    <>
      <label className="field">
        <span className="field-label">Folder</span>
        <select className="connect-select" value={value?.path ?? ''} onChange={(event) => onChange(event.target.value)}>
          {folders.map((folder) => <option key={folder.path} value={folder.path}>{`${folder.name} (${folder.storageMode === 'repo' ? 'repo' : 'database'})`}</option>)}
        </select>
      </label>
      {value?.storageMode === 'repo' ? <p className="cult-job-export-warning" role="note">{PII_WARNING}</p> : null}
    </>
  )
}

function JobChecklist({ jobs, checked, onToggle }: { jobs: readonly CultJobBoardEntry[]; checked: ReadonlySet<string>; onToggle(id: string): void }): JSX.Element {
  return (
    <fieldset className="cult-job-export-jobs">
      <legend className="field-label">Jobs</legend>
      {jobs.map((entry) => (
        <label key={entry.job.id} className="cult-job-export-job">
          <input type="checkbox" checked={checked.has(entry.job.id)} onChange={() => onToggle(entry.job.id)} />
          {`${entry.job.title} at ${entry.job.company}`}
        </label>
      ))}
    </fieldset>
  )
}

function ExportFailure({ message, epicId, onOpen }: { message: string; epicId: string | null; onOpen(epicId: string): void }): JSX.Element {
  return (
    <div className="form-error" role="alert">
      <p>{message}</p>
      {epicId === null ? null : <Button variant="ghost" size="sm" onClick={() => onOpen(epicId)}>Open epic</Button>}
    </div>
  )
}

function ExportDone({ view, onOpen, onClose }: { view: CultJobExportView; onOpen(epicId: string): void; onClose(): void }): JSX.Element {
  return (
    <Dialog title="Exported to epic" onClose={onClose}
      actions={<>
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" onClick={() => onOpen(view.epicId)}>Open epic</Button>
      </>}>
      <p role="status">{`${view.jobIds.length} ${view.jobIds.length === 1 ? 'job' : 'jobs'} exported to epic ${view.epicId}.`}</p>
    </Dialog>
  )
}
