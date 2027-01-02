// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within, type BoundFunctions, type queries } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AppHarness } from './__mocks__/appHarness'
import { FakeTerminals } from './__mocks__/fakeTerminals'
import { agentView, chatRecord, folderView } from './__mocks__/fixtures'
import { settle } from './__mocks__/settle'
import { FakeChatMail, mailMessage } from './__mocks__/fakeChatMail'

let h: AppHarness
let terminals: FakeTerminals
let opened: unknown[]

const CHAT = chatRecord({ id: 'chat_a', folder: '/a', title: 'Fix the build', agent: 'claude', model: 'opus', updatedAt: '2026-03-01T10:00:00.000Z' })
const OTHER = chatRecord({ id: 'chat_b', folder: '/a', title: 'Other chat', agent: 'claude', updatedAt: '2026-03-02T10:00:00.000Z' })

beforeEach(() => {
  window.localStorage.clear()
  h = new AppHarness()
  terminals = new FakeTerminals()
  h.dm.terminals = terminals
  h.dm.folders = [folderView({ path: '/a', name: 'alpha', displayPath: '~/code/alpha' })]
  h.dm.agents = [agentView({ kind: 'claude' })]
  h.dm.agentStatuses.claude = { state: 'signed_in', reason: 'ok' }
  h.dm.chats.chats = [CHAT, OTHER]
  h.dm.chats.transcripts[CHAT.id] = [{ id: 'u1', at: '2026-03-01T10:00:00.000Z', kind: 'user_message', text: 'Why is CI red?' }]
  opened = []
  window.open = (...args: unknown[]) => {
    opened.push(args)
    return null
  }
})

afterEach(cleanup)

const sidebar = (): BoundFunctions<typeof queries> => within(screen.getByRole('complementary', { name: 'Tracked folders' }))
const workspace = (): BoundFunctions<typeof queries> => within(screen.getByRole('main', { name: 'Workspace' }))
const row = (title: RegExp): HTMLElement => sidebar().getByRole('button', { name: title })
const liveDot = (title: RegExp): HTMLElement | null => within(row(title)).queryByRole('img', { name: 'terminal running' })

async function openChat(title: RegExp = /^Fix the build/): Promise<void> {
  fireEvent.click(row(title))
  await settle()
}

