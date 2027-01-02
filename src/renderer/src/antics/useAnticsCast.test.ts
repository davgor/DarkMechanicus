// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AttentionItem, PendingPrompt } from '../../../shared/agents/agentChat'
import type { Callsign } from '../../../shared/agents/callsign'
import type { ChatItem } from '../../../shared/agents/chat'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import type { AgentStatus } from '../agentTree/agentTreeModel'
import { addDooder, createAntics, setState, stepAntics, type Antics } from './engine/behaviors'
import { FIXTURE_SCENE } from './engine/fixtureScene'
import { stageSeed } from './cast'
import {
  anticsCast, ARRIVE_MS, CAST_CAP, castMemory, dooderRole, EXIT_MS, folderCastInput, useAnticsCast, visitorState,
  type CastAgent, type CastInput, type CastMemory, type CastResult
} from './useAnticsCast'

const AT = '2026-11-30T10:00:00.000Z'
const ORCHESTRATOR = { role: 'orchestrator' as const, runId: 'rn_1' }
const PLANNER = { role: 'planner' as const }
const REPAIR_CHAT = { role: 'orchestrator' as const, repairIncidentId: 'ti_self' }

const callsign = (role: Callsign['role'], ticketKey: string | null = null): Callsign =>
  ({ role, ticketKey, ordinal: role === 'Servitor' && ticketKey === null ? 1 : null, purpose: null, ticketVerified: ticketKey !== null })

/** A `thread` item as main stores it: stamped with its callsign, in its protocol's id shape. */
function thread(id: string, role: Callsign['role'] | null, state: 'running' | 'done' | 'failed', ticketKey: string | null = null): ChatItem {
  return { kind: 'thread', id, at: AT, parentItemId: null, label: role ?? 'Subagent', state, ...(role === null ? {} : { callsign: callsign(role, ticketKey) }) }
}

function attention(threadId: string | null): AttentionItem {
  return { chatId: 'chat_1', promptId: `p_${threadId ?? 'main'}`, kind: 'approval', threadId, callsign: null, arbitration: 'off', title: 'Run tests?', shown: true }
}

function pending(threadId: string | null): PendingPrompt {
  return { id: 'pp_1', title: 'Run tests?', detail: '', threadId, callsign: null, attributed: threadId !== null,
    arbitration: { state: 'off', reason: null }, kind: 'approval', request: { kind: 'other', outsideSandbox: false, text: 'Run tests?', missing: 0 }, options: [] }
}

