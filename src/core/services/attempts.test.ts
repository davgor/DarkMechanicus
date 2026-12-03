import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PlanBundle, TicketContent } from '../../shared/domain/bundle'
import type { EventView, GameDetection, GamedevProjectView } from '../../shared/domain/views'
import { makeBundle, sid, tid } from '../../test/bundles'
import { pngBytes } from '../../test/images'
import {
  attemptRow,
  bundleWith,
  claim,
  claimOrReplay,
  clearOutbox,
  completeTicket,
  domainError,
  errorCode,
  eventKinds,
  hostCatalog,
  hostModel,
  lastEventPayload,
  openAttemptIds,
  pendingOutbox,
  seedDeliveryCheck,
  startedRun,
  submitClaim,
  tempDatabasePath,
  ticketStatus
} from '../../test/execution'
import { createStubGit } from '../../test/repoEnv'
import { insertComment } from '../../test/repoFixtures'
import { createSequentialIds, createTestClock, createTestCtx, createTestDb, type TestCtx, withRole } from '../../test/testContext'
import { contentHash } from '../canonical'
import type { Ctx } from '../context'
import { openDatabase } from '../db/database'
import { DomainError } from '../errors'
import { buildRunHistoryRecord, buildSnapshotRecord } from '../repo/portable'
import { claimAttachments, createStagedAttachment, getAttachment } from './attachments'
import { acceptAttempt, claimedAttemptOf, failAttempt, heartbeatAttempt, reconcileAttempt, submitAttempt } from './attempts'
import { listEvents, MAX_EVENT_PAGE } from './events'
import { attemptView, listAttempts } from './execution'
import { registerHost } from './hosts'
import { pauseRun } from './runs'

describe('claimTicket — a successful claim', () => {
  it('creates a claimed work attempt with a lease and moves the ticket to in progress', () => {
    const ctx = createTestCtx()
    const { runId, revisionId, epicId, bundle } = startedRun(ctx)
    clearOutbox(ctx)
    const { attempt } = claim(ctx, runId, 1, { worker: { label: 'impl-1', rationale: 'small change' } })
    expect(attempt).toMatchObject({
      runId,
      ticketId: tid(1),
      number: 1,
      fencingToken: 1,
      kind: 'work',
      state: 'claimed',
      revisionId,
      ticketContentHash: contentHash(bundle.tickets[0]),
      leaseExpiresAt: '2026-01-01T01:00:00.000Z',
      decidedAt: null,
      worker: { sessionId: ctx.session.id, label: 'impl-1', modelId: null, hostId: null, catalogRevision: null, rationale: 'small change' }
    })
    expect(ticketStatus(ctx, tid(1))).toEqual({ status: 'in_progress', revision: 2 })
    expect(eventKinds(ctx, 'attempt.')).toEqual(['attempt.claimed'])
    expect(pendingOutbox(ctx)).toEqual([`epic_state:${epicId}:`, `run_history:${epicId}:${runId}`])
  })

  it('returns a bounded execution packet for the worker', () => {
    const ctx = createTestCtx()
    const { runId, revisionId, epicId, bundle } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 2)
    expect(packet).toMatchObject({
      runId,
      attemptId: attempt.id,
      claimToken: `${attempt.id}.secret-1`,
      fencingToken: 1,
      leaseExpiresAt: '2026-01-01T01:00:00.000Z',
      heartbeatIntervalSeconds: 1200,
      epic: { id: epicId, title: 'Test epic', branch: { repository: null, name: 'main', startCommit: '0123456789abcdef0123456789abcdef01234567' } },
      revisionId,
      sprint: { id: sid(1), ordinal: 1, goal: 'Sprint 1 goal' },
      ticket: bundle.tickets[1],
      ticketContentHash: contentHash(bundle.tickets[1]),
      predecessors: [],
      reporting: { heartbeatTool: 'heartbeat_attempt', submitTool: 'submit_attempt', failTool: 'fail_attempt' }
    })
    expect(packet.reporting.instructions).toContain('submit_attempt')
  })
})

describe('claimTicket — heartbeat interval', () => {
  it('derives the heartbeat interval from the lease, never below ten seconds', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2, 3]]) })
    expect(claim(ctx, runId, 1, { leaseSeconds: 60 }).packet.heartbeatIntervalSeconds).toBe(20)
    expect(claim(ctx, runId, 2, { leaseSeconds: 35 }).packet.heartbeatIntervalSeconds).toBe(11)
    expect(claim(ctx, runId, 3, { leaseSeconds: 24 }).packet.heartbeatIntervalSeconds).toBe(10)
  })
})

describe('claimTicket — predecessor outputs', () => {
  it('hands the worker every prerequisite’s accepted outputs', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2, 3]], [[1, 3], [2, 3]]) })
    const first = { summary: 'schema', artifacts: [], commits: ['aaa1111'], changedFiles: ['db.ts'], branch: 'epic/x' }
    completeTicket(ctx, runId, 1, first)
    completeTicket(ctx, runId, 2, { summary: 'api' })
    expect(claim(ctx, runId, 3).packet.predecessors).toEqual([
      { ticketId: tid(1), key: 'DM-1', title: 'Ticket 1', outputs: first },
      {
        ticketId: tid(2),
        key: 'DM-2',
        title: 'Ticket 2',
        outputs: { summary: 'api', artifacts: [], commits: [], changedFiles: [], branch: null }
      }
    ])
  })
})

