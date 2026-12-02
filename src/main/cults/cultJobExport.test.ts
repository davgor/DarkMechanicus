/**
 * The export of a Job hunt run's ready jobs to a new saved epic (DM-1141), over the real cult store on a real app
 * database, with a fake folder workspace that records each desktop command and a fake PDF renderer.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import type { CultInput } from '../../shared/cults/cult'
import type { DraftOp } from '../../shared/domain/api'
import { openAppDatabase } from '../desktop/appDatabase'
import { createCultDocuments, type CultDocuments } from './cultDocuments'
import { createJobExporter, type JobExporter } from './cultJobExport'
import { createCultStore, type CultStore } from './cultStore'

const FOLDER = '/repos/applications'
const HUNT: CultInput = {
  name: 'Order of the Offer', charter: 'Find the job.', scope: 'sanctum', folderPath: null, archetype: 'job_hunt',
  magosName: 'Magos Vettius', magosModelId: null, defaultTimeLimitMs: 60 * 60_000
}

interface Call {
  name: string
  input: unknown
}

/** The folder workspace as the exporter sees it: each call recorded, each draft's ops kept; `failSave` refuses that many saves. */
function fakeWorkspace(calls: Call[], options: { failSave: number }, drafts: DraftOp[][]) {
  let uploads = 0
  const record = <T>(name: string, input: unknown, value: T): Promise<T> => {
    calls.push({ name, input })
    return Promise.resolve(value)
  }
  const bundle = { sprints: [{ id: 'sp_1', ordinal: 1, ticketIds: ['tk_left', 'tk_node'] }], tickets: [{ id: 'tk_left' }, { id: 'tk_node', kind: 'acceptance' }] }
  return {
    uploadAttachment: (input: unknown) => record('uploadAttachment', input, { id: `im_${++uploads}` }),
    createEpic: (input: unknown) => record('createEpic', input, { id: 'ep_1' }),
    getPlan: (input: unknown) => record('getPlan', input, { bundle }),
    updatePlanDraft: (input: { ops: DraftOp[] }) => {
      drafts.push(input.ops)
      return record('updatePlanDraft', input, { draftRevision: 3 })
    },
    savePlan: (input: unknown) => {
      calls.push({ name: 'savePlan', input })
      if (options.failSave-- > 0) return Promise.reject(new DomainError('busy', 'The project database was busy.'))
      return Promise.resolve({ status: 'saved' })
    }
  }
}

interface Fixture {
  dir: string
  db: Db
  store: CultStore
  documents: CultDocuments
  calls: Call[]
  /** Each `updatePlanDraft`'s ops, in order. */
  drafts: DraftOp[][]
  save: { failSave: number }
  exporter: JobExporter
  /** Markdown the fake renderer printed, in order. */
  printed: string[]
}

let f: Fixture

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-job-export-'))
  const db = openAppDatabase(dir)
  const documents = createCultDocuments({ userData: join(dir, 'userData') })
  const store = createCultStore({ db, documents, now: () => '2026-12-02T10:00:00.000Z' })
  const calls: Call[] = []
  const drafts: DraftOp[][] = []
  const save = { failSave: 0 }
  const printed: string[] = []
  const exporter = createJobExporter({
    db, cults: store, now: () => '2026-12-02T11:00:00.000Z',
    folders: { resolve: (path) => (path === FOLDER ? FOLDER : null) },
    workspaceFor: () => fakeWorkspace(calls, save, drafts) as never,
    renderPdf: async (markdown) => {
      printed.push(markdown)
      return Buffer.from(`%PDF-${markdown.length}`)
    }
  })
  f = { dir, db, store, documents, calls, drafts, save, exporter, printed }
})

afterEach(() => {
  f.db.close()
  rmSync(f.dir, { recursive: true, force: true })
})

/** A Job hunt run with its slot holders; the store's own writes stand in for their commands. */
async function huntRun(): Promise<string> {
  writeFileSync(join(f.dir, 'resume.md'), '# Me')
  const staged = (await f.documents.stage([join(f.dir, 'resume.md')]))[0]!.stagedId
  const run = f.store.startRun(f.store.createCult({ ...HUNT, documents: [staged] }).id, { workDir: f.dir })
  f.store.transitionRun(run.id, { type: 'started' })
  for (const chatId of ['hunter', 'recruiter', 'outsourcer', 'checker']) f.store.addMember(run.id, { chatId, role: 'acolyte', displayName: chatId })
  return run.id
}

