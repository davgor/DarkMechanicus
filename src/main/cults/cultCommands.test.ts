/**
 * The cult dispatcher's own refusals and fallbacks (`cultCommands.ts`), over the real cult store on a real app database.
 * The supervisor is a small stand-in that resolves the caller from the store as the real one does from its live runs, so
 * a test can hold a caller whose run has just paused or ended; the pipe-level suite is `cultControl.test.ts`.
 */
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { DomainError } from '../../core/errors'
import type { NamingOperation } from '../../shared/agents/chatNaming'
import type { CultInput, CultMemberView, CultRunView } from '../../shared/cults/cult'
import type { CultListJobsResult } from '../../shared/cults/cultControl'
import type { NamingOperationContext } from '../naming/controlPipe'
import { openAppDatabase } from '../desktop/appDatabase'
import { createCultDispatcher, planTargetRevision, type CultCommandDeps } from './cultCommands'
import { createCultDocuments, type CultDocuments } from './cultDocuments'
import { createCultPipeline } from './cultPipeline'
import { createCultStore, type CultStore } from './cultStore'

const MIN = 60_000
const T0 = Date.parse('2026-03-01T00:00:00.000Z')
/** Every run's work dir: a real folder of the fixture, so a resume path resolves inside it. */
let WORK = ''

const GENERAL: CultInput = {
  name: 'Order of the Cog',
  charter: 'Polish the brass.',
  scope: 'sanctum',
  folderPath: null,
  archetype: 'general',
  magosName: 'Magos Vettius',
  magosModelId: null,
  defaultTimeLimitMs: 10 * MIN
}

interface Fixture {
  dir: string
  db: Db
  store: CultStore
  documents: CultDocuments
  clock: { ms: number }
  /** Each `concludeMember` call, as `runId:chatId`. */
  concluded: string[]
}

let f: Fixture

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-cult-commands-'))
  WORK = join(dir, 'work')
  mkdirSync(WORK)
  const db = openAppDatabase(dir)
  const clock = { ms: T0 }
  const documents = createCultDocuments({ userData: join(dir, 'userData') })
  f = { dir, db, store: createCultStore({ db, documents, now: () => new Date(clock.ms).toISOString() }), documents, clock, concluded: [] }
})

afterEach(() => {
  f.db.close()
  rmSync(f.dir, { recursive: true, force: true })
})

const isLive = (member: CultMemberView): boolean => member.state === 'joining' || member.state === 'active'

/** The caller as the supervisor resolves it: a live member of a run, with the run as the store holds it now. */
function supervisor(): CultCommandDeps['supervisor'] {
  const { store } = f
  return {
    memberOf: (chatId) => {
      for (const run of store.listRuns()) {
        const member = store.listMembers(run.id).find((candidate) => candidate.chatId === chatId && isLive(candidate))
        if (member !== undefined) return { run, member }
      }
      return null
    },
    summonAcolyte: () => Promise.reject(new Error('Not summoned here.')),
    dismissAcolyte: async (runId, chatId) => store.updateMember(runId, chatId, { state: 'dismissed' }),
    petition: (runId, input) => store.createPetition(runId, input),
    concludeRun: () => Promise.reject(new Error('The run must not be concluded.')),
    concludeMember: (runId, chatId) => {
      f.concluded.push(`${runId}:${chatId}`)
      return Promise.reject(new DomainError('not_found', `No live member ${chatId}.`))
    }
  }
}

function deps(overrides: Partial<CultCommandDeps> = {}): CultCommandDeps {
  return {
    supervisor: supervisor(), cults: f.store, models: async () => [],
    sendOrder: () => Promise.reject(new Error('No order is sent here.')),
    now: () => new Date(f.clock.ms).toISOString(),
    ...overrides
  }
}

function contextOf(chatId: string): NamingOperationContext {
  const signal = new AbortController().signal
  return {
    binding: { grantId: 'gr_1', folder: WORK, chatId, generation: 'g1', signal },
    signal, deadline: Number.MAX_SAFE_INTEGER, remainingMs: () => Number.MAX_SAFE_INTEGER, assertActive: () => {},
    publish: (publication) => publication()
  } as NamingOperationContext
}

