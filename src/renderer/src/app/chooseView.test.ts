import { describe, expect, it } from 'vitest'
import { agentView, chatRecord, folderView } from '../__mocks__/fixtures'
import type { MainView } from './chooseView'
import { chooseView } from './chooseView'

const ready = folderView()
const setup = folderView({ initialized: false })
const missing = folderView({ available: false })

const CASES: [string, Parameters<typeof chooseView>[0], MainView][] = [
  ['folders are still loading', { loaded: false, folder: ready, epicId: null }, { kind: 'loading', what: 'folders' }],
  ['no folder is selected', { loaded: true, folder: null, epicId: null }, { kind: 'welcome' }],
  ['the first launch is pending, so the wizard shows before the welcome screen', { loaded: true, folder: null, epicId: null, firstLaunch: true }, { kind: 'first-launch' }],
  ['the first launch is not due, so the folder view shows', { loaded: true, folder: ready, epicId: null, firstLaunch: false }, { kind: 'folder', folder: ready, tab: 'source' }],
  ['the first launch is pending on a folder, so the wizard shows over the folder view', { loaded: true, folder: ready, epicId: null, firstLaunch: true }, { kind: 'first-launch' }],
  ['the first launch is done, so the welcome screen shows', { loaded: true, folder: null, epicId: null, firstLaunch: false }, { kind: 'welcome' }],
  ['the first launch is skipped, so the welcome screen shows', { loaded: true, folder: null, epicId: null, firstLaunch: false }, { kind: 'welcome' }],
  ['the folder is gone', { loaded: true, folder: missing, epicId: null }, { kind: 'unavailable', folder: missing }],
  ['the folder is not initialized', { loaded: true, folder: setup, epicId: null }, { kind: 'folder', folder: setup, tab: 'source' }],
  ['an epic is selected', { loaded: true, folder: ready, epicId: 'ep_1' }, { kind: 'epic', folder: ready, epicId: 'ep_1' }],
  ['no epic is selected', { loaded: true, folder: ready, epicId: null }, { kind: 'folder', folder: ready, tab: 'source' }],
  ['the folder was left on Epics', { loaded: true, folder: ready, epicId: null, folderTab: 'epics' }, { kind: 'folder', folder: ready, tab: 'epics' }],
  ['an uninitialized folder was left on Epics', { loaded: true, folder: setup, epicId: null, folderTab: 'epics' }, { kind: 'folder', folder: setup, tab: 'epics' }]
]

describe('chooseView', () => {
  it.each(CASES)('shows the right view when %s', (_name, input, expected) => {
    expect(chooseView(input)).toEqual(expected)
  })

  it('ignores a stale epic on an uninitialized folder', () => {
    expect(chooseView({ loaded: true, folder: setup, epicId: 'ep_1' }).kind).toBe('folder')
  })

  it('ignores a stale epic on an unavailable folder', () => {
    const both = folderView({ available: false, initialized: false })
    expect(chooseView({ loaded: true, folder: both, epicId: 'ep_1' }).kind).toBe('unavailable')
  })

  it('shows loading whatever the selection until folders arrive', () => {
    expect(chooseView({ loaded: false, folder: null, epicId: null }).kind).toBe('loading')
  })
})

describe('chooseView with an agents pane', () => {
  it('shows the add-agent pane over the folder view', () => {
    const view = chooseView({ loaded: true, folder: ready, epicId: null, agentPane: { kind: 'add' }, agents: [] })
    expect(view).toEqual({ kind: 'add-agent' })
  })

  it('shows the add-agent pane when no folder is tracked either', () => {
    expect(chooseView({ loaded: true, folder: null, epicId: null, agentPane: { kind: 'add' }, agents: [] }).kind).toBe(
      'add-agent'
    )
  })

  it('shows the cult page, carrying the member chat when one is given', () => {
    const cult = { loaded: true, folder: ready, epicId: null, agents: [] } as const
    expect(chooseView({ ...cult, agentPane: { kind: 'cult', cultId: 'c_1' } })).toEqual({
      kind: 'cult',
      cultId: 'c_1',
      memberChatId: null
    })
    expect(chooseView({ ...cult, agentPane: { kind: 'cult', cultId: 'c_1', memberChatId: 'ch_1' } })).toEqual({
      kind: 'cult',
      cultId: 'c_1',
      memberChatId: 'ch_1'
    })
  })

  it('still shows loading until folders arrive', () => {
    const view = chooseView({ loaded: false, folder: null, epicId: null, agentPane: { kind: 'add' }, agents: [] })
    expect(view.kind).toBe('loading')
  })
})

