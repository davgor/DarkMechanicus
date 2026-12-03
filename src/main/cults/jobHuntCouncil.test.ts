/**
 * The Job hunt council (`jobHuntCouncil.ts`) over a real cult store on a real app database: its conclusion gate on the
 * required reports and a settled board, the 20-job cap on a `jobs_unsettled` refusal, its status, and the dispatcher
 * (`cultCommands.ts`) choosing it for a Job hunt run's `cult_conclude_run` only.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import type { NamingOperation } from '../../shared/agents/chatNaming'
import type { CultInput, CultRunView } from '../../shared/cults/cult'
import type { NamingOperationContext } from '../naming/controlPipe'
import { openAppDatabase } from '../desktop/appDatabase'
import { createCultDispatcher, type CultCommandDeps } from './cultCommands'
import { createCultDocuments, type CultDocuments } from './cultDocuments'
import { createCultStore, type CultStore } from './cultStore'
import { createJobHuntCouncil } from './jobHuntCouncil'

const HUNT: CultInput = {
  name: 'Order of the Open Role',
  charter: 'Find a role over the floor.',
  scope: 'sanctum',
  folderPath: null,
  archetype: 'job_hunt',
  magosName: 'Magos Vettius',
  magosModelId: null,
  defaultTimeLimitMs: 600_000
}
const REQUIRED = ['job_hunter', 'disgruntled_recruiter', 'outsourcing_recruiter'] as const

interface Fixture {
  dir: string
  work: string
  db: Db
  store: CultStore
  documents: CultDocuments
}

let f: Fixture

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-job-hunt-council-'))
  const work = join(dir, 'work')
  mkdirSync(work)
  const db = openAppDatabase(dir)
  const documents = createCultDocuments({ userData: join(dir, 'userData') })
  f = { dir, work, db, store: createCultStore({ db, documents }), documents }
})

afterEach(() => {
  f.db.close()
  rmSync(f.dir, { recursive: true, force: true })
})

const council = () => createJobHuntCouncil({ cults: f.store })

/** A running run of `input` with its Magos `mg` and one acolyte in each Job hunt slot (chat id = slot id). */
async function startRun(input: Partial<CultInput> = {}): Promise<CultRunView> {
  writeFileSync(join(f.dir, 'resume.md'), '# Me')
  const resume = (await f.documents.stage([join(f.dir, 'resume.md')]))[0]!.stagedId
  const run = f.store.startRun(f.store.createCult({ ...HUNT, documents: [resume], ...input }).id, { workDir: f.work })
  f.store.transitionRun(run.id, { type: 'started' })
  f.store.addMember(run.id, { chatId: 'mg', role: 'magos', displayName: 'Magos Ferrum' })
  if (input.archetype === undefined) for (const slotId of [...REQUIRED, 'fact_checker']) f.store.addMember(run.id, { chatId: slotId, role: 'acolyte', slotId })
  return f.store.getRun(run.id)!
}

function reportAll(run: CultRunView, slots: readonly string[] = REQUIRED): void {
  for (const slotId of slots) f.store.submitReport(run.id, { memberChatId: slotId, slotId, runWorkerTypeId: null, text: `${slotId} reports.`, targetRevision: null })
}

let jobCount = 0
function recordJob(run: CultRunView): string {
  jobCount += 1
  return f.store.recordJob(run.id, 'job_hunter', {
    company: 'Acme', title: 'Staff Engineer', url: `https://acme.example/jobs/${jobCount}`, location: 'Remote', remote: 'remote',
    salaryText: '', source: 'Board', matchRationale: 'Fits.', evidence: 'Posted.'
  }).jobId
}

