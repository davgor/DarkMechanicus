// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppHarness } from './__mocks__/appHarness'
import { EPIC_A, EPIC_B, EPIC_C, epicSummary, folderView, runSummary } from './__mocks__/fixtures'
import { usageAmount } from './__mocks__/idleUsage'
import { settle } from './__mocks__/settle'
import { FakeBoard, cardSummary, cardView, doneCard } from './kanban/__mocks__/fixtures'

let h: AppHarness

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
})

afterEach(cleanup)

const alpha = folderView({ path: '/a', name: 'alpha', displayPath: '~/code/alpha' })
const beta = folderView({ path: '/b', name: 'beta', displayPath: '~/code/beta' })

function seed(): void {
  h.dm.folders = [alpha]
  h.epics['/a'] = [
    epicSummary({ id: EPIC_A, title: 'Planning slice', status: 'in_progress', run: runSummary() }),
    epicSummary({ id: EPIC_B, title: 'Backlog idea', status: 'backlog', hasDraft: true, draftChanged: true }),
    epicSummary({ id: EPIC_C, title: 'Old work', status: 'completed', completedAt: '2026-03-15T12:00:00.000Z' })
  ]
}

const stub = (): string | null => screen.getByTestId('epic-stub').textContent
const sidebar = (): ReturnType<typeof within> => within(screen.getByRole('complementary', { name: 'Tracked folders' }))

describe('App sidebar buckets', () => {
  it('shows In progress, Backlog, Kanban and Completed in order with counts', async () => {
    seed()
    h.dm.responses.getKanbanOpenCount = 2
    h.dm.responses.listKanbanCards = {
      lanes: { backlog: [cardSummary({ id: 'kc_1' })], in_progress: [cardSummary({ id: 'kc_2', lane: 'in_progress' })], ready_for_review: [], done: [doneCard(1)] },
      doneTotal: 1,
      doneNextCursor: null
    }
    h.mount()
    await settle()
    const labels = Array.from(document.querySelectorAll('.bucket-header')).map((el) => el.getAttribute('aria-label'))
    expect(labels).toEqual(['In progress, 1 epic', 'Backlog, 1 epic', 'Kanban, 2 open cards', 'Completed, 1 epic'])
  })

})

describe('App sidebar Kanban', () => {
  it('opens the folder\'s Kanban board from the sidebar, and reopens it after a reload', async () => {
    seed()
    h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: 'Kanban, 0 open cards' }))
    await settle()
    const workspace = within(screen.getByRole('main', { name: 'Workspace' }))
    expect(workspace.getByRole('heading', { name: 'Kanban' })).toBeTruthy()
    expect(workspace.getByRole('region', { name: 'Done, 0 cards' })).toBeTruthy()
    expect(sidebar().getByRole('button', { name: 'Kanban, 0 open cards' }).getAttribute('aria-current')).toBe('true')
    cleanup()
    h = new AppHarness()
    seed()
    h.mount()
    await settle()
    expect(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('heading', { name: 'Kanban' })).toBeTruthy()
  })

})

