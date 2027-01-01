/**
 * DM-975: any successful call that carries a live claim's token renews its lease, and the default lease is an hour.
 * A holder kept alive only by comments and attachments never expires; a silent holder still does, and its ticket is
 * claimable again. Each role gets its own Workspace session over one database, on the harness's controlled clock.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLICIES } from '../../shared/domain/bundle'
import { pngBytes } from '../../test/images'
import { metricsWorld, type MetricsWorld } from '../../test/metricsWorld'
import { createHarness, TEST_STORAGE, type Harness } from '../../test/workspaceHarness'
import { openWorkspace } from '../workspace'

let harness: Harness
let w: MetricsWorld

beforeEach(async () => {
  harness = createHarness()
  w = await metricsWorld(harness, { busy: { title: 'Busy holder' }, silent: { title: 'Silent holder' } }, ['busy', 'silent'])
  writeFileSync(join(harness.root, 'shot.png'), pngBytes(64, 48))
})

afterEach(() => {
  harness.cleanup()
})

/** The attempt as the orchestrator sees it now: reading the run first expires overdue leases. */
async function attemptOf(id: string) {
  const run = await w.orchestrator.getRun({ runId: w.runId })
  const attempt = run?.attempts.find((item) => item.id === id)
  if (attempt === undefined) throw new Error(`Attempt ${id} is not in the run.`)
  return attempt
}

const held = (ref: string) => w.attempt[ref] ?? { id: '', token: '' }

describe('DM-975: lease length and renewal by any call', () => {
  it('grants an hour by default', async () => {
    expect(DEFAULT_POLICIES.leaseSeconds).toBeGreaterThanOrEqual(3600)
    const attempt = await attemptOf(held('silent').id)
    expect(Date.parse(attempt.leaseExpiresAt ?? '') - Date.parse(harness.clock.nowIso())).toBe(3600 * 1000)
  })

  it('keeps a claim alive through comments and attachments alone, far past the old and the new lease', async () => {
    const worker = harness.open('worker')
    const { id, token } = held('busy')
    // 12 calls 850 s apart: 10,200 s in all, past 900 s many times over and past 3,600 s more than twice.
    for (let call = 0; call < 12; call += 1) {
      harness.clock.advanceSeconds(850)
      if (call % 2 === 0) {
        await worker.addComment({ epicId: w.epicId, ticketId: w.ticket.busy, body: `Still working (${call})`, claimToken: token })
      } else {
        await worker.addAttachment({ path: join(harness.root, 'shot.png'), label: `Progress ${call}`, purpose: 'evidence', claimToken: token })
      }
      const attempt = await attemptOf(id)
      expect(attempt.state).toBe('claimed')
      expect(Date.parse(attempt.leaseExpiresAt ?? '') - Date.parse(harness.clock.nowIso())).toBe(3600 * 1000)
    }
  })

  it('expires a silent claim after the default lease and requeues its ticket once the orchestrator reconciles it', async () => {
    harness.clock.advanceSeconds(3599)
    expect((await attemptOf(held('silent').id)).state).toBe('claimed')
    harness.clock.advanceSeconds(2)
    expect((await attemptOf(held('silent').id)).state).toBe('lease_expired')
    await w.orchestrator.reconcileAttempt({ attemptId: held('silent').id, resolution: 'abandon' })
    const again = await w.orchestrator.claimTicket({ runId: w.runId, ticketId: w.ticket.silent ?? '', worker: { label: 'worker-again' } })
    expect(again.attempt).toMatchObject({ number: 2, state: 'claimed' })
  })

  it('renews nothing for a call without the token, or with another claim\'s, a forged or an ended one', async () => {
    const worker = harness.open('worker')
    const { id, token } = held('silent')
    const before = (await attemptOf(id)).leaseExpiresAt
    harness.clock.advanceSeconds(600)
    await worker.addComment({ epicId: w.epicId, ticketId: w.ticket.silent, body: 'No token' })
    await worker.addComment({ epicId: w.epicId, ticketId: w.ticket.silent, body: 'Forged', claimToken: `${id}.forgedSecretAAAAAAAA` })
    await worker.addComment({ epicId: w.epicId, ticketId: w.ticket.busy, body: 'Other claim', claimToken: held('busy').token })
    expect((await attemptOf(id)).leaseExpiresAt).toBe(before)
    await worker.failAttempt({ attemptId: id, claimToken: token, failure: { reason: 'Gave up' } })
    await worker.addComment({ epicId: w.epicId, ticketId: w.ticket.silent, body: 'After failing', claimToken: token })
    expect((await attemptOf(id)).leaseExpiresAt).toBeNull()
  })
})