describe('claimTicket — readiness rejections', () => {
  it('rejects tickets that are claimed, submitted, or accepted', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2, 3]]) })
    claim(ctx, runId, 1)
    submitClaim(ctx, claim(ctx, runId, 2))
    completeTicket(ctx, runId, 3)
    expect([1, 2, 3].map((n) => errorCode(() => claim(ctx, runId, n)))).toEqual(['already_claimed', 'already_claimed', 'conflict'])
  })

  it('rejects tickets with unmet prerequisites or in another sprint, with their blockers', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2], [3]], [[1, 2]]) })
    const waiting = domainError(() => claim(ctx, runId, 2))
    expect([waiting.code, waiting.message]).toEqual(['unmet_prerequisite', 'DM-2 is waiting for its prerequisites to be accepted.'])
    expect(waiting.details).toEqual({
      ticketId: tid(2),
      state: 'waiting',
      blockers: [{ kind: 'prerequisite', ticketId: tid(1), key: 'DM-1', state: 'ready' }]
    })
    expect(errorCode(() => claim(ctx, runId, 3))).toBe('unmet_prerequisite')
    expect(errorCode(() => claim(ctx, runId, 99))).toBe('not_found')
  })

  it('rejects a ticket blocked by a failed prerequisite and a failed ticket', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: bundleWith([[1, 2]], [[1, 2]], { retryLimit: 1 }) })
    failAttempt(ctx, { attemptId: claim(ctx, runId, 1).attempt.id, failure: { reason: 'broken' } })
    expect([1, 2].map((n) => errorCode(() => claim(ctx, runId, n)))).toEqual(['retry_limit_reached', 'unmet_prerequisite'])
  })

  it('requires reconciliation after a lease expired', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    claim(ctx, runId, 1, { leaseSeconds: 60 })
    ctx.clock.advanceSeconds(61)
    expect(errorCode(() => claim(ctx, runId, 1))).toBe('needs_reconciliation')
  })

  it('rejects a claim beyond the concurrency cap', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: bundleWith([[1, 2]], [], { maxConcurrency: 1 }) })
    claim(ctx, runId, 1)
    const error = domainError(() => claim(ctx, runId, 2))
    expect([error.code, error.details]).toEqual(['capacity_exceeded', { ticketId: tid(2), limit: 1 }])
  })
})

describe('claimTicket — the delivery hold', () => {
  it("refuses a ticket held by the previous sprint's unverified delivery, naming record_delivery, until a check passes", () => {
    const ctx = createTestCtx()
    const bundle = makeBundle([[1], [2]])
    bundle.sprints[0] = { ...bundle.sprints[0], delivery: { target: 'main', release: true, verifyInstalled: false } }
    const { runId } = startedRun(ctx, { bundle })
    completeTicket(ctx, runId, 1)
    ctx.db.run('UPDATE runs SET active_sprint_id = ? WHERE id = ?', sid(2), runId)
    const held = domainError(() => claim(ctx, runId, 2))
    expect([held.code, held.message]).toEqual([
      'unmet_prerequisite',
      "DM-2 is waiting for its prerequisites to be accepted. Sprint 1's delivery is not verified yet: record a passing check with record_delivery, or the person waives it in the desktop app."
    ])
    expect(held.details).toEqual({
      ticketId: tid(2),
      state: 'waiting',
      blockers: [{ kind: 'delivery_pending', sprintId: sid(1), ordinal: 1 }]
    })
    seedDeliveryCheck(ctx, runId, { number: 1, sprint: 1, kind: 'check', passed: false })
    expect(domainError(() => claim(ctx, runId, 2)).message).toContain('record_delivery')
    seedDeliveryCheck(ctx, runId, { number: 2, sprint: 1, kind: 'check', passed: true })
    expect(claim(ctx, runId, 2).attempt).toMatchObject({ ticketId: tid(2), state: 'claimed' })
  })
})

describe('claimTicket — run and session checks', () => {
  it('requires a running run owned by this machine', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    pauseRun(ctx, { runId })
    const paused = domainError(() => claim(ctx, runId, 1))
    expect([paused.code, paused.message]).toEqual(['run_not_active', 'The run is paused; tickets can only be claimed while it is running.'])
    ctx.db.run("UPDATE runs SET state = 'running', owner_machine_id = 'mc_other' WHERE id = ?", runId)
    expect(errorCode(() => claim(ctx, runId, 1))).toBe('run_not_owned')
  })

  it('is refused to workers and after a branch change', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    expect(errorCode(() => claim(withRole(ctx, 'worker'), runId, 1))).toBe('unauthorized')
    const moved = { ...ctx, assertBranch: (): void => { throw new DomainError('branch_changed', 'moved') } }
    expect(errorCode(() => claim(moved, runId, 1))).toBe('branch_changed')
    expect(openAttemptIds(ctx, runId)).toEqual([])
  })
})

describe('claimTicket — competing claims', () => {
  it('lets exactly one of two connections to the same database claim a ticket', () => {
    const file = tempDatabasePath()
    const first = createTestDb(file.path)
    const second = openDatabase(file.path)
    try {
      const shared = { ids: createSequentialIds(), clock: createTestClock() }
      const a = createTestCtx({ db: first, ...shared })
      const b = createTestCtx({ db: second, ...shared })
      const { runId } = startedRun(a)
      const winner = claim(a, runId, 1)
      expect(errorCode(() => claim(b, runId, 1))).toBe('already_claimed')
      expect(openAttemptIds(b, runId)).toEqual([winner.attempt.id])
    } finally {
      first.close()
      second.close()
      file.cleanup()
    }
  })

  it('makes a competing writer wait for the lock instead of claiming alongside it', () => {
    const file = tempDatabasePath()
    const first = createTestDb(file.path)
    const second = openDatabase(file.path, { busyTimeoutMs: 0, beginRetries: 0 })
    try {
      const shared = { ids: createSequentialIds(), clock: createTestClock() }
      const a = createTestCtx({ db: first, ...shared })
      const b = createTestCtx({ db: second, ...shared })
      const { runId } = startedRun(a)
      first.tx(() => {
        claim(a, runId, 1)
        expect(errorCode(() => claim(b, runId, 1))).toBe('raw:database is locked')
      })
      expect(errorCode(() => claim(b, runId, 1))).toBe('already_claimed')
      expect(openAttemptIds(b, runId)).toHaveLength(1)
    } finally {
      first.close()
      second.close()
      file.cleanup()
    }
  })

  it('maps an insert that collides with an open attempt to already_claimed', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const ghost = claim(ctx, runId, 1).attempt.id
    ctx.db.run('UPDATE attempts SET superseded_at = ? WHERE id = ?', ctx.clock.nowIso(), ghost)
    expect(errorCode(() => claim(ctx, runId, 1))).toBe('already_claimed')
    expect(openAttemptIds(ctx, runId)).toEqual([ghost])
  })
})

