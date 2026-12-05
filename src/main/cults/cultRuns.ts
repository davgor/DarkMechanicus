/**
 * Cult definitions and runs: founding, editing and deleting a cult (its roster materialized from the archetype),
 * starting a run (at most one active per cult), and persisting each lifecycle transition with its pipeline event,
 * atomically. When a run ends, its pending petitions are denied in the same transaction.
 */
import { DomainError, fail } from '../../core/errors'
import { materializeRoster, validateRoster } from '../../shared/cults/archetypes'
import {
  type CultDefinition,
  type CultEventKind,
  type CultInput,
  cultInputSchema,
  type CultRunView,
  type CultView,
  type RunStartInput,
  runStartSchema
} from '../../shared/cults/cult'
import { denyPendingPetitions, MAX_CAP, type RunEvent, RunTransitionError, transition } from '../../shared/cults/runState'
import {
  findCult,
  insertEvent,
  newCultId,
  parseInput,
  type PetitionRow,
  requireCult,
  requireRun,
  type RunRow,
  type StoreContext,
  toClock,
  toRunView
} from './cultRecords'
import type { DocumentMeta } from './cultDocuments'
import type { FoundingFiles } from './cultRules'

/** A cult definition at the store boundary; a Job hunt cult without its resume is `resume_required`, not `invalid_input`. */
function parseCult(input: CultInput): CultDefinition {
  const parsed = cultInputSchema.safeParse(input)
  const resume = parsed.error?.issues.find((issue) => issue.code === 'custom' && issue.params?.code === 'resume_required')
  if (resume !== undefined) fail('resume_required', resume.message)
  return parseInput(cultInputSchema, input)
}

/** The roster a cult keeps: the input's slots for an editable archetype, else the preset; refused if invalid. */
function rosterOf(cult: CultDefinition) {
  const slots = materializeRoster(cult.archetype, { slots: cult.slots })
  const issues = validateRoster({ archetype: cult.archetype, slots, cap: cult.defaultCap })
  if (issues.length > 0) fail('invalid_input', issues.map((issue) => issue.message).join(' '), { issues })
  return slots
}