describe('DM-975: card claims renew the same way', () => {
  it('keeps a card claim alive through its messages and lets a silent one expire', async () => {
    const desktop = harness.open('desktop')
    const card = await desktop.createKanbanCard({ title: 'Isolated fix', acceptanceCriteria: ['It is fixed'] })
    await desktop.playKanbanCard({ cardId: card.id })
    const packet = await w.orchestrator.claimKanbanCard({ cardId: card.id })
    const claimToken = packet.claimToken ?? ''
    const worker = harness.open('worker')
    const lease = async () => (await desktop.getKanbanCard({ cardId: card.id })).attempts.at(-1)
    for (let call = 0; call < 5; call += 1) {
      harness.clock.advanceSeconds(3000)
      await worker.addKanbanMessage({ cardId: card.id, body: `Still working (${call})`, claimToken })
      expect(await lease()).toMatchObject({ state: 'claimed' })
    }
    harness.clock.advanceSeconds(3601)
    expect(await lease()).toMatchObject({ state: 'lease_expired' })
  })
})

describe('DM-975: a lease session', () => {
  it('refuses every command but a heartbeat', async () => {
    const open = (leaseOnly: boolean) => openWorkspace({
      repoRoot: harness.root, role: 'reader', label: 'dm CLI', transport: 'cli', homeDir: harness.homeDir,
      clock: harness.clock, git: harness.git, ...TEST_STORAGE, ...(leaseOnly ? { leaseOnly } : {})
    })
    const lease = open(true)
    const ordinary = open(false)
    try {
      await expect(lease.listComments({ epicId: w.epicId })).rejects.toMatchObject({ code: 'unauthorized', details: { command: 'listComments' } })
      await expect(ordinary.listComments({ epicId: w.epicId })).resolves.toEqual([])
    } finally {
      lease.close()
      ordinary.close()
    }
  })
})

const ticket = () => ({ epicId: w.epicId, ticketId: w.ticket.busy ?? '' })
const comment = () => ({ ...ticket(), body: 'Still working', claimToken: held('busy').token })
const timeline = () => w.orchestrator.getAttemptTimeline({ attemptId: held('busy').id })

function blockRenewal(table: 'attempts' | 'kanban_attempts') {
  const worker = harness.open('worker')
  worker.ctx().db.exec(`CREATE TEMP TRIGGER block_renewal BEFORE UPDATE OF lease_expires_at ON ${table}
    BEGIN SELECT RAISE(ABORT, 'private storage details'); END`)
  return worker
}

describe('automatic renewal of a ticket after a committed comment', () => {
  it('retains each comment once, counts failures across sessions and preserves the warning through expiry', async () => {
    const { id, token } = held('busy')
    const heartbeat = { attemptId: id, claimToken: token }
    const initial = await w.orchestrator.heartbeatAttempt(heartbeat)
    const first = blockRenewal('attempts')
    const second = blockRenewal('attempts')
    harness.clock.advanceSeconds(1800)
    const a = await first.addComment(comment())
    harness.clock.advanceSeconds(1799)
    const b = await second.addComment(comment())
    const warning = { count: 2, lastFailureAt: harness.clock.nowIso(), lastRenewedAt: initial.heartbeatAt }
    expect(await w.orchestrator.listComments(ticket())).toEqual([a, b])
    expect((await attemptOf(id)).leaseExpiresAt).toBe(initial.leaseExpiresAt)
    expect((await timeline()).renewalWarning).toEqual(warning)
    const detail = await w.orchestrator.getTicket({ ...ticket(), view: 'saved' })
    expect(detail.attempts[0]?.renewalWarning).toEqual(warning)
    await expect(first.heartbeatAttempt(heartbeat)).rejects.toThrow('private storage details')
    harness.clock.advanceSeconds(2)
    expect(await timeline()).toMatchObject({ state: 'lease_expired', renewalWarning: warning })
    await expect(first.heartbeatAttempt(heartbeat)).rejects.toMatchObject({ code: 'expired_claim' })
    await expect(w.orchestrator.claimTicket({ runId: w.runId, ticketId: ticket().ticketId, worker: { label: 'next' } }))
      .rejects.toMatchObject({ code: 'needs_reconciliation' })
  })

  it('clears on a successful automatic renewal or heartbeat, even within a clock tick', async () => {
    const worker = blockRenewal('attempts')
    const { id, token } = held('busy')
    await worker.addComment(comment())
    expect((await timeline()).renewalWarning).toEqual({ count: 1, lastFailureAt: harness.clock.nowIso(), lastRenewedAt: null })
    await w.orchestrator.addComment(comment())
    expect((await timeline()).renewalWarning).toBeUndefined()
    await worker.addComment(comment())
    expect((await timeline()).renewalWarning?.count).toBe(1)
    await w.orchestrator.heartbeatAttempt({ attemptId: id, claimToken: token })
    expect((await timeline()).renewalWarning).toBeUndefined()
    const changes = (await w.orchestrator.listEvents({ runId: w.runId })).events.filter((e) => e.kind.includes('renewal'))
    expect(changes.map((e) => e.kind)).toEqual(['attempt.renewal_failed', 'attempt.renewal_recovered', 'attempt.renewal_failed', 'attempt.renewal_recovered'])
    for (const event of changes) expect(event.payload).toEqual({ attemptId: id })
  })
})

