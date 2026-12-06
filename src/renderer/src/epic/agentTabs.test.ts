import { describe, expect, it } from 'vitest'
import type { ChatRecord } from '../../../shared/agents/chat'
import { chatRecord } from '../__mocks__/fixtures'
import { runView } from './__mocks__/fixtures'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import {
  agentTabs, cycleTab, epicRepairs, reopenableChats, repairState, repairTabName, runMagosId, tabAfterClose,
  type AgentTabSignals, type AgentTabsInput, type RepairTabInput
} from './agentTabs'

const run = runView()
const magos = chatRecord({ id: 'chat_magos', role: 'orchestrator', runId: run.id, agent: 'omp', surface: 'gui', createdAt: '2026-03-01T12:00:00.000Z' })
const planner = chatRecord({ id: 'chat_plan', role: 'planner', agent: 'omp', surface: 'gui', createdAt: '2026-03-01T09:00:00.000Z' })
const planner2 = chatRecord({ id: 'chat_plan2', role: 'planner', agent: 'claude', surface: 'gui', createdAt: '2026-03-01T11:00:00.000Z' })
const transfer = chatRecord({ id: 'chat_transfer', role: 'orchestrator', transferEpicId: 'ep_1', surface: 'terminal', createdAt: '2026-03-01T10:00:00.000Z' })
const CHATS: readonly ChatRecord[] = [magos, planner2, transfer, planner]

const live = (patch: Partial<AgentTabSignals> = {}): AgentTabSignals => ({ live: true, busy: false, unread: 0, ...patch })
const stopped = (patch: Partial<AgentTabSignals> = {}): AgentTabSignals => ({ live: false, busy: false, unread: 0, ...patch })

function input(patch: Partial<AgentTabsInput> = {}): AgentTabsInput {
  return {
    chats: CHATS, run, folder: '/epic', repairs: [], selectedId: magos.id,
    names: new Map([[magos.id, 'Magos'], [planner.id, 'Lexmechanic'], [planner2.id, 'Lexmechanic-2']]),
    signals: new Map(), needsYou: new Set(), coordinates: (chat) => chat.agent === 'omp',
    ...patch
  }
}

const ids = (patch: Partial<AgentTabsInput> = {}): string[] => agentTabs(input(patch)).map((tab) => tab.chatId)

describe('agentTabs', () => {
  it('always shows the run’s Magos, live or not, and never offers to close it', () => {
    const tabs = agentTabs(input({ selectedId: planner.id, signals: new Map([[magos.id, stopped()]]) }))
    expect(tabs[0]).toMatchObject({ chatId: magos.id, name: 'Magos', callsign: 'Magos', magos: true, live: false, closable: false })
    expect(agentTabs(input({ signals: new Map([[magos.id, live()]]) }))[0]).toMatchObject({ magos: true, live: true, closable: false })
    expect(runMagosId(CHATS, null)).toBeNull()
    expect(ids({ run: null, selectedId: null })).toEqual([])
  })

  it('shows a stopped planner only while it is selected', () => {
    const signals = new Map([[planner.id, stopped()]])
    expect(ids({ signals })).toEqual([magos.id])
    const selected = agentTabs(input({ signals, selectedId: planner.id }))
    expect(selected.map((tab) => tab.chatId)).toEqual([magos.id, planner.id])
    expect(selected[1]).toMatchObject({ live: false, closable: false })
  })

  it('brings back a planner that mail woke, with its unread count', () => {
    expect(ids({ signals: new Map([[planner.id, stopped({ unread: 1 })]]) })).toEqual([magos.id])
    const woken = agentTabs(input({ signals: new Map([[planner.id, live({ unread: 1 })]]) }))
    expect(woken.map((tab) => tab.chatId)).toEqual([magos.id, planner.id])
    expect(woken[1]).toMatchObject({ name: 'Lexmechanic', callsign: 'Lexmechanic', unread: 1, closable: true })
  })

  it('orders the Magos first, then the other tabs by creation', () => {
    const signals = new Map([[planner.id, live()], [planner2.id, live()], [transfer.id, live()]])
    expect(ids({ signals })).toEqual([magos.id, planner.id, transfer.id, planner2.id])
  })

  it('passes unread, needs-you, busy and coordination through; only a live GUI chat other than the Magos closes', () => {
    const tabs = agentTabs(input({
      signals: new Map([[magos.id, live({ busy: true, unread: 2 })], [planner2.id, live()], [transfer.id, live()]]),
      needsYou: new Set([magos.id, transfer.id])
    }))
    expect(tabs.map(({ chatId, busy, unread, needsYou, coordinates, closable }) => ({ chatId, busy, unread, needsYou, coordinates, closable }))).toEqual([
      { chatId: magos.id, busy: true, unread: 2, needsYou: true, coordinates: true, closable: false },
      { chatId: transfer.id, busy: false, unread: 0, needsYou: true, coordinates: false, closable: false },
      { chatId: planner2.id, busy: false, unread: 0, needsYou: false, coordinates: false, closable: true }
    ])
    // A chat without a root callsign keeps its title and the generic icon.
    expect(tabs[1]).toMatchObject({ name: transfer.title, callsign: null })
  })
})

