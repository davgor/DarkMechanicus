/**
 * Who a chat's Antics stage shows, from the chat's live agent state. Reads only what the renderer already holds: the
 * chat record (its lead), the chat's agent tree (its sub-agents and their `AgentStatus`), the person's waiting prompts
 * (`state.pending` and the folder's needs-you list) and the open tooling repairs the chat escalated
 * (`recovery:openRepairs`). Nothing here starts, grants or writes.
 *
 * - The lead is the chat record's root role: the Techmarine of a repair chat, the Magos of an orchestrator chat (run
 *   or not), the Lexmechanic of a planner chat. Any other chat (a worker's, a reviewer's) has no lead, so nobody herds.
 * - Each sub-agent is the dooder of its callsign's role (Acolyte, Inquisitor; anything else is a Servitor). A new one
 *   arrives (`arrive` for `ARRIVE_MS`), then acts out its status: running works, needs-you waits (waves at the lead),
 *   failed stumbles then leaves, done leaves, idle idles. A sub-agent gone from the tree leaves. One already finished
 *   when first seen (stored history on reopen) is never cast.
 * - Each open repair the chat escalated brings a Techmarine visitor: repairing while its startup runs, fixed once a fix
 *   is available, idle by the cogitator otherwise, and leaving once the incident closes.
 * - At most `CAST_CAP` actors: the lead, then the Techmarines, then the working and waiting, the idle, the leaving; a
 *   dooder past the cap is not drawn until a slot frees. Ties keep first-seen order, and so does the cast.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { AttentionItem, PendingPrompt } from '../../../shared/agents/agentChat'
import type { ChatItem, ChatRecord } from '../../../shared/agents/chat'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import type { AgentStatus, AgentTreeNodeInput } from '../agentTree/agentTreeModel'
import { chatAgentNodes } from '../agentTree/chatAgentNodes'
import { leadOf, stageSeed, type LeadRepair, type StageCast } from './cast'
import type { DooderSpec } from './engine/behaviors'
import type { AnticsRole } from './engine/types'

type DooderState = DooderSpec['state']

/** At most this many actors, the lead included: the engine's budget. */
export const CAST_CAP = 12
/** A new sub-agent walks in from its door this long before it acts out its status. */
export const ARRIVE_MS = 3000
/** A leaving or failed dooder stays in the cast this long; the stage lets it finish walking out after. */
export const EXIT_MS = 15_000

/** One sub-agent of the chat's agent tree: its id, its callsign role (the tree's chip) and its status. */
export type CastAgent = Pick<AgentTreeNodeInput, 'id' | 'chip' | 'status'>

export interface CastInput {
  chat: Pick<ChatRecord, 'role' | 'runId' | 'repairIncidentId'>
  /** A Techmarine lead's repair: `fixed` once its fix is available. */
  leadRepair?: LeadRepair
  /** A prompt with no thread waits on the person: the lead waves. */
  leadWaiting: boolean
  /** The chat's sub-agents in tree order, the root excluded. */
  agents: readonly CastAgent[]
  /** The open repairs this chat escalated (`callerChatId` is the chat). */
  repairs: readonly OpenRepair[]
}

/** What the cast remembers between recomputes of one chat's stage. */
export interface CastMemory {
  /** Each cast sub-agent or visitor, with when it was first seen and its first-seen order. */
  seen: Map<string, { at: number; order: number }>
  /** Sub-agents first seen already finished: never cast. */
  history: Set<string>
  /** When each dooder began leaving (or failing). */
  exited: Map<string, number>
  /** The last state of each, for a removed one's `leave`. */
  roles: Map<string, AnticsRole>
}

export function castMemory(): CastMemory {
  return { seen: new Map(), history: new Set(), exited: new Map(), roles: new Map() }
}

const STATUS_STATES: Record<AgentStatus, DooderState> = {
  running: 'working', needs_you: 'waiting', failed: 'failed', done: 'leave', idle: 'idle'
}