function repair(startup: OpenRepair['startup'], available: OpenRepair['available'] = null, incidentId = 'ti_1'): OpenRepair {
  return { incidentId, callerChatId: 'chat_1', callerBinding: { role: 'orchestrator', runId: 'rn_1', epicId: 'ep_1' }, cardId: null,
    cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket', repair: { folder: '/src/dm', chatId: 'chat_tm' }, startup, available }
}

const agent = (id: string, chip: string | null, status: AgentStatus): CastAgent => ({ id, chip, status })

function input(agents: CastAgent[], overrides: Partial<CastInput> = {}): CastInput {
  return { chat: ORCHESTRATOR, leadWaiting: false, agents, repairs: [], ...overrides }
}

/** The cast's `id:role:state` triples, the lead first. */
function summary(cast: CastResult['cast']): string[] {
  return cast.map((spec) => `${spec.id}:${spec.role}:${spec.state}${spec.lead ? ':lead' : ''}`)
}

/** Computes the cast once at `now`, then again after every newcomer has arrived. */
function settled(value: CastInput, memory: CastMemory = castMemory(), now = 0): string[] {
  anticsCast(value, memory, now)
  return summary(anticsCast(value, memory, now + ARRIVE_MS).cast)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the lead per chat role', () => {
  it('an orchestrator chat with an Acolyte running and an Inquisitor needing the person: Magos lead, Acolyte working, Inquisitor waiting', () => {
    const items = [thread('th_a', 'Acolyte', 'running', 'DM-1'), thread('th_i', 'Inquisitor', 'running', 'DM-1')]
    const value = folderCastInput({ chat: ORCHESTRATOR, items, pending: null, attention: [attention('th_i')], repairs: [] })
    expect(settled(value)).toEqual(['lead:magos:working:lead', 'th_a:acolyte:working', 'th_i:inquisitor:waiting'])
  })

  it('a planner chat: the Lexmechanic leads', () => {
    const value = folderCastInput({ chat: PLANNER, items: [thread('th_s', 'Servitor', 'running')], pending: null, attention: [], repairs: [] })
    expect(settled(value)).toEqual(['lead:lexmechanic:working:lead', 'th_s:servitor:working'])
  })

  it('a repair chat (repairIncidentId) with a worker running: the Techmarine leads, repairing, and the Acolyte works', () => {
    const value = folderCastInput({ chat: REPAIR_CHAT, items: [thread('th_a', 'Acolyte', 'running', 'DM-9')], pending: null, attention: [], repairs: [] })
    expect(settled(value)).toEqual(['lead:techmarine:repairing:lead', 'th_a:acolyte:working'])
    expect(settled({ ...value, leadRepair: 'fixed' })[0]).toBe('lead:techmarine:fixed:lead')
  })

  it('an orchestrator chat outside a run: the Magos still leads', () => {
    const value = folderCastInput({ chat: { role: 'orchestrator' }, items: [thread('th_a', 'Acolyte', 'running')], pending: null, attention: [], repairs: [] })
    expect(settled(value)).toEqual(['lead:magos:working:lead', 'th_a:acolyte:working'])
  })

  it('a worker’s or reviewer’s chat has no lead: nobody herds', () => {
    for (const chat of [{ role: 'worker' as const }, { role: 'reviewer' as const }]) {
      const value = folderCastInput({ chat, items: [thread('th_a', 'Acolyte', 'running')], pending: null, attention: [], repairs: [] })
      expect(settled(value), chat.role).toEqual(['th_a:acolyte:working'])
    }
  })

  it('a prompt with no thread (unattributed, or the chat’s own) waves the lead; with no lead it waves no one', () => {
    const chatPrompt = folderCastInput({ chat: ORCHESTRATOR, items: [], pending: pending(null), attention: [], repairs: [] })
    expect(settled(chatPrompt)).toEqual(['lead:magos:waiting:lead'])
    const listed = folderCastInput({ chat: PLANNER, items: [], pending: null, attention: [attention(null)], repairs: [] })
    expect(settled(listed)).toEqual(['lead:lexmechanic:waiting:lead'])
    const leaderless = folderCastInput({ chat: { role: 'worker' }, items: [thread('th_a', 'Acolyte', 'running')], pending: pending(null), attention: [], repairs: [] })
    expect(settled(leaderless)).toEqual(['th_a:acolyte:working'])
  })
})

describe('the role and status mapping', () => {
  it('gives each callsign role its dooder: the Acolyte the mascot’s, the Inquisitor and Servitor theirs, anything else a Servitor', () => {
    expect([dooderRole('Acolyte'), dooderRole('Inquisitor'), dooderRole('Servitor'), dooderRole(null), dooderRole('Magos')])
      .toEqual(['acolyte', 'inquisitor', 'servitor', 'servitor', 'servitor'])
  })

  it('maps every AgentStatus: running works, needs_you waits, idle idles, failed fails, done leaves', () => {
    const memory = castMemory()
    const statuses: AgentStatus[] = ['running', 'needs_you', 'idle', 'failed', 'done']
    const live = (status: AgentStatus) => statuses.map((_, index) => agent(`n${index}`, 'Acolyte', status === 'running' ? 'running' : 'idle'))
    settled(input(live('running')), memory)
    const cast = anticsCast(input(statuses.map((status, index) => agent(`n${index}`, 'Acolyte', status))), memory, ARRIVE_MS + 1)
    expect(summary(cast.cast).slice(1)).toEqual(['n0:acolyte:working', 'n1:acolyte:waiting', 'n2:acolyte:idle', 'n3:acolyte:failed', 'n4:acolyte:leave'])
  })

  it('casts a new node arriving first, then acting out its status', () => {
    const memory = castMemory()
    const value = input([agent('th_a', 'Acolyte', 'running')])
    const first = anticsCast(value, memory, 1000)
    expect(summary(first.cast)).toEqual(['lead:magos:working:lead', 'th_a:acolyte:arrive'])
    expect(first.wakeAt).toBe(1000 + ARRIVE_MS)
    expect(summary(anticsCast(value, memory, 1000 + ARRIVE_MS).cast)[1]).toBe('th_a:acolyte:working')
  })

  it('reads the folder chat’s own pending prompt and needs-you items for its threads, from Claude and Skitarii thread items alike', () => {
    // Claude names a thread after its spawning tool use; Skitarii (OMP) after its subagent id.
    const claude = [thread('thread:toolu_T1_worker1', 'Acolyte', 'running', 'DM-1'), thread('thread:toolu_T1_review', 'Inquisitor', 'running', 'DM-2')]
    const omp = [thread('agent_T1_1', 'Acolyte', 'running', 'DM-1'), thread('agent_T1_review', 'Inquisitor', 'running', 'DM-2')]
    const fromClaude = folderCastInput({ chat: ORCHESTRATOR, items: claude, pending: pending('thread:toolu_T1_review'), attention: [], repairs: [] })
    expect(settled(fromClaude).slice(1)).toEqual(['thread:toolu_T1_worker1:acolyte:working', 'thread:toolu_T1_review:inquisitor:waiting'])
    const fromOmp = folderCastInput({ chat: ORCHESTRATOR, items: omp, pending: null, attention: [attention('agent_T1_review')], repairs: [] })
    expect(settled(fromOmp).slice(1)).toEqual(['agent_T1_1:acolyte:working', 'agent_T1_review:inquisitor:waiting'])
  })

  it('a thread stored without a callsign is a Servitor; a queued prompt not yet shown waits on no one', () => {
    const queued = { ...attention('th_x'), shown: false }
    const value = folderCastInput({ chat: ORCHESTRATOR, items: [thread('th_x', null, 'running')], pending: null, attention: [queued], repairs: [] })
    expect(settled(value).slice(1)).toEqual(['th_x:servitor:working'])
  })
})

