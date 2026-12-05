// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppHarness } from './__mocks__/appHarness'
import { EPIC_A, chatRecord, epicSummary, folderView } from './__mocks__/fixtures'
import { EPIC_CLEANUP_POLL_MS } from './app/useEpicCleanup'
import { BACKGROUND_POLL_MS, SELECTED_POLL_MS } from './app/useEventFeed'
import { settle } from './__mocks__/settle'

let h: AppHarness

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
  h.dm.folders = [folderView({ path: '/a', name: 'alpha', displayPath: '~/code/alpha' })]
  h.epics['/a'] = [epicSummary({ id: EPIC_A, title: 'Checkout redesign', status: 'in_progress' })]
})

afterEach(cleanup)

const cleanupReads = (): number => h.dm.chats.calls.filter(call => call.method === 'epicCleanups').length

describe('App epic chat cleanup prompt', () => {
  it('asks main again and shows the prompt when an epic completes while the app is open (c1)', async () => {
    h.mount()
    await settle()
    const atStart = cleanupReads()
    expect(atStart).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog')).toBeNull()

    // The final checkpoint completes the epic: its event reaches the folder's event feed, which reloads the epic list.
    h.epics['/a'] = [epicSummary({ id: EPIC_A, title: 'Checkout redesign', status: 'completed', completedAt: '2026-12-04T12:00:00.000Z' })]
    h.dm.chats.cleanups = [{
      folder: '/a', epicId: EPIC_A, epicTitle: 'Checkout redesign',
      chats: [{ id: 'planner', title: 'Planner · Checkout redesign', role: 'planner' }, { id: 'magos', title: 'Run 1 orchestrator', role: 'orchestrator' }]
    }]
    h.log('/a').append({ epicId: EPIC_A })
    // Only the event feed's polls (selected and background folders), not the cleanup prompt's own minute poll.
    act(() => { h.scheduler.fireIntervals(SELECTED_POLL_MS); h.scheduler.fireIntervals(BACKGROUND_POLL_MS) })
    await settle()

    expect(cleanupReads()).toBe(atStart + 1)
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    expect(screen.getByText('Run 1 orchestrator')).toBeTruthy()
  })

  it('shows on launch an epic main still has to ask about (completed while the app was closed, c5)', async () => {
    h.dm.chats.cleanups = [{ folder: '/a', epicId: EPIC_A, epicTitle: 'Checkout redesign', chats: [{ id: 'planner', title: 'Planner', role: 'planner' }] }]
    h.mount()
    await settle()
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    await settle()
    expect(h.dm.chats.calls.filter(call => call.method === 'cleanUpEpic').map(call => call.args[0])).toEqual([
      { folder: '/a', epicId: EPIC_A, action: 'keep', chatIds: [] }
    ])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

})

describe('App epic chat cleanup prompt: other dialogs', () => {
  it('holds the prompt back while any other dialog is open (the app-wide overlay store), then shows it', async () => {
    h.dm.chats.chats = [chatRecord({ id: 'chat_old', folder: '/a', title: 'Old plan' })]
    h.mount()
    await settle()
    const sidebar = within(screen.getByRole('complementary', { name: 'Tracked folders' }))
    fireEvent.click(sidebar.getByRole('button', { name: 'Actions for Old plan' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(screen.getByRole('dialog', { name: 'Delete this chat?' })).toBeTruthy()

    h.dm.chats.cleanups = [{ folder: '/a', epicId: EPIC_A, epicTitle: 'Checkout redesign', chats: [{ id: 'planner', title: 'Planner', role: 'planner' }] }]
    act(() => h.scheduler.fireIntervals(EPIC_CLEANUP_POLL_MS))
    await settle()
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(screen.getByRole('dialog', { name: 'Epic complete: tidy up its agent chats?' })).toBeTruthy()
  })
})
