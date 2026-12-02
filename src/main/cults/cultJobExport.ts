/**
 * Exports a Job hunt run's ready jobs to a new saved epic of a tracked folder (DM-1141), as the person: every write
 * goes through the folder's desktop workspace (`DESKTOP_COMMANDS`: `uploadAttachment`, `createEpic`, `getPlan`,
 * `updatePlanDraft`, `savePlan`), never its database.
 *
 * - **Refusals.** The folder must be tracked (`folder_not_tracked`); every job must be `ready` (`invalid_state`); a job
 *   a saved export already holds is `already_exported`, with that export's epic id.
 * - **Documents.** Each job's targeted resume is read from main's immutable copy (`storeResume`, named by its sha256,
 *   which is checked again), printed to PDF, and both are uploaded as `reference` attachments.
 * - **Plan.** Sprint 1 holds one micro work ticket per job (its posting as a `url` reference, both attachments) and the
 *   sprint's acceptance node covers each one; then the plan is saved and the export marked saved.
 * - **Partial failure.** Before `createEpic` only staged uploads remain (pruned after 7 days). Once the epic exists its
 *   id is recorded (`cult_job_exports`, `saved_at` NULL) and rides on any later error, so a retry rebuilds that epic's
 *   draft instead of creating a second epic.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Db } from '../../core/db/database'
import { DomainError, fail, toErrorShape } from '../../core/errors'
import type { CultRunView, CultView } from '../../shared/cults/cult'
import type { CultJobExportInput, CultJobExportView } from '../../shared/cults/cultApi'
import type { CultJobDetail } from '../../shared/cults/jobs'
import type { CreateEpicInput, DraftOp, TicketInput } from '../../shared/domain/api'
import type { PlanBundle } from '../../shared/domain/bundle'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { newCultId } from './cultRecords'
import type { CultStore } from './cultStore'

/** The folder workspace commands an export uses, all of them desktop commands. */
type ExportWorkspace = Pick<ProjectWorkspace, 'uploadAttachment' | 'createEpic' | 'getPlan' | 'updatePlanDraft' | 'savePlan'>

interface JobExportDeps {
  db: Db
  cults: Pick<CultStore, 'getRun' | 'getCult' | 'listJobs'>
  /** The Folders registry: the canonical tracked path, or null. */
  folders: { resolve(path: string): string | null }
  /** The tracked folder's desktop workspace. */
  workspaceFor: (folder: string) => ExportWorkspace
  /** `renderResumePdf` in production. */
  renderPdf: (markdown: string) => Promise<Buffer>
  now?: () => string
}

export interface JobExporter {
  exportJobs(input: CultJobExportInput): Promise<CultJobExportView>
  /** The run's exports, oldest first, saved or still pending. */
  exports(runId: string): CultJobExportView[]
}

interface ExportRow {
  id: string
  run_id: string
  folder_path: string
  epic_id: string
  job_ids_json: string
  created_at: string
  saved_at: string | null
}

/** The two attachments one job's ticket carries. */
interface JobFiles {
  pdf: string
  md: string
}

const SUCCESS = 'Every listed application is submitted or consciously skipped'
const LABEL_MAX = 200
const TITLE_MAX = 300

function toView(row: ExportRow): CultJobExportView {
  return {
    id: row.id, runId: row.run_id, folderPath: row.folder_path, epicId: row.epic_id,
    jobIds: JSON.parse(row.job_ids_json) as string[], createdAt: row.created_at, savedAt: row.saved_at
  }
}

function exportRows(db: Db, runId: string): ExportRow[] {
  return db.all<ExportRow>('SELECT * FROM cult_job_exports WHERE run_id = ? ORDER BY created_at, rowid', runId)
}

/** A job a saved export of the run already holds is `already_exported`, naming that export's epic. */
function refuseExported(db: Db, runId: string, jobIds: readonly string[]): void {
  const wanted = new Set(jobIds)
  for (const row of exportRows(db, runId).filter((item) => item.saved_at !== null)) {
    const jobId = toView(row).jobIds.find((id) => wanted.has(id))
    if (jobId !== undefined) fail('already_exported', `Job ${jobId} was already exported to epic ${row.epic_id}.`, { jobId, epicId: row.epic_id })
  }
}

/** Every named job of the run, each `ready`; anything else is refused before any write. */
function readyJobs(cults: JobExportDeps['cults'], runId: string, jobIds: readonly string[]): CultJobDetail[] {
  const board = new Map(cults.listJobs(runId).map((entry) => [entry.job.id, entry]))
  return jobIds.map((jobId) => {
    const entry = board.get(jobId) ?? fail('not_found', `No job ${jobId} in this run.`)
    if (entry.state !== 'ready') {
      fail('invalid_state', `${entry.job.title} at ${entry.job.company} is ${entry.state}, not ready to export.`, { jobId, state: entry.state })
    }
    return entry
  })
}