async function send(chatId: string, op: string, args: object = {}, overrides: Partial<CultCommandDeps> = {}): Promise<unknown> {
  return createCultDispatcher(deps(overrides))({ op, args } as NamingOperation, contextOf(chatId))
}

/** A running run with its Magos `mg` and the named acolytes, each chat id `ac_<n>`. */
function running(acolytes: string[] = [], cult: CultInput = GENERAL): CultRunView {
  const run = f.store.startRun(f.store.createCult(cult).id, { workDir: WORK })
  f.store.transitionRun(run.id, { type: 'started' })
  f.store.addMember(run.id, { chatId: 'mg', role: 'magos', displayName: 'Magos Ferrum' })
  acolytes.forEach((displayName, index) => f.store.addMember(run.id, { chatId: `ac_${index + 1}`, role: 'acolyte', displayName }))
  return f.store.getRun(run.id)!
}

/** Lets `setImmediate` work queued by a reply run, and the promise chains it starts settle. */
async function drain(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
}

describe("cult dispatcher: summon tiering uses the cult's host", () => {
  it('asks the model catalog of the cult\'s own agent', async () => {
    running([], { ...GENERAL, agent: 'antigravity' })
    const asked: string[] = []
    const models = async (agent: string) => { asked.push(agent); return [] }
    await expect(send('mg', 'cult_summon_acolyte', { mission: 'Sweep.' }, { models })).rejects.toMatchObject({ code: 'model_unavailable' })
    expect(asked).toEqual(['antigravity'])
  })
})

describe('cult dispatcher: operations it does not serve', () => {
  it('refuses a non-cult operation, and a Shrine publish without the run Shrines, with operation_unavailable', async () => {
    running()
    await expect(send('mg', 'name_chat', { title: 'Renamed' })).rejects.toMatchObject({ code: 'operation_unavailable' })
    await expect(send('mg', 'cult_publish_shrine', { path: 'shrine.html' })).rejects.toMatchObject({ code: 'operation_unavailable' })
  })
})

describe('cult dispatcher: status fallbacks', () => {
  it('names the cult\'s Magos once the live Magos has left, and no one once the cult itself is gone', async () => {
    const run = running(['Acolyte Brass'])
    f.store.updateMember(run.id, 'mg', { state: 'concluded' })
    expect(await send('ac_1', 'cult_status')).toMatchObject({ name: 'Acolyte Brass', magosName: 'Magos Vettius', liveAcolytes: 1 })
    const orphaned = { ...f.store, getCult: () => null }
    expect(await send('ac_1', 'cult_status', {}, { cults: orphaned })).toMatchObject({ magosName: '' })
  })

  it('reads the wall clock without a run clock: a paused run reports the time it banked', async () => {
    const run = running()
    f.clock.ms += 4 * MIN
    f.store.transitionRun(run.id, { type: 'pause' })
    expect(await send('mg', 'cult_status', {}, { now: undefined })).toMatchObject({ state: 'paused', remainingMs: 6 * MIN })
  })
})

describe('cult dispatcher: dismissing and listing acolytes', () => {
  it('refuses to dismiss a name that is no live acolyte with not_found, and dismisses nobody', async () => {
    const run = running(['Acolyte Brass', 'Acolyte Gear'])
    f.store.updateMember(run.id, 'ac_2', { state: 'concluded' })
    for (const name of ['Acolyte Nobody', 'Acolyte Gear', 'Magos Ferrum'])
      await expect(send('mg', 'cult_dismiss_acolyte', { name }), name).rejects.toMatchObject({ code: 'not_found' })
    expect(f.store.listMembers(run.id).map((member) => member.state)).toEqual(['joining', 'joining', 'concluded'])
    expect(await send('mg', 'cult_dismiss_acolyte', { name: ' acolyte BRASS ' })).toEqual({ dismissed: 'Acolyte Brass' })
  })

  it('lists live acolytes first, then those that left, the most recent to leave first', async () => {
    const run = running(['Acolyte First', 'Acolyte Second', 'Acolyte Live', 'Acolyte Third'])
    for (const chatId of ['ac_2', 'ac_1', 'ac_4']) {
      f.clock.ms += MIN
      f.store.updateMember(run.id, chatId, { state: 'left' })
    }
    const listed = (await send('mg', 'cult_list_acolytes')) as { acolytes: { name: string; state: string }[] }
    expect(listed.acolytes.map((acolyte) => [acolyte.name, acolyte.state])).toEqual([
      ['Acolyte Live', 'joining'], ['Acolyte Third', 'left'], ['Acolyte First', 'left'], ['Acolyte Second', 'left']
    ])
  })
})