describe('claimTicket — idempotency', () => {
  it('replays the original claim for a repeated key, without its claim token', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const first = claim(ctx, runId, 1, { idempotencyKey: 'claim-1' })
    ctx.clock.advanceSeconds(3)
    expect(claimOrReplay(ctx, runId, 1, { idempotencyKey: 'claim-1' })).toEqual({ ...first, packet: { ...first.packet, claimToken: null } })
    expect(openAttemptIds(ctx, runId)).toEqual([first.attempt.id])
    expect(eventKinds(ctx, 'attempt.claimed')).toEqual(['attempt.claimed'])
    expect(errorCode(() => claim(ctx, runId, 2, { idempotencyKey: 'claim-1' }))).toBe('idempotency_mismatch')
  })
})

describe('claimTicket — host capabilities', () => {
  function withCatalog(ctx: ReturnType<typeof createTestCtx>): string {
    const catalog = registerHost(ctx, hostCatalog([hostModel('big'), hostModel('text-only', { modalities: ['text'], reasoningLevels: ['routine'] })]))
    ctx.db.run('UPDATE runs SET host_catalog_id = ?', catalog.id)
    return catalog.id
  }

  it('records the selected model with the host and catalog revision of the run’s catalog', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    withCatalog(ctx)
    const { attempt } = claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'big', rationale: 'deep work' } })
    expect(attempt.worker).toEqual({ sessionId: ctx.session.id, label: 'w', modelId: 'big', hostId: 'host-a', catalogRevision: 'cat-1', rationale: 'deep work', effort: null })
    const explicit = claim(ctx, runId, 2, { worker: { label: 'w', modelId: 'big', hostId: 'h2', catalogRevision: 'c2' } })
    expect([explicit.attempt.worker.hostId, explicit.attempt.worker.catalogRevision]).toEqual(['h2', 'c2'])
  })

  it('skips the check without a model id or without a run catalog', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]]) })
    registerHost(ctx, hostCatalog([hostModel('big')]))
    expect(claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'anything' } }).attempt.worker.hostId).toBeNull()
    withCatalog(ctx)
    expect(claim(ctx, runId, 2, { worker: { label: 'w' } }).attempt.state).toBe('claimed')
  })
})

/** A run catalog with one model that declares efforts ('tiered') and one that declares none ('open'). */
function withEffortCatalog(ctx: ReturnType<typeof createTestCtx>): void {
  const catalog = registerHost(ctx, hostCatalog([hostModel('tiered', { efforts: ['low', 'medium'] }), hostModel('open')]))
  ctx.db.run('UPDATE runs SET host_catalog_id = ?', catalog.id)
}

describe('claimTicket — recording the reasoning effort', () => {
  it('records the effort on the attempt and hands it to the worker in the execution packet', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    withEffortCatalog(ctx)
    const { attempt, packet } = claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'tiered', effort: 'low' } })
    expect(attempt.worker).toEqual({
      sessionId: ctx.session.id,
      label: 'w',
      modelId: 'tiered',
      hostId: 'host-a',
      catalogRevision: 'cat-1',
      rationale: null,
      effort: 'low'
    })
    expect(packet.effort).toBe('low')
    expect(attemptRow(ctx, attempt.id).worker_json).toContain('"effort":"low"')
  })

  it('records no effort when the claim names none', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    withEffortCatalog(ctx)
    const { attempt, packet } = claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'tiered' } })
    expect(attempt.worker.effort).toBeNull()
    expect(packet.effort).toBeNull()
  })

})

describe('claimTicket — checking the reasoning effort against the model', () => {
  it('refuses an effort the model does not declare, and claims nothing', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    withEffortCatalog(ctx)
    const error = domainError(() => claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'tiered', effort: 'high' } }))
    expect(error.code).toBe('unsupported_capability')
    expect(error.message).toBe('Model "tiered" does not run at "high" effort; it declares low, medium.')
    expect(error.details).toEqual({ modelId: 'tiered', effort: 'high', declaredEfforts: ['low', 'medium'] })
    expect(openAttemptIds(ctx, runId)).toEqual([])
    expect(ticketStatus(ctx, tid(1))?.status).toBe('backlog')
  })

  it('accepts every effort for a model that declares none', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2, 3]]) })
    withEffortCatalog(ctx)
    const efforts = (['low', 'medium', 'high'] as const).map(
      (effort, index) => claim(ctx, runId, index + 1, { worker: { label: 'w', modelId: 'open', effort } }).attempt.worker.effort
    )
    expect(efforts).toEqual(['low', 'medium', 'high'])
  })

  it('does not check the effort without a model id or without a run catalog', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]]) })
    registerHost(ctx, hostCatalog([hostModel('tiered', { efforts: ['low'] })]))
    expect(claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'tiered', effort: 'high' } }).attempt.worker.effort).toBe('high')
    withEffortCatalog(ctx)
    expect(claim(ctx, runId, 2, { worker: { label: 'w', effort: 'high' } }).attempt.worker.effort).toBe('high')
  })

})

describe('claimTicket — reasoning effort edge cases', () => {
  it('treats a null effort like an absent one', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    withEffortCatalog(ctx)
    const { attempt, packet } = claim(ctx, runId, 1, { worker: { label: 'w', modelId: 'tiered', effort: null } })
    expect([attempt.worker.effort, packet.effort]).toEqual([null, null])
  })

  it('replays the same claim for a repeated idempotency key, effort included and token withheld', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const first = claim(ctx, runId, 1, { worker: { label: 'w', effort: 'medium' }, idempotencyKey: 'k1' })
    const replay = claimOrReplay(ctx, runId, 1, { worker: { label: 'w', effort: 'medium' }, idempotencyKey: 'k1' })
    expect(replay).toEqual({ ...first, packet: { ...first.packet, claimToken: null } })
    expect(errorCode(() => claim(ctx, runId, 1, { worker: { label: 'w', effort: 'high' }, idempotencyKey: 'k1' }))).toBe(
      'idempotency_mismatch'
    )
  })

  it('reads an attempt stored before efforts existed with a null effort', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const { attempt } = claim(ctx, runId, 1, { worker: { label: 'old' } })
    const legacy = JSON.stringify({ sessionId: null, label: 'old', modelId: 'm', hostId: null, catalogRevision: null, rationale: null })
    ctx.db.run('UPDATE attempts SET worker_json = ? WHERE id = ?', legacy, attempt.id)
    expect(attemptView(attemptRow(ctx, attempt.id)).worker).toEqual({
      sessionId: null,
      label: 'old',
      modelId: 'm',
      hostId: null,
      catalogRevision: null,
      rationale: null,
      effort: null
    })
  })
})