/** One job carried to `state`, through the board's own writes. */
function jobIn(run: CultRunView, state: 'candidate' | 'resume_pending' | 'fact_check_pending' | 'refuted' | 'ready' | 'rejected' | 'withdrawn'): string {
  const jobId = recordJob(run)
  if (state === 'withdrawn') f.store.withdrawJob(run.id, 'mg', { jobId, reason: 'Closed.' })
  if (state === 'candidate' || state === 'withdrawn') return jobId
  f.store.recordVerdict(run.id, 'disgruntled_recruiter', { jobId, verdict: state === 'rejected' ? 'reject' : 'keep', reason: 'Because.' })
  if (state === 'rejected' || state === 'resume_pending') return jobId
  const bytes = Buffer.from(`# Me, for job ${jobId}`)
  f.store.recordResume(run.id, 'outsourcing_recruiter', { jobId, bytes, changeSummary: 'Targeted.' })
  if (state === 'fact_check_pending') return jobId
  const resumeSha256 = createHash('sha256').update(bytes).digest('hex')
  f.store.recordFactCheck(run.id, 'fact_checker', { jobId, resumeSha256, verdict: state === 'ready' ? 'verified' : 'refuted', findings: 'Checked.' })
  return jobId
}

/** The dispatcher over the store, with a supervisor whose conclusion starts the run's shutdown. */
async function conclude(overrides: Partial<CultCommandDeps> = {}): Promise<unknown> {
  const supervisor: CultCommandDeps['supervisor'] = {
    memberOf: (chatId) => {
      const run = f.store.listRuns().find((candidate) => candidate.state !== 'ended')!
      return { run: f.store.getRun(run.id)!, member: f.store.listMembers(run.id).find((member) => member.chatId === chatId)! }
    },
    concludeRun: async (runId) => {
      f.store.transitionRun(runId, { type: 'shutdown', reason: 'completed' })
      return null as never
    },
    summonAcolyte: () => Promise.reject(new Error('Unused.')), dismissAcolyte: () => Promise.reject(new Error('Unused.')),
    petition: () => { throw new Error('Unused.') }, concludeMember: () => Promise.reject(new Error('Unused.'))
  }
  const deps: CultCommandDeps = { supervisor, cults: f.store, models: async () => [], sendOrder: () => Promise.reject(new Error('Unused.')), ...overrides }
  const signal = new AbortController().signal
  const context = {
    binding: { grantId: 'gr_1', folder: f.work, chatId: 'mg', generation: 'g1', signal },
    signal, deadline: Number.MAX_SAFE_INTEGER, remainingMs: () => Number.MAX_SAFE_INTEGER, assertActive: () => {}, publish: (publication: () => unknown) => publication()
  } as unknown as NamingOperationContext
  return await createCultDispatcher(deps)({ op: 'cult_conclude_run', args: { chronicle: 'Done.' } } as NamingOperation, context)
}

describe('job hunt council: required reports', () => {
  it('refuses with reports_missing naming each required slot without a report; the on-demand Fact Checker never gates', async () => {
    const run = await startRun()
    await expect(council().assertConclusion(run)).rejects.toMatchObject({ code: 'reports_missing', details: { missingFixed: [...REQUIRED], missingCreated: [] } })
    reportAll(run, ['job_hunter'])
    await expect(conclude()).rejects.toMatchObject({ code: 'reports_missing', details: { missingFixed: ['disgruntled_recruiter', 'outsourcing_recruiter'] } })
    expect(f.store.getRun(run.id)).toMatchObject({ state: 'running', chronicle: null })
  })

  it('waits for an active Magos-created required type, not a retired or optional one', async () => {
    const run = await startRun()
    reportAll(run)
    const created = (requiredForConclusion: boolean, displayName: string) => f.store.createWorkerType(run.id, 'mg', {
      displayName, description: 'Checks.', mission: 'Check.', rationale: 'Needed.', requiredForConclusion
    })
    const required = created(true, 'Gatekeeper')
    created(false, 'Optional')
    await expect(council().assertConclusion(run)).rejects.toMatchObject({ code: 'reports_missing', details: { missingFixed: [], missingCreated: [required.id] } })
    f.store.addMember(run.id, { chatId: 'gate', role: 'acolyte', runWorkerTypeId: required.id })
    f.store.submitReport(run.id, { memberChatId: 'gate', slotId: null, runWorkerTypeId: required.id, text: 'Holds.', targetRevision: null })
    await expect(council().assertConclusion(run)).resolves.toBeUndefined()
  })
})