const ROLE_OF_CHIP: Readonly<Record<string, AnticsRole>> = { Acolyte: 'acolyte', Inquisitor: 'inquisitor' }

/** A callsign role's dooder: the Acolyte's is the mascot; a sub-agent of no known role is a Servitor, the helper. */
export function dooderRole(chip: string | null): AnticsRole {
  return (chip === null ? undefined : ROLE_OF_CHIP[chip]) ?? 'servitor'
}

/** An open repair's Techmarine: repairing while its startup runs, fixed once a fix is available, else idle by the cogitator. */
export function visitorState(repair: Pick<OpenRepair, 'startup' | 'available'>): DooderState {
  if (repair.available !== null) return 'fixed'
  return repair.startup === 'running' ? 'repairing' : 'idle'
}

const EXITING: Partial<Record<DooderState, true>> = { failed: true, leave: true }
const ACTIVE: Partial<Record<DooderState, true>> = { arrive: true, working: true, waiting: true, repairing: true, fixed: true }

interface Candidate {
  spec: DooderSpec
  rank: number
  order: number
}

function rankOf(spec: DooderSpec): number {
  if (spec.lead) return 0
  if (spec.role === 'techmarine') return 1
  return ACTIVE[spec.state] ? 2 : EXITING[spec.state] ? 4 : 3
}

/** Remembers a dooder's first sighting; false for one first seen already finished, which is never cast. */
function sight(memory: CastMemory, id: string, state: DooderState, now: number): boolean {
  if (memory.history.has(id)) return false
  if (!memory.seen.has(id)) {
    if (EXITING[state]) {
      memory.history.add(id)
      return false
    }
    memory.seen.set(id, { at: now, order: memory.seen.size })
  }
  return true
}

/** The state shown now: `arrive` while a new sub-agent walks in; an exiting one is dropped once it has had `EXIT_MS`. */
function shownState(memory: CastMemory, spec: DooderSpec, now: number, arrives: boolean): DooderState | null {
  const { id, state } = spec
  if (EXITING[state]) {
    const since = memory.exited.get(id) ?? now
    memory.exited.set(id, since)
    return now - since >= EXIT_MS ? null : state
  }
  memory.exited.delete(id)
  return arrives && now - memory.seen.get(id)!.at < ARRIVE_MS ? 'arrive' : state
}

function candidate(memory: CastMemory, spec: DooderSpec, now: number, arrives: boolean): Candidate | null {
  const state = shownState(memory, spec, now, arrives)
  if (state === null) {
    memory.roles.delete(spec.id)
    return null
  }
  memory.roles.set(spec.id, spec.role)
  return { spec: { ...spec, state }, rank: rankOf({ ...spec, state }), order: memory.seen.get(spec.id)!.order }
}
/** The live sub-agents and visitors, and a `leave` for each one cast before and gone since. */
function crowd(input: CastInput, memory: CastMemory, now: number): Candidate[] {
  const live = new Set<string>()
  const found: Candidate[] = []
  const take = (spec: DooderSpec, arrives: boolean): void => {
    live.add(spec.id)
    if (!sight(memory, spec.id, spec.state, now)) return
    const entry = candidate(memory, spec, now, arrives)
    if (entry !== null) found.push(entry)
  }
  for (const repair of input.repairs) take({ id: `techmarine-${repair.incidentId}`, role: 'techmarine', state: visitorState(repair) }, false)
  for (const agent of input.agents) take({ id: agent.id, role: dooderRole(agent.chip), state: STATUS_STATES[agent.status] }, true)
  for (const [id, role] of memory.roles) {
    if (live.has(id)) continue
    const entry = candidate(memory, { id, role, state: 'leave' }, now, false)
    if (entry !== null) found.push(entry)
  }
  return found
}

/** When the cast next changes on its own: a newcomer done arriving, or a leaver dropped. */
function wakeAt(memory: CastMemory, cast: readonly DooderSpec[], now: number): number | null {
  const times = cast.flatMap((spec) => spec.state === 'arrive' ? [memory.seen.get(spec.id)!.at + ARRIVE_MS]
    : EXITING[spec.state] ? [memory.exited.get(spec.id)! + EXIT_MS] : [])
  const future = times.filter((time) => time > now)
  return future.length === 0 ? null : Math.min(...future)
}