describe('diagnostics during a storage failure', () => {
  it('does not lose a successful renewal when the warning cannot be cleared', async () => {
    const worker = blockRenewal('attempts')
    await worker.addComment(comment())
    const db = w.orchestrator.ctx().db
    db.exec(`CREATE TEMP TRIGGER block_clear BEFORE DELETE ON meta
      WHEN OLD.key LIKE 'lease_renewal:%' BEGIN SELECT RAISE(ABORT, 'private diagnostic details'); END`)
    harness.clock.advanceSeconds(40)
    const { id, token } = held('busy')
    await w.orchestrator.addComment(comment())
    expect((await attemptOf(id)).heartbeatAt).toBe(harness.clock.nowIso())
    expect((await timeline()).renewalWarning).toBeUndefined()
    await worker.addComment(comment())
    expect((await timeline()).renewalWarning?.count).toBe(1)
    harness.clock.advanceSeconds(40)
    const heartbeat = await w.orchestrator.heartbeatAttempt({ attemptId: id, claimToken: token })
    expect(heartbeat.heartbeatAt).toBe(harness.clock.nowIso())
    expect((await timeline()).renewalWarning).toBeUndefined()
  })

  it('preserves command success when writing the warning fails and the fallback cannot report it', async () => {
    const worker = blockRenewal('attempts')
    worker.ctx().db.exec(`CREATE TEMP TRIGGER block_diagnostic BEFORE INSERT ON meta
      WHEN NEW.key LIKE 'lease_renewal:%' BEGIN SELECT RAISE(ABORT, 'private diagnostic details'); END`)
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('stderr unavailable') })
    try {
      const saved = await worker.addComment(comment())
      expect(await w.orchestrator.listComments(ticket())).toEqual([saved])
      expect(warning.mock.calls).toEqual([['Automatic lease renewal failed. Check the claim with an explicit heartbeat.']])
      expect((await timeline()).renewalWarning).toBeUndefined()
    } finally {
      warning.mockRestore()
    }
  })
})

describe('automatic renewal of a card after a committed message', () => {
  it('shows card message failures across sessions, recovers and retains context when a later lease expires', async () => {
    const desktop = harness.open('desktop')
    const card = await desktop.createKanbanCard({ title: 'Active card', acceptanceCriteria: ['Verified'] })
    const ref = { cardId: card.id }
    await desktop.playKanbanCard(ref)
    const packet = await w.orchestrator.claimKanbanCard(ref)
    const worker = blockRenewal('kanban_attempts')
    const claimToken = packet.claimToken ?? ''
    const message = { ...ref, claimToken, body: 'Working' }
    const beat = { attemptId: packet.attemptId, claimToken }
    const latest = async () => (await desktop.getKanbanCard(ref)).attempts.at(-1)
    const a = await worker.addKanbanMessage(message)
    expect(await desktop.listKanbanMessages(ref)).toEqual([a])
    expect((await latest())?.renewalWarning?.count).toBe(1)
    await w.orchestrator.addKanbanMessage(message)
    expect((await latest())?.renewalWarning).toBeUndefined()
    const changes = (await desktop.listEvents({})).events.filter((e) => e.kind.includes('renewal'))
    expect(changes.map((e) => e.kind)).toEqual(['kanban.renewal_failed', 'kanban.renewal_recovered'])
    for (const event of changes) expect(event.payload).toEqual({ attemptId: packet.attemptId, cardId: card.id })
    await worker.addKanbanMessage(message)
    await expect(worker.heartbeatKanbanCard(beat)).rejects.toThrow('private storage details')
    const renewed = await w.orchestrator.heartbeatKanbanCard(beat)
    expect((await latest())?.renewalWarning).toBeUndefined()
    await worker.addKanbanMessage(message)
    harness.clock.advanceSeconds(3599)
    await worker.addKanbanMessage(message)
    const warning = { count: 2, lastFailureAt: harness.clock.nowIso(), lastRenewedAt: renewed.heartbeatAt }
    expect((await latest())?.renewalWarning).toEqual(warning)
    harness.clock.advanceSeconds(2)
    expect(await latest()).toMatchObject({ state: 'lease_expired', renewalWarning: warning })
    await expect(w.orchestrator.claimKanbanCard(ref)).rejects.toMatchObject({ code: 'play_required' })
  })
})

it.each(['{broken', '{"count":1,"lastFailureAt":"private","lastRenewedAt":null}'])('ignores damaged local warning %s when reading a ticket', async (value) => {
  w.orchestrator.ctx().db.run('INSERT INTO meta (key, value) VALUES (?, ?)', `lease_renewal:${held('busy').id}`, value)
  expect((await timeline()).renewalWarning).toBeUndefined()
  expect((await w.orchestrator.getTicket({ ...ticket(), view: 'saved' })).attempts[0]?.renewalWarning).toBeUndefined()
})
