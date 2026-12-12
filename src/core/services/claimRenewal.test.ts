/**
 * DM-975: renewing a lease after a call that carried a claim token. `renewAttemptLease` and `renewCardLease` say whether
 * the token named their kind of attempt at all (so `renewClaimAfter` tries the other kind only when it did not), and
 * renew only a live claim the token proves.
 */
import { describe, expect, it, vi } from 'vitest'
import type { KanbanPacket } from '../../shared/domain/kanban'
import { attemptRow, claim, startedRun } from '../../test/execution'
import { createTestClock, createTestCtx, type TestCtx, withRole } from '../../test/testContext'
import { addSeconds } from '../clock'
import { openDatabase } from '../db/database'
import { migrate } from '../db/migrations'
import { failAttempt, renewAttemptLease } from './attempts'
import { renewClaimAfter } from './claimRenewal'
import { claimKanbanCard, failKanbanCard, playKanbanCard, renewCardLease } from './kanban/attempts'
import { createKanbanCard } from './kanban/cards'

const OTHER_MACHINE = 'mc_0000000000000000000000000z'

describe('renewAttemptLease', () => {
  it('renews a live plan claim by the length it holds and says the token named a plan attempt', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 1)
    ctx.clock.advanceSeconds(600)
    const now = ctx.clock.nowIso()
    expect(renewAttemptLease(ctx, packet.claimToken)).toBe(true)
    expect(attemptRow(ctx, attempt.id)).toMatchObject({ lease_expires_at: addSeconds(now, 3600), heartbeat_at: now, updated_at: now })
  })

  it('says an ended claim\'s token named a plan attempt, and renews nothing', () => {
    const ctx = createTestCtx()
    const { runId } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 1)
    failAttempt(ctx, { attemptId: attempt.id, claimToken: packet.claimToken, failure: { reason: 'Gave up' } })
    const before = attemptRow(ctx, attempt.id)
    ctx.clock.advanceSeconds(600)
    expect(renewAttemptLease(ctx, packet.claimToken)).toBe(true)
    expect(attemptRow(ctx, attempt.id)).toEqual(before)
  })

  it('says a token naming no plan attempt named none', () => {
    const ctx = createTestCtx()
    expect(renewAttemptLease(ctx, 'no-attempt.secret')).toBe(false)
    expect(renewAttemptLease(ctx, 'no separator')).toBe(false)
  })
})

interface Card {
  ctx: TestCtx
  packet: KanbanPacket
  token: string
  row: () => Record<string, unknown> | undefined
}

function claimedCard(): Card {
  const ctx = createTestCtx({ role: 'desktop' })
  const card = createKanbanCard(ctx, { title: 'Fix the flaky upload test', acceptanceCriteria: ['It passes 50 runs in a row'] })
  playKanbanCard(ctx, { cardId: card.id })
  const packet = claimKanbanCard(withRole(ctx, 'orchestrator'), { cardId: card.id })
  return {
    ctx,
    packet,
    token: packet.claimToken ?? '',
    row: () => ctx.db.get<Record<string, unknown>>('SELECT * FROM kanban_attempts WHERE id = ?', packet.attemptId)
  }
}

describe('renewCardLease', () => {
  it('renews a live card claim by the length it holds and says the token named a card attempt', () => {
    const { ctx, token, row } = claimedCard()
    ctx.clock.advanceSeconds(600)
    const now = ctx.clock.nowIso()
    expect(renewCardLease(ctx, token)).toBe(true)
    expect(row()).toMatchObject({ state: 'claimed', lease_expires_at: addSeconds(now, 3600), heartbeat_at: now })
  })

  it('renews a claim still live at the last second of its lease', () => {
    const { ctx, token, row } = claimedCard()
    ctx.clock.advanceSeconds(3600)
    const now = ctx.clock.nowIso()
    expect(row()?.lease_expires_at).toBe(now)
    expect(renewCardLease(ctx, token)).toBe(true)
    expect(row()?.lease_expires_at).toBe(addSeconds(now, 3600))
  })

  it.each([
    ['an overdue claim', (card: Card) => card.ctx.clock.advanceSeconds(3601)],
    ['a claim on another computer', (card: Card) => card.ctx.db.run('UPDATE kanban_attempts SET machine_id = ? WHERE id = ?', OTHER_MACHINE, card.packet.attemptId)],
    ['an ended claim', (card: Card) => failKanbanCard(withRole(card.ctx, 'worker'), { attemptId: card.packet.attemptId, claimToken: card.token, reason: 'Gave up' })]
  ])('says %s\'s token named a card attempt, and renews nothing', (_name, arrange) => {
    const card = claimedCard()
    arrange(card)
    const before = card.row()
    card.ctx.clock.advanceSeconds(60)
    expect(renewCardLease(card.ctx, card.token)).toBe(true)
    expect(card.row()).toEqual(before)
  })

  it('says a forged token for a card attempt named it, and renews nothing', () => {
    const { ctx, packet, row } = claimedCard()
    const before = row()
    ctx.clock.advanceSeconds(600)
    expect(renewCardLease(ctx, `${packet.attemptId}.forgedSecretAAAAAAAA`)).toBe(true)
    expect(row()).toEqual(before)
  })

  it('says a token naming no card attempt named none', () => {
    const ctx = createTestCtx()
    expect(renewCardLease(ctx, 'no-attempt.secret')).toBe(false)
  })

  it('is reached through renewClaimAfter for a card token a plan renewal did not recognise', () => {
    const { ctx, token, row } = claimedCard()
    ctx.clock.advanceSeconds(600)
    renewClaimAfter(ctx, 'addKanbanMessage', { cardId: 'any', body: 'Still working', claimToken: token })
    expect(row()?.lease_expires_at).toBe(addSeconds(ctx.clock.nowIso(), 3600))
  })
})

