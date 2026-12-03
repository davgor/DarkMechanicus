import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeBundle, tid } from '../../test/bundles'
import { createMemoryFs, type FaultSpec, isWithin, type MemoryFs } from '../../test/memoryFs'
import { createSaveHook, idOf, insertComment, insertEpic, insertOutbox, insertProfile, insertRevision, insertRun, insertTicketStatus, T0 } from '../../test/repoFixtures'
import { copyTracked, createRepoEnv, flush, type RepoEnv, saveRevision, stageRevision } from '../../test/repoEnv'
import { createTestCtx, createTestDb } from '../../test/testContext'
import { contentHash, prettyJson } from '../canonical'
import { type Db, openDatabase, tagTransactions, type TransactionHold } from '../db/database'
import { migrate } from '../db/migrations'
import { getMeta } from '../meta'
import { completeSavedRevision, previewSavedRevision } from '../services/plans'
import { type FinalizerHooks, flushOutbox, type FlushOutcome, writeFileSafely } from './finalizer'
import { ownedPaths } from './paths'
import {
  buildCommentRecord,
  epicPointerRecord,
  epicStateRecord,
  parseRecord,
  profileRecord,
  snapshotRecord,
  trackedCommentHash,
  trackedEpicHash,
  trackedProfileHash,
  trackedRunHash
} from './portable'

const EPIC = idOf('epic', 1)
const OTHER_EPIC = idOf('epic', 2)
const R1 = idOf('revision', 1)
const R2 = idOf('revision', 2)
const R3 = idOf('revision', 3)
const RUN = idOf('run', 1)
const BUNDLE_1 = makeBundle([[1, 2]], [[1, 2]])
const BUNDLE_2 = makeBundle([[1, 2, 3]], [[1, 2]])
const BUNDLE_3 = makeBundle([[1, 2, 3, 4]], [[1, 2]])

function files(env: RepoEnv): { pointer: string; state: string; snapshot: (revisionId: string) => string } {
  const paths = ownedPaths(env.layout)
  return {
    pointer: paths.epicPointerFile(EPIC),
    state: paths.epicStateFile(EPIC),
    snapshot: (revisionId) => paths.snapshotFile(EPIC, revisionId)
  }
}

function outboxRow(env: RepoEnv, id: number): { state: string; attempts: number; last_error: string | null } | undefined {
  return env.db.get('SELECT state, attempts, last_error FROM outbox WHERE id = ?', id)
}

function revisionState(env: RepoEnv, revisionId: string): string | undefined {
  return env.db.get<{ state: string }>('SELECT state FROM plan_revisions WHERE id = ?', revisionId)?.state
}

function tempFiles(env: RepoEnv): string[] {
  return [...env.fs.files().keys()].filter((path) => path.includes('.tmp-'))
}

describe('flushOutbox snapshot saves', () => {
  it('writes the snapshot, state, and pointer, then completes the save', () => {
    const env = createRepoEnv()
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    const outcome = flush(env)
    expect(outcome).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [R1], failedRevisionIds: [] })
    const f = files(env)
    const snapshot = parseRecord(snapshotRecord, env.fs.get(f.snapshot(R1)) ?? '', 'snapshot')
    expect(snapshot).toMatchObject({ epicId: EPIC, revisionId: R1, number: 1, contentHash: contentHash(BUNDLE_1), bundle: BUNDLE_1 })
    const pointer = parseRecord(epicPointerRecord, env.fs.get(f.pointer) ?? '', 'pointer')
    expect(pointer).toEqual({
      format: 'darkmechanicus.epic-pointer',
      formatVersion: 1,
      epicId: EPIC,
      revisionId: R1,
      revisionNumber: 1,
      contentHash: contentHash(BUNDLE_1),
      generation: 1,
      updatedAt: T0
    })
    const state = parseRecord(epicStateRecord, env.fs.get(f.state) ?? '', 'state')
    expect(state.ticketStatuses).toEqual({ [tid(1)]: 'backlog', [tid(2)]: 'backlog' })
    expect(state.generation).toBe(1)
    expect(revisionState(env, R1)).toBe('saved')
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 0, last_error: null })
    expect(getMeta(env.db, 'last_flush_at')).toBe(T0)
  })

})

describe('flushOutbox record format', () => {
  it('writes key-sorted pretty JSON and records the exported hash and generation', () => {
    const env = createRepoEnv()
    saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    const f = files(env)
    for (const path of [f.pointer, f.state, f.snapshot(R1)]) {
      const text = env.fs.get(path) ?? ''
      expect(text).toBe(prettyJson(JSON.parse(text)))
    }
    const sync = env.db.get('SELECT exported_hash, imported_hash, generation, conflict FROM sync_state WHERE kind = ? AND entity_id = ?', 'epic', EPIC)
    expect(sync).toEqual({
      exported_hash: trackedEpicHash(env.fs.get(f.pointer) ?? '', env.fs.get(f.state) ?? ''),
      imported_hash: null,
      generation: 1,
      conflict: null
    })
  })

  it('keeps every snapshot across sequential saves and advances the pointer generation', () => {
    const env = createRepoEnv()
    saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    const first = env.fs.get(files(env).snapshot(R1))
    const outcome = saveRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    expect(outcome.savedRevisionIds).toEqual([R2])
    expect(env.fs.get(files(env).snapshot(R1))).toBe(first)
    const pointer = JSON.parse(env.fs.get(files(env).pointer) ?? '{}') as { revisionId: string; generation: number; revisionNumber: number }
    expect([pointer.revisionId, pointer.revisionNumber, pointer.generation]).toEqual([R2, 2, 2])
    expect(parseRecord(snapshotRecord, env.fs.get(files(env).snapshot(R2)) ?? '', 's').baseRevisionId).toBe(R1)
  })
})

describe('flushOutbox snapshot idempotency', () => {
  it('reuses an identical snapshot left by an interrupted flush without rewriting it', () => {
    const env = createRepoEnv()
    const reference = createRepoEnv()
    saveRevision(reference, { epicId: EPIC, revisionId: R1, number: 1 })
    const snapshotText = reference.fs.get(files(reference).snapshot(R1)) ?? ''
    env.fs.put(files(env).snapshot(R1), snapshotText)
    const outcome = saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    expect(outcome.savedRevisionIds).toEqual([R1])
    expect(env.fs.writes).not.toContain(resolve(files(env).snapshot(R1)))
    expect(env.fs.get(files(env).pointer)).toBe(reference.fs.get(files(reference).pointer))
  })

  it('fails closed when a snapshot with different content already exists', () => {
    const env = createRepoEnv()
    const other = createRepoEnv()
    saveRevision(other, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_2 })
    const foreign = other.fs.get(files(other).snapshot(R1)) ?? ''
    env.fs.put(files(env).snapshot(R1), foreign)
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    const outcome = flush(env)
    expect(outcome.failed).toBe(1)
    expect(outcome.failedRevisionIds).toEqual([R1])
    expect(outcome.errors[0]).toContain('already exists with different content')
    expect(env.fs.get(files(env).snapshot(R1))).toBe(foreign)
    expect(env.fs.get(files(env).pointer)).toBeUndefined()
    expect(revisionState(env, R1)).toBe('pending')
    expect(outboxRow(env, entry)?.state).toBe('pending')
  })
})

function seedSavedFirstRevision(): RepoEnv {
  const env = createRepoEnv()
  saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
  return env
}

/** A temp file staged for `name` (outside the write lock, under `local/staging/`), or a read-back of it. */
const staged = (name: string) => (path: string): boolean => path.includes(`${name}.tmp-`)