/** Records a job and takes it as far as `until`: kept, given a resume, then fact-checked. */
function job(runId: string, company: string, until: 'candidate' | 'fact_check_pending' | 'ready' = 'ready'): string {
  const { jobId } = f.store.recordJob(runId, 'hunter', {
    company, title: 'Staff Engineer', url: `https://${company.toLowerCase()}.example/jobs/1`, location: 'Remote (US)', remote: 'remote',
    salaryText: '$200k', salaryMin: 200000, salaryMax: undefined, currency: 'USD', source: `${company} careers`,
    matchRationale: `${company} wants Go.`, evidence: 'The posting names Go.'
  })
  if (until === 'candidate') return jobId
  f.store.recordVerdict(runId, 'recruiter', { jobId, verdict: 'keep', reason: `${company} pays the band.` })
  const { sha256 } = f.store.recordResume(runId, 'outsourcer', { jobId, bytes: Buffer.from(`# Me, for ${company}\n`), changeSummary: `Led with Go for ${company}.` })
  if (until === 'ready') f.store.recordFactCheck(runId, 'checker', { jobId, resumeSha256: sha256, verdict: 'verified', findings: 'Every claim holds.' })
  return jobId
}

const names = (): string[] => f.calls.map((call) => call.name)

describe('exportJobs: the command sequence (DM-1141 c1)', () => {
  it('uploads PDF and Markdown per job, creates the epic, writes sprint 1 and saves it', async () => {
    const runId = await huntRun()
    const jobIds = [job(runId, 'Acme'), job(runId, 'Globex')]
    const view = await f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds })
    expect(names()).toEqual(['uploadAttachment', 'uploadAttachment', 'uploadAttachment', 'uploadAttachment', 'createEpic', 'getPlan', 'updatePlanDraft', 'savePlan'])
    expect(f.calls.slice(0, 4).map((call) => call.input)).toEqual([
      { data: Buffer.from(`%PDF-${'# Me, for Acme\n'.length}`).toString('base64'), label: 'Resume - Acme - Staff Engineer.pdf', purpose: 'reference' },
      { data: Buffer.from('# Me, for Acme\n').toString('base64'), label: 'Resume - Acme - Staff Engineer.md', purpose: 'reference', mime: 'text/markdown' },
      expect.objectContaining({ label: 'Resume - Globex - Staff Engineer.pdf' }),
      expect.objectContaining({ label: 'Resume - Globex - Staff Engineer.md', mime: 'text/markdown' })
    ])
    expect(f.printed).toEqual(['# Me, for Acme\n', '# Me, for Globex\n'])
    expect(f.calls[4]!.input).toMatchObject({
      title: 'Job applications - Order of the Offer - 2026-12-02',
      intent: expect.stringContaining('Order of the Offer Job hunt run of 2026-12-02'),
      successCriteria: ['Every listed application is submitted or consciously skipped']
    })
    expect(f.calls.at(-1)!.input).toEqual({ epicId: 'ep_1', expectedDraftRevision: 3 })
    expect(view).toMatchObject({ epicId: 'ep_1', folderPath: FOLDER, jobIds, savedAt: '2026-12-02T11:00:00.000Z' })
    expect(f.exporter.exports(runId)).toEqual([view])
  })
})

describe('exportJobs: the tickets it plans (DM-1141 c1)', () => {
  it('gives each job one ticket with its posting, both attachments and the vetting, and covers each on the node', async () => {
    const runId = await huntRun()
    await f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [job(runId, 'Acme'), job(runId, 'Globex')], title: 'Apply now' })
    expect(f.calls[4]!.input).toMatchObject({ title: 'Apply now' })
    const ops = f.drafts[0]!
    expect(ops.slice(0, 2)).toEqual([
      { op: 'remove_ticket', ticket: 'tk_left' },
      { op: 'update_sprint', sprint: '1', patch: expect.objectContaining({ goal: 'Apply to 2 vetted jobs' }) }
    ])
    const [acme, globex] = ops.filter((op): op is Extract<DraftOp, { op: 'add_ticket' }> => op.op === 'add_ticket')
    expect(acme).toMatchObject({
      ref: 'job1', sprint: '1',
      ticket: {
        title: 'Apply: Staff Engineer at Acme', attachments: ['im_1', 'im_2'], tags: ['job-application'], size: 'micro',
        references: [{ kind: 'url', label: 'Job posting', location: 'https://acme.example/jobs/1', hash: null, remoteOnly: true }],
        acceptanceCriteria: ['Application submitted through the posting link', 'Confirmation or reference recorded as a ticket comment']
      }
    })
    for (const text of ['**Company:** Acme', '**Link:** https://acme.example/jobs/1', 'Remote (US) (remote)', '$200k', 'Acme careers', 'Acme wants Go.', 'The posting names Go.', 'Acme pays the band.', 'Every claim holds.', 'Led with Go for Acme.'])
      expect(acme!.ticket.body, text).toContain(text)
    expect(globex!.ticket.attachments).toEqual(['im_3', 'im_4'])
    expect(ops.at(-1)).toEqual({
      op: 'update_ticket', ticket: 'tk_node',
      patch: { acceptanceCriteria: [
        { text: 'Apply: Staff Engineer at Acme is submitted or consciously skipped', covers: 'job1' },
        { text: 'Apply: Staff Engineer at Globex is submitted or consciously skipped', covers: 'job2' }
      ] }
    })
  })
})