describe('App sidebar Kanban mutation counts', () => {
  it('updates the displayed open count immediately after approval and deletion, without waiting for the next interval', async () => {
    seed()
    const board = new FakeBoard(h.dm)
    let review = cardView({ id: 'kc_review', key: 'DM-7', lane: 'ready_for_review', openAttempt: { number: 1, state: 'submitted' } })
    board.open = [review, cardSummary({ id: 'kc_delete', key: 'DM-8' }), cardSummary({ id: 'kc_work', key: 'DM-9', lane: 'in_progress' })]
    board.done = Array.from({ length: 45 }, (_, index) => doneCard(index + 1))
    h.dm.handlers.getKanbanCard = (input) =>
      typeof input === 'object' && input !== null && 'cardId' in input && input.cardId === review.id
        ? review
        : cardView({ id: 'kc_delete', key: 'DM-8' })
    h.dm.handlers.approveKanbanCard = () => {
      review = { ...review, lane: 'done', openAttempt: null }
      board.open = board.open.filter((card) => card.id !== review.id)
      board.done.unshift(review)
      h.log('/a').append({ kind: 'kanban.approved', epicId: null })
      return review
    }
    h.dm.handlers.deleteKanbanCard = () => {
      board.open = board.open.filter((card) => card.id !== 'kc_delete')
      h.log('/a').append({ kind: 'kanban.deleted', epicId: null })
      return { cardId: 'kc_delete', key: 'DM-8', title: 'A card', removedPaths: [] }
    }
    h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: 'Kanban, 3 open cards' }))
    await settle()
    fireEvent.click(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('button', { name: /^DM-7/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await settle()
    expect(sidebar().getByRole('button', { name: 'Kanban, 2 open cards' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Done, 46 cards' })).toBeTruthy()
    fireEvent.click(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('button', { name: /^DM-8/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Delete…' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete card' }))
    await settle()
    expect(sidebar().getByRole('button', { name: 'Kanban, 1 open card' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show Done' }))
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    await settle()
    expect(sidebar().getByRole('button', { name: 'Kanban, 1 open card' })).toBeTruthy()
    expect(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('button', { name: /^DM-7/ })).toBeTruthy()
  })
})

describe('App sidebar epic rows', () => {
  it('shows status lines and badges on the rows', async () => {
    seed()
    h.mount()
    await settle()
    expect(sidebar().getByText('Running · Sprint 2/3')).toBeTruthy()
    expect(sidebar().getByText('draft')).toBeTruthy()
    expect(sidebar().queryByText('Old work')).toBeNull()
  })

  it('opens an epic from the sidebar and highlights its row', async () => {
    seed()
    h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: /Planning slice/ }))
    await settle()
    expect(stub()).toBe(`alpha|${EPIC_A}|1`)
    expect(sidebar().getByRole('button', { name: /Planning slice/ }).getAttribute('aria-current')).toBe('true')
    expect(sidebar().getByRole('button', { name: /Backlog idea/ }).getAttribute('aria-current')).toBeNull()
  })

  it('opens another epic requested by the epic view', async () => {
    seed()
    h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: /Planning slice/ }))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'stub open other' }))
    await settle()
    expect(stub()).toBe(`alpha|${EPIC_B}|1`)
  })

})

describe('App after the epic view deletes its epic', () => {
  it('returns to the folder home with a refreshed list once the epic view reports the epic deleted', async () => {
    seed()
    h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: /Planning slice/ }))
    await settle()
    h.epics['/a'] = (h.epics['/a'] ?? []).filter((epic) => epic.id !== EPIC_A)
    fireEvent.click(screen.getByRole('button', { name: 'stub deleted' }))
    await settle()
    expect(screen.queryByTestId('epic-stub')).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'alpha' })).toBeTruthy()
    expect(sidebar().queryByRole('button', { name: /Planning slice/ })).toBeNull()
    expect(sidebar().getByRole('button', { name: /Backlog idea/ })).toBeTruthy()
  })
})

describe('App sidebar completed bucket', () => {
  it('reveals the completed bucket when a completed epic is opened from the folder home', async () => {
    seed()
    h.rememberEpicsTab('/a')
    h.mount()
    await settle()
    expect(sidebar().getByRole('button', { name: 'Completed, 1 epic' }).getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(within(screen.getByRole('main')).getByRole('button', { name: /Old work/ }))
    await settle()
    expect(stub()).toBe(`alpha|${EPIC_C}|1`)
    expect(sidebar().getByRole('button', { name: 'Completed, 1 epic' }).getAttribute('aria-expanded')).toBe('true')
    expect(sidebar().getByRole('button', { name: /Old work/ }).getAttribute('aria-current')).toBe('true')
  })
})

describe('App sidebar persistence', () => {
  it('remembers collapsed buckets and folders across reloads', async () => {
    seed()
    const first = h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Backlog, 1 epic' }))
    fireEvent.click(screen.getByRole('button', { name: 'Completed, 1 epic' }))
    first.unmount()
    h.mount()
    await settle()
    expect(screen.getByRole('button', { name: 'Backlog, 1 epic' }).getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: 'Completed, 1 epic' }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'In progress, 1 epic' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('remembers a collapsed folder', async () => {
    seed()
    const first = h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }))
    expect(screen.queryByRole('button', { name: /In progress/ })).toBeNull()
    first.unmount()
    h.mount()
    await settle()
    expect(screen.getByRole('button', { name: 'Expand alpha' })).toBeTruthy()
  })

  it('restores the last selected epic', async () => {
    seed()
    const first = h.mount()
    await settle()
    fireEvent.click(sidebar().getByRole('button', { name: /Backlog idea/ }))
    first.unmount()
    h.mount()
    await settle()
    expect(stub()).toBe(`alpha|${EPIC_B}|1`)
  })
})

describe('App multiple folders', () => {
  it('only loads the epics of folders that are expanded or selected', async () => {
    h.dm.folders = [alpha, beta]
    h.epics['/a'] = []
    h.epics['/b'] = []
    window.localStorage.setItem('dm.sidebar.expanded', JSON.stringify({ 'folder:/b': false }))
    h.mount()
    await settle()
    expect(new Set(h.dm.callsOf('listEpics').map((call) => call.folder))).toEqual(new Set(['/a']))
  })

  it('selects a folder to show its home', async () => {
    h.dm.folders = [alpha, beta]
    h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'beta ~/code/beta' }))
    await settle()
    expect(screen.getByRole('heading', { level: 1, name: 'beta' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'beta ~/code/beta' }).getAttribute('aria-current')).toBe('true')
  })
})