const BOUNDARIES: [string, FaultSpec][] = [
  ['snapshot staged write', { op: 'writeFile', match: staged(`${R2}.json`) }],
  ['snapshot fsync', { op: 'fsyncFile', match: staged(`${R2}.json`) }],
  ['snapshot verify', { op: 'readFile', match: staged(`${R2}.json`) }],
  ['export intent staged write', { op: 'writeFile', match: staged(`exports~${EPIC}.json`) }],
  ['export intent verify', { op: 'readFile', match: staged(`exports~${EPIC}.json`) }],
  ['state staged write', { op: 'writeFile', match: staged('state.json') }],
  ['state fsync', { op: 'fsyncFile', match: staged('state.json') }],
  ['state verify', { op: 'readFile', match: staged('state.json') }],
  ['pointer staged write', { op: 'writeFile', match: staged('current.json') }],
  ['pointer fsync', { op: 'fsyncFile', match: staged('current.json') }],
  ['pointer verify', { op: 'readFile', match: staged('current.json') }],
  ['snapshot rename', { op: 'rename', match: (path) => path.endsWith(`${R2}.json`) }],
  ['export intent rename', { op: 'rename', match: (path) => path.endsWith(join('exports', `${EPIC}.json`)) }],
  ['state rename', { op: 'rename', match: (path) => path.endsWith('state.json') }],
  ['pointer rename', { op: 'rename', match: (path) => path.endsWith('current.json') }]
]

function expectPendingAfterFault(env: RepoEnv, entry: number, before: { pointer?: string; snapshot?: string }, outcome: FlushOutcome): void {
  expect(outcome).toMatchObject({ flushed: 0, failed: 1, savedRevisionIds: [], failedRevisionIds: [R2] })
  expect(env.fs.get(files(env).pointer)).toBe(before.pointer)
  expect(env.fs.get(files(env).snapshot(R1))).toBe(before.snapshot)
  expect(revisionState(env, R2)).toBe('pending')
  expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: 1 })
  expect(outboxRow(env, entry)?.last_error).toMatch(/Injected|DB commit/)
  expect(tempFiles(env)).toEqual([])
}

describe('flushOutbox fault injection at every write boundary', () => {
  it.each(BOUNDARIES)('keeps the last good pointer and snapshot after a %s fault, then retries identically', (_label, fault) => {
    const env = seedSavedFirstRevision()
    const reference = seedSavedFirstRevision()
    saveRevision(reference, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const before = { pointer: env.fs.get(files(env).pointer), snapshot: env.fs.get(files(env).snapshot(R1)) }
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    env.fs.failOn(fault)
    expectPendingAfterFault(env, entry, before, flush(env))

    const retry = flush(env)
    expect(retry).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [R2], failedRevisionIds: [] })
    for (const path of [files(env).pointer, files(env).state, files(env).snapshot(R1), files(env).snapshot(R2)]) {
      expect(env.fs.get(path)).toBe(reference.fs.get(path))
    }
    expect(revisionState(env, R2)).toBe('saved')
  })

  it('keeps the last good pointer when the DB side of the save fails to commit', () => {
    const env = seedSavedFirstRevision()
    const before = { pointer: env.fs.get(files(env).pointer), snapshot: env.fs.get(files(env).snapshot(R1)) }
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    env.hook.failNext = true
    expectPendingAfterFault(env, entry, before, flush(env))
    expect(flush(env).savedRevisionIds).toEqual([R2])
    expect(JSON.parse(env.fs.get(files(env).pointer) ?? '{}')).toMatchObject({ revisionId: R2, generation: 2 })
  })

  it('drops a new snapshot that could not be verified so the retry writes it again', () => {
    const env = seedSavedFirstRevision()
    stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    env.fs.failOn({ op: 'readFile', match: staged(`${R2}.json`) })
    expect(flush(env).failedRevisionIds).toEqual([R2])
    expect(env.fs.get(files(env).snapshot(R2))).toBeUndefined()
    expect(flush(env).savedRevisionIds).toEqual([R2])
    expect(parseRecord(snapshotRecord, env.fs.get(files(env).snapshot(R2)) ?? '', 's').revisionId).toBe(R2)
  })

  it('replaces nothing when the pointer read-back fails, since it reads back the staged copy first', () => {
    const env = seedSavedFirstRevision()
    const before = trackedTexts(env)
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    env.fs.failOn({ op: 'readFile', match: staged('current.json') })
    expect(flush(env).failedRevisionIds).toEqual([R2])
    expect(trackedTexts(env)).toEqual(before)
    expect(env.fs.get(files(env).snapshot(R2))).toBeUndefined()
    expect(outboxRow(env, entry)?.state).toBe('pending')
    expect(revisionState(env, R2)).toBe('pending')
    expect(flush(env).savedRevisionIds).toEqual([R2])
    expect(JSON.parse(env.fs.get(files(env).pointer) ?? '{}')).toMatchObject({ revisionId: R2, generation: 2 })
  })
})

/** A `Db` whose first statement matching `match` fails, as a commit failing after its files were renamed into place. */
function failingStatement(db: Db, match: RegExp): Db {
  let armed = true
  return {
    path: db.path,
    get: db.get.bind(db),
    all: db.all.bind(db),
    exec: db.exec.bind(db),
    tx: db.tx.bind(db),
    inTransaction: db.inTransaction.bind(db),
    close: db.close.bind(db),
    run: (sql, ...params) => {
      if (armed && match.test(sql)) {
        armed = false
        throw new Error('Injected commit failure')
      }
      return db.run(sql, ...params)
    }
  }
}

/** The memory filesystem, running `then` once right after the first fsync of a path matching `match`. */
function afterFsync(fs: MemoryFs, match: (path: string) => boolean, then: () => void): MemoryFs {
  let pending = true
  const wrapped: MemoryFs = Object.create(fs) as MemoryFs
  wrapped.fsyncFile = (path) => {
    fs.fsyncFile(path)
    if (pending && match(path)) {
      pending = false
      then()
    }
  }
  return wrapped
}

describe('flushOutbox failures at the commit, after staging', () => {
  it('puts the replaced state and pointer back when the entry cannot be completed, then retries identically', () => {
    const env = seedSavedFirstRevision()
    const reference = seedSavedFirstRevision()
    saveRevision(reference, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const before = { pointer: env.fs.get(files(env).pointer), snapshot: env.fs.get(files(env).snapshot(R1)) }
    const state = env.fs.get(files(env).state)
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const db = failingStatement(env.db, /^UPDATE outbox SET state = 'done'/)
    expectPendingAfterFault(env, entry, before, flushOutbox({ ...env, db }, env.hook))
    expect(env.fs.get(files(env).state)).toBe(state)
    expect(flush(env)).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [R2], failedRevisionIds: [] })
    for (const path of [files(env).pointer, files(env).state, files(env).snapshot(R2)]) {
      expect(env.fs.get(path)).toBe(reference.fs.get(path))
    }
  })

  it('renames nothing when the DB side of the save fails at the commit, after the preview succeeded', () => {
    const env = seedSavedFirstRevision()
    const before = { pointer: env.fs.get(files(env).pointer), snapshot: env.fs.get(files(env).snapshot(R1)) }
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    let calls = 0
    const hook = {
      onSnapshotSaved(revisionId: string): void {
        calls += 1
        if (calls === 2) {
          throw new Error('Injected DB commit failure')
        }
        env.hook.onSnapshotSaved(revisionId)
      }
    }
    expectPendingAfterFault(env, entry, before, flushOutbox(env, hook))
    expect(calls).toBe(2)
    expect(env.fs.get(files(env).snapshot(R2))).toBeUndefined()
    expect(flush(env).savedRevisionIds).toEqual([R2])
  })
})

/** `db`, running `released` the moment a failing top-level write transaction has rolled back and released the lock. */
function onRelease(db: Db, released: () => void): Db {
  return {
    ...failingStatement(db, /^$/),
    tx: (fn, mode) => {
      if (db.inTransaction() || mode === 'read') {
        return db.tx(fn, mode)
      }
      try {
        return db.tx(fn, mode)
      } catch (error: unknown) {
        released()
        throw error
      }
    }
  }
}

