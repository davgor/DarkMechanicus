import { describe, expect, it } from 'vitest'
import { makeBundle, makeTicket, tid } from '../../test/bundles'
import { claim, errorCode, eventKinds, lastEventPayload, startedRun } from '../../test/execution'
import { createTestCtx, withRole } from '../../test/testContext'
import { claimTicket } from './attempts'
import { runExecution } from './execution'
import { cancelRun, getRun } from './runs'
import { closeOptionalTicket } from './ticketClosures'
import type { PlanBundle } from '../../shared/domain/bundle'

const REASON = 'The sprint goal was met without the optional polish.'

/** Sprint 1: DM-1 (required), DM-2 (optional), DM-3 (optional, required by DM-4), DM-4 (required). */
function plan(): PlanBundle {
  const base = makeBundle([[1, 2, 3, 4]], [[3, 4]])
  return {
    ...base,
    tickets: base.tickets.map((ticket) => (ticket.id === tid(2) || ticket.id === tid(3) ? makeTicket(Number(ticket.key.slice(3)), { optional: true }) : ticket))
  }
}

function world() {
  const ctx = createTestCtx()
  const orchestrator = withRole(ctx, 'orchestrator')
  const { runId } = startedRun(ctx, { bundle: plan() })
  const close = (ticket: number, reason = REASON) => closeOptionalTicket(orchestrator, { runId, ticketId: tid(ticket), reason })
  const ticketOf = (ticket: number) => runExecution(ctx, runId).tickets.find((item) => item.ticketId === tid(ticket))
  return { ctx, orchestrator, runId, close, ticketOf }
}

describe('closeOptionalTicket', () => {
  it('closes an optional, undispatched ticket with its reason, so it leaves the ready list and the counts', () => {
    const { ctx, orchestrator, runId, close, ticketOf } = world()
    expect(ticketOf(2)?.state).toBe('ready')
    const before = getRun(orchestrator, { runId })?.counts
    const closed = close(2)
    expect(closed).toMatchObject({ ticketId: tid(2), state: 'not_needed', notNeededReason: REASON, blockers: [] })
    expect(ticketOf(2)).toMatchObject({ state: 'not_needed', notNeededReason: REASON })
    const after = getRun(orchestrator, { runId })?.counts
    expect(after?.accepted).toBe(before?.accepted)
    expect(after?.ready).toBe((before?.ready ?? 0) - 1)
    expect(eventKinds(ctx, 'ticket.')).toContain('ticket.not_needed')
    expect(lastEventPayload(ctx, 'ticket.not_needed')).toEqual({ reason: REASON })
    // Closing is bookkeeping, never acceptance: the ticket's work status is untouched and it cannot be claimed.
    expect(ctx.db.get<{ status: string }>('SELECT status FROM ticket_status WHERE ticket_id = ?', tid(2))?.status).toBe('backlog')
    expect(errorCode(() => claimTicket(orchestrator, { runId, ticketId: tid(2), worker: { label: 'w' } }))).toBe('conflict')
  })

  it('refuses a required ticket, a ticket another one requires, a dispatched ticket and an empty reason', () => {
    const { orchestrator, runId, close, ticketOf } = world()
    expect(errorCode(() => close(1))).toBe('unauthorized_transition')
    expect(errorCode(() => close(3))).toBe('conflict')
    claim(orchestrator, runId, 2)
    expect(errorCode(() => close(2))).toBe('conflict')
    expect(errorCode(() => closeOptionalTicket(orchestrator, { runId, ticketId: tid(2), reason: '   ' }))).toBe('invalid_input')
    expect(ticketOf(1)?.state).toBe('ready')
    expect(ticketOf(2)?.state).toBe('running')
  })

  it('refuses closing twice and needs the orchestrator capability', () => {
    const { ctx, runId, close } = world()
    close(2)

    expect(errorCode(() => close(2))).toBe('conflict')
    expect(errorCode(() => closeOptionalTicket(withRole(ctx, 'worker'), { runId, ticketId: tid(2), reason: REASON }))).toBe('unauthorized')
  })

  it('refuses an unknown ticket, an overlong reason and a run that is not active', () => {
    const { orchestrator, runId, close } = world()
    expect(errorCode(() => closeOptionalTicket(orchestrator, { runId, ticketId: tid(99), reason: REASON }))).toBe('not_found')
    expect(errorCode(() => close(2, 'x'.repeat(5000)))).toBe('invalid_input')
    cancelRun(orchestrator, { runId })
    expect(errorCode(() => close(2))).toBe('run_not_active')
  })

  it('refuses an optional ticket the plan schedules in no sprint, since it has no execution state', () => {
    const ctx = createTestCtx()
    const orchestrator = withRole(ctx, 'orchestrator')
    const scheduled = plan()
    const bundle = { ...scheduled, tickets: [...scheduled.tickets, makeTicket(5, { optional: true })] }
    const { runId } = startedRun(ctx, { bundle })
    expect(errorCode(() => closeOptionalTicket(orchestrator, { runId, ticketId: tid(5), reason: REASON }))).toBe('not_found')
    expect(ctx.db.get('SELECT 1 FROM ticket_closures WHERE ticket_id = ?', tid(5))).toBeUndefined()
  })
})
