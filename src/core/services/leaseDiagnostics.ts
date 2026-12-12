import { z } from 'zod'
import type { RenewalWarning } from '../../shared/domain/views'
import type { Ctx } from '../context'
import { isBusyError, parseJson, toJson } from '../db/database'
import { DomainError } from '../errors'
import { appendEvent } from './events'

type Claim = { id: string; heartbeat_at: string | null } & ({ run_id: string; ticket_id: string } | { card_id: string })

const warningSchema = z.object({
  count: z.int().positive(),
  lastFailureAt: z.iso.datetime(),
  lastRenewedAt: z.iso.datetime().nullable()
})

function key(id: string): string {
  return `lease_renewal:${id}`
}

/** Only a rejected claim is an expected no-op. A failed verification query must reach the diagnostic boundary. */
export function isClaimRejection(error: unknown): boolean {
  return error instanceof DomainError && (error.code === 'stale_claim' || error.code === 'expired_claim')
}

/** No command arguments, tokens, unverified ids or raw storage errors, even on stderr. */
export function warnRenewalFailure(reason: 'renewal' | 'cleanup' = 'renewal'): void {
  try {
    console.warn(reason === 'cleanup'
      ? 'Lease renewed, but its previous warning may be stale.'
      : 'Automatic lease renewal failed. Check the claim with an explicit heartbeat.')
  } catch {
    // A closed stderr cannot undo the committed command.
  }
}

/** One machine-local summary per affected attempt. A later heartbeat supersedes even a missed cleanup. */
export function renewalFields(ctx: Ctx, id: string, heartbeatAt: string | null): { renewalWarning?: RenewalWarning } {
  const row = ctx.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key(id))
  if (!row) return {}
  try {
    const warning = warningSchema.safeParse(parseJson<unknown>(row.value, null))
    return warning.success && warning.data.lastRenewedAt === heartbeatAt ? { renewalWarning: warning.data } : {}
  } catch {
    // A damaged local diagnostic must not prevent inspection of the attempt.
    return {}
  }
}

function notify(ctx: Ctx, row: Claim, change: 'failed' | 'recovered'): void {
  const kind = `renewal_${change}`
  const attemptId = row.id
  if ('card_id' in row) {
    appendEvent(ctx, { kind: `kanban.${kind}`, payload: { attemptId, cardId: row.card_id } })
  } else {
    const run = ctx.db.get<{ epic_id: string }>('SELECT epic_id FROM runs WHERE id = ?', row.run_id)
    appendEvent(ctx, { kind: `attempt.${kind}`, epicId: run?.epic_id, runId: row.run_id, ticketId: row.ticket_id, payload: { attemptId } })
  }
}

/**
 * Snapshot a warning under the lease lock. Only clear that exact warning after commit, so a failed diagnostic
 * write cannot roll back a renewal and a later failure in another session cannot be cleared by this one.
 */
export function writeLease<T>(ctx: Ctx, write: (renewed: (row: Claim) => void) => T): T {
  let clear: (() => void) | undefined
  const result = ctx.db.tx(() => write((row) => {
    try {
      const prior = ctx.db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key(row.id))
      if (!prior) return
      clear = () => ctx.db.tx(() => {
        const deleted = ctx.db.run('DELETE FROM meta WHERE key = ? AND value = ?', key(row.id), prior.value)
        if (deleted.changes > 0) notify(ctx, row, 'recovered')
      })
    } catch {
      warnRenewalFailure('cleanup')
    }
  }))
  try {
    clear?.()
  } catch {
    warnRenewalFailure('cleanup')
  }
  return result
}

/** The failed lease transaction has rolled back. Recheck the holder and the last renewal before attributing it. */
function recordFailure(ctx: Ctx, verified: Claim, live: () => Claim | null): boolean {
  return ctx.db.tx(() => {
    const row = live()
    if (row === null || row.heartbeat_at !== verified.heartbeat_at) return false
    const prior = renewalFields(ctx, row.id, row.heartbeat_at).renewalWarning
    const warning: RenewalWarning = { count: (prior?.count ?? 0) + 1, lastFailureAt: ctx.clock.nowIso(), lastRenewedAt: row.heartbeat_at }
    ctx.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key(row.id), toJson(warning))
    notify(ctx, row, 'failed')
    return true
  })
}

/** Prove the claim before reserving the writer, then recheck under lock in case it ended while waiting. */
export function renewLiveClaim<T extends Claim>(ctx: Ctx, live: () => T | null, extend: (row: T) => void): void {
  const verified = live()
  if (verified === null) return
  try {
    writeLease(ctx, (renewed) => {
      const row = live()
      if (row === null) return
      extend(row)
      renewed(row)
    })
  } catch (error) {
    // Once the writer wait has already failed, a second writer transaction would repeat that entire wait.
    if (isBusyError(error) || !recordFailure(ctx, verified, live)) warnRenewalFailure()
  }
}