describe('flushOutbox restores replaced files under the write lock', () => {
  it('puts the replaced files back before releasing the lock, so another connection exporting the entry next keeps its export', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dm-finalizer-restore-'))
    const base = createRepoEnv()
    base.db.close()
    const [dbA, dbB] = [createTestDb(join(dir, 'state.sqlite')), createTestDb(join(dir, 'state.sqlite'))]
    try {
      const env: RepoEnv = { ...base, db: dbA, hook: createSaveHook(dbA, base.clock) }
      const other: RepoEnv = { ...base, db: dbB, hook: createSaveHook(dbB, base.clock) }
      saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
      const before = trackedTexts(env)
      env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
      const entry = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
      // The pointer rename fails after state.json was replaced (an editor or antivirus holds current.json).
      env.fs.failOn({ op: 'rename', match: (path) => path.endsWith('current.json') })
      const seen: (string | undefined)[][] = []
      // The other connection flushes the same entry the moment this one's write transaction has ended.
      const db = onRelease(dbA, () => {
        seen.push(trackedTexts(env))
        expect(flush(other)).toMatchObject({ flushed: 1, failed: 0 })
      })
      expect(flushOutbox({ ...env, db }, env.hook)).toMatchObject({ flushed: 0, failed: 1 })
      // The lock was released only once the old state was back in place.
      expect(seen[0]).toEqual(before)
      const exported = trackedTexts(env)
      expect(JSON.parse(exported[1] ?? '{}')).toMatchObject({ ticketStatuses: { [tid(1)]: 'completed' } })
      const sync = dbA.get<{ exported_hash: string }>("SELECT exported_hash FROM sync_state WHERE kind = 'epic' AND entity_id = ?", EPIC)
      expect(sync?.exported_hash).toBe(trackedEpicHash(exported[0] ?? '', exported[1] ?? ''))
      expect(outboxRow(env, entry)).toMatchObject({ state: 'done', attempts: 0 })
      // The other connection's export stays this machine's own: the next change exports over it.
      env.db.run("UPDATE ticket_status SET status = 'in_progress' WHERE ticket_id = ?", tid(2))
      insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
      expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
      expect(tempFiles(env)).toEqual([])
    } finally {
      dbA.close()
      dbB.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('flushOutbox changes between staging and the commit', () => {
  it('refuses at the commit when tracked records it has not imported arrived while it staged, and replaces nothing', () => {
    const env = seedSavedFirstRevision()
    const other = seedSavedFirstRevision()
    saveRevision(other, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R3, number: 2, bundle: BUNDLE_3, baseRevisionId: R1 })
    // A pull lands between staging and the commit.
    const fs = afterFsync(env.fs, staged('current.json'), () => copyTracked(other, env))
    const outcome = flushOutbox({ ...env, fs }, env.hook)
    expect(outcome).toMatchObject({ flushed: 0, failed: 1, failedRevisionIds: [R3], errors: [expect.stringContaining(UNIMPORTED)] })
    expect(trackedTexts(env)).toEqual(trackedTexts(other))
    expect(env.fs.get(files(env).snapshot(R3))).toBeUndefined()
    expect(revisionState(env, R3)).toBe('pending')
    expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: 1 })
    expect(tempFiles(env)).toEqual([])
  })

  it('stages again when a newer change commits meanwhile, leaves no stale file, and exports the newer state in the same flush', () => {
    const env = seedSavedFirstRevision()
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    const entry = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    let newer = 0
    const renamed: string[] = []
    // Another process commits a newer change of the epic, and its own outbox entry, while this one stages.
    const fs = afterFsync(env.fs, staged('current.json'), () => {
      env.db.run("UPDATE ticket_status SET status = 'in_progress' WHERE ticket_id = ?", tid(2))
      newer = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    })
    const rename = fs.rename.bind(fs)
    fs.rename = (from, to) => {
      if (to.endsWith('state.json')) renamed.push(env.fs.get(from) ?? '')
      rename(from, to)
    }
    expect(flushOutbox({ ...env, fs }, env.hook)).toEqual({ flushed: 2, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    // The state staged before the change was never put in place.
    expect(renamed.map((text) => parseRecord(epicStateRecord, text, 'state').ticketStatuses[tid(2)])).toEqual(['in_progress', 'in_progress'])
    const state = parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state')
    expect([state.ticketStatuses[tid(1)], state.ticketStatuses[tid(2)]]).toEqual(['completed', 'in_progress'])
    expect([outboxRow(env, entry)?.state, outboxRow(env, newer)?.state]).toEqual(['done', 'done'])
    expect(tempFiles(env)).toEqual([])
  })
})

describe('flushOutbox re-stages a bounded number of times', () => {
  it('leaves the entry pending, without an error, when every re-stage is overtaken, and exports it on the next flush', () => {
    const env = seedSavedFirstRevision()
    const before = trackedTexts(env)
    const entry = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    const statuses = ['completed', 'in_progress', 'completed', 'in_progress']
    // A write lands after every staging round: the first stage and both re-stages (each stages state.json again).
    const wrapped: MemoryFs = Object.create(env.fs) as MemoryFs
    wrapped.fsyncFile = (path) => {
      env.fs.fsyncFile(path)
      const status = path.includes('state.json') ? statuses.shift() : undefined
      if (status !== undefined) env.db.run('UPDATE ticket_status SET status = ? WHERE ticket_id = ?', status, tid(1))
    }
    expect(flushOutbox({ ...env, fs: wrapped }, env.hook)).toMatchObject({ flushed: 0, failed: 0, errors: [] })
    expect(trackedTexts(env)).toEqual(before)
    expect(outboxRow(env, entry)).toEqual({ state: 'pending', attempts: 0, last_error: null })
    expect(tempFiles(env)).toEqual([])
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state').ticketStatuses[tid(1)]).toBe('completed')
  })
})

const SLOW_FSYNC_MS = 200

/** Records the order of transactions and file operations, and how long each write transaction held the lock. */
interface HoldLog {
  events: string[]
  holds: number[]
}

/** A test-local `Db` that logs each top-level transaction's BEGIN and END, and times write transactions. */
function recordingDb(db: Db, log: HoldLog): Db {
  return {
    path: db.path,
    get: db.get.bind(db),
    all: db.all.bind(db),
    run: db.run.bind(db),
    exec: db.exec.bind(db),
    inTransaction: db.inTransaction.bind(db),
    close: db.close.bind(db),
    tx: (fn, mode) => {
      if (db.inTransaction()) {
        return db.tx(fn, mode)
      }
      const kind = mode === 'read' ? 'read' : 'write'
      log.events.push(`BEGIN ${kind}`)
      const start = performance.now()
      try {
        return db.tx(fn, mode)
      } finally {
        if (kind === 'write') {
          log.holds.push(performance.now() - start)
        }
        log.events.push(`END ${kind}`)
      }
    }
  }
}

/** The memory filesystem with a slow fsync, logging each write, fsync, rename and read into `log`. */
function slowFs(fs: MemoryFs, log: HoldLog): MemoryFs {
  const wrapped: MemoryFs = Object.create(fs) as MemoryFs
  wrapped.writeFile = (path, data) => {
    log.events.push(`writeFile ${path}`)
    fs.writeFile(path, data)
  }
  wrapped.fsyncFile = (path) => {
    log.events.push(`fsyncFile ${path}`)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SLOW_FSYNC_MS)
    fs.fsyncFile(path)
  }
  wrapped.rename = (from, to) => {
    log.events.push(`rename ${to}`)
    fs.rename(from, to)
  }
  wrapped.readFile = (path) => {
    log.events.push(`readFile ${path}`)
    return fs.readFile(path)
  }
  return wrapped
}

/** The events inside each top-level write transaction. */
function writeSpans(events: string[]): string[][] {
  const spans: string[][] = []
  let current: string[] | null = null
  for (const event of events) {
    if (event === 'BEGIN write') {
      current = []
    } else if (event === 'END write') {
      spans.push(current ?? [])
      current = null
    } else {
      current?.push(event)
    }
  }
  return spans
}

describe('flushOutbox holds the write lock only to rename and record', () => {
  it('writes, fsyncs and reads back every file before BEGIN, and holds each write transaction for less than one fsync', () => {
    const env = seedSavedFirstRevision()
    stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const log: HoldLog = { events: [], holds: [] }
    const outcome = flushOutbox({ ...env, db: recordingDb(env.db, log), fs: slowFs(env.fs, log) }, env.hook)
    expect(outcome).toMatchObject({ flushed: 1, failed: 0, savedRevisionIds: [R2] })

    const spans = writeSpans(log.events)
    for (const span of spans) {
      // Only renames, and reads of the tracked records the commit checks again, happen while the lock is held.
      expect(span.filter((event) => !event.startsWith('rename ') && !(event.startsWith('readFile ') && !event.includes('.tmp-')))).toEqual([])
    }
    const commit = spans.at(-1) ?? []
    const renames = commit.filter((event) => event.startsWith('rename '))
    expect(renames).toEqual([
      `rename ${resolve(files(env).snapshot(R2))}`,
      `rename ${resolve(ownedPaths(env.layout).exportIntentFile(EPIC))}`,
      `rename ${resolve(files(env).state)}`,
      `rename ${resolve(files(env).pointer)}`
    ])
    const fsyncs = log.events.flatMap((event, index) => (event.startsWith('fsyncFile ') ? [index] : []))
    expect(fsyncs).toHaveLength(4)
    expect(Math.max(...fsyncs)).toBeLessThan(log.events.lastIndexOf('BEGIN write'))
    expect(log.events.filter((event) => event.startsWith('rename ')).length).toBe(renames.length)
    expect(Math.max(...log.holds)).toBeLessThan(SLOW_FSYNC_MS)
    expect(log.holds.reduce((sum, hold) => sum + hold, 0)).toBeLessThan(fsyncs.length * SLOW_FSYNC_MS)
  })
})

const THOUSAND = Array.from({ length: 1_000 }, (_unused, index) => index + 1)

/** A file database with the `Db` hold observer, a real save hook, and an epic whose 1,000-ticket plan R1 is saved. */
function observedThousandTicketEpic(dir: string, holds: TransactionHold[]): { env: RepoEnv; hooks: FinalizerHooks } {
  const db = openDatabase(join(dir, 'state.sqlite'), { synchronous: 'off', onTransaction: (hold) => holds.push(hold) })
  migrate(db)
  const base = createRepoEnv()
  base.db.close()
  const ctx = createTestCtx({ db, clock: base.clock })
  const hooks: FinalizerHooks = {
    onSnapshotSaved: (revisionId) => completeSavedRevision(ctx, revisionId),
    previewSavedRevision: (revisionId) => previewSavedRevision(ctx, revisionId)
  }
  const env: RepoEnv = { ...base, db, hook: createSaveHook(db, base.clock) }
  insertEpic(db, { id: EPIC })
  insertRevision(db, { id: R1, epicId: EPIC, number: 1, bundle: makeBundle([THOUSAND]), createdAt: base.clock.nowIso() })
  insertOutbox(db, { kind: 'snapshot', epicId: EPIC, revisionId: R1 })
  expect(flushOutbox(env, hooks)).toMatchObject({ flushed: 1, failed: 0, savedRevisionIds: [R1] })
  return { env, hooks }
}

describe('flushOutbox holds the write lock briefly for a 1,000-ticket epic save', () => {
  it('runs the save hook once, at a commit held for less than one fsync, with every fsync before BEGIN', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dm-finalizer-hold-'))
    const holds: TransactionHold[] = []
    const { env, hooks } = observedThousandTicketEpic(dir, holds)
    try {
      const bundle = makeBundle([THOUSAND], [], { rationale: 'Second revision' })
      insertRevision(env.db, { id: R2, epicId: EPIC, number: 2, bundle, baseRevisionId: R1, createdAt: env.clock.nowIso() })
      insertOutbox(env.db, { kind: 'snapshot', epicId: EPIC, revisionId: R2 })
      let saves = 0
      const counted: FinalizerHooks = { ...hooks, onSnapshotSaved: (revisionId) => { saves += 1; hooks.onSnapshotSaved(revisionId) } }
      const log: HoldLog = { events: [], holds: [] }
      holds.length = 0
      const outcome = tagTransactions('flush', () => flushOutbox({ ...env, db: recordingDb(env.db, log), fs: slowFs(env.fs, log) }, counted))
      expect(outcome).toMatchObject({ flushed: 1, failed: 0, savedRevisionIds: [R2] })
      expect(saves).toBe(1)
      const flushHolds = holds.filter((hold) => hold.tag === 'flush')
      // One commit: no preview transaction, no re-stage.
      expect(flushHolds.map((hold) => hold.outcome)).toEqual(['commit'])
      expect(Math.max(...flushHolds.map((hold) => hold.holdMs))).toBeLessThan(SLOW_FSYNC_MS)
      for (const span of writeSpans(log.events)) {
        expect(span.filter((event) => event.startsWith('fsyncFile ') || event.startsWith('writeFile ') || event.includes('.tmp-') && event.startsWith('readFile '))).toEqual([])
      }
      expect(log.events.filter((event) => event.startsWith('fsyncFile '))).toHaveLength(4)
    } finally {
      env.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

function nextAttemptAt(env: RepoEnv, id: number): string | null | undefined {
  return env.db.get<{ next_attempt_at: string | null }>('SELECT next_attempt_at FROM outbox WHERE id = ?', id)?.next_attempt_at
}

const scheduled = (env: RepoEnv): FlushOutcome => flushOutbox(env, env.hook, undefined, 'scheduled')

describe('flushOutbox backoff', () => {
  it('leaves a failed entry to a scheduled flush until its backoff passes, while an explicit flush retries it at once', () => {
    const { env, entry } = seedComment()
    env.fs.put(commentFile(env, C1), prettyJson({ ...buildCommentRecord(env.db, C1), body: 'Someone else wrote this' }))
    expect(flush(env).failed).toBe(1)
    expect(nextAttemptAt(env, entry)).toBe('2026-01-01T00:00:15.000Z')
    env.fs.remove(commentFile(env, C1))
    env.clock.advanceSeconds(5)
    expect(scheduled(env)).toEqual({ flushed: 0, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: 1, last_error: expect.stringContaining('already exists') })
    expect(flushOutbox(env, env.hook)).toMatchObject({ flushed: 1, failed: 0 })
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 1, last_error: null })
    expect(nextAttemptAt(env, entry)).toBeNull()
  })

  it('waits 15 s after a failure, doubling up to 5 min, and retries once the time has come', () => {
    const { env, entry } = seedComment()
    env.fs.put(commentFile(env, C1), prettyJson({ ...buildCommentRecord(env.db, C1), body: 'Someone else wrote this' }))
    const delays: number[] = []
    for (let failure = 1; failure <= 7; failure += 1) {
      const failedAt = env.clock.nowMs()
      expect(scheduled(env).failed).toBe(1)
      const delay = (Date.parse(nextAttemptAt(env, entry) ?? '') - failedAt) / 1000
      delays.push(delay)
      env.clock.advanceSeconds(delay - 1)
      expect(scheduled(env).failed).toBe(0)
      env.clock.advanceSeconds(1)
    }
    expect(delays).toEqual([15, 30, 60, 120, 240, 300, 300])
    expect(outboxRow(env, entry)).toMatchObject({ state: 'failed', attempts: 5 })
  })

  it('holds back later records of the same epic while an earlier entry waits out its backoff', () => {
    const env = createRepoEnv()
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    env.hook.failNext = true
    expect(flush(env).failed).toBe(1)
    const later = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    env.clock.advanceSeconds(5)
    expect(scheduled(env)).toMatchObject({ flushed: 0, failed: 0 })
    expect(outboxRow(env, later)?.state).toBe('pending')
    env.clock.advanceSeconds(10)
    expect(scheduled(env)).toMatchObject({ flushed: 2, failed: 0, savedRevisionIds: [R1] })
  })
})

describe('flushOutbox failure accounting', () => {
  it('counts attempts, keeps entries pending until the fifth failure, and still retries failed entries', () => {
    const env = createRepoEnv()
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      env.hook.failNext = true
      flush(env)
      expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: attempt, last_error: 'Injected DB commit failure' })
    }
    env.hook.failNext = true
    expect(flush(env).errors).toEqual([`snapshot ${R1}: Injected DB commit failure`])
    expect(outboxRow(env, entry)).toMatchObject({ state: 'failed', attempts: 5 })
    expect(flush(env).savedRevisionIds).toEqual([R1])
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 5, last_error: null })
  })

  it('keeps retrying a failed entry on every flush without counting past the maximum', () => {
    const env = createRepoEnv()
    const entry = stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      env.hook.failNext = true
      flush(env)
    }
    expect(outboxRow(env, entry)).toMatchObject({ state: 'failed', attempts: 5 })
    for (let retry = 1; retry <= 3; retry += 1) {
      env.hook.failNext = true
      expect(flush(env).errors).toEqual([`snapshot ${R1}: Injected DB commit failure`])
      expect(outboxRow(env, entry)).toMatchObject({ state: 'failed', attempts: 5, last_error: 'Injected DB commit failure' })
    }
    expect(flush(env).savedRevisionIds).toEqual([R1])
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 5, last_error: null })
  })

  it('skips later entries of a failed epic but continues with other epics', () => {
    const env = createRepoEnv()
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    const later = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    stageRevision(env, { epicId: OTHER_EPIC, revisionId: R2, number: 1 })
    env.fs.failOn({ op: 'writeFile', match: (path) => path.includes(EPIC) })
    const outcome = flush(env)
    expect(outcome).toMatchObject({ flushed: 1, failed: 1, savedRevisionIds: [R2], failedRevisionIds: [R1] })
    expect(outboxRow(env, later)).toMatchObject({ state: 'pending', attempts: 0 })
  })
})