/** A computed cast, the lead first, and when it next changes with no new input (null: not until the input changes). */
export interface CastResult {
  cast: DooderSpec[]
  wakeAt: number | null
}

/**
 * The chat's cast at `now`, the lead first, then everyone else in first-seen order; `memory` carries what earlier
 * recomputes saw. `wakeAt` is when it next changes with no new input (null: not until the input changes).
 */
export function anticsCast(input: CastInput, memory: CastMemory, now: number): CastResult {
  const lead = leadOf(input.chat, input.leadRepair)
  const everyone: Candidate[] = lead === null ? [] : [{ spec: input.leadWaiting ? { ...lead, state: 'waiting' } : lead, rank: 0, order: -1 }]
  everyone.push(...crowd(input, memory, now))
  const kept = new Set([...everyone].sort((a, b) => a.rank - b.rank || a.order - b.order).slice(0, CAST_CAP))
  const cast = everyone.filter((entry) => kept.has(entry)).sort((a, b) => a.order - b.order).map((entry) => entry.spec)
  return { cast, wakeAt: wakeAt(memory, cast, now) }
}

/**
 * The cast of one chat's stage, recomputed as its input changes and again whenever a newcomer finishes arriving or a
 * leaver is dropped. Its memory belongs to the chat: another chat starts afresh.
 */
export function useAnticsCast(folder: string | null, chatId: string, input: CastInput): StageCast {
  const key = JSON.stringify([folder, chatId])
  const memory = useRef<{ key: string; memory: CastMemory }>({ key, memory: castMemory() })
  if (memory.current.key !== key) memory.current = { key, memory: castMemory() }
  const [tick, setTick] = useState(0)
  const inputKey = JSON.stringify(input)
  const result = useMemo(() => anticsCast(JSON.parse(inputKey) as CastInput, memory.current.memory, Date.now()),
    // `tick` recomputes at `wakeAt`; the input is compared by value.
    [key, inputKey, tick])
  useEffect(() => {
    if (result.wakeAt === null) return undefined
    const timer = setTimeout(() => setTick((value) => value + 1), Math.max(0, result.wakeAt - Date.now()))
    return () => clearTimeout(timer)
  }, [result])
  const seed = useMemo(() => stageSeed(folder, chatId), [folder, chatId])
  return useMemo(() => ({ cast: result.cast, seed }), [result, seed])
}

/** The threads that wait on the person: the chat's own pending prompt's and the folder's needs-you items for it. */
function waitingThreads(pending: PendingPrompt | null, attention: readonly AttentionItem[]): { threads: Set<string>; lead: boolean } {
  const threads = new Set<string>()
  let lead = false
  for (const threadId of [...(pending === null ? [] : [pending.threadId]), ...attention.filter((item) => item.shown).map((item) => item.threadId)]) {
    if (threadId === null) lead = true
    else threads.add(threadId)
  }
  return { threads, lead }
}

/**
 * A folder GUI chat's cast input: its sub-agents from its own items (`chatAgentNodes`), waiting where its pending
 * prompt or a needs-you item names their thread, the lead waving for a prompt with no thread.
 */
export function folderCastInput({ chat, items, pending, attention, repairs }: {
  chat: CastInput['chat']
  items: readonly ChatItem[]
  pending: PendingPrompt | null
  attention: readonly AttentionItem[]
  repairs: readonly OpenRepair[]
}): CastInput {
  const waiting = waitingThreads(pending, attention)
  const nodes = chatAgentNodes({
    root: { id: '', chat, fallbackName: '', secondary: '', status: 'idle', startedAt: null, endedAt: null },
    items, savedTickets: [], needsYou: waiting.threads
  })
  return { chat, leadWaiting: waiting.lead, agents: nodes.slice(1).map(({ id, chip, status }) => ({ id, chip, status })), repairs }
}