describe('removal and history', () => {
  it('sends a removed node off (leave), then drops it from the cast once it has had EXIT_MS to walk out', () => {
    const memory = castMemory()
    settled(input([agent('th_a', 'Acolyte', 'running'), agent('th_s', 'Servitor', 'running')]), memory)
    const gone = anticsCast(input([agent('th_s', 'Servitor', 'running')]), memory, 5000)
    expect(summary(gone.cast)).toEqual(['lead:magos:working:lead', 'th_a:acolyte:leave', 'th_s:servitor:working'])
    expect(gone.wakeAt).toBe(5000 + EXIT_MS)
    expect(summary(anticsCast(input([agent('th_s', 'Servitor', 'running')]), memory, 5000 + EXIT_MS).cast))
      .toEqual(['lead:magos:working:lead', 'th_s:servitor:working'])
  })

  it('never casts threads already finished when first seen (stored history on reopen), even if they show up later', () => {
    const memory = castMemory()
    const reopened = folderCastInput({ chat: ORCHESTRATOR, pending: null, attention: [], repairs: [],
      items: [thread('th_old', 'Acolyte', 'done'), thread('th_bad', 'Servitor', 'failed'), thread('th_now', 'Inquisitor', 'running')] })
    expect(settled(reopened, memory)).toEqual(['lead:magos:working:lead', 'th_now:inquisitor:working'])
    const later = { ...reopened, agents: [...reopened.agents, agent('th_old', 'Acolyte', 'running')] }
    expect(summary(anticsCast(later, memory, 2 * ARRIVE_MS).cast)).toEqual(['lead:magos:working:lead', 'th_now:inquisitor:working'])
  })
})

describe('the cap', () => {
  it('draws at most CAST_CAP actors: the lead, the Techmarines, then running and waiting before idle and leaving, in stable first-seen order', () => {
    const memory = castMemory()
    const crowd = Array.from({ length: 14 }, (_, index) => agent(`th_${String(index).padStart(2, '0')}`, 'Acolyte', 'idle'))
    const value = input(crowd, { repairs: [repair('running')] })
    const first = settled(value, memory)
    expect(first).toHaveLength(CAST_CAP)
    expect(first.slice(0, 3)).toEqual(['lead:magos:working:lead', 'techmarine-ti_1:techmarine:repairing', 'th_00:acolyte:idle'])
    expect(first.at(-1)).toBe('th_09:acolyte:idle')
    // th_13 starts running: it takes the last idle one's slot, and the cast keeps its first-seen order.
    const busier = { ...value, agents: crowd.map((item) => item.id === 'th_13' ? { ...item, status: 'running' as const } : item) }
    const next = summary(anticsCast(busier, memory, 2 * ARRIVE_MS).cast)
    expect(next).toHaveLength(CAST_CAP)
    expect(next.slice(-2)).toEqual(['th_08:acolyte:idle', 'th_13:acolyte:working'])
    // The same input again gives the same order.
    expect(summary(anticsCast(busier, memory, 2 * ARRIVE_MS).cast)).toEqual(next)
  })
})