describe('agentTabs: record-backed callsigns', () => {
  it('marks a tooling repair chat’s tab with the Techmarine callsign, whatever its other role fields say', () => {
    const repair = chatRecord({ id: 'chat_repair', role: 'orchestrator', runId: run.id, repairIncidentId: 'ti_1', agent: 'omp', surface: 'terminal',
      title: 'Techmarine: get_ticket', createdAt: '2026-03-01T13:00:00.000Z' })
    const tabs = agentTabs(input({ chats: [magos, repair], signals: new Map([[repair.id, live()]]) }))
    expect(tabs.map(({ chatId, callsign }) => ({ chatId, callsign }))).toEqual([
      { chatId: magos.id, callsign: 'Magos' },
      { chatId: repair.id, callsign: 'Techmarine' }
    ])
  })

  it('marks the persisted studio role as Artis, not an ordinary tab named Artis', () => {
    const studio = chatRecord({ id: 'studio', role: 'artist', title: 'Brass lantern' })
    const ordinary = chatRecord({ id: 'ordinary', role: 'orchestrator', title: 'Artis' })
    const tabs = agentTabs(input({
      run: null, chats: [studio, ordinary], selectedId: studio.id, signals: new Map([[ordinary.id, live()]])
    }))
    expect(tabs.map(({ chatId, callsign }) => [chatId, callsign])).toEqual([['ordinary', null], ['studio', 'Artis']])
  })
})

describe('agentTabs: reopening and moving between tabs', () => {
  it('offers every chat the strip does not show to reopen, newest first', () => {
    const tabs = agentTabs(input({ signals: new Map([[planner2.id, live()]]) }))
    expect(reopenableChats(CHATS, tabs).map((chat) => chat.id)).toEqual([transfer.id, planner.id])
  })

  it('cycles forwards and backwards with wrap-around, and moves a closed selection to the Magos', () => {
    const tabs = agentTabs(input({ signals: new Map([[planner.id, live()], [planner2.id, live()]]) }))
    expect(cycleTab(tabs, magos.id, 1)).toBe(planner.id)
    expect(cycleTab(tabs, planner2.id, 1)).toBe(magos.id)
    expect(cycleTab(tabs, magos.id, -1)).toBe(planner2.id)
    expect(cycleTab(tabs, 'gone', 1)).toBe(magos.id)
    expect(cycleTab([], null, 1)).toBeNull()
    expect(tabAfterClose(tabs, planner.id)).toBe(magos.id)
    const noMagos = agentTabs(input({ run: null, signals: new Map([[planner.id, live()], [planner2.id, live()]]) }))
    expect(tabAfterClose(noMagos, planner.id)).toBe(planner2.id)
    expect(tabAfterClose(noMagos.slice(0, 1), planner.id)).toBeNull()
  })
})