function writeSlots(ctx: StoreContext, cultId: string, cult: CultDefinition): void {
  ctx.db.run('DELETE FROM cult_role_slots WHERE cult_id = ?', cultId)
  rosterOf(cult).forEach((slot, ordinal) => {
    ctx.db.run(
      `INSERT INTO cult_role_slots (cult_id, slot_id, worker_type, label, mission, required, ordinal)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      cultId,
      slot.id,
      slot.workerType,
      slot.label,
      slot.mission,
      slot.required ? 1 : 0,
      ordinal
    )
  })
}

const CULT_COLUMNS = `name, charter, scope, folder_path, archetype, target_epic_id, magos_name, magos_model_id,
  default_time_limit_ms, default_cap, acolyte_grace_ms, magos_window_ms, updated_at`

function cultValues(cult: CultDefinition, stamp: string) {
  return [
    cult.name,
    cult.charter,
    cult.scope,
    cult.folderPath,
    cult.archetype,
    cult.targetEpicId,
    cult.magosName,
    cult.magosModelId,
    cult.defaultTimeLimitMs,
    cult.defaultCap,
    cult.acolyteGraceMs,
    cult.magosWindowMs,
    stamp
  ] as const
}

/** The founding documents and portfolio folders a cult's definition keeps, resolved and ready to write. */
interface CultFiles {
  documents: Array<{ id: string; meta: DocumentMeta; createdAt: string | null }>
  folders: string[]
  /** Staged ids that move into the cult's directory once the transaction commits. */
  staged: string[]
}

function documentStore(ctx: StoreContext): NonNullable<StoreContext['documents']> {
  return ctx.documents ?? fail('internal', 'Founding documents are not available here.')
}

/** Resolves each listed id to a document the cult already keeps or one staged in this process; refused otherwise. */
function resolveFiles(ctx: StoreContext, cultId: string | null, cult: CultDefinition, before: CultView | null): CultFiles {
  const ids = cult.documents ?? before?.documents.map((document) => document.id) ?? []
  if (new Set(ids).size !== ids.length) fail('invalid_input', 'A document is listed twice.')
  const staged: string[] = []
  const documents = ids.map((id) => {
    const kept = cultId === null ? undefined
      : ctx.db.get<DocumentMeta & { created_at: string }>('SELECT name, mime, bytes, sha256, created_at FROM cult_documents WHERE id = ? AND cult_id = ?', id, cultId)
    if (kept !== undefined) return { id, meta: { name: kept.name, mime: kept.mime, bytes: kept.bytes, sha256: kept.sha256 }, createdAt: kept.created_at }
    const meta = documentStore(ctx).staged(id) ?? fail('invalid_input', `No document ${id} to keep.`)
    staged.push(id)
    return { id, meta, createdAt: null }
  })
  const held = new Set(before?.portfolioFolders ?? [])
  const listed = cult.portfolioFolders ?? before?.portfolioFolders ?? []
  const folders = [...new Set(listed.map((path) => (held.has(path) ? path : documentStore(ctx).portfolioFolder(path))))]
  return { documents, folders, staged }
}

function writeFiles(ctx: StoreContext, cultId: string, files: CultFiles, stamp: string): void {
  ctx.db.run('DELETE FROM cult_documents WHERE cult_id = ?', cultId)
  ctx.db.run('DELETE FROM cult_portfolio_folders WHERE cult_id = ?', cultId)
  files.documents.forEach(({ id, meta, createdAt }, position) => {
    ctx.db.run(
      'INSERT INTO cult_documents (id, cult_id, name, mime, bytes, sha256, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id, cultId, meta.name, meta.mime, meta.bytes, meta.sha256, position, createdAt ?? stamp
    )
  })
  files.folders.forEach((path, position) => {
    ctx.db.run('INSERT INTO cult_portfolio_folders (cult_id, path, position) VALUES (?, ?, ?)', cultId, path, position)
  })
}

/** After the commit: staged files move into place, and files no document keeps any longer go. */
function settleFiles(ctx: StoreContext, cultId: string, files: CultFiles): void {
  if (ctx.documents === undefined) return
  ctx.documents.claim(cultId, files.staged)
  ctx.documents.retain(cultId, new Set(files.documents.map((document) => document.meta.sha256)))
}

export function createCult(ctx: StoreContext, input: CultInput): CultView {
  const cult = parseCult(input)
  const id = newCultId('ct')
  const files = resolveFiles(ctx, null, cult, null)
  const created = ctx.db.tx(() => {
    const stamp = ctx.now()
    ctx.db.run(
      `INSERT INTO cults (id, created_at, agent, ${CULT_COLUMNS}) VALUES (?, ?, ?, ${CULT_COLUMNS.replace(/[a-z_]+/g, '?')})`,
      id,
      stamp,
      cult.agent,
      ...cultValues(cult, stamp)
    )
    writeSlots(ctx, id, cult)
    writeFiles(ctx, id, files, stamp)
    return requireCult(ctx.db, id)
  })
  settleFiles(ctx, id, files)
  return created
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((item, index) => item === b[index])

/**
 * Replaces a cult's definition; omitted `slots` keep the materialized roster while the archetype is unchanged, and
 * omitted `documents` or `portfolioFolders` keep them. Changing either is refused with `run_active` during a run.
 */
export function updateCult(ctx: StoreContext, cultId: string, input: CultInput): CultView {
  const cult = parseCult(input)
  const before = requireCult(ctx.db, cultId)
  const files = resolveFiles(ctx, cultId, cult, before)
  const changed = !sameList(files.documents.map((document) => document.id), before.documents.map((document) => document.id))
    || !sameList(files.folders, before.portfolioFolders)
  const updated = ctx.db.tx(() => {
    if (changed && activeRunOf(ctx, cultId)) fail('run_active', 'End the cult run before changing its documents or portfolio folders.')
    const current = requireCult(ctx.db, cultId)
    const kept = cult.slots ?? (current.archetype === cult.archetype ? current.slots : undefined)
    const sets = CULT_COLUMNS.replace(/[a-z_]+/g, (column) => `${column} = ?`)
    const stamp = ctx.now()
    ctx.db.run(`UPDATE cults SET ${sets} WHERE id = ?`, ...cultValues(cult, stamp), cultId)
    writeSlots(ctx, cultId, { ...cult, slots: kept })
    writeFiles(ctx, cultId, files, stamp)
    return requireCult(ctx.db, cultId)
  })
  settleFiles(ctx, cultId, files)
  return updated
}

/** Deletes a cult with its slots, documents, runs, members, petitions, events, reports and run worker types, then its files. */
export function deleteCult(ctx: StoreContext, cultId: string): void {
  ctx.db.tx(() => {
    requireCult(ctx.db, cultId)
    if (activeRunOf(ctx, cultId)) fail('active_run_exists', 'End the cult run before deleting the cult.')
    ctx.db.run('DELETE FROM cults WHERE id = ?', cultId)
  })
  ctx.documents?.removeCult(cultId)
}

export function listCults(ctx: StoreContext): CultView[] {
  return ctx.db
    .all<{ id: string }>('SELECT id FROM cults ORDER BY created_at, id')
    .flatMap((row) => findCult(ctx.db, row.id) ?? [])
}

function activeRunOf(ctx: StoreContext, cultId: string): RunRow | undefined {
  return ctx.db.get<RunRow>("SELECT * FROM cult_runs WHERE cult_id = ? AND state <> 'ended'", cultId)
}

/**
 * The cult's documents and portfolio folders as the run starts with them. A listed document whose stored file is
 * missing (a crash between the cult's commit and moving its file) is kept with a null path, never refused.
 */
function foundingFiles(ctx: StoreContext, cultId: string): FoundingFiles {
  const cult = requireCult(ctx.db, cultId)
  const documents = ctx.db
    .all<Pick<DocumentMeta, 'name' | 'mime' | 'sha256'>>('SELECT name, mime, sha256 FROM cult_documents WHERE cult_id = ? ORDER BY position', cultId)
    .map(({ name, mime, sha256 }) => ({ name, mime, path: ctx.documents?.storedFile(cultId, { mime, sha256 }) ?? null }))
  return { documents, folders: cult.portfolioFolders }
}

/** What the run froze at its start; an older run that froze nothing has none. */
export function runFounding(ctx: StoreContext, runId: string): FoundingFiles {
  const json = requireRun(ctx.db, runId).documents_json
  return json === null ? { documents: [], folders: [] } : (JSON.parse(json) as FoundingFiles)
}

/** Starts a run in `starting`, taking the cult's defaults for what is not given; refused while one is active. */
export function startRun(ctx: StoreContext, cultId: string, input: RunStartInput): CultRunView {
  const start = parseInput(runStartSchema, input)
  const id = newCultId('cr')
  return ctx.db.tx(() => {
    const cult = requireCult(ctx.db, cultId)
    if (activeRunOf(ctx, cultId)) fail('active_run_exists', `Cult ${cult.name} already has an active run.`)
    const cap = start.cap ?? cult.defaultCap
    const issues = validateRoster({ archetype: cult.archetype, slots: cult.slots, cap })
    if (issues.length > 0) fail('invalid_input', issues.map((issue) => issue.message).join(' '), { issues })
    ctx.db.run(
      `INSERT INTO cult_runs (id, cult_id, state, time_limit_ms, grace_ms, magos_window_ms, cap, work_dir, started_at, documents_json)
       VALUES (?, ?, 'starting', ?, ?, ?, ?, ?, ?, ?)`,
      id,
      cultId,
      start.timeLimitMs === undefined ? cult.defaultTimeLimitMs : start.timeLimitMs,
      start.acolyteGraceMs ?? cult.acolyteGraceMs,
      start.magosWindowMs ?? cult.magosWindowMs,
      cap,
      start.workDir,
      ctx.now(),
      JSON.stringify(foundingFiles(ctx, cultId))
    )
    return toRunView(requireRun(ctx.db, id))
  })
}

const EVENT_OF: Readonly<Record<RunEvent['type'], CultEventKind | null>> = {
  started: null,
  pause: 'paused',
  resume: 'resumed',
  shutdown: 'shutdown_started',
  finish: 'ended',
  abort: 'ended'
}

/** Denies the run's pending petitions as it ends, one `petition_denied` event each. */
function denyOnEnd(ctx: StoreContext, runId: string, at: string): void {
  const pending = ctx.db.all<PetitionRow & { decidedAt: string | null }>(
    "SELECT *, decided_at AS decidedAt FROM cult_petitions WHERE run_id = ? AND state = 'pending' ORDER BY created_at, id",
    runId
  )
  for (const petition of denyPendingPetitions(pending, at)) {
    ctx.db.run('UPDATE cult_petitions SET state = ?, decided_at = ? WHERE id = ?', petition.state, petition.decidedAt, petition.id)
    insertEvent(ctx.db, { runId, kind: 'petition_denied', memberName: null, summary: `Petition ${petition.id} denied: the run ended.`, at })
  }
}

function applyTransition(run: RunRow, event: RunEvent, at: string) {
  try {
    return transition(toClock(run), event, at)
  } catch (error: unknown) {
    if (!(error instanceof RunTransitionError)) throw error
    throw new DomainError('invalid_state', error.message, { from: error.from, event: error.event })
  }
}

/**
 * Applies one lifecycle event and persists it with its pipeline event in one transaction; an illegal move is
 * refused with `invalid_state`. Ending the run denies its pending petitions in the same transaction.
 */
export function transitionRun(ctx: StoreContext, runId: string, event: RunEvent, summary?: string): CultRunView {
  return ctx.db.tx(() => {
    const at = ctx.now()
    const moved = applyTransition(requireRun(ctx.db, runId), event, at)
    ctx.db.run(
      `UPDATE cult_runs SET state = ?, end_reason = ?, accumulated_running_ms = ?, running_since = ?, ended_at = ?
       WHERE id = ?`,
      moved.state,
      moved.endReason,
      moved.accumulatedRunningMs,
      moved.runningSince,
      moved.endedAt,
      runId
    )
    if (moved.state === 'ended') denyOnEnd(ctx, runId, at)
    const kind = EVENT_OF[event.type]
    if (kind !== null) insertEvent(ctx.db, { runId, kind, memberName: null, summary: summary ?? defaultSummary(event), at })
    return toRunView(requireRun(ctx.db, runId))
  })
}

function defaultSummary(event: RunEvent): string {
  if (event.type === 'shutdown') return `Shutdown started (${event.reason}).`
  if (event.type === 'abort') return `Run ended (${event.reason}).`
  return event.type === 'finish' ? 'Run ended.' : `Run ${EVENT_OF[event.type]}.`
}

/** Raises a running or paused run's acolyte cap; never lowers it, never past the ceiling. */
export function raiseCap(ctx: StoreContext, runId: string, cap: number): CultRunView {
  return ctx.db.tx(() => {
    const run = requireRun(ctx.db, runId)
    if (run.state !== 'running' && run.state !== 'paused') fail('invalid_state', `Cannot raise the cap while the cult run is ${run.state.replace('_', ' ')}.`)
    if (!Number.isInteger(cap) || cap <= run.cap || cap > MAX_CAP) fail('invalid_input', `The new cap must be a whole number above ${run.cap} and at most ${MAX_CAP}.`)
    ctx.db.run('UPDATE cult_runs SET cap = ? WHERE id = ?', cap, runId)
    return toRunView(requireRun(ctx.db, runId))
  })
}

/** Records the run's chronicle text (inert). */
export function setChronicle(ctx: StoreContext, runId: string, chronicle: string): CultRunView {
  return ctx.db.tx(() => {
    requireRun(ctx.db, runId)
    ctx.db.run('UPDATE cult_runs SET chronicle = ? WHERE id = ?', chronicle, runId)
    return toRunView(requireRun(ctx.db, runId))
  })
}

/** The next Shrine revision after `current`: a counter kept as text, so every publish and every file change is new. */
const nextRevision = (current: string | null): string => String((Number(current) || 0) + 1)

/** Records the run's Shrine as published by `memberName` at its next revision, with its `shrine_published` event. */
export function recordShrine(ctx: StoreContext, runId: string, shrine: { path: string; memberName: string }): CultRunView {
  return ctx.db.tx(() => {
    const revision = nextRevision(requireRun(ctx.db, runId).shrine_revision)
    ctx.db.run('UPDATE cult_runs SET shrine_path = ?, shrine_revision = ? WHERE id = ?', shrine.path, revision, runId)
    const summary = `Shrine published at revision ${revision}.`
    insertEvent(ctx.db, { runId, kind: 'shrine_published', memberName: shrine.memberName, summary, at: ctx.now() })
    return toRunView(requireRun(ctx.db, runId))
  })
}

/**
 * The published file changed: its next revision, told as a `shrine_published` event of the member who published it.
 * Null when the run's Shrine is no longer `path` (published again meanwhile), so a late change is never told.
 */
export function bumpShrine(ctx: StoreContext, runId: string, path: string): CultRunView | null {
  return ctx.db.tx(() => {
    const row = requireRun(ctx.db, runId)
    if (row.shrine_path !== path) return null
    const revision = nextRevision(row.shrine_revision)
    ctx.db.run('UPDATE cult_runs SET shrine_revision = ? WHERE id = ?', revision, runId)
    const memberName = latestShrineEvent(ctx, runId)?.memberName ?? null
    insertEvent(ctx.db, { runId, kind: 'shrine_published', memberName, summary: `Shrine updated to revision ${revision}.`, at: ctx.now() })
    return toRunView(requireRun(ctx.db, runId))
  })
}

/** Who published the run's Shrine and when it last changed: its latest `shrine_published` event; null before any. */
export function latestShrineEvent(ctx: StoreContext, runId: string): { memberName: string | null; at: string } | null {
  const row = ctx.db.get<{ member_name: string | null; at: string }>(
    "SELECT member_name, at FROM cult_events WHERE run_id = ? AND kind = 'shrine_published' ORDER BY seq DESC LIMIT 1",
    runId
  )
  return row === undefined ? null : { memberName: row.member_name, at: row.at }
}

export function getRun(ctx: StoreContext, runId: string): CultRunView | null {
  const row = ctx.db.get<RunRow>('SELECT * FROM cult_runs WHERE id = ?', runId)
  return row === undefined ? null : toRunView(row)
}

/** Runs newest first, of one cult or of every cult. */
export function listRuns(ctx: StoreContext, cultId?: string): CultRunView[] {
  const rows =
    cultId === undefined
      ? ctx.db.all<RunRow>('SELECT * FROM cult_runs ORDER BY started_at DESC, rowid DESC')
      : ctx.db.all<RunRow>('SELECT * FROM cult_runs WHERE cult_id = ? ORDER BY started_at DESC, rowid DESC', cultId)
  return rows.map((row) => toRunView(row))
}

/** Every run not yet ended: what restart reconciliation must settle, oldest first. */
export function activeRunsOnStartup(ctx: StoreContext): CultRunView[] {
  return ctx.db
    .all<RunRow>("SELECT * FROM cult_runs WHERE state <> 'ended' ORDER BY started_at, rowid")
    .map((row) => toRunView(row))
}