describe('the Techmarine visitor', () => {
  it('maps a repair: startup running → repairing; a fix available → fixed; not started or failed → idle', () => {
    expect([visitorState(repair('running')), visitorState(repair('running', { version: '1.0.0' })),
      visitorState(repair('not_started')), visitorState(repair('failed'))]).toEqual(['repairing', 'fixed', 'idle', 'idle'])
  })

  it('a Magos chat with an open incident running, then available, then closed: a Techmarine repairing, then fixed, then leaving', () => {
    const memory = castMemory()
    const step = (repairs: OpenRepair[], now: number): string[] =>
      summary(anticsCast(folderCastInput({ chat: ORCHESTRATOR, items: [], pending: null, attention: [], repairs }), memory, now).cast)
    expect(step([repair('running')], 0)).toEqual(['lead:magos:working:lead', 'techmarine-ti_1:techmarine:repairing'])
    expect(step([repair('running', { version: '1.0.0' })], 1000)).toEqual(['lead:magos:working:lead', 'techmarine-ti_1:techmarine:fixed'])
    expect(step([], 2000)).toEqual(['lead:magos:working:lead', 'techmarine-ti_1:techmarine:leave'])
    expect(step([], 2000 + EXIT_MS)).toEqual(['lead:magos:working:lead'])
  })

  it('waits idle by the cogitator while a restart is pending, and visits only the chats that escalated', () => {
    const memory = castMemory()
    const value = folderCastInput({ chat: ORCHESTRATOR, items: [], pending: null, attention: [], repairs: [repair('not_started')] })
    expect(summary(anticsCast(value, memory, 0).cast)[1]).toBe('techmarine-ti_1:techmarine:idle')
  })
})

describe('acting it out', () => {
  it('a Servitor node that turns failed stumbles, then leaves through a door', () => {
    const memory = castMemory()
    const antics: Antics = createAntics(FIXTURE_SCENE, 7)
    for (const spec of anticsCast(input([agent('th_s', 'Servitor', 'running')]), memory, 0).cast) addDooder(antics, spec)
    for (let index = 0; index < 300; index++) stepAntics(antics)
    const failed = anticsCast(input([agent('th_s', 'Servitor', 'failed')]), memory, 10_000).cast.find((spec) => spec.id === 'th_s')!
    expect(failed).toMatchObject({ role: 'servitor', state: 'failed' })
    setState(antics, failed.id, failed.state)
    const actions: string[] = []
    for (let index = 0; index < 1500 && antics.world.actors.some((actor) => actor.id === 'th_s'); index++) {
      stepAntics(antics)
      const action = antics.world.actors.find((actor) => actor.id === 'th_s')?.action
      if (action !== undefined && action !== actions.at(-1)) actions.push(action)
    }
    // Down for a moment after the stumble, then off to the nearest door at a walk or a run.
    expect(actions[0]).toBe('stumble')
    expect(actions.slice(1).filter((action) => action === 'walk' || action === 'run')).not.toHaveLength(0)
    expect(antics.world.actors.some((actor) => actor.id === 'th_s')).toBe(false)
  })
})

describe('useAnticsCast', () => {
  it('re-casts a newcomer from arrive to its status after ARRIVE_MS, keeps one memory per chat and seeds per chat', () => {
    vi.useFakeTimers()
    const value = input([agent('th_a', 'Acolyte', 'running')])
    const hook = renderHook(({ chatId }) => useAnticsCast('/w', chatId, value), { initialProps: { chatId: 'c1' } })
    expect(hook.result.current.cast.map((spec) => spec.state)).toEqual(['working', 'arrive'])
    expect(hook.result.current.seed).toBe(stageSeed('/w', 'c1'))
    act(() => { vi.advanceTimersByTime(ARRIVE_MS) })
    expect(hook.result.current.cast.map((spec) => spec.state)).toEqual(['working', 'working'])
    hook.rerender({ chatId: 'c2' })
    expect(hook.result.current.cast.map((spec) => spec.state)).toEqual(['working', 'arrive'])
    expect(hook.result.current.seed).toBe(stageSeed('/w', 'c2'))
  })
})