function seedRun(env: RepoEnv): void {
  saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
  insertRun(env.db, { id: RUN, epicId: EPIC, revisionId: R1 })
}

describe('flushOutbox epic state and run history', () => {
  it('marks epic state of an unsaved epic done without writing anything', () => {
    const env = createRepoEnv()
    insertEpic(env.db, { id: EPIC })
    const entry = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    expect(outboxRow(env, entry)?.state).toBe('done')
    expect(env.fs.writes.filter((path) => path.endsWith('.json'))).toEqual([])
  })

  it('rewrites state and pointer for a saved epic with the next generation', () => {
    const env = createRepoEnv()
    saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    env.clock.advanceSeconds(60)
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    flush(env)
    const state = parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state')
    expect(state).toMatchObject({ generation: 2, updatedAt: '2026-01-01T00:01:00.000Z' })
    expect(state.ticketStatuses[tid(1)]).toBe('completed')
    expect(JSON.parse(env.fs.get(files(env).pointer) ?? '{}')).toMatchObject({ revisionId: R1, generation: 2 })
  })

  it('writes run history and tracks its hash and generation', () => {
    const env = createRepoEnv()
    seedRun(env)
    insertOutbox(env.db, { kind: 'run_history', epicId: EPIC, runId: RUN })
    expect(flush(env).flushed).toBe(1)
    const path = ownedPaths(env.layout).runHistoryFile(RUN)
    const text = env.fs.get(path) ?? ''
    expect(JSON.parse(text)).toMatchObject({ runId: RUN, epicId: EPIC, attempts: [] })
    expect(env.db.get('SELECT exported_hash, generation FROM sync_state WHERE kind = ? AND entity_id = ?', 'run', RUN)).toEqual({
      exported_hash: trackedRunHash(text),
      generation: 1
    })
    insertOutbox(env.db, { kind: 'run_history', runId: RUN })
    flush(env)
    expect(env.db.get<{ generation: number }>('SELECT generation FROM sync_state WHERE entity_id = ?', RUN)?.generation).toBe(2)
  })
})