describe('exportJobs: refusals (DM-1141 c2)', () => {
  it('refuses a job already exported with already_exported naming the earlier epic, calling nothing', async () => {
    const runId = await huntRun()
    const [acme, globex] = [job(runId, 'Acme'), job(runId, 'Globex')]
    await f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [acme] })
    f.calls.length = 0
    const refusal = f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [globex, acme] })
    await expect(refusal).rejects.toMatchObject({ code: 'already_exported', details: { jobId: acme, epicId: 'ep_1' } })
    expect(f.calls).toEqual([])
  })

  it('refuses a job that is not ready, an unknown job and an untracked folder before any command', async () => {
    const runId = await huntRun()
    const ready = job(runId, 'Acme')
    const pending = job(runId, 'Globex', 'fact_check_pending')
    const candidate = job(runId, 'Initech', 'candidate')
    await expect(f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [ready, pending] })).rejects.toMatchObject({ code: 'invalid_state', details: { jobId: pending, state: 'fact_check_pending' } })
    await expect(f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [candidate] })).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: ['cj_missing'] })).rejects.toMatchObject({ code: 'not_found' })
    await expect(f.exporter.exportJobs({ runId, folderPath: '/elsewhere', jobIds: [ready] })).rejects.toMatchObject({ code: 'folder_not_tracked' })
    await expect(f.exporter.exportJobs({ runId: 'cr_missing', folderPath: FOLDER, jobIds: [ready] })).rejects.toMatchObject({ code: 'not_found' })
    expect(f.calls).toEqual([])
    expect(f.exporter.exports(runId)).toEqual([])
  })

  it('refuses a resume copy whose bytes no longer match their sha256', async () => {
    const runId = await huntRun()
    const jobId = job(runId, 'Acme')
    writeFileSync(f.store.listJobs(runId)[0]!.resumes[0]!.path, '# Tampered\n')
    await expect(f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [jobId] })).rejects.toMatchObject({ code: 'internal' })
    expect(f.calls).toEqual([])
  })
})

describe('exportJobs: a failure past createEpic (DM-1141 c3)', () => {
  it('records the epic, names it on the error, and a retry reuses it instead of creating another', async () => {
    const runId = await huntRun()
    const jobIds = [job(runId, 'Acme'), job(runId, 'Globex')]
    f.save.failSave = 1
    const failed = f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds })
    await expect(failed).rejects.toMatchObject({ code: 'busy', details: { epicId: 'ep_1' } })
    expect(f.exporter.exports(runId)).toEqual([expect.objectContaining({ epicId: 'ep_1', jobIds, savedAt: null })])
    f.calls.length = 0
    const view = await f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds })
    expect(names()).not.toContain('createEpic')
    expect(names()).toEqual(['uploadAttachment', 'uploadAttachment', 'uploadAttachment', 'uploadAttachment', 'getPlan', 'updatePlanDraft', 'savePlan'])
    expect(view).toMatchObject({ epicId: 'ep_1', savedAt: '2026-12-02T11:00:00.000Z' })
    expect(f.exporter.exports(runId)).toEqual([view])
  })

  it('leaves no export when a failure comes before createEpic, and refuses a second export of the run while one runs', async () => {
    const runId = await huntRun()
    const jobId = job(runId, 'Acme')
    const broken = createJobExporter({
      db: f.db, cults: f.store, folders: { resolve: () => FOLDER },
      workspaceFor: () => fakeWorkspace(f.calls, f.save, f.drafts) as never,
      renderPdf: () => Promise.reject(new Error('print failed'))
    })
    await expect(broken.exportJobs({ runId, folderPath: FOLDER, jobIds: [jobId] })).rejects.toThrow('print failed')
    expect(broken.exports(runId)).toEqual([])
    const first = f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [jobId] })
    await expect(f.exporter.exportJobs({ runId, folderPath: FOLDER, jobIds: [jobId] })).rejects.toMatchObject({ code: 'busy' })
    await expect(first).resolves.toMatchObject({ epicId: 'ep_1' })
  })
})