/** The latest resume revision's stored copy, its bytes checked against the sha256 they were recorded under. */
function storedResume(entry: CultJobDetail): Buffer {
  const resume = entry.resumes.at(-1) ?? fail('invalid_state', `Job ${entry.job.id} has no targeted resume.`)
  const bytes = readFileSync(resume.path)
  if (createHash('sha256').update(bytes).digest('hex') !== resume.sha256) {
    fail('internal', `The stored resume of job ${entry.job.id} no longer matches its sha256.`, { jobId: entry.job.id })
  }
  return bytes
}

/** Renders and uploads one job's resume as PDF then Markdown, labelled `Resume - <Company> - <Title>.pdf|.md`. */
async function uploadResume(workspace: ExportWorkspace, renderPdf: JobExportDeps['renderPdf'], entry: CultJobDetail): Promise<JobFiles> {
  const bytes = storedResume(entry)
  const label = `Resume - ${entry.job.company} - ${entry.job.title}`.slice(0, LABEL_MAX - 4)
  const pdf = await renderPdf(bytes.toString('utf8'))
  const pdfRef = await workspace.uploadAttachment({ data: pdf.toString('base64'), label: `${label}.pdf`, purpose: 'reference' })
  const mdRef = await workspace.uploadAttachment({ data: bytes.toString('base64'), label: `${label}.md`, purpose: 'reference', mime: 'text/markdown' })
  return { pdf: pdfRef.id, md: mdRef.id }
}

function epicInput(cult: CultView, run: CultRunView, title: string | undefined, today: string): CreateEpicInput {
  const intent = [
    `Applications from the ${cult.name} Job hunt run of ${run.startedAt.slice(0, 10)}.`,
    '',
    "Each job was vetted by the cult: its Job hunter found the posting, the Disgruntled Recruiter kept it, the Outsourcing recruiter wrote a targeted resume from the founding resume, and the Fact Checker verified that resume's claims. Each ticket carries the resume as PDF and Markdown and links the posting."
  ].join('\n')
  return { title: title ?? `Job applications - ${cult.name} - ${today}`.slice(0, TITLE_MAX), intent, successCriteria: [SUCCESS] }
}

function ticketBody(entry: CultJobDetail): string {
  const { job } = entry
  const resume = entry.resumes.at(-1)
  const keep = entry.verdicts.find((verdict) => verdict.kind === 'recruiter' && verdict.verdict === 'keep')
  const check = [...entry.verdicts].reverse().find((verdict) => verdict.kind === 'fact_check' && verdict.resumeSha256 === resume?.sha256)
  return [
    `- **Company:** ${job.company}`,
    `- **Title:** ${job.title}`,
    `- **Link:** ${job.url}`,
    `- **Location:** ${job.location} (${job.remote})`,
    `- **Salary:** ${job.salaryText === '' ? 'not stated' : job.salaryText}`,
    `- **Source:** ${job.source}`,
    '', '## Match rationale', job.matchRationale,
    '', '## Evidence', job.evidence,
    '', '## Recruiter reason', keep?.reason ?? '',
    '', '## Fact-check findings', check?.reason ?? '',
    '', '## Resume changes', resume?.changeSummary ?? ''
  ].join('\n')
}

function jobTicket(entry: CultJobDetail, files: JobFiles): TicketInput {
  const { job } = entry
  return {
    title: `Apply: ${job.title} at ${job.company}`.slice(0, TITLE_MAX),
    body: ticketBody(entry),
    references: [{ kind: 'url', label: 'Job posting', location: job.url, hash: null, remoteOnly: true }],
    attachments: [files.pdf, files.md],
    acceptanceCriteria: ['Application submitted through the posting link', 'Confirmation or reference recorded as a ticket comment'],
    tags: ['job-application'],
    size: 'micro',
    testCases: [{
      startingCondition: 'The posting is open and the attached resume is the one to send',
      action: 'Apply through the posting link with the attached resume',
      expectedResult: 'The employer confirms the application',
      verificationMethod: 'The confirmation or reference is recorded as a ticket comment'
    }]
  }
}

/**
 * The draft ops of sprint 1: any work ticket an earlier failed attempt left is removed, the sprint gets its goal, one
 * ticket per job is added, and the acceptance node covers each of them.
 */