/** This machine saved R1 and changed a ticket's status (waiting); the checkout now holds another machine's save of R2. */
function pulledOverLocalChange(): { env: RepoEnv; other: RepoEnv; entry: number } {
  const env = seedSavedFirstRevision()
  const other = seedSavedFirstRevision()
  saveRevision(other, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
  env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
  const entry = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
  copyTracked(other, env)
  return { env, other, entry }
}

function trackedTexts(env: RepoEnv): (string | undefined)[] {
  return [env.fs.get(files(env).pointer), env.fs.get(files(env).state)]
}

const UNIMPORTED = `Epic ${EPIC}'s tracked state and pointer hold records this machine has not imported`

describe('flushOutbox and tracked epic records this machine has not imported', () => {
  it('leaves a pulled revision in place under a local status change, and keeps refusing on every retry', () => {
    const { env, other, entry } = pulledOverLocalChange()
    const outcome = flush(env)
    expect(outcome).toMatchObject({ flushed: 0, failed: 1, errors: [expect.stringContaining(UNIMPORTED)] })
    expect(outcome.errors[0]).toContain('keep the tracked records or write local')
    expect(trackedTexts(env)).toEqual(trackedTexts(other))
    expect(JSON.parse(env.fs.get(files(env).pointer) ?? '{}')).toMatchObject({ revisionId: R2 })
    expect(flush(env).failed).toBe(1)
    expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: 2 })
    expect(trackedTexts(env)).toEqual(trackedTexts(other))
  })

  it('refuses a local save over them before writing its snapshot', () => {
    const env = seedSavedFirstRevision()
    const other = seedSavedFirstRevision()
    saveRevision(other, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    copyTracked(other, env)
    stageRevision(env, { epicId: EPIC, revisionId: R3, number: 2, bundle: BUNDLE_3, baseRevisionId: R1 })
    const outcome = flush(env)
    expect(outcome).toMatchObject({ failed: 1, failedRevisionIds: [R3], errors: [expect.stringContaining(UNIMPORTED)] })
    expect(env.fs.get(files(env).snapshot(R3))).toBeUndefined()
    expect(revisionState(env, R3)).toBe('pending')
    expect(trackedTexts(env)).toEqual(trackedTexts(other))
  })

  it('counts tracked files of an epic this database has no sync record for, and this machine never wrote, as not imported', () => {
    const env = seedSavedFirstRevision()
    env.db.run("DELETE FROM sync_state WHERE kind = 'epic'")
    const before = trackedTexts(env)
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toMatchObject({ failed: 1, errors: [expect.stringContaining(UNIMPORTED)] })
    expect(trackedTexts(env)).toEqual(before)
  })
})

describe('flushOutbox after a process died between replacing the files and committing', () => {
  it('takes its own uncommitted export for its own, then writes again', () => {
    const env = seedSavedFirstRevision()
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    // Files replaced, then the database rolls back as if the process died before the commit.
    expect(() =>
      env.db.tx(() => {
        flush(env)
        throw new Error('process died')
      })
    ).toThrow('process died')
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state').ticketStatuses[tid(1)]).toBe('completed')
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
  })

  it('takes its own half-written state, over the old pointer, for its own', () => {
    const env = seedSavedFirstRevision()
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    env.fs.failOn({ op: 'rename', match: (path) => path.endsWith('current.json') })
    // The restore of state.json fails too, so the new state stays over the old pointer.
    env.fs.failOn({ op: 'writeFile', nth: 2, match: (path) => path.includes('state.json.tmp-') })
    expect(flush(env).failed).toBe(1)
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state').ticketStatuses[tid(1)]).toBe('completed')
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
  })
})

/** The tracked records a later reconcile imported: another branch's (here, the given texts), synced as an import would. */
function importedFromElsewhere(env: RepoEnv, texts: (string | undefined)[]): void {
  const [pointer = '', state = ''] = texts
  env.fs.put(files(env).pointer, pointer)
  env.fs.put(files(env).state, state)
  const hash = trackedEpicHash(pointer, state)
  env.db.run("UPDATE sync_state SET exported_hash = ?, imported_hash = ?, generation = 1 WHERE kind = 'epic' AND entity_id = ?", hash, hash, EPIC)
}

