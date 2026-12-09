import type { Ctx } from '../context'
import type { DraftDeps } from '../plan/draftOps'
import { type InitialPlanIds, maxKeyNumber } from '../plan/normalize'
import { allProjectKeys, keyPrefix } from '../repo/kanbanKeys'
import { ticketAttachmentRefs } from './ticketAttachments'

/**
 * Id and key allocation for the tickets and sprints a draft edit creates, the project's repositories, and the refs of
 * the images a ticket names. `epicId` is the epic whose draft is edited: the draft ops check that draft themselves.
 */
export function draftDeps(ctx: Ctx, epicId?: string): DraftDeps {
  const prefix = keyPrefix(ctx.db)
  let next: number | null = null
  return {
    newId: (kind) => ctx.ids.next(kind),
    nextKey: () => {
      const number = next ?? maxKeyNumber(allProjectKeys(ctx.db)) + 1
      next = number + 1
      return `${prefix}-${number}`
    },
    repositories: () => ctx.repositories(),
    attachmentRefs: (ids, ticketId) => ticketAttachmentRefs(ctx.db, { ids, ticketId, epicId })
  }
}

/** Identities for a new plan's first sprint and its acceptance node, with the next free ticket key. */
export function initialPlanIds(ctx: Ctx): InitialPlanIds {
  const deps = draftDeps(ctx)
  return { sprintId: deps.newId('sprint'), ticketId: deps.newId('ticket'), ticketKey: deps.nextKey() }
}