const SOURCE = '/source/dm'
const repairChat = chatRecord({
  id: 'chat_tm', folder: SOURCE, role: 'orchestrator', repairIncidentId: 'ti_1', cardId: 'kc_1', agent: 'claude', surface: 'gui',
  title: 'Techmarine: get_ticket', createdAt: '2026-03-01T13:00:00.000Z'
})
const repairInput: RepairTabInput = {
  incidentId: 'ti_1', callerChatId: magos.id, chat: repairChat, folder: SOURCE, label: 'DM-77', cardTitle: 'Techmarine repair: get_ticket',
  state: 'repairing'
}

function openRepair(patch: Partial<OpenRepair> = {}): OpenRepair {
  return {
    incidentId: 'ti_1', callerChatId: magos.id, callerBinding: { role: 'orchestrator', runId: run.id, epicId: 'ep_1' },
    cardId: 'kc_1', cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket', repair: { folder: SOURCE, chatId: 'chat_tm' },
    startup: 'running', available: null, ...patch
  }
}

describe('agentTabs: the epic Magos’s Techmarine', () => {
  it('lists only repairs a Magos of this epic escalated, with a repair chat to open', () => {
    const lex = openRepair({ incidentId: 'ti_lex', callerBinding: { role: 'planner', runId: null, epicId: 'ep_1' } })
    const other = openRepair({ incidentId: 'ti_other', callerBinding: { role: 'orchestrator', runId: 'rn_2', epicId: 'ep_2' } })
    const unbound = openRepair({ incidentId: 'ti_unbound', callerBinding: null })
    const unstarted = openRepair({ incidentId: 'ti_unstarted', repair: null })
    const ours = openRepair()
    expect(epicRepairs([lex, other, unbound, unstarted, ours], 'ep_1').map((item) => item.incidentId)).toEqual(['ti_1'])
  })

  it('follows its caller Magos, is never closable, and carries its label, incident and source folder', () => {
    const tabs = agentTabs(input({ repairs: [repairInput], signals: new Map([[planner.id, live()], ['chat_tm', live({ unread: 1 })]]) }))
    expect(tabs.map((tab) => tab.chatId)).toEqual([magos.id, 'chat_tm', planner.id])
    expect(tabs[1]).toMatchObject({
      name: 'Techmarine · DM-77', callsign: 'Techmarine', magos: false, live: true, unread: 1, closable: false, folder: SOURCE,
      repair: { incidentId: 'ti_1', cardTitle: 'Techmarine repair: get_ticket', state: 'repairing' }
    })
    expect(tabs[0]).toMatchObject({ folder: '/epic', repair: null })
    expect(tabs[2]).toMatchObject({ folder: '/epic', repair: null })
  })

  it('follows the Magos when its caller has no tab, and leaves with its incident', () => {
    const earlier = { ...repairInput, callerChatId: 'chat_earlier_magos' }
    expect(ids({ repairs: [earlier], signals: new Map([[planner.id, live()]]) })).toEqual([magos.id, 'chat_tm', planner.id])
    expect(ids({ run: null, selectedId: null, repairs: [earlier] })).toEqual(['chat_tm'])
    const open = agentTabs(input({ repairs: [repairInput], selectedId: 'chat_tm' }))
    expect(open.map((tab) => tab.chatId)).toEqual([magos.id, 'chat_tm'])
    expect(ids({ repairs: [], selectedId: 'chat_tm' })).toEqual([magos.id])
    expect(tabAfterClose(open, 'chat_tm')).toBe(magos.id)
  })

  it('names the repair state: repairing, a fix in this app to verify, or a restart pending', () => {
    expect(repairState(null, '1.2.0')).toBe('repairing')
    expect(repairState({ version: '1.2.0' }, '1.2.0')).toBe('available')
    expect(repairState({ version: '1.3.0' }, '1.2.0')).toBe('restart_pending')
    expect(repairState({ version: '1.3.0' }, null)).toBe('restart_pending')
    expect(repairState({ version: '0.98.0' }, '0.100.0')).toBe('available')
    expect(repairState({ version: '0.100.0' }, '0.98.0')).toBe('restart_pending')
    expect(repairState({ version: '1.2.0' }, '1.10.0')).toBe('available')
    expect(repairTabName('get_ticket')).toBe('Techmarine · get_ticket')
  })
})