describe('flushOutbox export intents cover only an export that has not committed', () => {
  it('spends the intent once the entry commits', () => {
    const env = seedSavedFirstRevision()
    expect(env.fs.get(ownedPaths(env.layout).exportIntentFile(EPIC))).toBeUndefined()
  })

  it('ignores an intent left by a committed export once the row moved on, and refuses to write over what was imported', () => {
    const env = seedSavedFirstRevision()
    const imported = trackedTexts(env)
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    // Committed inside an outer transaction, so the intent is not spent.
    env.db.tx(() => flush(env))
    const own = trackedTexts(env)
    expect(env.fs.get(ownedPaths(env.layout).exportIntentFile(EPIC))).toBeDefined()
    importedFromElsewhere(env, imported)
    env.fs.put(files(env).pointer, own[0] ?? '')
    env.fs.put(files(env).state, own[1] ?? '')
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toMatchObject({ failed: 1, errors: [expect.stringContaining(UNIMPORTED)] })
    expect(trackedTexts(env)).toEqual(own)
  })

  it('takes its own new pointer over the old state, left by a failed commit and a failed restore, for its own', () => {
    const env = seedSavedFirstRevision()
    const oldState = env.fs.get(files(env).state)
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    // The entry cannot be completed once both files were renamed into place; they are put back.
    const db = failingStatement(env.db, /^UPDATE outbox SET state = 'done'/)
    // The pointer's restore cannot write its temp file (the first such write is the staged copy); the state's restore succeeds.
    env.fs.failOn({ op: 'writeFile', nth: 2, match: (path) => path.includes('current.json.tmp-') })
    expect(flushOutbox({ ...env, db }, env.hook).failed).toBe(1)
    expect([JSON.parse(env.fs.get(files(env).pointer) ?? '{}').generation, env.fs.get(files(env).state)]).toEqual([2, oldState])
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state').ticketStatuses[tid(1)]).toBe('completed')
  })
})

describe('flushOutbox of tracked epic records this machine wrote or never had', () => {
  it('exports a state change over its own export, also once a checkout converted it to CRLF', () => {
    const env = seedSavedFirstRevision()
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state')).toMatchObject({ generation: 2 })

    for (const path of [files(env).pointer, files(env).state]) {
      env.fs.put(path, (env.fs.get(path) ?? '').replace(/\n/g, '\r\n'))
    }
    env.db.run("UPDATE ticket_status SET status = 'in_progress' WHERE ticket_id = ?", tid(2))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    const state = parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state')
    expect([state.generation, state.ticketStatuses[tid(2)]]).toEqual([3, 'in_progress'])
  })

  it('writes the records into a checkout that has none of them, as before', () => {
    const env = seedSavedFirstRevision()
    for (const path of [files(env).pointer, files(env).state]) {
      env.fs.remove(path)
    }
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    expect(JSON.parse(env.fs.get(files(env).pointer) ?? '{}')).toMatchObject({ revisionId: R1, generation: 2 })
  })

  it('puts the state back when the pointer cannot be replaced, so the retry does not take its own write for a foreign one', () => {
    const env = seedSavedFirstRevision()
    const before = trackedTexts(env)
    env.db.run("UPDATE ticket_status SET status = 'completed' WHERE ticket_id = ?", tid(1))
    insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    env.fs.failOn({ op: 'rename', match: (path) => path.endsWith('current.json') })
    expect(flush(env)).toMatchObject({ flushed: 0, failed: 1, errors: [expect.stringContaining('Injected rename fault')] })
    expect(trackedTexts(env)).toEqual(before)
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 0 })
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 'state').ticketStatuses[tid(1)]).toBe('completed')
  })

  it('removes a first state file again when its pointer cannot be written', () => {
    const env = createRepoEnv()
    env.fs.failOn({ op: 'writeFile', match: (path) => path.includes('current.json.tmp-') })
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    expect(flush(env).failedRevisionIds).toEqual([R1])
    expect(trackedTexts(env)).toEqual([undefined, undefined])
    expect(flush(env).savedRevisionIds).toEqual([R1])
  })
})

describe('flushOutbox ordering and concurrency', () => {
  it('blocks later entries of a failed run but not other runs', () => {
    const env = createRepoEnv()
    seedRun(env)
    const otherRun = idOf('run', 2)
    insertRun(env.db, { id: otherRun, epicId: EPIC, revisionId: R1, state: 'completed' })
    insertOutbox(env.db, { kind: 'run_history', runId: RUN })
    const later = insertOutbox(env.db, { kind: 'run_history', runId: RUN })
    const other = insertOutbox(env.db, { kind: 'run_history', runId: otherRun })
    env.fs.failOn({ op: 'writeFile', match: (path) => path.includes(RUN) })
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 1 })
    expect(outboxRow(env, later)?.attempts).toBe(0)
    expect(outboxRow(env, other)?.state).toBe('done')
  })

  it('skips an entry another process completed meanwhile and reports its revision as saved', () => {
    const env = createRepoEnv()
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    const second = stageRevision(env, { epicId: OTHER_EPIC, revisionId: R2, number: 1 })
    const hook = {
      onSnapshotSaved(revisionId: string): void {
        env.hook.onSnapshotSaved(revisionId)
        env.db.run("UPDATE outbox SET state = 'done' WHERE id = ?", second)
      }
    }
    const outcome = flushOutbox(env, hook)
    expect(outcome).toMatchObject({ flushed: 1, failed: 0, savedRevisionIds: [R1, R2] })
    expect(env.fs.get(ownedPaths(env.layout).epicPointerFile(OTHER_EPIC))).toBeUndefined()
  })
})

describe('flushOutbox orphaned staging temps', () => {
  it("removes the temps of a process that died before its commit, and keeps a live process's", () => {
    const env = seedSavedFirstRevision()
    const staging = join(env.layout.localDir, 'staging')
    // Process ids are multiples of 4 on Windows and at most 2^22 on Linux, so this one is never running.
    const dead = join(staging, `7-1-epics~state.json.tmp-${2 ** 31 - 1}`)
    const live = join(staging, `8-1-epics~state.json.tmp-${process.pid}`)
    env.fs.put(dead, 'left by a crash')
    env.fs.put(live, 'staged by a running process')
    expect(flush(env)).toMatchObject({ flushed: 0, failed: 0 })
    expect([env.fs.get(dead), env.fs.get(live)]).toEqual([undefined, 'staged by a running process'])
  })

  it('keeps a file under staging that no process named, and a later flush checks the folder again', () => {
    const env = seedSavedFirstRevision()
    const stray = join(env.layout.localDir, 'staging', 'notes.txt')
    env.fs.put(stray, 'not a temp')
    expect(flush(env)).toMatchObject({ flushed: 0, failed: 0 })
    expect(flush(env)).toMatchObject({ flushed: 0, failed: 0 })
    expect(env.fs.get(stray)).toBe('not a temp')
  })

  it('flushes only the kinds a scoped flush names, leaving the rest of the epic pending', () => {
    const env = createRepoEnv()
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    expect(flushOutbox(env, env.hook, { epicId: EPIC, kinds: ['comment'] })).toMatchObject({ flushed: 0, failed: 0 })
    expect(flush(env)).toMatchObject({ failed: 0 })
  })
})

describe('flushOutbox path safety', () => {
  it('refuses to write through a linked epics directory', () => {
    const env = createRepoEnv()
    env.fs.put(resolve('/outside/keep.txt'), 'x')
    env.fs.symlink(env.layout.epicsDir, resolve('/outside'))
    const outcome = saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1 })
    expect(outcome.failed).toBe(1)
    expect(outcome.errors[0]).toContain('symbolic links and junctions are not allowed')
    expect(env.fs.writes.filter((path) => path.startsWith(resolve('/outside')))).toEqual([])
    expect([...env.fs.files().keys()].filter((path) => path.startsWith(resolve('/outside')))).toEqual([resolve('/outside/keep.txt')])
  })

  it('writes a file atomically and verifies it by reading it back', () => {
    const env = createRepoEnv()
    const target = join(env.layout.profilesDir, 'default.json')
    writeFileSafely(env, target, '{"a":1}\n')
    expect(env.fs.get(target)).toBe('{"a":1}\n')
    expect(tempFiles(env)).toEqual([])
    const verify = (): void => {
      throw new Error('mismatch')
    }
    expect(() => writeFileSafely(env, target, '{"a":2}\n', verify)).toThrow('mismatch')
  })

  it('writes ticket statuses recorded before the save into the exported state', () => {
    const env = createRepoEnv()
    insertEpic(env.db, { id: EPIC })
    insertTicketStatus(env.db, { ticketId: tid(1), epicId: EPIC, status: 'in_progress' })
    insertRevision(env.db, { id: R1, epicId: EPIC, number: 1, bundle: BUNDLE_1 })
    insertOutbox(env.db, { kind: 'snapshot', epicId: EPIC, revisionId: R1 })
    flush(env)
    expect(parseRecord(epicStateRecord, env.fs.get(files(env).state) ?? '', 's').ticketStatuses[tid(1)]).toBe('in_progress')
  })
})