describe('heartbeatAttempt', () => {
  it('moves a claim to running and extends its lease on every heartbeat', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const worker = withRole(ctx, 'worker')
    ctx.clock.advanceSeconds(100)
    const first = heartbeatAttempt(worker, { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken })
    expect(first).toMatchObject({ state: 'running', heartbeatAt: '2026-01-01T00:01:40.000Z', leaseExpiresAt: '2026-01-01T01:01:40.000Z' })
    expect(eventKinds(ctx, 'attempt.')).toEqual(['attempt.claimed', 'attempt.running'])
    ctx.clock.advanceSeconds(100)
    const second = heartbeatAttempt(worker, { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken, leaseSeconds: 60 })
    expect(second).toMatchObject({ state: 'running', leaseExpiresAt: '2026-01-01T00:04:20.000Z' })
    expect(eventKinds(ctx, 'attempt.')).toEqual(['attempt.claimed', 'attempt.running'])
  })

  it('rejects a heartbeat after the lease expired and records the expiry', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1, { leaseSeconds: 60 })
    ctx.clock.advanceSeconds(61)
    const error = domainError(() => heartbeatAttempt(ctx, { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }))
    expect([error.code, error.details]).toEqual(['expired_claim', { attemptId: claimed.attempt.id }])
    expect(attemptRow(ctx, claimed.attempt.id).state).toBe('lease_expired')
  })

  it('rejects tokens that do not match the attempt', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 1)
    const other = claim(ctx, runId, 2)
    const beat = (claimToken: string): string => errorCode(() => heartbeatAttempt(ctx, { attemptId: attempt.id, claimToken }))
    expect([beat(`${attempt.id}.wrong`), beat(other.packet.claimToken), beat('garbage'), beat(`${attempt.id}.`)]).toEqual([
      'stale_claim',
      'stale_claim',
      'stale_claim',
      'stale_claim'
    ])
    expect(beat(packet.claimToken)).toBe('ok')
  })

  it('rejects an unknown attempt', () => {
    expect(errorCode(() => heartbeatAttempt(createTestCtx(), { attemptId: 'at_missing', claimToken: 'x.y' }))).toBe('not_found')
  })
})

describe('heartbeatAttempt — the length of the extended lease', () => {
  it('extends a claim made longer than the plan default by the length it was claimed for', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1, { leaseSeconds: 14_400 })
    ctx.clock.advanceSeconds(3600)
    const beat = heartbeatAttempt(withRole(ctx, 'worker'), { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken })
    expect(beat).toMatchObject({ heartbeatAt: '2026-01-01T01:00:00.000Z', leaseExpiresAt: '2026-01-01T05:00:00.000Z' })
  })

  it('extends a claim made at the plan default by the plan default', () => {
    const ctx = createTestCtx()
    const { runId, bundle } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    ctx.clock.advanceSeconds(300)
    const beat = heartbeatAttempt(withRole(ctx, 'worker'), { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken })
    expect(bundle.policies.leaseSeconds).toBe(3600)
    expect(beat.leaseExpiresAt).toBe('2026-01-01T01:05:00.000Z')
  })

  it('keeps the length the last heartbeat named, and a length named again replaces it', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1, { leaseSeconds: 14_400 })
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    const worker = withRole(ctx, 'worker')
    ctx.clock.advanceSeconds(60)
    expect(heartbeatAttempt(worker, { ...token, leaseSeconds: 600 }).leaseExpiresAt).toBe('2026-01-01T00:11:00.000Z')
    ctx.clock.advanceSeconds(60)
    expect(heartbeatAttempt(worker, token).leaseExpiresAt).toBe('2026-01-01T00:12:00.000Z')
    ctx.clock.advanceSeconds(60)
    expect(heartbeatAttempt(worker, { ...token, leaseSeconds: 7200 }).leaseExpiresAt).toBe('2026-01-01T02:03:00.000Z')
    ctx.clock.advanceSeconds(60)
    expect(heartbeatAttempt(worker, token).leaseExpiresAt).toBe('2026-01-01T02:04:00.000Z')
  })
})

/** A claim token in the real shape: `at_` + 26 id characters, a dot, and 32 URL-safe secret characters. */
const LOOKALIKE_TOKEN = 'at_01j8z3k5m7n9p2q4r6s8t0v1w2.Zk9_aB3dEf7-Hj2LmN5pQr8TuVw0XyZa'

function progressNotes(ctx: Ctx, runId: string, attemptId?: string): EventView[] {
  return listEvents(ctx, { runId, limit: MAX_EVENT_PAGE }).events.filter(
    (event) => event.kind === 'attempt.progress' && (attemptId === undefined || event.payload.attemptId === attemptId)
  )
}

describe('heartbeatAttempt — progress notes', () => {
  it('stores a note with its time, session and step and returns the attempt as before', () => {
    const ctx = createTestCtx()
    const { runId, epicId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const worker = withRole(ctx, 'worker')
    ctx.clock.advanceSeconds(100)
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    const view = heartbeatAttempt(worker, { ...token, progress: { note: 'schema is in, wiring the service', step: 'coding' } })
    expect(view).toMatchObject({ state: 'running', heartbeatAt: '2026-01-01T00:01:40.000Z', leaseExpiresAt: '2026-01-01T01:01:40.000Z' })
    const [event, ...rest] = progressNotes(ctx, runId)
    expect(rest).toEqual([])
    expect(event).toMatchObject({
      at: '2026-01-01T00:01:40.000Z',
      kind: 'attempt.progress',
      epicId,
      runId,
      ticketId: tid(1),
      sessionId: worker.session.id,
      payload: { attemptId: claimed.attempt.id, note: 'schema is in, wiring the service', step: 'coding' }
    })
  })

  it('stores a note without a step, and several notes in order', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    heartbeatAttempt(ctx, { ...token, progress: { note: 'first' } })
    heartbeatAttempt(ctx, { ...token, progress: { note: 'second', step: 'testing' } })
    expect(progressNotes(ctx, runId).map((event) => event.payload)).toEqual([
      { attemptId: claimed.attempt.id, note: 'first', step: null },
      { attemptId: claimed.attempt.id, note: 'second', step: 'testing' }
    ])
  })

  it('behaves exactly as before when the heartbeat carries no note', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    heartbeatAttempt(ctx, { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken })
    expect(eventKinds(ctx, 'attempt.')).toEqual(['attempt.claimed', 'attempt.running'])
    expect(progressNotes(ctx, runId)).toEqual([])
  })

})