describe('chooseView with an agent page', () => {
  const claude = agentView({ kind: 'claude' })

  it('shows the page of a connected agent, carrying the agent', () => {
    const pane = { kind: 'agent', agent: 'claude' } as const
    expect(chooseView({ loaded: true, folder: ready, epicId: 'ep_1', agentPane: pane, agents: [claude] })).toEqual({
      kind: 'agent',
      agent: claude
    })
  })

  it('shows loading while the agents are still being listed', () => {
    const pane = { kind: 'agent', agent: 'claude' } as const
    expect(chooseView({ loaded: true, folder: ready, epicId: null, agentPane: pane, agents: null })).toEqual({ kind: 'loading', what: 'agents' })
  })

  it('falls back to the folder view when the agent is gone', () => {
    const pane = { kind: 'agent', agent: 'codex' } as const
    expect(chooseView({ loaded: true, folder: ready, epicId: null, agentPane: pane, agents: [claude] })).toEqual({
      kind: 'folder',
      folder: ready,
      tab: 'source'
    })
  })

  it('picks a custom agent by its id among several custom agents', () => {
    const first = agentView({ kind: 'custom', id: 'cu_01hz3k4m5n6p7q8r9s0tvwxyza' })
    const second = agentView({ kind: 'custom', id: 'cu_01hz3k4m5n6p7q8r9s0tvwxyzb' })
    const pane = { kind: 'agent', agent: second.id } as const
    expect(chooseView({ loaded: true, folder: ready, epicId: null, agentPane: pane, agents: [first, second] })).toEqual({
      kind: 'agent',
      agent: second
    })
  })
})

describe('chooseView with a chat', () => {
  const chat = chatRecord({ id: 'chat_1', folder: ready.path })
  const open = { loaded: true, folder: ready, epicId: null, chatId: 'chat_1' }

  it('shows the chat, carrying the folder and the chat record', () => {
    expect(chooseView({ ...open, chats: [chat] })).toEqual({ kind: 'chat', folder: ready, chat })
  })

  it('shows loading while the folder\'s chats are still being listed', () => {
    expect(chooseView({ ...open, chats: null })).toEqual({ kind: 'loading', what: 'chat' })
  })

  it('falls back to the folder home when the chat is gone', () => {
    expect(chooseView({ ...open, chats: [chatRecord({ id: 'chat_2' })] })).toEqual({ kind: 'folder', folder: ready, tab: 'source' })
  })

  it('never shows a chat for a folder that cannot hold one', () => {
    expect(chooseView({ ...open, folder: setup, chats: [chat] }).kind).toBe('folder')
    expect(chooseView({ ...open, folder: missing, chats: [chat] }).kind).toBe('unavailable')
  })

  it('shows an agents screen over the chat', () => {
    const view = chooseView({ ...open, chats: [chat], agentPane: { kind: 'add' }, agents: [] })
    expect(view).toEqual({ kind: 'add-agent' })
  })
})

describe('chooseView with the Kanban board', () => {
  it('shows the board of a folder that is set up', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: null, kanban: true })).toEqual({ kind: 'kanban', folder: ready })
  })

  it('shows setup or unavailable instead of the board of a folder that cannot hold one', () => {
    expect(chooseView({ loaded: true, folder: setup, epicId: null, kanban: true }).kind).toBe('folder')
    expect(chooseView({ loaded: true, folder: missing, epicId: null, kanban: true }).kind).toBe('unavailable')
  })

  it('lets an agents screen take over the board', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: null, kanban: true, agentPane: { kind: 'add' }, agents: [] }).kind).toBe('add-agent')
  })
})

