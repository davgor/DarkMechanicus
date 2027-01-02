import { describe, expect, it, vi } from 'vitest'
import { KEYBOARD_COMMANDS } from '../../../shared/keyboard/catalog'
import type { TrackedFolderView } from '../../../shared/desktop/api'
import { cultView } from '../__mocks__/fakeCults'
import { agentView, chatRecord, EPIC_A, EPIC_B, epicSummary, folderView } from '../__mocks__/fixtures'
import type { KeyValueStore } from '../app/storage'
import type { CommandHandlers } from '../keyboard/KeyboardProvider'
import { paletteRows, rankRows, recentRows, rememberRow, rowTitle, type PaletteRow, type PaletteSources } from './paletteRows'

const alpha = folderView({ path: '/a', name: 'alpha' })
const beta = folderView({ path: '/b', name: 'beta' })

function fakeShell(folders = [alpha, beta], selected: string | null = '/a') {
  const actions = {
    selectFolder: vi.fn(), selectEpic: vi.fn(), selectKanban: vi.fn(), selectMetrics: vi.fn(), selectLearnings: vi.fn(), openChat: vi.fn(),
    openAgent: vi.fn(), openAddAgent: vi.fn(), openCult: vi.fn(), openSettings: vi.fn(), openSettingsSection: vi.fn()
  }
  const shell = {
    folders,
    selection: { folderPath: selected, epicId: null },
    lists: { '/a': { status: 'ready', error: null, epics: [epicSummary({ id: EPIC_A, title: 'Window UX' }), epicSummary({ id: EPIC_B, title: 'Inbox' })] } },
    allChats: { status: 'ready', chats: [chatRecord({ id: 'c1', folder: '/a', title: 'Fix the build' }), chatRecord({ id: 'c2', folder: null, title: 'Loose talk', agent: 'omp' })] },
    agents: { agents: [agentView({ kind: 'claude' })] },
    setFolderTab: vi.fn(),
    actions
  }
  return { actions, setFolderTab: shell.setFolderTab, shell: shell as unknown as Parameters<typeof paletteRows>[0] }
}

const sources = (handlers: CommandHandlers = new Map()): PaletteSources => ({
  cults: [{ cult: cultView({ id: 'cult_1', name: 'Shrine Builders' }), runs: [] }],
  settingsSections: [{ id: 'appearance', title: 'Appearance' }, { id: 'future', title: 'A later section' }],
  handlers
})

const titles = (rows: readonly PaletteRow[]): string[] => rows.map((row) => `${row.kind}: ${rowTitle(row)}`)

function find(rows: readonly PaletteRow[], title: string): PaletteRow {
  const row = rows.find((candidate) => rowTitle(candidate) === title)
  if (row === undefined) throw new Error(`No row ${title} in ${titles(rows).join(', ')}`)
  return row
}

function memoryStore(): KeyValueStore {
  const values = new Map<string, string>()
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) }
}