describe('automatic renewal diagnostics', () => {
  it.each(['attempts', 'kanban_attempts'])('reports a failed %s verification without attributing the unverified token', (table) => {
    const { ctx, token } = claimedCard()
    // The first lookup succeeds but the latest-attempt query cannot read its number.
    ctx.db.exec(`CREATE TEMP TABLE ${table} AS SELECT id, lease_expires_at, machine_id FROM main.kanban_attempts`)
    expect(ctx.db.get(`SELECT machine_id FROM ${table}`)).toEqual({ machine_id: ctx.machineId })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: token, body: 'private message' })
      expect(warning.mock.calls).toEqual([['Automatic lease renewal failed. Check the claim with an explicit heartbeat.']])
      expect(ctx.db.all("SELECT kind FROM events WHERE kind LIKE '%renewal%'")).toEqual([])
      expect(ctx.db.all("SELECT key FROM meta WHERE key LIKE 'lease_renewal:%'")).toEqual([])
    } finally {
      warning.mockRestore()
    }
  })

  it('keeps malformed, forged, ended and unknown claims quiet', () => {
    const { ctx, token, packet } = claimedCard()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: [token] })
      renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: `${packet.attemptId}.forged` })
      renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: 'unknown.secret' })
      failKanbanCard(withRole(ctx, 'worker'), { attemptId: packet.attemptId, claimToken: token, reason: 'Stopped' })
      renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: token })
      expect(warning).not.toHaveBeenCalled()
      expect(ctx.db.all("SELECT kind FROM events WHERE kind LIKE '%renewal%'")).toEqual([])
      expect(ctx.db.all("SELECT key FROM meta WHERE key LIKE 'lease_renewal:%'")).toEqual([])
    } finally {
      warning.mockRestore()
    }
  })
})

it('warns without attribution if the deadline passes while rolling back a failed write', () => {
  const clock = createTestClock()
  const db = openDatabase(':memory:', {
    onTransaction: ({ outcome }) => {
      if (outcome === 'rollback') clock.advanceSeconds(2)
    }
  })
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    migrate(db)
    const ctx = createTestCtx({ db, clock })
    const { runId } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 1, { leaseSeconds: 60 })
    db.exec(`CREATE TEMP TRIGGER block_renewal BEFORE UPDATE OF lease_expires_at ON attempts
      BEGIN SELECT RAISE(ABORT, 'private storage details'); END`)
    clock.advanceSeconds(59)
    renewClaimAfter(ctx, 'addComment', { claimToken: packet.claimToken })
    expect(clock.nowIso()).toBe(addSeconds(attempt.leaseExpiresAt ?? '', 1))
    expect(warning.mock.calls).toEqual([['Automatic lease renewal failed. Check the claim with an explicit heartbeat.']])
    expect(db.all("SELECT key FROM meta WHERE key LIKE 'lease_renewal:%'")).toEqual([])
  } finally {
    warning.mockRestore()
    db.close()
  }
})

it('avoids a second writer wait when the lease transaction was already blocked', () => {
  const { ctx, token } = claimedCard()
  const lease = vi.spyOn(ctx.db, 'tx').mockImplementation(() => { throw Object.assign(new Error('busy'), { errcode: 5 }) })
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: token })
    expect(lease).toHaveBeenCalledTimes(1)
    expect(warning.mock.calls).toEqual([['Automatic lease renewal failed. Check the claim with an explicit heartbeat.']])
  } finally {
    warning.mockRestore()
    lease.mockRestore()
  }
})

it('keeps a newer failure recorded between a successful renewal and its warning cleanup', () => {
  let interveningCall: (() => void) | undefined
  const db = openDatabase(':memory:', { onTransaction: () => interveningCall?.() })
  try {
    migrate(db)
    const ctx = createTestCtx({ db })
    const { runId } = startedRun(ctx)
    const { attempt, packet } = claim(ctx, runId, 1)
    const renew = () => renewClaimAfter(ctx, 'addComment', { claimToken: packet.claimToken })
    const failWrite = () => db.exec(`CREATE TEMP TRIGGER block_renewal BEFORE UPDATE OF lease_expires_at ON attempts
      BEGIN SELECT RAISE(ABORT, 'private storage details'); END`)
    failWrite()
    renew()
    db.exec('DROP TRIGGER block_renewal')
    ctx.clock.advanceSeconds(30)
    const renewed = ctx.clock.nowIso()
    interveningCall = () => {
      interveningCall = undefined
      ctx.clock.advanceSeconds(10)
      failWrite()
      renew()
    }
    renew()
    expect(attemptRow(ctx, attempt.id).heartbeat_at).toBe(renewed)
    const row = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', `lease_renewal:${attempt.id}`)
    expect(JSON.parse(row?.value ?? 'null')).toEqual({ count: 1, lastRenewedAt: renewed, lastFailureAt: ctx.clock.nowIso() })
    expect(db.all("SELECT kind FROM events WHERE kind LIKE '%renewal%' ORDER BY seq"))
      .toEqual([{ kind: 'attempt.renewal_failed' }, { kind: 'attempt.renewal_failed' }])
  } finally {
    db.close()
  }
})

it('retains a successful extension when the local warning store cannot be read', () => {
  const { ctx, token, row } = claimedCard()
  ctx.db.exec('CREATE TEMP TABLE meta (key TEXT)')
  ctx.clock.advanceSeconds(90)
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    renewClaimAfter(ctx, 'addKanbanMessage', { claimToken: token })
    expect(row()?.heartbeat_at).toBe(ctx.clock.nowIso())
    expect(warning.mock.calls).toEqual([['Lease renewed, but its previous warning may be stale.']])
  } finally {
    warning.mockRestore()
  }
})