describe('DM-267 c1: the Metrics dashboard view', () => {
  it('shows the dashboard for an available, initialized folder', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: null, metrics: true })).toEqual({ kind: 'metrics', folder: ready })
  })

  it('lets the unavailable and onboarding views win', () => {
    expect(chooseView({ loaded: true, folder: missing, epicId: null, metrics: true }).kind).toBe('unavailable')
    expect(chooseView({ loaded: true, folder: setup, epicId: null, metrics: true })).toEqual({ kind: 'folder', folder: setup, tab: 'source' })
  })

  it('lets an epic, the board or an agents screen take over the dashboard', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: 'ep_1', metrics: true }).kind).toBe('epic')
    expect(chooseView({ loaded: true, folder: ready, epicId: null, kanban: true, metrics: true }).kind).toBe('kanban')
    expect(chooseView({ loaded: true, folder: ready, epicId: null, metrics: true, agentPane: { kind: 'add' } }).kind).toBe('add-agent')
  })

  it('shows the folder home without the flag', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: null, metrics: false }).kind).toBe('folder')
  })
})

it('opens chats of a Forge root without a project database', () => {
  const world = folderView({ path: '/world', initialized: false, forgeWorld: { version: 1, owner: 'codex', projects: [], syncMinutes: 5 } })
  const chat = chatRecord({ id: 'chat_world', folder: world.path })
  expect(chooseView({ loaded: true, folder: world, epicId: null, chatId: chat.id, chats: [chat] })).toEqual({ kind: 'chat', folder: world, chat })
})

describe('DM-828 c2: the Settings view', () => {
  it('wins over the folder view, its epic, board and dashboard, and shows with no folder', () => {
    const pane = { kind: 'settings' } as const
    expect(chooseView({ loaded: true, folder: ready, epicId: null, agentPane: pane })).toEqual({ kind: 'settings' })
    expect(chooseView({ loaded: true, folder: ready, epicId: 'ep_1', kanban: true, metrics: true, agentPane: pane }).kind).toBe('settings')
    expect(chooseView({ loaded: true, folder: null, epicId: null, agentPane: pane }).kind).toBe('settings')
  })

  it('waits for the folders like every other view', () => {
    expect(chooseView({ loaded: false, folder: null, epicId: null, agentPane: { kind: 'settings' } }).kind).toBe('loading')
  })
})

describe('DM-946: the Learnings view', () => {
  it('shows the folder’s learnings with the open learning, if any', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: null, learnings: true, learningId: 'lr_1' })).toEqual({ kind: 'learnings', folder: ready, learningId: 'lr_1' })
    expect(chooseView({ loaded: true, folder: ready, epicId: null, learnings: true })).toEqual({ kind: 'learnings', folder: ready, learningId: null })
  })

  it('yields to an epic, the board, the dashboard and an agents screen', () => {
    expect(chooseView({ loaded: true, folder: ready, epicId: 'ep_1', learnings: true }).kind).toBe('epic')
    expect(chooseView({ loaded: true, folder: ready, epicId: null, kanban: true, learnings: true }).kind).toBe('kanban')
    expect(chooseView({ loaded: true, folder: ready, epicId: null, metrics: true, learnings: true }).kind).toBe('metrics')
    expect(chooseView({ loaded: true, folder: ready, epicId: null, learnings: true, agentPane: { kind: 'add' } }).kind).toBe('add-agent')
  })
})

describe('chooseView with a project-less chat', () => {
  const summoned = chatRecord({ id: 'chat_free', folder: null })
  const open = { loaded: true, folder: ready, epicId: null, agentPane: { kind: 'chat', chatId: 'chat_free' } } as const

  it('shows the chat over the folder once project-less chats are listed', () => {
    expect(chooseView({ ...open, projectless: [summoned] })).toEqual({ kind: 'projectless-chat', chat: summoned })
  })

  it('shows loading while the project-less chats are still being listed', () => {
    expect(chooseView({ ...open, projectless: null })).toEqual({ kind: 'loading', what: 'chat' })
    expect(chooseView(open)).toEqual({ kind: 'loading', what: 'chat' })
  })

  it('falls back to the folder page when the chat is gone', () => {
    expect(chooseView({ ...open, projectless: [chatRecord({ id: 'chat_other', folder: null })] })).toEqual({ kind: 'folder', folder: ready, tab: 'source' })
  })
})