describe('heartbeatAttempt — progress notes and claim tokens', () => {
  it('stores nothing from a heartbeat that is refused', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1, { leaseSeconds: 60 })
    const attemptId = claimed.attempt.id
    const progress = { note: 'should not be kept' }
    expect(errorCode(() => heartbeatAttempt(ctx, { attemptId, claimToken: `${attemptId}.wrong`, progress }))).toBe('stale_claim')
    ctx.clock.advanceSeconds(61)
    expect(errorCode(() => heartbeatAttempt(ctx, { attemptId, claimToken: claimed.packet.claimToken, progress }))).toBe('expired_claim')
    expect(progressNotes(ctx, runId)).toEqual([])
  })

  it('masks a claim token in the note and the step before storing, and the heartbeat still succeeds', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const own = claimed.packet.claimToken
    const view = heartbeatAttempt(ctx, {
      attemptId: claimed.attempt.id,
      claimToken: own,
      progress: { note: `retrying with ${LOOKALIKE_TOKEN} then ${own}, done`, step: LOOKALIKE_TOKEN }
    })
    expect(view.state).toBe('running')
    const [event] = progressNotes(ctx, runId)
    expect(event?.payload).toEqual({
      attemptId: claimed.attempt.id,
      note: 'retrying with [claim token masked] then [claim token masked], done',
      step: '[claim token masked]'
    })
    const stored = ctx.db.all<{ payload_json: string }>('SELECT payload_json FROM events').map((row) => row.payload_json).join('\n')
    expect([stored.includes('Zk9_aB3dEf7'), stored.includes(own.split('.')[1] ?? '')]).toEqual([false, false])
  })

})

describe('heartbeatAttempt — progress note retention', () => {
  it('keeps only the last 200 notes of an attempt and leaves other attempts and events alone', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const other = claim(ctx, runId, 2)
    const claimed = claim(ctx, runId, 1)
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    heartbeatAttempt(ctx, { attemptId: other.attempt.id, claimToken: other.packet.claimToken, progress: { note: 'other attempt' } })
    for (let index = 1; index <= 205; index += 1) {
      heartbeatAttempt(ctx, { ...token, progress: { note: `note ${index}` } })
    }
    const kept = progressNotes(ctx, runId, claimed.attempt.id).map((event) => event.payload.note)
    expect([kept.length, kept[0], kept[kept.length - 1]]).toEqual([200, 'note 6', 'note 205'])
    expect(progressNotes(ctx, runId, other.attempt.id).map((event) => event.payload.note)).toEqual(['other attempt'])
    expect(eventKinds(ctx, 'attempt.').filter((kind) => kind !== 'attempt.progress')).toEqual([
      'attempt.claimed',
      'attempt.claimed',
      'attempt.running',
      'attempt.running'
    ])
  })

})

describe('heartbeatAttempt — progress notes stay local', () => {
  it('queues no outbox work for a note: it is not portable history', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    heartbeatAttempt(ctx, token)
    clearOutbox(ctx)
    heartbeatAttempt(ctx, { ...token, progress: { note: 'still going' } })
    expect(pendingOutbox(ctx)).toEqual([])
  })

  it('leaves run history and plan snapshots byte for byte as they were', () => {
    const ctx = createTestCtx()
    const { runId, revisionId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const token = { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }
    heartbeatAttempt(ctx, token)
    const history = buildRunHistoryRecord(ctx.db, runId)
    const snapshot = buildSnapshotRecord(ctx.db, revisionId ?? '')
    heartbeatAttempt(ctx, { ...token, progress: { note: 'wiring the schema', step: 'coding' } })
    expect(progressNotes(ctx, runId)).toHaveLength(1)
    const after = buildRunHistoryRecord(ctx.db, runId)
    expect(after).toEqual(history)
    expect(contentHash(after)).toBe(contentHash(history))
    expect(JSON.stringify(after)).not.toContain('wiring the schema')
    expect(buildSnapshotRecord(ctx.db, revisionId ?? '')).toEqual(snapshot)
  })
})

describe('stale workers', () => {
  it('rejects every late write from a claim superseded by reconciliation and a new claim', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const old = claim(ctx, runId, 1, { leaseSeconds: 60 })
    ctx.clock.advanceSeconds(61)
    reconcileAttempt(ctx, { attemptId: old.attempt.id, resolution: 'abandon' })
    const fresh = claim(ctx, runId, 1)
    const worker = withRole(ctx, 'worker')
    const token = { attemptId: old.attempt.id, claimToken: old.packet.claimToken }
    expect(errorCode(() => heartbeatAttempt(worker, token))).toBe('stale_claim')
    expect(errorCode(() => submitAttempt(worker, { ...token, outputs: { summary: 'late' } }))).toBe('stale_claim')
    expect(errorCode(() => failAttempt(worker, { ...token, failure: { reason: 'late' } }))).toBe('stale_claim')
    expect([fresh.attempt.number, fresh.packet.fencingToken, attemptRow(ctx, fresh.attempt.id).state]).toEqual([2, 2, 'claimed'])
  })

  it('rejects a write from a claim whose attempt was superseded by a revision change', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    ctx.db.run('UPDATE attempts SET superseded_at = ? WHERE id = ?', ctx.clock.nowIso(), claimed.attempt.id)
    expect(errorCode(() => submitClaim(ctx, claimed))).toBe('stale_claim')
  })

  it('rejects a write to an attempt that is no longer leased', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    submitClaim(ctx, claimed)
    const error = domainError(() => heartbeatAttempt(ctx, { attemptId: claimed.attempt.id, claimToken: claimed.packet.claimToken }))
    expect([error.code, error.message]).toEqual(['stale_claim', 'This attempt is submitted; its claim is no longer active.'])
  })
})