describe('job hunt council: a settled board (c1, c2)', () => {
  it('refuses jobs_unsettled while a job is candidate, resume_pending, fact_check_pending or refuted, leaving the run running', async () => {
    const run = await startRun()
    reportAll(run)
    jobIn(run, 'ready')
    for (const state of ['candidate', 'resume_pending', 'fact_check_pending', 'refuted'] as const) {
      const jobId = jobIn(run, state)
      await expect(conclude(), state).rejects.toMatchObject({ code: 'jobs_unsettled', details: { unsettledJobs: [{ jobId, state }] } })
      expect(f.store.getRun(run.id)).toMatchObject({ state: 'running', chronicle: null })
      f.store.withdrawJob(run.id, 'mg', { jobId, reason: 'Settled.' })
    }
  })

  it('lists at most 20 unsettled jobs, oldest first', async () => {
    const run = await startRun()
    reportAll(run)
    const jobIds = Array.from({ length: 23 }, () => recordJob(run))
    await expect(council().assertConclusion(run)).rejects.toMatchObject({
      code: 'jobs_unsettled', details: { unsettledJobs: jobIds.slice(0, 20).map((jobId) => ({ jobId, state: 'candidate' })) }
    })
  })

  it('concludes a board of ready, rejected and withdrawn jobs: the run moves to shutting_down with its chronicle', async () => {
    const run = await startRun()
    reportAll(run)
    for (const state of ['ready', 'rejected', 'withdrawn'] as const) jobIn(run, state)
    expect(await conclude()).toEqual({ concluding: 'run' })
    expect(f.store.getRun(run.id)).toMatchObject({ state: 'shutting_down', chronicle: 'Done.' })
  })

  it('concludes with no jobs at all: none found', async () => {
    const run = await startRun()
    reportAll(run)
    expect(await conclude()).toEqual({ concluding: 'run' })
    expect(f.store.getRun(run.id)).toMatchObject({ state: 'shutting_down' })
  })
})

describe('job hunt council: governing and status', () => {
  it('governs only Job hunt runs, reporting missing reports and counts by state for those and null for any other', async () => {
    const run = await startRun()
    reportAll(run, ['job_hunter'])
    for (const state of ['candidate', 'ready', 'rejected'] as const) jobIn(run, state)
    expect(council().governs(run)).toBe(true)
    expect(await council().status(run)).toEqual({
      missingFixed: ['disgruntled_recruiter', 'outsourcing_recruiter'], missingCreated: [],
      jobCounts: { withdrawn: 0, rejected: 1, candidate: 1, resume_pending: 0, fact_check_pending: 0, refuted: 0, ready: 1 }
    })
    f.store.transitionRun(run.id, { type: 'shutdown', reason: 'stopped' })
    const general = await startRun({ archetype: 'general', documents: [] })
    expect(council().governs(general)).toBe(false)
    expect(await council().status(general)).toBeNull()
  })

  it('binds nothing and records no synthesis', async () => {
    const run = await startRun()
    await expect(council().bind(run)).resolves.toBeUndefined()
    expect(() => council().recordSynthesis(run, f.store.listMembers(run.id)[0]!, { draftRevision: 1, recommendations: [] })).toThrow(
      expect.objectContaining({ code: 'invalid_state' })
    )
  })

  it('leaves a general run to the plain required-slot gate: it concludes without consulting the council', async () => {
    const run = await startRun({ archetype: 'general', documents: [] })
    const jobHunt = { governs: () => false, status: async () => null, assertConclusion: () => Promise.reject(new Error('Not this council.')) }
    expect(await conclude({ jobHunt })).toEqual({ concluding: 'run' })
    expect(f.store.getRun(run.id)).toMatchObject({ state: 'shutting_down' })
  })
})