const C1 = idOf('comment', 1)
const C2 = idOf('comment', 2)

function commentFile(env: RepoEnv, commentId: string, epicId = EPIC): string {
  return ownedPaths(env.layout).commentFile(epicId, commentId)
}

/** A saved epic with comment C1 on ticket 1 and its queued export. */
function seedComment(): { env: RepoEnv; entry: number } {
  const env = seedSavedFirstRevision()
  insertComment(env.db, { id: C1, epicId: EPIC, ticketId: tid(1), body: 'Blocked on **DM-2**' })
  return { env, entry: insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 }) }
}

function commentSync(env: RepoEnv, commentId: string): unknown {
  return env.db.get('SELECT exported_hash, imported_hash, generation, conflict FROM sync_state WHERE kind = ? AND entity_id = ?', 'comment', commentId)
}

describe('flushOutbox comment exports', () => {
  it('writes each comment of a saved epic to its own file and records the exported hash', () => {
    const { env, entry } = seedComment()
    expect(flush(env)).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    const text = env.fs.get(commentFile(env, C1)) ?? ''
    expect(text).toBe(prettyJson(buildCommentRecord(env.db, C1)))
    expect(JSON.parse(text)).toMatchObject({ format: 'darkmechanicus.comment', id: C1, epicId: EPIC, ticketId: tid(1), body: 'Blocked on **DM-2**' })
    expect(commentSync(env, C1)).toEqual({ exported_hash: trackedCommentHash(text), imported_hash: null, generation: 1, conflict: null })
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 0, last_error: null })
  })

  it('keeps an identical file left by an interrupted flush without rewriting it', () => {
    const { env } = seedComment()
    const existing = prettyJson(buildCommentRecord(env.db, C1)).replace(/\n/g, '\r\n')
    env.fs.put(commentFile(env, C1), existing)
    expect(flush(env).flushed).toBe(1)
    expect(env.fs.writes).not.toContain(resolve(commentFile(env, C1)))
    expect(env.fs.get(commentFile(env, C1))).toBe(existing)
    expect(commentSync(env, C1)).toMatchObject({ exported_hash: trackedCommentHash(existing) })
  })

  it('fails closed when the file already holds a different comment', () => {
    const { env, entry } = seedComment()
    const foreign = prettyJson({ ...buildCommentRecord(env.db, C1), body: 'Someone else wrote this' })
    env.fs.put(commentFile(env, C1), foreign)
    const outcome = flush(env)
    const shown = `.darkmechanicus/epics/${EPIC}/comments/${C1}.json`
    expect(outcome).toEqual({
      flushed: 0,
      failed: 1,
      errors: [`comment ${C1}: ${shown} already exists with different content; comments are never rewritten.`],
      savedRevisionIds: [],
      failedRevisionIds: []
    })
    expect(env.fs.get(commentFile(env, C1))).toBe(foreign)
    expect(outboxRow(env, entry)).toMatchObject({ state: 'pending', attempts: 1 })
    expect(commentSync(env, C1)).toBeUndefined()
  })

})

describe('flushOutbox comment export failures', () => {
  it('refuses to export a comment of an epic that has never been saved', () => {
    const env = createRepoEnv()
    insertEpic(env.db, { id: EPIC })
    insertComment(env.db, { id: C1, epicId: EPIC })
    insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 })
    expect(flush(env).errors).toEqual([`comment ${C1}: Comment ${C1} belongs to epic ${EPIC}, which has no saved plan to export it with yet.`])
    expect(env.fs.writes.filter((path) => path.endsWith('.json'))).toEqual([])
  })

  it('drops a new comment file that could not be verified so the retry writes it again', () => {
    const { env, entry } = seedComment()
    env.fs.failOn({ op: 'readFile', match: staged(`${C1}.json`) })
    expect(flush(env).failed).toBe(1)
    expect(env.fs.get(commentFile(env, C1))).toBeUndefined()
    expect(tempFiles(env)).toEqual([])
    expect(flush(env).flushed).toBe(1)
    expect(outboxRow(env, entry)).toMatchObject({ state: 'done', attempts: 1 })
  })
})

/** The same database on a checkout of another branch, whose `.darkmechanicus/` has none of EPIC's records. */
function otherCheckout(env: RepoEnv): RepoEnv {
  const branch: RepoEnv = { ...env, fs: createMemoryFs() }
  branch.fs.mkdirp(env.layout.dmDir)
  return branch
}

/** EPIC's own records come back into `branch`, as checking out the epic's branch again would bring them. */
function restoreEpic(from: RepoEnv, branch: RepoEnv): void {
  const dir = ownedPaths(from.layout).epicDir(EPIC)
  for (const [path, text] of from.fs.files()) {
    if (isWithin(dir, path)) {
      branch.fs.put(path, text)
    }
  }
}

/** EPIC saved on its branch; on another checkout that has only OTHER_EPIC, comments of both are queued. */
function seedCommentsOffBranch(): { env: RepoEnv; branch: RepoEnv; held: number; other: number } {
  const env = seedSavedFirstRevision()
  const branch = otherCheckout(env)
  saveRevision(branch, { epicId: OTHER_EPIC, revisionId: R2, number: 1 })
  insertComment(env.db, { id: C1, epicId: EPIC })
  insertComment(env.db, { id: C2, epicId: OTHER_EPIC })
  const held = insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 })
  const other = insertOutbox(env.db, { kind: 'comment', epicId: OTHER_EPIC, entityId: C2 })
  return { env, branch, held, other }
}

const OFF_BRANCH = `Comment ${C1} is not exported: the records of epic ${EPIC} are not in this checkout. It is exported once they are, for example after checking out the epic's branch.`

describe('flushOutbox comments of an epic outside the checkout', () => {
  it('holds the comment without writing into the epic folder, and still exports other entries', () => {
    const { env, branch, held, other } = seedCommentsOffBranch()
    expect(flush(branch)).toEqual({ flushed: 1, failed: 1, errors: [`comment ${C1}: ${OFF_BRANCH}`], savedRevisionIds: [], failedRevisionIds: [] })
    expect(branch.fs.exists(ownedPaths(env.layout).epicDir(EPIC))).toBe(false)
    expect(outboxRow(env, held)).toEqual({ state: 'pending', attempts: 1, last_error: OFF_BRANCH })
    expect(outboxRow(env, other)).toEqual({ state: 'done', attempts: 0, last_error: null })
    expect(branch.fs.get(commentFile(env, C2, OTHER_EPIC))).toBe(prettyJson(buildCommentRecord(env.db, C2)))
    expect(commentSync(env, C1)).toBeUndefined()
  })

  it('exports the held comment once the epic records are back in the checkout', () => {
    const { env, branch, held } = seedCommentsOffBranch()
    flush(branch)
    restoreEpic(env, branch)
    expect(flush(branch)).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    expect(outboxRow(env, held)).toEqual({ state: 'done', attempts: 1, last_error: null })
    expect(branch.fs.get(commentFile(env, C1))).toBe(prettyJson(buildCommentRecord(env.db, C1)))
  })
})