describe('submitAttempt', () => {
  it('stores normalized outputs and evidence and releases the lease', () => {
    const ctx = createTestCtx()
    const { runId, epicId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const claimed = claim(ctx, runId, 1)
    clearOutbox(ctx)
    ctx.clock.advanceSeconds(30)
    const view = submitClaim(withRole(ctx, 'worker'), claimed, {
      outputs: { summary: 'Implemented the schema', commits: ['abc1234'] },
      evidence: { notes: 'All green' }
    })
    expect(view).toMatchObject({
      state: 'submitted',
      submittedAt: '2026-01-01T00:00:30.000Z',
      leaseExpiresAt: null,
      outputs: { summary: 'Implemented the schema', artifacts: [], commits: ['abc1234'], changedFiles: [], branch: null },
      evidence: { checks: [], criteria: [], notes: 'All green' }
    })
    expect(lastEventPayload(ctx, 'attempt.submitted')).toEqual({ attemptId: claimed.attempt.id })
    // The submission's three server-derived handoff checks (SPACE C) are exported with it.
    expect(pendingOutbox(ctx)).toEqual([...Array<string>(3).fill(`metric_observation:${epicId}:`), `run_history:${epicId}:${runId}`])
    expect(ctx.db.get<{ title: string; body: string }>("SELECT title, body FROM search_index WHERE doc_type = 'attempt'")).toEqual({
      title: 'DM-1 attempt #1',
      body: 'Implemented the schema\n\nAll green'
    })
  })

  it('does not unlock dependents', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    submitClaim(ctx, claim(ctx, runId, 1))
    expect(errorCode(() => claim(ctx, runId, 2))).toBe('unmet_prerequisite')
  })
})

/** A staged PNG whose bytes differ by `seed`. */
function stagedPng(ctx: TestCtx, seed: number): string {
  return createStagedAttachment(ctx, { bytes: pngBytes(12, 8, seed), label: `shot ${seed}`, purpose: 'evidence' }).id
}

describe('submitAttempt — attachments', () => {
  it('claims the named images for the attempt and stores their references as evidence', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const claimed = claim(ctx, runId, 1)
    const first = stagedPng(ctx, 1)
    const second = stagedPng(ctx, 2)
    const view = submitClaim(withRole(ctx, 'worker'), claimed, { evidence: { notes: 'Two shots', attachments: [first, second] } })
    expect(view.evidence).toMatchObject({ notes: 'Two shots' })
    expect(view.evidence?.attachments?.map((ref) => ref.id)).toEqual([first, second])
    expect(view.evidence?.attachments?.[0]).toEqual({
      id: first,
      sha256: getAttachment(ctx, first).sha256,
      mime: 'image/png',
      bytes: getAttachment(ctx, first).bytes,
      width: 12,
      height: 8,
      label: 'shot 1',
      purpose: 'evidence'
    })
    expect(getAttachment(ctx, first).owner).toEqual({ kind: 'attempt', id: claimed.attempt.id })
    expect(getAttachment(ctx, second).owner).toEqual({ kind: 'attempt', id: claimed.attempt.id })
  })

  it('list_attempts flags an evidence image whose bytes are not stored, leaving the stored one and the record unchanged', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const claimed = claim(ctx, runId, 1)
    const nulled = stagedPng(ctx, 1)
    const kept = stagedPng(ctx, 2)
    submitClaim(withRole(ctx, 'worker'), claimed, { evidence: { attachments: [nulled, kept] } })
    ctx.db.run('UPDATE attachments SET data = NULL, missing = 1 WHERE id = ?', nulled)
    const evidence = listAttempts(ctx, { runId }).find((view) => view.id === claimed.attempt.id)?.evidence
    expect(evidence?.attachments?.[0]).toMatchObject({ id: nulled, missing: true })
    expect(evidence?.attachments?.[1]).not.toHaveProperty('missing')
    const stored = ctx.db.get<{ evidence_json: string }>('SELECT evidence_json FROM attempts WHERE id = ?', claimed.attempt.id)
    expect(stored?.evidence_json).not.toContain('missing')
  })

})

describe('submitAttempt — attachment refusals', () => {
  it('refuses the whole submission for an unknown id, stores nothing, and leaves the staged images claimable', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const claimed = claim(ctx, runId, 1)
    const staged = stagedPng(ctx, 3)
    const unknown = ctx.ids.next('attachment')
    expect(errorCode(() => submitClaim(withRole(ctx, 'worker'), claimed, { evidence: { attachments: [staged, unknown] } }))).toBe('not_found')
    expect(ctx.db.get<{ state: string; evidence_json: string | null }>('SELECT state, evidence_json FROM attempts WHERE id = ?', claimed.attempt.id)).toEqual({
      state: 'claimed',
      evidence_json: null
    })
    expect(getAttachment(ctx, staged).owner).toBeNull()
    const view = submitClaim(withRole(ctx, 'worker'), claimed, { evidence: { attachments: [staged] } })
    expect(view.evidence?.attachments?.map((ref) => ref.id)).toEqual([staged])
  })

  it('refuses an image another record already owns, and stores nothing', () => {
    const ctx = createTestCtx()
    const { runId, epicId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const claimed = claim(ctx, runId, 1)
    const owned = stagedPng(ctx, 4)
    const commentId = ctx.ids.next('comment')
    insertComment(ctx.db, { id: commentId, epicId })
    claimAttachments(ctx, [owned], { kind: 'comment', id: commentId })
    expect(errorCode(() => submitClaim(withRole(ctx, 'worker'), claimed, { evidence: { attachments: [owned] } }))).toBe('conflict')
    expect(ctx.db.get<{ state: string }>('SELECT state FROM attempts WHERE id = ?', claimed.attempt.id)).toEqual({ state: 'claimed' })
    expect(getAttachment(ctx, owned).owner?.kind).toBe('comment')
  })

  it('keeps evidence that names no images exactly as before: no attachments key', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx, { bundle: makeBundle([[1, 2]], [[1, 2]]) })
    const view = submitClaim(withRole(ctx, 'worker'), claim(ctx, runId, 1), { evidence: { notes: 'No shots' } })
    expect(view.evidence).toEqual({ checks: [], criteria: [], notes: 'No shots' })
  })
})

