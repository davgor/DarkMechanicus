// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppHarness } from './__mocks__/appHarness'
import { FakeTerminals } from './__mocks__/fakeTerminals'
import { agentView, chatRecord, EPIC_A, EPIC_B, epicSummary, folderView } from './__mocks__/fixtures'
import { settle } from './__mocks__/settle'

let h: AppHarness

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
  h.dm.terminals = new FakeTerminals()
  h.dm.folders = [folderView({ path: '/a', name: 'alpha', displayPath: '~/code/alpha' }), folderView({ path: '/b', name: 'beta', displayPath: '~/code/beta' })]
  h.dm.agents = [agentView({ kind: 'claude' })]
  h.dm.agentStatuses.claude = { state: 'signed_in', reason: 'ok' }
  h.epics['/a'] = [epicSummary({ id: EPIC_A, title: 'Window UX' }), epicSummary({ id: EPIC_B, title: 'Inbox' })]
})

afterEach(cleanup)

const palette = (): HTMLElement | null => screen.queryByRole('dialog', { name: 'Command palette' })
const field = (): HTMLElement => screen.getByRole('combobox', { name: 'Search commands' })
const workspace = () => within(screen.getByRole('main', { name: 'Workspace' }))

async function start(): Promise<void> {
  h.mount()
  await settle()
}

async function startOnSettings(): Promise<void> {
  await start()
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  await settle()
  expect(workspace().getByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
}

/** Opens the palette with Ctrl+K, searches and presses Enter. */
async function go(query: string): Promise<void> {
  fireEvent.keyDown(document.activeElement ?? window, { key: 'k', code: 'KeyK', ctrlKey: true })
  await settle()
  fireEvent.change(field(), { target: { value: query } })
  fireEvent.keyDown(field(), { key: 'Enter', code: 'Enter' })
  await settle()
}

describe('App command palette: screens', () => {
  it('opens an epic by part of its name from the Settings screen', async () => {
    await startOnSettings()
    await go('winux')
    expect(screen.getByTestId('epic-stub').textContent).toContain(`alpha|${EPIC_A}|`)
    expect(palette()).toBeNull()
  })

  it("opens the folder's Kanban board from the Settings screen", async () => {
    await startOnSettings()
    await go('kanb')
    expect(palette()).toBeNull()
    expect(workspace().getByRole('heading', { name: /Kanban/ })).toBeTruthy()
    expect(JSON.parse(window.localStorage.getItem('dm.selection') ?? '{}')).toEqual({ folderPath: '/a', epicId: null, kanban: true })
  })

  it('opens another folder on the tab it names', async () => {
    await start()
    await go('standards beta')
    expect(workspace().getByRole('heading', { level: 1, name: 'beta' })).toBeTruthy()
    expect(workspace().getByRole('tab', { name: 'Delivery Standards' }).getAttribute('aria-selected')).toBe('true')
  })

  it('opens Settings at the section chosen, and again after another screen', async () => {
    await start()
    for (const title of ['Notifications & approvals', 'Usage', 'Keyboard', 'Appearance']) {
      await go(title)
      expect(document.activeElement).toBe(workspace().getByRole('heading', { level: 2, name: title }))
    }
  })
})

describe('App command palette: commands', () => {
  it('runs Track a folder, Clone a repository and New chat', async () => {
    await start()
    await go('track a folder')
    expect(h.dm.calls.filter((call) => call.startsWith('pickFolder'))).toHaveLength(1)
    await go('clone a repository')
    const clone = screen.getByRole('dialog')
    expect(clone.textContent).toMatch(/clone/i)
    fireEvent.keyDown(clone, { key: 'Escape', code: 'Escape' })
    await go('new chat')
    expect(screen.getByRole('dialog').querySelector('textarea')).not.toBeNull()
  })

  it('reopens the first-launch setup on its first step, with its heading focused and the record unchanged', async () => {
    await startOnSettings()
    await go('first-launch setup')
    expect(palette()).toBeNull()
    expect(document.activeElement).toBe(workspace().getByRole('heading', { name: 'Agents' }))
    expect(h.dm.firstLaunch.finished).toEqual([])
  })

  it('refuses New chat, and says why, with no folder that can hold one', async () => {
    h.dm.folders = []
    await start()
    await go('new chat')
    expect(palette()).not.toBeNull()
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('Select an initialized folder first.')
  })

  it('opens from a focused chat terminal on Ctrl+Shift+K only, and Esc returns the focus to it', async () => {
    h.dm.chats.chats = [chatRecord({ id: 'chat_a', folder: '/a', title: 'Fix the build' })]
    await start()
    await go('fix the build')
    const input = document.createElement('textarea')
    const host = h.terminalKit.latest().host
    host.classList.add('xterm')
    host.appendChild(input)
    input.focus()
    fireEvent.keyDown(input, { key: 'k', code: 'KeyK', ctrlKey: true })
    expect(palette()).toBeNull()
    fireEvent.keyDown(input, { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true })
    expect(document.activeElement).toBe(field())
    fireEvent.keyDown(field(), { key: 'Escape', code: 'Escape' })
    expect(palette()).toBeNull()
    expect(document.activeElement).toBe(input)
  })
})