describe('flushOutbox comment ordering', () => {
  it('never lets a failing comment hold back its epic or other comments', () => {
    const { env } = seedComment()
    env.fs.put(commentFile(env, C1), prettyJson({ ...buildCommentRecord(env.db, C1), body: 'different' }))
    const retry = insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 })
    const state = insertOutbox(env.db, { kind: 'epic_state', epicId: EPIC })
    insertComment(env.db, { id: C2, epicId: EPIC })
    const other = insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C2 })
    expect(flush(env)).toMatchObject({ flushed: 2, failed: 1 })
    expect(outboxRow(env, retry)).toEqual({ state: 'pending', attempts: 0, last_error: null })
    expect(outboxRow(env, state)?.state).toBe('done')
    expect(outboxRow(env, other)?.state).toBe('done')
  })

  it('exports comments while an earlier save of their epic keeps failing', () => {
    const { env, entry } = seedComment()
    env.db.run('DELETE FROM outbox WHERE id = ?', entry)
    stageRevision(env, { epicId: EPIC, revisionId: R2, number: 2, bundle: BUNDLE_2, baseRevisionId: R1 })
    const comment = insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 })
    env.fs.failOn({ op: 'writeFile', match: (path) => path.includes(`${R2}.json.tmp-`) })
    expect(flush(env)).toMatchObject({ flushed: 1, failed: 1, failedRevisionIds: [R2] })
    expect(outboxRow(env, comment)?.state).toBe('done')
  })
})

describe('flushOutbox passes', () => {
  it('flushes entries queued while flushing, such as comments released by a first save', () => {
    const env = createRepoEnv()
    stageRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    insertComment(env.db, { id: C1, epicId: EPIC })
    const hook = {
      onSnapshotSaved(revisionId: string): void {
        env.hook.onSnapshotSaved(revisionId)
        insertOutbox(env.db, { kind: 'comment', epicId: EPIC, entityId: C1 })
      }
    }
    expect(flushOutbox(env, hook)).toEqual({ flushed: 2, failed: 0, errors: [], savedRevisionIds: [R1], failedRevisionIds: [] })
    expect(parseRecord(snapshotRecord, env.fs.get(files(env).snapshot(R1)) ?? '', 's').revisionId).toBe(R1)
    expect(JSON.parse(env.fs.get(commentFile(env, C1)) ?? '{}')).toMatchObject({ id: C1, epicId: EPIC })
  })

  it('stops after three passes, leaving entries queued by the third for the next flush', () => {
    const env = createRepoEnv()
    const revisions = [1, 2, 3, 4].map((n) => idOf('revision', n))
    const epics = [1, 2, 3, 4].map((n) => idOf('epic', n))
    revisions.forEach((revisionId, index) => {
      insertEpic(env.db, { id: epics[index] ?? '' })
      insertRevision(env.db, { id: revisionId, epicId: epics[index] ?? '', number: 1, bundle: BUNDLE_1 })
    })
    insertOutbox(env.db, { kind: 'snapshot', epicId: epics[0], revisionId: revisions[0] })
    const hook = {
      onSnapshotSaved(revisionId: string): void {
        env.hook.onSnapshotSaved(revisionId)
        const next = revisions.indexOf(revisionId) + 1
        insertOutbox(env.db, { kind: 'snapshot', epicId: epics[next], revisionId: revisions[next] })
      }
    }
    expect(flushOutbox(env, hook).savedRevisionIds).toEqual(revisions.slice(0, 3))
    expect(revisionState(env, revisions[3] ?? '')).toBe('pending')
    expect(env.db.all("SELECT revision_id FROM outbox WHERE state = 'pending'")).toEqual([{ revision_id: revisions[3] }])
  })
})

function profileFile(env: RepoEnv, name: string): string {
  return ownedPaths(env.layout).profileFile(name)
}

function queueProfile(env: RepoEnv, name: string): number {
  return insertOutbox(env.db, { kind: 'profile', entityId: name })
}

describe('flushOutbox profile exports', () => {
  it('writes profiles/<name>.json as a pretty record and records its export hash', () => {
    const env = createRepoEnv()
    insertProfile(env.db, { name: 'deep-review', description: 'Careful review', revision: 3 })
    const entry = queueProfile(env, 'deep-review')
    expect(flush(env)).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [], failedRevisionIds: [] })
    const text = env.fs.get(profileFile(env, 'deep-review')) ?? ''
    expect(text).toBe(prettyJson(parseRecord(profileRecord, text, 'profile')))
    expect(parseRecord(profileRecord, text, 'profile')).toMatchObject({ format: 'darkmechanicus.profile', name: 'deep-review', description: 'Careful review' })
    expect(env.db.all('SELECT kind, entity_id, exported_hash, generation, imported_hash, conflict FROM sync_state')).toEqual([
      { kind: 'profile', entity_id: 'deep-review', exported_hash: trackedProfileHash(text), generation: 1, imported_hash: null, conflict: null }
    ])
    expect(outboxRow(env, entry)).toEqual({ state: 'done', attempts: 0, last_error: null })
    queueProfile(env, 'deep-review')
    flush(env)
    expect(env.db.get('SELECT generation FROM sync_state WHERE kind = ?', 'profile')).toEqual({ generation: 2 })
  })

  it('fails an entry that names no profile, or a profile that does not exist', () => {
    const env = createRepoEnv()
    const nameless = insertOutbox(env.db, { kind: 'profile' })
    const missing = queueProfile(env, 'ghost')
    const outcome = flush(env)
    expect(outcome.errors).toEqual([`profile ${nameless}: Outbox entry has no entity id.`, 'profile ghost: Profile ghost does not exist.'])
    expect([outboxRow(env, nameless)?.state, outboxRow(env, missing)?.last_error]).toEqual(['pending', 'Profile ghost does not exist.'])
  })
})

describe('flushOutbox profile failures', () => {
  it('holds later writes of a profile whose earlier write failed, but not other profiles', () => {
    const env = createRepoEnv()
    insertProfile(env.db, { name: 'deep-review' })
    insertProfile(env.db, { name: 'ui' })
    const first = queueProfile(env, 'deep-review')
    const other = queueProfile(env, 'ui')
    env.db.run("UPDATE outbox SET state = 'done' WHERE id = ?", first)
    const failing = queueProfile(env, 'deep-review')
    const later = insertOutbox(env.db, { kind: 'profile', entityId: 'deep-review', state: 'failed', attempts: 1 })
    env.fs.failOn({ op: 'rename', match: (path) => path.endsWith('deep-review.json') })
    const outcome = flush(env)
    expect([outcome.flushed, outcome.failed]).toEqual([1, 1])
    expect(outcome.errors[0]).toMatch(/^profile deep-review: Injected rename fault/)
    expect([outboxRow(env, failing)?.attempts, outboxRow(env, later)?.attempts, outboxRow(env, other)?.state]).toEqual([1, 1, 'done'])
    expect(env.fs.get(profileFile(env, 'deep-review'))).toBeUndefined()
  })

  it('refuses to write through a linked profiles directory', () => {
    const env = createRepoEnv()
    insertProfile(env.db, { name: 'deep-review' })
    queueProfile(env, 'deep-review')
    env.fs.put(resolve('/outside/keep.txt'), 'x')
    env.fs.symlink(env.layout.profilesDir, resolve('/outside'))
    const outcome = flush(env)
    expect(outcome.errors[0]).toContain('symbolic links and junctions are not allowed')
    expect(env.fs.writes.filter((path) => path.startsWith(resolve('/outside')))).toEqual([])
    expect([...env.fs.files().keys()].filter((path) => path.startsWith(resolve('/outside')))).toEqual([resolve('/outside/keep.txt')])
  })
})

describe('flushOutbox for a database-only project', () => {
  it('completes a save without writing a snapshot, state or pointer file', () => {
    const env = createRepoEnv({ mode: 'db' })
    const outcome = saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    expect(outcome).toEqual({ flushed: 1, failed: 0, errors: [], savedRevisionIds: [R1], failedRevisionIds: [] })
    expect(revisionState(env, R1)).toBe('saved')
    expect([...env.fs.files().keys()]).toEqual([])
  })

  it('writes the files for a repository-backed project, so the mode alone decides', () => {
    const env = createRepoEnv()
    saveRevision(env, { epicId: EPIC, revisionId: R1, number: 1, bundle: BUNDLE_1 })
    const f = files(env)
    expect(env.fs.get(f.snapshot(R1))).toBeDefined()
    expect(env.fs.get(f.pointer)).toBeDefined()
    expect(env.fs.get(f.state)).toBeDefined()
  })
})