describe('submitAttempt — replays and expiry', () => {
  it('replays the original submission for a repeated key', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const first = submitClaim(ctx, claimed, { idempotencyKey: 'submit-1' })
    ctx.clock.advanceSeconds(5)
    expect(submitClaim(ctx, claimed, { idempotencyKey: 'submit-1' })).toEqual(first)
    expect(eventKinds(ctx, 'attempt.submitted')).toHaveLength(1)
    expect(errorCode(() => submitClaim(ctx, claimed, { idempotencyKey: 'submit-1', outputs: { summary: 'other' } }))).toBe(
      'idempotency_mismatch'
    )
  })

  it('rejects a submission after the lease expired', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1, { leaseSeconds: 60 })
    ctx.clock.advanceSeconds(61)
    expect(errorCode(() => submitClaim(ctx, claimed))).toBe('expired_claim')
  })
})

const API_HEAD = '2'.repeat(40)
const WEB_HEAD = '3'.repeat(40)
const DOCS_HEAD = '4'.repeat(40)
const FOLDER_BRANCH = 'epic/multi'
const HEADS: Record<string, string> = { api: API_HEAD, web: WEB_HEAD, docs: DOCS_HEAD }
/** Where the packets put api and web: joined the way this system joins paths. */
const API_PATH = join('/folder', 'api')
const WEB_PATH = join('/folder', 'web')

/** A folder of repositories at `/folder` holding api, web and docs, each on its own HEAD. */
function folderCtx(missingRepositories: string[] = []): TestCtx {
  return createTestCtx({
    projectRoot: '/folder',
    repositories: Object.keys(HEADS),
    missingRepositories,
    gitFor: (repo) => {
      const head = repo === null ? undefined : HEADS[repo]
      if (head === undefined) {
        throw new Error(`No repository ${String(repo)}`)
      }
      return { ...createStubGit(), head: () => ({ branch: 'main', commit: head, detached: false }), branchCommit: () => null }
    }
  })
}

/** One sprint whose ticket n is `tickets[n - 1]` applied to the default ticket; the epic branch is `FOLDER_BRANCH`. */
function folderRun(ctx: TestCtx, tickets: Partial<TicketContent>[]): string {
  const base = makeBundle([tickets.map((_, index) => index + 1)])
  const bundle: PlanBundle = {
    ...base,
    tickets: base.tickets.map((ticket, index) => {
      const patch = tickets[index] ?? {}
      return { ...ticket, ...patch, title: patch.repo === undefined ? ticket.title : `${patch.repo} - ${ticket.title}` }
    })
  }
  return startedRun(ctx, { bundle, branch: { repository: null, name: FOLDER_BRANCH, startCommit: null } }).runId
}

function bound(repository: string): { repository: string; name: string; startCommit: string } {
  return { repository, name: FOLDER_BRANCH, startCommit: HEADS[repository] ?? '' }
}

const PACK_ROOT = join('/fixture', 'gamedev-skills')
const DETECTIONS: Partial<Record<string, GameDetection>> = {
  api: { engine: 'unity', version: '6000.3.2f1', signal: 'ProjectVersion.txt', confidence: 'high' },
  web: { engine: 'godot', version: '4.7', signal: 'project.godot', confidence: 'high' },
  docs: { engine: 'unreal', version: '5.8', signal: 'Fixture.uproject', confidence: 'high' }
}

function gameFolderCtx(off?: string): TestCtx {
  return {
    ...folderCtx(),
    gamedevPackRoot: PACK_ROOT,
    gamedev: (repo): GamedevProjectView => {
      const detected = repo === null ? null : DETECTIONS[repo] ?? null
      const setting = repo === off ? 'off' : 'auto'
      return { setting, detected, active: detected !== null && setting !== 'off' }
    }
  }
}

describe('claimTicket — packets in a folder of repositories', () => {
  it('gives each work ticket its own repository path and bound branch, and tells the worker to stay there', () => {
    const ctx = folderCtx()
    const runId = folderRun(ctx, [{ repo: 'api' }, { repo: 'web' }])
    const api = claim(ctx, runId, 1).packet
    const web = claim(ctx, runId, 2).packet
    expect(api.repository).toEqual({ name: 'api', path: API_PATH, branch: bound('api') })
    expect(web.repository).toEqual({ name: 'web', path: WEB_PATH, branch: bound('web') })
    expect(api.reporting.instructions).toContain(`Work only in a worktree of repository.path (${API_PATH}), on that repository's branch ${FOLDER_BRANCH}.`)
    expect(web.reporting.instructions).toContain(WEB_PATH)
    expect(Object.keys(api)).not.toContain('repositories')
  })
})

describe('claimTicket — gamedev guidance in a folder of repositories', () => {
  it('uses each claim’s target scope without leaking guidance from another repository', () => {
    const ctx = gameFolderCtx('web')
    const runId = folderRun(ctx, [{ repo: 'api' }, { repo: 'web' }, { repo: 'docs' }])
    const api = claim(ctx, runId, 1).packet
    const web = claim(ctx, runId, 2).packet
    const docs = claim(ctx, runId, 3).packet

    expect(api.gamedev?.instructions).toContain('Repository `api`: `Unity 6000.3.2f1`')
    expect(api.gamedev?.instructions).toContain(join(PACK_ROOT, 'router', 'SKILL.md'))
    expect(api.gamedev?.instructions).not.toMatch(/web|Godot|docs|Unreal/)
    expect(web).not.toHaveProperty('gamedev')
    expect(docs.gamedev?.instructions).toContain('Repository `docs`: `Unreal 5.8`')
    expect(docs.gamedev?.instructions).not.toMatch(/`api`|Unity|web|Godot/)
  })

  it.each([undefined, 'web'])('adds only active touched repositories to acceptance guidance (Off: %s)', (off) => {
    const ctx = gameFolderCtx(off)
    const runId = folderRun(ctx, [{ repo: 'web' }, { repo: 'api' }, { repo: 'docs', optional: true }, { kind: 'acceptance' }])
    for (const ticket of [1, 2]) {
      const claimed = claim(ctx, runId, ticket)
      submitClaim(ctx, claimed)
      acceptAttempt(ctx, { attemptId: claimed.attempt.id })
    }
    const packet = claim(ctx, runId, 4).packet
    expect(packet.repositories?.map(({ name }) => name)).toEqual(['api', 'web'])
    expect(packet.gamedev?.instructions).toContain('Repository `api`: `Unity 6000.3.2f1`')
    expect(packet.gamedev?.instructions).toContain(join(PACK_ROOT, 'router', 'SKILL.md'))
    expect(packet.gamedev?.instructions).not.toMatch(/docs|Unreal/)
    if (off === undefined) {
      expect(packet.gamedev?.instructions).toContain('Repository `web`: `Godot 4.7`')
    } else {
      expect(packet.gamedev?.instructions).not.toMatch(/web|Godot/)
    }
  })
})