describe('App chat terminal', () => {
  it('shows the chat’s terminal in the main area in place of its transcript, in this window', async () => {
    h.mount()
    await settle()
    await openChat()

    expect(terminals.calls).toEqual([['/a', 'chat_a']])
    expect(workspace().getByRole('heading', { level: 1, name: 'Fix the build' })).toBeTruthy()
    expect(within(workspace().getByRole('list', { name: 'Chat details' })).getByText('Running')).toBeTruthy()
    expect(h.terminalKit.latest().host).toBe(workspace().getByTestId('terminal-host'))
    expect(screen.queryByRole('log', { name: 'Transcript' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
    expect(workspace().queryByRole('combobox', { name: 'Model' })).toBeNull()
    expect(opened).toEqual([])
  })

  it('keeps one terminal mounted: switching disposes the shown one, and showing a chat again paints main’s snapshot of it', async () => {
    terminals.screens = { chat_a: 'screen of a', chat_b: 'screen of b' }
    h.mount()
    await settle()
    await openChat()
    await openChat(/^Other chat/)
    const [first, second] = h.terminalKit.views
    expect(first?.disposed).toBe(true)
    expect(second?.written).toEqual(['screen of b'])

    terminals.screens.chat_a = 'screen of a, later'
    await openChat()
    expect(h.terminalKit.latest().written).toEqual(['screen of a, later'])
    expect(h.terminalKit.views.filter((view) => !view.disposed)).toHaveLength(1)
    expect(terminals.calls.map(([, chatId]) => chatId)).toEqual(['chat_a', 'chat_b', 'chat_a'])
  })

  it('paints the shown chat from main’s snapshot after a reload', async () => {
    terminals.screens.chat_a = 'the screen before the reload'
    h.mount()
    await settle()
    await openChat()
    cleanup()

    h.mount()
    await settle()
    expect(workspace().getByRole('heading', { level: 1, name: 'Fix the build' })).toBeTruthy()
    expect(h.terminalKit.latest().written).toEqual(['the screen before the reload'])
    expect(terminals.calls).toEqual([
      ['/a', 'chat_a'],
      ['/a', 'chat_a']
    ])
  })
})

describe('App chat terminal rows', () => {
  it('marks the sidebar rows of chats whose terminal runs, also while another is shown, until the CLI exits', async () => {
    h.mount()
    await settle()
    expect(liveDot(/^Fix the build/)).toBeNull()

    await openChat()
    await openChat(/^Other chat/)
    expect(liveDot(/^Fix the build/)).toBeTruthy()
    expect(liveDot(/^Other chat/)).toBeTruthy()

    const [chatA] = terminals.handles
    act(() => chatA?.emitExit({ exitCode: 0, signal: null, message: null, resumed: false }))
    expect(liveDot(/^Fix the build/)).toBeNull()
    expect(liveDot(/^Other chat/)).toBeTruthy()
  })

  it('marks no row for a chat whose CLI did not start', async () => {
    terminals.outcomes.chat_a = { state: 'signed_out', message: 'Claude Code is signed out.' }
    h.mount()
    await settle()
    await openChat()
    expect(workspace().getByRole('status').textContent).toBe('Claude Code is signed out.')
    expect(liveDot(/^Fix the build/)).toBeNull()
  })
})

describe('App old chats with an unanswered request', () => {
  it('flags nothing: the request is a record of an agent that is gone, and no approval waits in the app', async () => {
    h.dm.chats.transcripts[CHAT.id] = [
      { id: 'u1', at: '2026-03-01T10:00:00.000Z', kind: 'user_message', text: 'Install it' },
      { id: 'q1', at: '2026-03-01T10:00:01.000Z', kind: 'approval_request', requestId: 'q1', category: 'command', tool: 'Bash', summary: 'npm install' }
    ]
    h.mount()
    await settle()
    expect(sidebar().queryByText('Needs approval')).toBeNull()
    fireEvent.click(sidebar().getByRole('button', { name: 'Collapse alpha' }))
    expect(within(sidebar().getByRole('button', { name: /^alpha/ })).queryByText(/waiting/)).toBeNull()
  })
})

describe('App Skitarii inbox over the chat terminal', () => {
  const SK = chatRecord({ id: 'chat_sk', folder: '/a', title: 'Skitarii lead', agent: 'omp', endpointId: 'ep_sk', updatedAt: '2026-03-03T10:00:00.000Z' })
  const PEER = chatRecord({ id: 'chat_peer', folder: '/a', title: 'Skitarii peer', agent: 'omp', endpointId: 'ep_peer', updatedAt: '2026-03-01T09:00:00.000Z' })
  let mail: FakeChatMail

  beforeEach(() => {
    h.dm.chats.chats = [CHAT, SK, PEER]
    mail = new FakeChatMail()
    h.dm.chats.mail = mail
    mail.put({ folder: '/a', chatId: 'chat_sk', unseenCount: 1, pendingCount: 1, retainedCount: 1 })
    mail.setMessages('/a', 'chat_sk', [mailMessage({ seq: 1, from: { endpointId: 'ep_peer', name: 'Skitarii peer', deleted: false }, body: 'ready for review' })])
  })

  const messages = (): HTMLElement => workspace().getByRole('button', { name: /^Messages:/ })

  it('opens the inbox over the running terminal, and a sender’s chat only when the person clicks it', async () => {
    h.mount()
    await settle()
    await openChat(/^Skitarii lead/)
    const view = h.terminalKit.latest()
    fireEvent.click(messages())
    await settle()
    expect(view.disposed).toBe(false)
    expect(terminals.calls).toEqual([['/a', 'chat_sk']])
    expect(terminals.latest().writes).toEqual([])
    const inbox = screen.getByRole('dialog', { name: 'Messages to Skitarii lead' })
    fireEvent.click(within(inbox).getByRole('button', { name: 'Open chat Skitarii peer' }))
    await settle()
    expect(workspace().getByRole('heading', { level: 1, name: 'Skitarii peer' })).toBeTruthy()
    expect(terminals.calls).toEqual([
      ['/a', 'chat_sk'],
      ['/a', 'chat_peer']
    ])
    expect(h.terminalKit.latest().host).toBe(workspace().getByTestId('terminal-host'))
    expect(mail.calls.map((call) => call.method)).not.toContain('allowWake')
  })

  it('drops a late inbox answer once another chat is shown, and keeps that chat’s terminal', async () => {
    h.mount()
    await settle()
    await openChat(/^Skitarii lead/)
    mail.hold('read')
    fireEvent.click(messages())
    await settle()
    await openChat(/^Fix the build/)
    await act(async () => mail.release('read', true))
    await settle()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('ready for review')).toBeNull()
    expect(workspace().getByRole('heading', { level: 1, name: 'Fix the build' })).toBeTruthy()
    expect(h.terminalKit.latest().disposed).toBe(false)
    expect(h.terminalKit.latest().host).toBe(workspace().getByTestId('terminal-host'))
  })
})

describe('App chat terminal: a browser site prompt', () => {
  it('docks the chat’s site card above its terminal, without taking focus, and answers it', async () => {
    h.dm.browser.current = {
      ...h.dm.browser.current, owner: 'agent', ownerLabel: 'Acolyte:DM-442',
      pendingOrigin: { id: 'origin-1', origin: 'https://api.github.com', requestedBy: 'agent' }
    }
    h.mount()
    await settle()
    await openChat()
    const card = workspace().getByRole('alertdialog', { name: 'https://api.github.com' })
    expect(card.textContent).toMatch(/^Acolyte:DM-442 wants to open https:\/\/api\.github\.com/)
    expect(card.compareDocumentPosition(workspace().getByTestId('terminal-host')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(card.contains(document.activeElement)).toBe(false)
    fireEvent.click(within(card).getByRole('button', { name: 'Allow once' }))
    await settle()
    expect(h.dm.browser.callsOf('decideOrigin')).toEqual([[{ folder: '/a', chatId: 'chat_a', promptId: 'origin-1', decision: 'once' }]])
    expect(workspace().queryByRole('alertdialog')).toBeNull()
  })
})

it('shows the agent signed in in the sidebar once a chat’s own sign-in card signed it in, and starts the chat', async () => {
  h.dm.agentStatuses.claude = { state: 'signed_out', reason: 'not signed in' }
  terminals.outcomes.chat_a = { state: 'signed_out', message: 'Claude Code is signed out.' }
  h.mount()
  await settle()
  const agentRow = () => within(sidebar().getByRole('button', { name: /^Claude Code/ }))
  await openChat()
  expect(agentRow().queryByText('Signed in')).toBeNull()
  fireEvent.click(workspace().getByRole('button', { name: 'Sign in' }))
  await settle()
  h.dm.agentStatuses.claude = { state: 'signed_in', reason: 'ok' }
  delete terminals.outcomes.chat_a
  act(() => terminals.latestSignIn().emitExit({ exitCode: 0, signal: null, message: null, resumed: false }))
  await settle()
  expect(agentRow().getByText('Signed in')).toBeTruthy()
  expect(liveDot(/^Fix the build/)).toBeTruthy()
})