describe('cult dispatcher: petitions past the pipe schema', () => {
  it('refuses an acolytes petition without a count and a folder petition without a folder, recording neither', async () => {
    const run = running()
    await expect(send('mg', 'cult_petition', { kind: 'acolytes', reason: 'More hands.' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(send('mg', 'cult_petition', { kind: 'folder_access', reason: 'Read it.' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(f.store.listPetitions(run.id)).toEqual([])
  })
})

describe('cult dispatcher: concluding while the run is paused or ended', () => {
  it('refuses to conclude a run that has ended with run_ending, keeping its chronicle unset', async () => {
    const run = running()
    f.store.transitionRun(run.id, { type: 'abort', reason: 'failed' })
    await expect(send('mg', 'cult_conclude_run', { chronicle: 'It is done.' })).rejects.toMatchObject({ code: 'run_ending' })
    expect(f.store.getRun(run.id)?.chronicle).toBeNull()
  })

  it('refuses an acolyte\'s conclusion while paused (run_paused) and once ended (run_ending), storing no report', async () => {
    const run = running(['Acolyte Brass'])
    f.store.transitionRun(run.id, { type: 'pause' })
    await expect(send('ac_1', 'cult_conclude_service', { report: 'Done.' })).rejects.toMatchObject({ code: 'run_paused' })
    f.store.transitionRun(run.id, { type: 'abort', reason: 'failed' })
    await expect(send('ac_1', 'cult_conclude_service', { report: 'Done.' })).rejects.toMatchObject({ code: 'run_ending' })
    await drain()
    expect(f.store.listReports(run.id)).toEqual([])
    expect(f.concluded).toEqual([])
  })

  it('concludes a free-form acolyte without a report, and tells a failed conclusion to onError only when given', async () => {
    const run = running(['Acolyte Brass'])
    expect(await send('ac_1', 'cult_conclude_service', { report: 'Done.' })).toEqual({ concluding: 'service', reportStored: false })
    await drain()
    expect(f.concluded).toEqual([`${run.id}:ac_1`])
    const errors: unknown[] = []
    await send('ac_1', 'cult_conclude_service', { report: 'Done.' }, { onError: (error) => errors.push(error) })
    await drain()
    expect(errors).toEqual([expect.objectContaining({ code: 'not_found' })])
    expect(f.store.listReports(run.id)).toEqual([])
  })
})

describe('cult dispatcher: the target revision a specialist saw', () => {
  it('counts a target with no saved revision and no open draft as revision 0 of each', async () => {
    const forge: CultInput = { ...GENERAL, scope: 'folder', folderPath: WORK, archetype: 'plan_forge', targetEpicId: 'ep_target' }
    const run = running([], forge)
    const asked: string[] = []
    const revision = planTargetRevision(f.store, async (folder, epicId) => {
      asked.push(`${folder}:${epicId}`)
      return { currentRevisionNumber: null, draftRevision: null }
    })
    expect(await revision(run)).toBe('saved 0, draft 0')
    expect(asked).toEqual([`${WORK}:ep_target`])
  })
})

/** The Job hunt roster's slot holders, each chat id the slot's own name. */
const HUNT_SLOTS = { hunter: 'job_hunter', recruiter: 'disgruntled_recruiter', outsourcer: 'outsourcing_recruiter', checker: 'fact_checker' } as const

/** A running Job hunt run with its Magos `mg` and one acolyte in each required slot (chat id = slot id). */
async function huntRun(): Promise<CultRunView> {
  writeFileSync(join(f.dir, 'resume.md'), '# Me')
  const resume = (await f.documents.stage([join(f.dir, 'resume.md')]))[0]!.stagedId
  const run = f.store.startRun(f.store.createCult({ ...GENERAL, archetype: 'job_hunt', documents: [resume] }).id, { workDir: WORK })
  f.store.transitionRun(run.id, { type: 'started' })
  f.store.addMember(run.id, { chatId: 'mg', role: 'magos', displayName: 'Magos Ferrum' })
  for (const slotId of Object.values(HUNT_SLOTS)) f.store.addMember(run.id, { chatId: slotId, role: 'acolyte', slotId })
  return f.store.getRun(run.id)!
}

const JOB = {
  company: 'Acme', title: 'Staff Engineer', url: 'https://acme.example/jobs/1', location: 'Remote (US)', remote: 'remote',
  salaryText: '$180k-$220k', salaryMin: 180000, salaryMax: 220000, currency: 'USD', source: 'Acme careers',
  matchRationale: 'Remote, over the floor.', evidence: 'The posting states the band.'
}

const recordJob = async (chatId: string = HUNT_SLOTS.hunter, job: object = JOB): Promise<string> =>
  ((await send(chatId, 'cult_record_job', job)) as { jobId: string }).jobId
const verdict = (jobId: string, value: 'keep' | 'reject', chatId: string = HUNT_SLOTS.recruiter) =>
  send(chatId, 'cult_record_verdict', { jobId, verdict: value, reason: `${value}: the band.` })

describe('cult dispatcher: the Job hunt board is the right of one slot (DM-1130 c1)', () => {
  it('lets the Job hunter record a job and the Disgruntled Recruiter keep or reject one', async () => {
    const run = await huntRun()
    const kept = await recordJob()
    const rejected = await recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/2' })
    expect(await verdict(kept, 'keep')).toEqual({ jobId: kept, verdict: 'keep', state: 'resume_pending' })
    expect(await verdict(rejected, 'reject')).toEqual({ jobId: rejected, verdict: 'reject', state: 'rejected' })
    const board = f.store.listJobs(run.id)
    expect(board.map((entry) => [entry.job.id, entry.state, entry.job.recordedBy])).toEqual([[kept, 'resume_pending', 'job_hunter'], [rejected, 'rejected', 'job_hunter']])
    expect(board[0]!.job).toMatchObject({ salaryMin: 180000, salaryMax: 220000, currency: 'USD', remote: 'remote' })
    expect(board[0]!.verdicts[0]).toMatchObject({ kind: 'recruiter', verdict: 'keep', memberId: 'disgruntled_recruiter', reason: 'keep: the band.' })
  })

  it('refuses a recruiter recording a job, and every other slot, the Magos included, with unauthorized; no row', async () => {
    const run = await huntRun()
    for (const chatId of [HUNT_SLOTS.recruiter, HUNT_SLOTS.outsourcer, 'mg'])
      await expect(send(chatId, 'cult_record_job', JOB), chatId).rejects.toMatchObject({ code: 'unauthorized' })
    expect(f.store.listJobs(run.id)).toEqual([])
    const jobId = await recordJob()
    for (const chatId of [HUNT_SLOTS.hunter, HUNT_SLOTS.outsourcer, 'mg'])
      await expect(verdict(jobId, 'keep', chatId), chatId).rejects.toMatchObject({ code: 'unauthorized' })
    expect(f.store.listJobs(run.id)[0]!.verdicts).toEqual([])
  })

  it('refuses every board operation outside a Job hunt run with invalid_state, and withdrawing to an acolyte', async () => {
    running(['Acolyte Brass'])
    await expect(send('ac_1', 'cult_record_job', JOB)).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(send('ac_1', 'cult_record_verdict', { jobId: 'cj_1', verdict: 'keep', reason: 'Fits.' })).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(send('mg', 'cult_withdraw_job', { jobId: 'cj_1', reason: 'Closed.' })).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(send('mg', 'cult_list_jobs')).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(send('ac_1', 'cult_withdraw_job', { jobId: 'cj_1', reason: 'Closed.' })).rejects.toMatchObject({ code: 'unauthorized' })
  })
})

describe('cult dispatcher: the board\'s own rules (DM-1130 c2)', () => {
  it('refuses a second job with the same URL in the run with job_duplicate, keeping one row', async () => {
    const run = await huntRun()
    await recordJob()
    await expect(recordJob(HUNT_SLOTS.hunter, { ...JOB, company: 'Acme Again' })).rejects.toMatchObject({ code: 'job_duplicate' })
    expect(f.store.listJobs(run.id)).toHaveLength(1)
  })

  it('makes a reject final: any later verdict is job_rejected, and cult_list_jobs reports it rejected', async () => {
    await huntRun()
    const jobId = await recordJob()
    await verdict(jobId, 'reject')
    await expect(verdict(jobId, 'keep')).rejects.toMatchObject({ code: 'job_rejected' })
    await expect(verdict(jobId, 'reject')).rejects.toMatchObject({ code: 'job_rejected' })
    const listed = await send(HUNT_SLOTS.outsourcer, 'cult_list_jobs')
    expect(listed).toEqual({
      jobs: [{
        jobId, company: 'Acme', title: 'Staff Engineer', url: JOB.url, state: 'rejected', factCheck: null, resume: null, withdrawnReason: null,
        recruiter: { kind: 'recruiter', verdict: 'reject', reason: 'reject: the band.', at: new Date(T0).toISOString() }
      }],
      total: 1, truncated: false
    })
  })

  it('refuses a second keep with verdict_exists, yet takes a later reject; a missing job is not_found', async () => {
    await huntRun()
    const jobId = await recordJob()
    await verdict(jobId, 'keep')
    await expect(verdict(jobId, 'keep')).rejects.toMatchObject({ code: 'verdict_exists' })
    expect(await verdict(jobId, 'reject')).toMatchObject({ state: 'rejected' })
    await expect(verdict('cj_missing', 'keep')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('lets the Magos withdraw a job once; a withdrawn job takes no verdict and lists by state', async () => {
    await huntRun()
    const jobId = await recordJob()
    await recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/2' })
    expect(await send('mg', 'cult_withdraw_job', { jobId, reason: 'Posting closed.' })).toEqual({ jobId, state: 'withdrawn' })
    await expect(send('mg', 'cult_withdraw_job', { jobId, reason: 'Again.' })).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(verdict(jobId, 'keep')).rejects.toMatchObject({ code: 'invalid_state' })
    const withdrawn = (await send('mg', 'cult_list_jobs', { state: 'withdrawn' })) as { jobs: { jobId: string; withdrawnReason: string }[]; total: number }
    expect(withdrawn.jobs.map((job) => [job.jobId, job.withdrawnReason])).toEqual([[jobId, 'Posting closed.']])
    expect(withdrawn.total).toBe(1)
    expect(await send('mg', 'cult_list_jobs', { state: 'candidate' })).toMatchObject({ total: 1, truncated: false })
  })
})

describe('cult dispatcher: the board while the run is paused (DM-1130)', () => {
  it('refuses board writes while the run is paused, recording nothing', async () => {
    const run = await huntRun()
    const jobId = await recordJob()
    f.store.transitionRun(run.id, { type: 'pause' })
    await expect(recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/9' })).rejects.toMatchObject({ code: 'run_paused' })
    await expect(verdict(jobId, 'keep')).rejects.toMatchObject({ code: 'run_paused' })
    await expect(send('mg', 'cult_withdraw_job', { jobId, reason: 'Closed.' })).rejects.toMatchObject({ code: 'run_paused' })
    expect(f.store.listJobs(run.id).map((entry) => entry.state)).toEqual(['candidate'])
  })
})

describe('cult dispatcher: each board write is one transaction with its pipeline event (DM-1130 c3)', () => {
  const pipelineOf = () => createCultPipeline({ db: f.db, cults: f.store, endpointOf: () => null, readInbox: () => Promise.reject(new Error('No inbox here.')) })

  it('writes job_recorded, job_kept, job_rejected and job_withdrawn events, and the pipeline lists them', async () => {
    const run = await huntRun()
    const kept = await recordJob()
    const rejected = await recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/2' })
    await verdict(kept, 'keep')
    await verdict(rejected, 'reject')
    await send('mg', 'cult_withdraw_job', { jobId: kept, reason: 'Posting closed.' })
    const kinds = ['job_recorded', 'job_recorded', 'job_kept', 'job_rejected', 'job_withdrawn']
    const events = f.store.pageEvents(run.id).events.filter((event) => event.kind.startsWith('job_'))
    expect(events.map((event) => [event.kind, event.memberName])).toEqual(kinds.map((kind, i) => [kind, i === 4 ? 'Magos Ferrum' : expect.any(String)]))
    expect(events[2]!.summary).toBe(`${events[2]!.memberName} kept Staff Engineer at Acme: keep: the band.`)
    const page = await pipelineOf().page(run.id, { limit: 100 })
    expect(page.entries.map((entry) => entry.eventKind).filter((kind) => kind?.startsWith('job_'))).toEqual(kinds)
  })

  it('records no job and no verdict when its event cannot be written', async () => {
    const run = await huntRun()
    const jobId = await recordJob()
    f.db.exec("CREATE TEMP TRIGGER no_job_events BEFORE INSERT ON cult_events WHEN NEW.kind LIKE 'job_%' BEGIN SELECT RAISE(ABORT, 'boom'); END")
    await expect(recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/3' })).rejects.toThrow('boom')
    await expect(verdict(jobId, 'reject')).rejects.toThrow('boom')
    await expect(send('mg', 'cult_withdraw_job', { jobId, reason: 'Closed.' })).rejects.toThrow('boom')
    expect(f.store.listJobs(run.id).map((entry) => [entry.state, entry.verdicts.length])).toEqual([['candidate', 0]])
  })
})

const sha256Of = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')

/** A kept job of a running hunt, and a targeted resume file of the work dir for it. */
async function keptJob(): Promise<{ run: CultRunView; jobId: string }> {
  const run = await huntRun()
  const jobId = await recordJob()
  await verdict(jobId, 'keep')
  writeFileSync(join(WORK, 'acme.md'), '# Me, for Acme\n\nLed the Go platform team.\n')
  return { run, jobId }
}

const resume = async (jobId: string, path = 'acme.md', chatId: string = HUNT_SLOTS.outsourcer) =>
  (await send(chatId, 'cult_record_resume', { jobId, path, changeSummary: 'Led with the Go platform work.' })) as { revision: number; sha256: string }
const factCheck = (jobId: string, resumeSha256: string, value: 'verified' | 'refuted' = 'verified', chatId: string = HUNT_SLOTS.checker) =>
  send(chatId, 'cult_record_fact_check', { jobId, resumeSha256, verdict: value, findings: `${value}: every claim is in the founding resume.` })
const stateOf = async (jobId: string) => ((await send('mg', 'cult_list_jobs')) as CultListJobsResult).jobs.find((job) => job.jobId === jobId)!

describe('cult dispatcher: a fact check binds to the latest resume revision (DM-1131 c1, c2)', () => {
  it('makes a job ready on a verified check of rev 1, and a new revision returns it to fact_check_pending', async () => {
    const { jobId } = await keptJob()
    const first = await resume(jobId)
    expect(first).toEqual({ revision: 1, sha256: sha256Of(readFileSync(join(WORK, 'acme.md'))) })
    expect(await stateOf(jobId)).toMatchObject({ state: 'fact_check_pending', resume: { revision: 1, sha256: first.sha256 }, factCheck: null })
    expect(await factCheck(jobId, first.sha256)).toEqual({ jobId, verdict: 'verified', state: 'ready' })
    expect(await stateOf(jobId)).toMatchObject({ state: 'ready', factCheck: { verdict: 'verified', resumeSha256: first.sha256 } })
    writeFileSync(join(WORK, 'acme.md'), '# Me, for Acme\n\nLed the Go platform team of nine.\n')
    const second = await resume(jobId)
    expect(second.revision).toBe(2)
    expect(second.sha256).not.toBe(first.sha256)
    const listed = await stateOf(jobId)
    expect(listed).toMatchObject({ state: 'fact_check_pending', resume: { revision: 2, sha256: second.sha256, changeSummary: 'Led with the Go platform work.' } })
    expect(listed.factCheck).toMatchObject({ verdict: 'verified', resumeSha256: first.sha256 })
  })

  it('refuses a fact check of any sha256 but the latest revision\'s with resume_stale, recording nothing', async () => {
    const { run, jobId } = await keptJob()
    await expect(factCheck(jobId, sha256Of('nothing recorded'))).rejects.toMatchObject({ code: 'resume_stale' })
    const first = await resume(jobId)
    writeFileSync(join(WORK, 'acme.md'), '# Revised\n')
    const second = await resume(jobId)
    for (const sha of [first.sha256, sha256Of('anything else')])
      await expect(factCheck(jobId, sha), sha).rejects.toMatchObject({ code: 'resume_stale' })
    expect(f.store.listJobs(run.id)[0]!.verdicts.filter((entry) => entry.kind === 'fact_check')).toEqual([])
    expect(await factCheck(jobId, second.sha256, 'refuted')).toEqual({ jobId, verdict: 'refuted', state: 'refuted' })
  })

  it('lets only the Fact Checker check and only the Outsourcing recruiter record a resume', async () => {
    const { jobId } = await keptJob()
    for (const chatId of [HUNT_SLOTS.hunter, HUNT_SLOTS.recruiter, HUNT_SLOTS.checker, 'mg'])
      await expect(resume(jobId, 'acme.md', chatId), chatId).rejects.toMatchObject({ code: 'unauthorized' })
    const { sha256 } = await resume(jobId)
    for (const chatId of [HUNT_SLOTS.hunter, HUNT_SLOTS.recruiter, HUNT_SLOTS.outsourcer, 'mg'])
      await expect(factCheck(jobId, sha256, 'verified', chatId), chatId).rejects.toMatchObject({ code: 'unauthorized' })
  })
})

describe('cult dispatcher: what a resume may be (DM-1131 c3)', () => {
  it('refuses a resume for a job without a keep with job_not_kept, and a rejected or withdrawn job', async () => {
    const { run, jobId } = await keptJob()
    const candidate = await recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/2' })
    await expect(resume(candidate)).rejects.toMatchObject({ code: 'job_not_kept' })
    const rejected = await recordJob(HUNT_SLOTS.hunter, { ...JOB, url: 'https://acme.example/jobs/3' })
    await verdict(rejected, 'reject')
    await expect(resume(rejected)).rejects.toMatchObject({ code: 'job_not_kept' })
    await expect(factCheck(rejected, sha256Of('x'))).rejects.toMatchObject({ code: 'job_rejected' })
    await send('mg', 'cult_withdraw_job', { jobId, reason: 'Closed.' })
    await expect(resume(jobId)).rejects.toMatchObject({ code: 'invalid_state' })
    expect(f.store.listJobs(run.id).flatMap((entry) => entry.resumes)).toEqual([])
  })

  it('refuses a symlink and a .. out of the work dir with resume_refused', async () => {
    const { run, jobId } = await keptJob()
    const outside = join(f.dir, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'win.ini'), '[fonts]\n')
    writeFileSync(join(outside, 'secret.md'), '# Not yours\n')
    // A junction needs no privilege on Windows (the C:/Windows/win.ini case); elsewhere it is a directory symlink.
    symlinkSync(outside, join(WORK, 'door'), 'junction')
    for (const path of ['door/win.ini', 'door/secret.md', '../outside/secret.md', join(outside, 'secret.md')])
      await expect(resume(jobId, path), path).rejects.toMatchObject({ code: 'resume_refused' })
    expect(f.store.listJobs(run.id)[0]!.resumes).toEqual([])
  })

  it.runIf(process.platform !== 'win32')('refuses a file symlink out of the work dir', async () => {
    const { jobId } = await keptJob()
    writeFileSync(join(f.dir, 'escape.md'), '# Out\n')
    symlinkSync(join(f.dir, 'escape.md'), join(WORK, 'escape.md'))
    await expect(resume(jobId, 'escape.md')).rejects.toMatchObject({ code: 'resume_refused' })
  })

  it('refuses a missing file, a folder, another type, invalid UTF-8 and a file over 256 KiB', async () => {
    const { jobId } = await keptJob()
    mkdirSync(join(WORK, 'folder.md'))
    writeFileSync(join(WORK, 'resume.txt'), 'Plain.')
    writeFileSync(join(WORK, 'bad.md'), Buffer.from([0x23, 0x20, 0xc3, 0x28]))
    writeFileSync(join(WORK, 'big.md'), 'x'.repeat(256 * 1024 + 1))
    for (const path of ['missing.md', 'folder.md', 'resume.txt', 'bad.md', 'big.md'])
      await expect(resume(jobId, path), path).rejects.toMatchObject({ code: 'resume_refused' })
    writeFileSync(join(WORK, 'max.MD'), 'x'.repeat(256 * 1024))
    expect(await resume(jobId, 'max.MD')).toMatchObject({ revision: 1 })
  })

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('refuses a resume file main cannot read', async () => {
    const { jobId } = await keptJob()
    chmodSync(join(WORK, 'acme.md'), 0o000)
    await expect(resume(jobId)).rejects.toMatchObject({ code: 'resume_refused' })
  })
})

describe('cult dispatcher: the stored resume copy (DM-1131 c4)', () => {
  it('keeps an immutable 0600 copy named by the recorded sha256 under the cult\'s documents', async () => {
    const { run, jobId } = await keptJob()
    const recorded = await resume(jobId)
    const stored = f.store.listJobs(run.id)[0]!.resumes[0]!
    // Main resolves user data with realpathSync.native, which expands Windows 8.3 short names (RUNNER~1) in tmpdir().
    const userData = realpathSync.native(join(f.dir, 'userData'))
    expect(stored.path).toBe(join(userData, 'cult-documents', run.cultId, 'runs', run.id, 'resumes', `${recorded.sha256}.md`))
    expect(sha256Of(readFileSync(stored.path))).toBe(recorded.sha256)
    writeFileSync(join(WORK, 'acme.md'), '# Edited after recording\n')
    expect(sha256Of(readFileSync(stored.path))).toBe(recorded.sha256)
    if (process.platform !== 'win32') {
      expect(statSync(stored.path).mode & 0o777).toBe(0o600)
      expect(statSync(join(stored.path, '..')).mode & 0o777).toBe(0o700)
    }
  })

  it('writes resume_recorded, fact_check_verified and fact_check_refuted events', async () => {
    const { run, jobId } = await keptJob()
    const first = await resume(jobId)
    await factCheck(jobId, first.sha256, 'refuted')
    await factCheck(jobId, first.sha256, 'verified')
    const events = f.store.pageEvents(run.id).events.filter((event) => !event.kind.startsWith('job_') && event.memberName !== null)
    expect(events.map((event) => event.kind).slice(-3)).toEqual(['resume_recorded', 'fact_check_refuted', 'fact_check_verified'])
    expect(events.at(-3)!.summary).toContain(`resume revision 1 (${first.sha256.slice(0, 12)}) for Staff Engineer at Acme`)
  })

  it('refuses a resume while the run is paused, recording nothing', async () => {
    const { run, jobId } = await keptJob()
    f.store.transitionRun(run.id, { type: 'pause' })
    await expect(resume(jobId)).rejects.toMatchObject({ code: 'run_paused' })
    await expect(factCheck(jobId, sha256Of('x'))).rejects.toMatchObject({ code: 'run_paused' })
  })
})