describe('App stop tracking', () => {
  it('confirms, then stops tracking and selects what remains', async () => {
    h.dm.folders = [alpha, beta]
    h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop tracking folder' }))
    expect(screen.getByRole('dialog', { name: 'Stop tracking alpha?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop tracking' }))
    await settle()
    expect(h.dm.folders.map((f) => f.path)).toEqual(['/b'])
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'alpha ~/code/alpha' })).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'beta' })).toBeTruthy()
  })

  it('leaves the folder tracked when canceled', async () => {
    h.dm.folders = [alpha]
    h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Actions for alpha' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop tracking folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(h.dm.folders).toHaveLength(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('can also be done from the unavailable-folder view', async () => {
    h.dm.folders = [folderView({ path: '/gone', name: 'gone', displayPath: '~/gone', available: false })]
    h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Stop tracking folder' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop tracking' }))
    await settle()
    expect(h.dm.folders).toEqual([])
    expect(screen.getByRole('heading', { name: 'Track a folder to get started' })).toBeTruthy()
  })
})

it('uses one sidebar board quick link and clears a previously open card when it is selected', async () => {
  seed()
  const card = cardView({ id: 'kc_direct', key: 'DM-37', title: 'Direct card' })
  h.dm.responses.listKanbanCards = { lanes: { backlog: [card], in_progress: [], ready_for_review: [], done: [] }, doneTotal: 0, doneNextCursor: null }
  h.dm.responses.getKanbanOpenCount = 1
  h.dm.responses.getKanbanCard = card
  window.localStorage.setItem('dm.selection', JSON.stringify({ folderPath: '/a', epicId: null, kanban: true, kanbanCardId: card.id }))
  h.mount()
  await settle()
  expect(within(screen.getByRole('main', { name: 'Workspace' })).getByRole('button', { name: 'Close' })).toBeTruthy()
  expect(sidebar().queryByText('Direct card')).toBeNull()
  expect(sidebar().queryByRole('button', { name: /(?:Collapse|Expand) Kanban/ })).toBeNull()
  expect(document.querySelectorAll('.sidebar-tree .is-selected')).toHaveLength(1)
  fireEvent.click(sidebar().getByRole('button', { name: 'Kanban, 1 open card' }))
  await settle()
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  expect(document.querySelectorAll('.kanban-lanes > .kanban-lane')).toHaveLength(4)
  expect(JSON.parse(window.localStorage.getItem('dm.selection') ?? '{}')).toEqual({ folderPath: '/a', epicId: null, kanban: true })
})

describe('DM-828 c1: the Settings screen from the sidebar footer', () => {
  it('opens Settings in the main area, marks its link current, and leaves again for a folder', async () => {
    seed()
    h.mount()
    await settle()
    const link = screen.getByRole('button', { name: 'Settings' })
    expect(link.hasAttribute('aria-current')).toBe(false)
    fireEvent.click(link)
    await settle()
    const workspace = within(screen.getByRole('main', { name: 'Workspace' }))
    expect(workspace.getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
    expect(workspace.getByRole('heading', { level: 2, name: 'Notifications & approvals' })).toBeTruthy()
    expect(workspace.getByRole('switch', { name: 'Let the Magos arbitrate' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page')
    fireEvent.click(sidebar().getByRole('button', { name: /Planning slice/ }))
    await settle()
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Settings' }).hasAttribute('aria-current')).toBe(false)
  })

  it('opens an epic from the Usage section in its folder (DM-1386)', async () => {
    seed()
    const amount = usageAmount({ estimateUsd: 2 })
    h.dm.usage.summary = async ({ period }) => ({
      ok: true,
      data: {
        period, firstDay: '2027-01-02', lastDay: '2027-01-02', total: amount, byDay: [], byModel: [], unavailableHosts: [],
        byFolder: [{ folder: '/a', name: 'alpha', amount, byEpic: [{ epicId: EPIC_B, title: 'Backlog idea', amount }] }]
      }
    })
    h.mount()
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await settle()
    const usage = within(screen.getByRole('region', { name: 'Where it went' }))
    fireEvent.click(usage.getByText('alpha'))
    fireEvent.click(usage.getByRole('button', { name: 'Backlog idea', hidden: true }))
    await settle()
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull()
    expect(stub()).toContain(EPIC_B)
  })
})
