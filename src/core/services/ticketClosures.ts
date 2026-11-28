/**
 * Closing an optional ticket a run will not dispatch (`close_optional_ticket`, capability `ticket.close_optional`).
 * The orchestrator records why it is not needed; readiness then shows the ticket as `not_needed` instead of `ready`,
 * so it leaves the ready list. It is bookkeeping, never acceptance: the ticket's work status, the run's counts and
 * every checkpoint gate stay as they were (optional tickets never gate a sprint), and it grants no human authority.
 * Only an optional work ticket with no attempt in the run, that no other ticket requires, can be closed this way.
 */
import type { TicketExecutionView } from '../../shared/domain/views'
import { isAcceptanceTicket } from '../plan/acceptance'
import { isActiveRunState } from '../../shared/domain/status'
import { requireCapability } from '../authz'
import type { Ctx } from '../context'
import { fail } from '../errors'
import { LIMITS } from '../schemas'
import { maskSecretText } from '../storedSecrets'
import { appendEvent } from './events'
import { executionOf, loadRunContext } from './execution'
import { enqueueOutbox } from './outbox'
import { requireOwnedRun } from './runs'

export const TICKET_NOT_NEEDED_EVENT = 'ticket.not_needed'

interface CloseOptionalTicketInput {
  runId: string
  ticketId: string
  reason: string
}

function closeReason(value: string): string {
  const text = value.trim()
  if (text.length === 0) {
    fail('invalid_input', 'Say why the ticket is not needed.', { field: 'reason' })
  }
  if (text.length > LIMITS.shortText) {
    fail('invalid_input', `The reason can have at most ${LIMITS.shortText} characters.`, { field: 'reason', maximum: LIMITS.shortText })
  }
  return maskSecretText(text)
}

/** Records that the run will not dispatch an optional ticket, and why. Returns the ticket's execution view. */
export function closeOptionalTicket(ctx: Ctx, input: CloseOptionalTicketInput): TicketExecutionView {
  requireCapability(ctx.session, 'ticket.close_optional')
  const reason = closeReason(input.reason)
  return ctx.db.tx(() => {
    const run = requireOwnedRun(ctx, input.runId)
    if (!isActiveRunState(run.state)) {
      fail('run_not_active', `Run #${run.number} is ${run.state}.`, { runId: run.id, state: run.state })
    }
    const context = loadRunContext(ctx, run.id)
    const ticket =
      context.bundle.tickets.find((item) => item.id === input.ticketId) ??
      fail('not_found', `Ticket ${input.ticketId} is not part of this run's plan revision.`, { ticketId: input.ticketId })
    if (ticket.optional !== true || isAcceptanceTicket(ticket)) {
      fail('unauthorized_transition', `${ticket.key} is required: only an optional work ticket can be closed as not needed.`, { ticketId: ticket.id })
    }
    if (context.closures[ticket.id] !== undefined) {
      fail('conflict', `${ticket.key} is already closed as not needed.`, { ticketId: ticket.id })
    }
    if (context.attempts.some((attempt) => attempt.ticket_id === ticket.id)) {
      fail('conflict', `${ticket.key} was already dispatched in this run; only an undispatched ticket can be closed.`, { ticketId: ticket.id })
    }
    const dependent = context.bundle.edges.find((edge) => edge.from === ticket.id)
    if (dependent !== undefined) {
      fail('conflict', `${ticket.key} is required by another ticket of the plan, so it cannot be closed as not needed.`, {
        ticketId: ticket.id,
        dependentTicketId: dependent.to
      })
    }
    ctx.db.run(
      'INSERT INTO ticket_closures (run_id, ticket_id, reason, closed_at) VALUES (?, ?, ?, ?)',
      run.id,
      ticket.id,
      reason,
      ctx.clock.nowIso()
    )
    appendEvent(ctx, { kind: TICKET_NOT_NEEDED_EVENT, epicId: run.epic_id, runId: run.id, ticketId: ticket.id, payload: { reason } })
    enqueueOutbox(ctx, { kind: 'run_history', epicId: run.epic_id, runId: run.id })
    const views = executionOf({ ...context, closures: { ...context.closures, [ticket.id]: reason } }).tickets
    return views.find((view) => view.ticketId === ticket.id) ?? fail('not_found', `Ticket ${ticket.id} has no execution state.`)
  })
}
