import { z } from 'zod'
import type { ChatRole } from './chat'

const CALLSIGN_ROLES = ['Magos', 'Lexmechanic', 'Techmarine', 'Artis', 'Acolyte', 'Inquisitor', 'Servitor'] as const
export const callsignSchema = z.strictObject({
  role: z.enum(CALLSIGN_ROLES),
  ticketKey: z.string().regex(/^[A-Za-z0-9]{1,12}-\d{1,9}$/).nullable(),
  ordinal: z.number().int().min(1).max(9999).nullable(),
  purpose: z.string().max(80).nullable(),
  ticketVerified: z.boolean()
})
export type Callsign = z.infer<typeof callsignSchema>

type CallsignChat = { role: ChatRole; runId?: string; repairIncidentId?: string }

/** The roles only a chat record grants: a model label never names one. */
const isRootRole = (role: Callsign['role']): boolean => role === 'Magos' || role === 'Lexmechanic' || role === 'Techmarine' || role === 'Artis'
type ParsedCallsignLabel = {
  role: 'Acolyte' | 'Inquisitor' | 'Servitor'
  ticketKey: string | null
  purpose: string | null
}

/** Keep labels plain text and bounded before interpreting their display-only role. */
export function cleanLabel(label: string): string {
  return label.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

export function parseCallsignLabel(label: string): ParsedCallsignLabel | null {
  const cleaned = cleanLabel(label)
  // Keep the key pattern aligned with core/schemas.ts without importing core into shared code.
  const keyed = /^(Acolyte|Inquisitor|Servitor):([A-Za-z0-9]{1,12}-\d{1,9})(?:\s+(.+))?$/.exec(cleaned)
  if (keyed) {
    return {
      role: keyed[1] as ParsedCallsignLabel['role'],
      ticketKey: keyed[2],
      purpose: keyed[3]?.slice(0, 80) ?? null
    }
  }
  const servitor = /^Servitor-(\d{1,4})(?:\s+(.+))?$/.exec(cleaned)
  return servitor ? { role: 'Servitor', ticketKey: null, purpose: servitor[2]?.slice(0, 80) ?? null } : null
}

/**
 * The renderer may derive only a root identity; subagent identities are stamped by main. A tooling repair chat (one
 * `recover_tooling` started, so its record holds the incident) is the Techmarine before any other role it carries.
 */
export function rootCallsignOf(chat: CallsignChat): Callsign | null {
  const role = chat.repairIncidentId !== undefined
    ? 'Techmarine'
    : chat.role === 'orchestrator' && chat.runId
      ? 'Magos'
      : chat.role === 'planner' ? 'Lexmechanic' : chat.role === 'artist' ? 'Artis' : null
  return role === null ? null : { role, ticketKey: null, ordinal: null, purpose: null, ticketVerified: false }
}

/** Main resolves record bindings before model-supplied labels; labels never grant root roles. */
export function resolveCallsign({
  chat, threadId, label, boundTicketKey, servitorOrdinal
}: {
  chat: CallsignChat
  threadId: string | null
  label: string
  boundTicketKey: string | null
  servitorOrdinal: number
}): Callsign | null {
  if (threadId === null) return rootCallsignOf(chat)
  const parsed = parseCallsignLabel(label)
  const purpose = parsed?.purpose ?? null
  if (boundTicketKey !== null) {
    return {
      role: parsed?.ticketKey ? parsed.role : 'Acolyte',
      ticketKey: boundTicketKey,
      ordinal: null,
      purpose,
      ticketVerified: true
    }
  }
  if (parsed?.ticketKey) {
    return { ...parsed, ordinal: null, ticketVerified: false }
  }
  return {
    role: 'Servitor',
    ticketKey: null,
    ordinal: servitorOrdinal,
    purpose,
    ticketVerified: false
  }
}

/** A thread's stamp when it names a subagent; `null` for a thread stored before callsigns or forged with a root role. */
export function subagentCallsign(callsign: Callsign | undefined): Callsign | null {
  return callsign === undefined || isRootRole(callsign.role) ? null : callsign
}

/**
 * Every Servitor ordinal one chat's threads hold, from the records only, never from a model's Servitor-N label. A
 * stamped Servitor keeps its own; each unstamped (legacy) thread, in item order, takes the lowest ordinal nothing
 * else holds. Main and the renderer share this, so a legacy thread keeps one name from its first render to the stamp
 * main gives it later, and new stamps (always above every held ordinal) never renumber it.
 */
export function servitorOrdinals(threads: readonly { id: string; callsign?: Callsign }[]): Map<string, number> {
  const ordinals = new Map<string, number>()
  const held = new Set<number>()
  for (const { id, callsign } of threads) {
    if (callsign?.role === 'Servitor' && callsign.ordinal !== null) {
      ordinals.set(id, callsign.ordinal)
      held.add(callsign.ordinal)
    }
  }
  let next = 1
  for (const { id, callsign } of threads) {
    if (subagentCallsign(callsign) !== null) continue
    while (held.has(next)) next++
    ordinals.set(id, next)
    held.add(next)
  }
  return ordinals
}

/** The ordinal the next new Servitor gets: above every one held, legacy threads' included. */
export function nextServitorOrdinal(ordinals: ReadonlyMap<string, number>): number {
  let highest = 0
  for (const ordinal of ordinals.values()) highest = Math.max(highest, ordinal)
  return highest + 1
}

/** Labels are display-only; main resolves identity and verification separately. A numbered root shows its ordinal. */
export function formatCallsign(c: Callsign): string {
  if (isRootRole(c.role)) return c.ordinal === null ? c.role : `${c.role}-${c.ordinal}`
  if (c.ticketKey !== null) return `${c.role}:${c.ticketKey}`
  if (c.role === 'Servitor' && c.ordinal !== null) return `Servitor-${c.ordinal}`
  return c.role
}