describe('paletteRows: what is listed', () => {
  it('lists every folder screen, epic, chat, agent, cult, Settings section and catalog command, with its kind and folder', () => {
    const listed = titles(paletteRows(fakeShell().shell, sources()))
    const screens = ['Epics', 'Source control', 'Tickets', 'Standards', 'Kanban', 'Metrics', 'Learnings']
    expect([...listed].sort()).toEqual([
      ...screens.flatMap((screen) => [`Folder: ${screen} — alpha`, `Folder: ${screen} — beta`]),
      'Epic: Window UX — alpha', 'Epic: Inbox — alpha', 'Chat: Fix the build — alpha', 'Chat: Loose talk',
      'Agent: Claude Code', 'Agent: Add agent', 'Cult: Shrine Builders', 'Settings: Settings', 'Settings: Appearance', 'Settings: A later section',
      ...KEYBOARD_COMMANDS.map((command) => `Command: ${command.label}`)
    ].sort())
  })

  it('gives every row its own id', () => {
    const ids = paletteRows(fakeShell().shell, sources()).map((row) => row.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('lists the selected folder before the others', () => {
    const rows = paletteRows(fakeShell([alpha, beta], '/b').shell, sources())
    expect(rows[0]?.folder).toBe('beta')
  })
})

describe('paletteRows: what a row runs', () => {
  it.each([
    ['Kanban — alpha', 'selectKanban', ['/a']],
    ['Metrics — beta', 'selectMetrics', ['/b']],
    ['Learnings — alpha', 'selectLearnings', ['/a']],
    ['Window UX — alpha', 'selectEpic', ['/a', EPIC_A]],
    ['Fix the build — alpha', 'openChat', [expect.objectContaining({ id: 'c1' })]],
    ['Claude Code', 'openAgent', ['claude']],
    ['Add agent', 'openAddAgent', []],
    ['Shrine Builders', 'openCult', ['cult_1']],
    ['Settings', 'openSettings', []],
    ['Appearance', 'openSettingsSection', ['appearance']]
  ] as const)('%s runs %s', (title, action, args) => {
    const { shell, actions } = fakeShell()
    find(paletteRows(shell, sources()), title).run()
    expect(actions[action].mock.calls).toEqual([args])
  })

  it('opens a folder tab by choosing the tab and then the folder', () => {
    const { shell, actions, setFolderTab } = fakeShell()
    find(paletteRows(shell, sources()), 'Standards — beta').run()
    expect(setFolderTab.mock.calls).toEqual([['/b', 'standards']])
    expect(actions.selectFolder.mock.calls).toEqual([['/b']])
  })

  it("runs a command's registered handler", () => {
    const run = vi.fn()
    const row = find(paletteRows(fakeShell().shell, sources(new Map([['theme.next', { run, refusal: null }]]))), 'Next theme')
    expect(row).toMatchObject({ refusal: null, command: 'theme.next' })
    row.run()
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('paletteRows: refusals', () => {
  it('carries the reason of a disabled command, and refuses a command nothing handles', () => {
    const rows = paletteRows(fakeShell().shell, sources(new Map([['chat.new', { run: vi.fn(), refusal: 'Select an initialized folder first.' }]])))
    expect(find(rows, 'New chat').refusal).toBe('Select an initialized folder first.')
    const unhandled = find(rows, 'Toggle private details')
    expect(unhandled.refusal).toBe('Not available on this screen.')
    expect(() => unhandled.run()).not.toThrow()
  })

  it.each([
    ['unavailable', folderView({ path: '/a', name: 'alpha', available: false }), 'This folder is not available.', 'This folder is not available.'],
    ['not initialized', folderView({ path: '/a', name: 'alpha', initialized: false }), 'Initialize this folder first.', null],
    ['a Forge World', folderView({ path: '/a', name: 'alpha', forgeWorld: {} as TrackedFolderView['forgeWorld'] }), 'A Forge World has no such screen; open one of its projects.', null]
  ])('says why a folder that is %s has no board, and whether its tabs open', (_case, folder, board, tab) => {
    const rows = paletteRows(fakeShell([folder]).shell, sources())
    for (const screen of ['Kanban', 'Metrics', 'Learnings']) expect(find(rows, `${screen} — alpha`).refusal).toBe(board)
    expect(find(rows, 'Source control — alpha').refusal).toBe(tab)
  })
})

describe('rankRows', () => {
  const rows = paletteRows(fakeShell().shell, sources())
  const first = (query: string, recent: string[] = []): string | undefined => titles(rankRows(rows, query, recent))[0]

  it('matches a subsequence of the label in any case, across words', () => {
    expect(first('winux')).toBe('Epic: Window UX — alpha')
    expect(first('KANB')).toBe('Folder: Kanban — alpha')
  })

  it('ranks a run from a word start above scattered letters, and a label above a search word', () => {
    const row = (label: string, words: string[] = []): PaletteRow => ({ id: label, kind: 'Epic', label, folder: null, words, refusal: null, run: vi.fn() })
    const ranked = rankRows([row('Reset'), row('Other', ['set']), row('Some easy tasks'), row('Foundry settings'), row('Settings'), row('Kanban')], 'set', [])
    expect(ranked.map((item) => item.label)).toEqual(['Settings', 'Foundry settings', 'Some easy tasks', 'Reset', 'Other'])
  })

  it('needs every term to match, in the label, the folder name or the search words', () => {
    expect(first('metrics beta')).toBe('Folder: Metrics — beta')
    expect(first('preferences appear')).toBe('Settings: Appearance')
    expect(rankRows(rows, 'metrics zzz', [])).toEqual([])
  })

  it('keeps the listed order for an empty query, and breaks ties by recency', () => {
    expect(titles(rankRows(rows, '  ', []))).toEqual(titles(rows))
    expect(first('kanban', ['kanban:/b'])).toBe('Folder: Kanban — beta')
  })
})

describe('recent rows', () => {
  const rows = paletteRows(fakeShell().shell, sources())

  it('puts the rows opened last first when the query is empty', () => {
    const store = memoryStore()
    rememberRow(find(rows, 'Inbox — alpha').id, store)
    rememberRow(find(rows, 'Metrics — alpha').id, store)
    expect(rankRows(rows, '', recentRows(store)).slice(0, 2).map(rowTitle)).toEqual(['Metrics — alpha', 'Inbox — alpha'])
  })

  it('remembers a row once, and only the last twenty', () => {
    const store = memoryStore()
    for (let index = 0; index < 25; index += 1) rememberRow(`row${index}`, store)
    rememberRow('row10', store)
    const recent = recentRows(store)
    expect(recent).toHaveLength(20)
    expect(recent.slice(0, 2)).toEqual(['row10', 'row24'])
    expect(recent.filter((id) => id === 'row10')).toHaveLength(1)
  })

  it('ignores a stored value that is no list of ids', () => {
    expect(recentRows({ getItem: () => '[1, 2]', setItem: () => undefined })).toEqual([])
  })
})