function planOps(bundle: PlanBundle, jobs: readonly CultJobDetail[], files: readonly JobFiles[]): DraftOp[] {
  const [sprint] = [...bundle.sprints].sort((a, b) => a.ordinal - b.ordinal)
  const inSprint = new Set(sprint?.ticketIds ?? [])
  const node = bundle.tickets.find((ticket) => ticket.kind === 'acceptance' && inSprint.has(ticket.id))
  const stale = bundle.tickets.filter((ticket) => ticket.kind !== 'acceptance').map((ticket): DraftOp => ({ op: 'remove_ticket', ticket: ticket.id }))
  const count = `${jobs.length} vetted job${jobs.length === 1 ? '' : 's'}`
  const goal: DraftOp = {
    op: 'update_sprint', sprint: '1',
    patch: { goal: `Apply to ${count}`, deploymentVerification: 'Open each ticket: its comments record the application confirmation, or why the job was skipped.' }
  }
  const adds = jobs.map((entry, index): DraftOp => ({ op: 'add_ticket', ref: `job${index + 1}`, sprint: '1', ticket: jobTicket(entry, files[index]!) }))
  const criteria = jobs.map((entry, index) => ({ text: `Apply: ${entry.job.title} at ${entry.job.company} is submitted or consciously skipped`, covers: `job${index + 1}` }))
  const cover: DraftOp[] = node === undefined ? [] : [{ op: 'update_ticket', ticket: node.id, patch: { acceptanceCriteria: criteria } }]
  return [...stale, goal, ...adds, ...cover]
}

/** Writes the epic's plan and saves it; any error carries the epic id. */
async function savePlanned(workspace: ExportWorkspace, epicId: string, jobs: readonly CultJobDetail[], files: readonly JobFiles[]): Promise<void> {
  try {
    const draft = await workspace.getPlan({ epicId, view: 'draft' })
    const updated = await workspace.updatePlanDraft({ epicId, ops: planOps(draft.bundle, jobs, files) })
    await workspace.savePlan({ epicId, expectedDraftRevision: updated.draftRevision })
  } catch (error) {
    const shape = toErrorShape(error)
    throw new DomainError(shape.code, `${shape.message} The export's epic ${epicId} is kept; exporting again finishes it.`, { ...shape.details, epicId })
  }
}

/** The epic of a pending export, or a new epic recorded at once as this export's. */
async function exportEpic(deps: JobExportDeps, request: { run: CultRunView; folder: string; input: CultJobExportInput; workspace: ExportWorkspace; at: string }): Promise<string> {
  const { run, folder, input, at } = request
  const jobIds = JSON.stringify(input.jobIds)
  const pending = exportRows(deps.db, run.id).find((row) => row.saved_at === null && row.folder_path === folder)
  if (pending !== undefined) {
    deps.db.run('UPDATE cult_job_exports SET job_ids_json = ? WHERE id = ?', jobIds, pending.id)
    return pending.id
  }
  const cult = deps.cults.getCult(run.cultId) ?? fail('not_found', `No cult ${run.cultId}.`)
  const epic = await request.workspace.createEpic(epicInput(cult, run, input.title, at.slice(0, 10)))
  const id = newCultId('cx')
  deps.db.run(
    'INSERT INTO cult_job_exports (id, run_id, folder_path, epic_id, job_ids_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, run.id, folder, epic.id, jobIds, at
  )
  return id
}

async function exportJobs(deps: JobExportDeps & { now: () => string }, input: CultJobExportInput): Promise<CultJobExportView> {
  const folder = deps.folders.resolve(input.folderPath) ?? fail('folder_not_tracked', `The folder ${input.folderPath} is not tracked by Dark Mechanicus.`)
  const run = deps.cults.getRun(input.runId) ?? fail('not_found', `No cult run ${input.runId}.`)
  refuseExported(deps.db, run.id, input.jobIds)
  const jobs = readyJobs(deps.cults, run.id, input.jobIds)
  const workspace = deps.workspaceFor(folder)
  const files: JobFiles[] = []
  for (const entry of jobs) files.push(await uploadResume(workspace, deps.renderPdf, entry))
  const exportId = await exportEpic(deps, { run, folder, input, workspace, at: deps.now() })
  const row = (): ExportRow => deps.db.get<ExportRow>('SELECT * FROM cult_job_exports WHERE id = ?', exportId)!
  await savePlanned(workspace, row().epic_id, jobs, files)
  deps.db.run('UPDATE cult_job_exports SET saved_at = ? WHERE id = ?', deps.now(), exportId)
  return toView(row())
}

export function createJobExporter(options: JobExportDeps): JobExporter {
  const deps = { ...options, now: options.now ?? (() => new Date().toISOString()) }
  const exporting = new Set<string>()
  return {
    exportJobs: async (input) => {
      if (exporting.has(input.runId)) fail('busy', 'This run is already exporting jobs.')
      exporting.add(input.runId)
      try {
        return await exportJobs(deps, input)
      } finally {
        exporting.delete(input.runId)
      }
    },
    exports: (runId) => exportRows(deps.db, runId).map(toView)
  }
}