describe('claimTicket — acceptance and invalid repositories in a folder', () => {
  it('lists only the touched repositories on the acceptance node, in name order', () => {
    const ctx = folderCtx()
    // web and api are required and accepted; docs is optional and never claimed, so it is not touched.
    const runId = folderRun(ctx, [{ repo: 'web' }, { repo: 'api' }, { repo: 'api' }, { repo: 'docs', optional: true }, { kind: 'acceptance' }])
    for (const ticket of [1, 2, 3]) {
      const claimed = claim(ctx, runId, ticket)
      submitClaim(ctx, claimed)
      acceptAttempt(ctx, { attemptId: claimed.attempt.id })
    }
    const node = claim(ctx, runId, 5).packet
    expect(node.repositories).toEqual([
      { name: 'api', path: API_PATH, branch: bound('api') },
      { name: 'web', path: WEB_PATH, branch: bound('web') }
    ])
    expect(Object.keys(node)).not.toContain('repository')
  })

  it('refuses a work ticket whose repository is missing, and makes no attempt', () => {
    const ctx = folderCtx(['web'])
    const runId = folderRun(ctx, [{ repo: 'api' }, { repo: 'web' }])
    const error = domainError(() => claim(ctx, runId, 2))
    expect([error.code, error.message]).toEqual(['invalid_input', 'DM-2 targets repository "web", which is missing from this project.'])
    expect(openAttemptIds(ctx, runId)).toEqual([])
  })

  it('refuses a work ticket whose repository has no bound epic branch', () => {
    const ctx = folderCtx()
    const runId = folderRun(ctx, [{ repo: 'api' }, { repo: 'web' }])
    ctx.db.run('UPDATE epics SET repository_branches_json = ?', JSON.stringify([bound('api')]))
    expect(domainError(() => claim(ctx, runId, 2)).message).toBe('DM-2 targets repository "web", which has no epic branch bound.')
    expect(claim(ctx, runId, 1).packet.repository?.name).toBe('api')
  })

  it('refuses a work ticket that names no repository', () => {
    const ctx = folderCtx()
    const runId = folderRun(ctx, [{ repo: 'api' }, {}])
    expect(errorCode(() => claim(ctx, runId, 2))).toBe('invalid_input')
  })
})

describe('claimTicket — packets in a single repository', () => {
  it('keep their previous shape: no repository fields and the plain reporting text', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const { packet } = claim(ctx, runId, 1)
    expect(Object.keys(packet).sort()).toEqual(
      [
        'runId',
        'attemptId',
        'claimToken',
        'fencingToken',
        'leaseExpiresAt',
        'heartbeatIntervalSeconds',
        'epic',
        'revisionId',
        'sprint',
        'ticket',
        'ticketContentHash',
        'effort',
        'predecessors',
        'reporting'
      ].sort()
    )
    expect(packet.reporting.instructions).not.toContain('worktree')
  })
})

describe('claimedAttemptOf — a read-only claim check', () => {
  function counts(ctx: Ctx): unknown {
    return ['attempts', 'events', 'outbox'].map((table) => ctx.db.all(`SELECT * FROM ${table} ORDER BY rowid`))
  }

  it('names the live attempt, run and ticket of its exact token, and nothing for a forged or malformed one', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const token = claimed.packet.claimToken
    expect(claimedAttemptOf(ctx, token)).toEqual({ attemptId: claimed.attempt.id, runId, ticketId: tid(1) })
    expect(claimedAttemptOf(ctx, `${claimed.attempt.id}.forgedSecretAAAA`)).toBeNull()
    expect(claimedAttemptOf(ctx, claimed.attempt.id)).toBeNull()
    expect(claimedAttemptOf(ctx, `.${token}`)).toBeNull()
    expect(claimedAttemptOf(ctx, `at_01j0000000000000000000000a.${token.split('.')[1]}`)).toBeNull()
  })

  it('refuses a superseded attempt', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    ctx.db.run('UPDATE attempts SET superseded_at = ? WHERE id = ?', ctx.clock.nowIso(), claimed.attempt.id)
    expect(claimedAttemptOf(ctx, claimed.packet.claimToken)).toBeNull()
  })

  it('refuses an overdue lease without expiring it, writing an event or queuing history', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    ctx.clock.advanceSeconds(3601)
    const before = counts(ctx)
    expect(claimedAttemptOf(ctx, claimed.packet.claimToken)).toBeNull()
    expect(counts(ctx)).toEqual(before)
    expect(attemptRow(ctx, claimed.attempt.id).state).toBe('claimed')
  })

  it('refuses an attempt whose lease was already expired', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    ctx.db.run("UPDATE attempts SET state = 'lease_expired' WHERE id = ?", claimed.attempt.id)
    expect(claimedAttemptOf(ctx, claimed.packet.claimToken)).toBeNull()
  })

  it('writes nothing when it verifies a live claim', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const claimed = claim(ctx, runId, 1)
    const before = counts(ctx)
    expect(claimedAttemptOf(ctx, claimed.packet.claimToken)).not.toBeNull()
    expect(counts(ctx)).toEqual(before)
  })
})
