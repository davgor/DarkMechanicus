// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentChatEvent, AgentChatSnapshot } from '../../../shared/agents/agentChat'
import type { ChatMailEntry } from '../../../shared/agents/chatApi'
import { chatImageUrl } from '../../../shared/agents/chatImageUrl'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { FakeChatMail, mailEntry } from '../__mocks__/fakeChatMail'
import { FakeDm } from '../__mocks__/fakeDm'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentMailContext, createAgentMailStore } from '../agents/useAgentMail'
import { AgentChat } from './AgentChat'
import type { RailChat } from './ChatAgentsRail'
import { agentChatScenarios } from './__mocks__/agentChatScenario'

const ref = { folder: null, chatId: 'fixture-chat' }
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function mount(name: keyof typeof agentChatScenarios = 'empty') {
  const scenario = agentChatScenarios[name]
  const api = new FakeAgentChat()
  const scheduler = new ManualScheduler()
  api.snapshotResult = { ok: true, data: scenario.snapshot }
  const view = render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={scheduler} />)
  await settle()
  function emit(events: AgentChatEvent[]) {
    act(() => {
      for (const event of events) api.emit(event)
      scheduler.fireTimeouts(33)
    })
  }
  emit(scenario.events)
  return { ...view, api, emit, commit: () => emit(scenario.commit) }
}

it('renders the empty scenario with a bounded composer and a PNG/JPEG attach button', async () => {
  await mount()
  expect(screen.getByText('Send a message to Magos to begin.')).toBeTruthy()
  const input = screen.getByRole('textbox', { name: 'Message Magos' })
  expect(input.getAttribute('maxlength')).toBe('20000')
  expect(input.getAttribute('placeholder')).toBe('Message Magos…')
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
  expect(document.querySelector('input[type="file"]')?.getAttribute('accept')).toBe('image/png,image/jpeg')
  expect(screen.getByRole('button', { name: 'Attach images' })).toHaveProperty('disabled', false)
  expect(screen.queryByRole('list', { name: 'Attached images' })).toBe(null)
  expect(screen.queryByText('Enter to send · Shift+Enter for a new line', { selector: ':not(.sr-only)' })).toBe(null)
  expect(screen.getByLabelText('Agent: Magos').textContent).toBe('Magos')
  expect(screen.queryByLabelText(/^Context:/)).toBe(null)
})

it('mounts the shared composer with the agent and context chips it is given and a reply placeholder once there is a transcript', async () => {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: agentChatScenarios.streaming.snapshot }
  render(<AgentChat {...ref} agentLabel="Magos" agentChip="Magos · Skitarii" context="dark-mechanicus" api={api} scheduler={new ManualScheduler()} />)
  await settle()
  expect(document.querySelector('form.chat-composer.glass')).not.toBe(null)
  expect(screen.getByRole('textbox', { name: 'Message Magos' }).getAttribute('placeholder')).toBe('Reply to Magos…')
  expect(screen.getByLabelText('Agent: Magos · Skitarii').textContent).toBe('Magos · Skitarii')
  expect(screen.getByLabelText('Context: dark-mechanicus').textContent).toBe('dark-mechanicus')
})

it('renders user/assistant roles, live Markdown, thinking and exactly one committed reply', async () => {
  const view = await mount('streaming')
  expect(screen.getByRole('article', { name: 'You' }).textContent).toContain('Check the chat view.')
  expect(screen.getByRole('article', { name: 'Assistant' }).querySelector('strong')?.textContent).toBe('chat view')
  const live = screen.getByRole('article', { name: 'Assistant streaming' })
  expect(live.querySelector('strong')?.textContent).toBe('streamed reply')
  expect(within(live).getByText('Checking layout and keyboard behavior.')).toBeTruthy()
  expect(screen.getByLabelText('Queued messages').textContent).toBe('2 queued')
  view.commit()
  expect(screen.queryByRole('article', { name: 'Assistant streaming' })).toBe(null)
  expect(screen.getAllByText('streamed reply')).toHaveLength(1)
})

it('renders a running tool, updates it in place, folds the ended turn and opens the subagent thread', async () => {
  const view = await mount('tool')
  expect(screen.getByRole('listitem', { name: 'Tool call: Read' }).textContent).toMatch(/running/i)
  view.commit()
  // The commit ends the turn: its work folds behind one disclosure until it is opened.
  expect(screen.queryByRole('listitem', { name: 'Tool call: Read' })).toBe(null)
  fireEvent.click(screen.getByRole('button', { name: /^Worked for/ }))
  expect(screen.getAllByRole('listitem', { name: 'Tool call: Read' })).toHaveLength(1)
  const tool = screen.getByRole('listitem', { name: 'Tool call: Read' })
  fireEvent.click(within(tool).getByRole('button'))
  expect(tool.textContent).toContain('Read 120 lines')
  const thread = screen.getByRole('listitem', { name: 'Thread: Acolyte:DM-785' })
  fireEvent.click(within(thread).getByRole('button'))
  expect(within(thread).getByText('Composer keyboard behavior inspected.')).toBeTruthy()
})

it('hides completed to-do calls but keeps the failed TodoWrite and Bash cards', async () => {
  const { emit } = await mount()
  emit([
    { id: 'todo-done', name: 'TodoWrite', status: 'completed' },
    { id: 'task-done', name: 'TaskUpdate', status: 'completed' },
    { id: 'todo-failed', name: 'TodoWrite', status: 'failed' },
    { id: 'bash-done', name: 'Bash', status: 'completed' }
  ].map(({ id, name, status }) => ({
    ...ref, type: 'item', item: {
      id, name, status: status as 'completed' | 'failed', kind: 'tool_call',
      at: '2026-11-24T08:00:00.000Z', input: {}, resultSummary: id
    }
  })))
  const cards = screen.getAllByRole('listitem', { name: /^Tool call:/ })
  expect(cards).toHaveLength(2)
  const failed = screen.getByRole('listitem', { name: 'Tool call: TodoWrite' })
  expect(failed.textContent).toMatch(/failed/i)
  fireEvent.click(within(failed).getByRole('button'))
  expect(within(failed).getByText('todo-failed')).toBeTruthy()
  const bash = screen.getByRole('listitem', { name: 'Tool call: Bash' })
  expect(within(bash).getByText('Done')).toBeTruthy()
  fireEvent.click(within(bash).getByRole('button'))
  expect(within(bash).getByText('bash-done')).toBeTruthy()
  expect(screen.queryByRole('listitem', { name: 'Tool call: TaskUpdate' })).toBe(null)
})

it('sends on Enter, preserves Shift+Enter and IME composition, and ignores blank drafts', async () => {
  const { api } = await mount()
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'Inspect the composer\ncarefully' } })
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(api.callsOf('send')).toEqual([])
  fireEvent.keyDown(input, { key: 'Enter' })
  await settle()
  expect(api.callsOf('send')).toEqual([[{ ...ref, text: 'Inspect the composer\ncarefully' }]])
  expect(input).toHaveProperty('value', '')
  fireEvent.change(input, { target: { value: '  ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(api.callsOf('send')).toHaveLength(1)
})

it('sends with the button and retains the draft on a command failure', async () => {
  const { api } = await mount()
  api.failures.send = { code: 'conflict', message: 'Session is unavailable.' }
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  expect(screen.getByRole('alert').textContent).toBe('Session is unavailable.')
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Keep this draft')
})

it('does not duplicate in-flight sends or discard text typed while sending', async () => {
  const { api } = await mount()
  const hold = api.hold('send')
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'First' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: 'Next' } })
  hold.resolve()
  await settle()
  expect(api.callsOf('send')).toHaveLength(1)
  expect(input).toHaveProperty('value', 'Next')
})

it('Stop and Escape interrupt only while busy; Enter still queues a message', async () => {
  const { api, emit } = await mount('streaming')
  expect(screen.queryByRole('button', { name: 'Send' })).toBe(null)
  expect(screen.getByLabelText('Queued messages').textContent).toBe('2 queued')
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
  await settle()
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  await settle()
  expect(api.callsOf('interrupt')).toEqual([[ref], [ref]])
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Queued steering' } })
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
  await settle()
  expect(api.callsOf('send')).toEqual([[{ ...ref, text: 'Queued steering' }]])
  emit([{ ...ref, type: 'status', status: 'idle' }])
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' })
  expect(screen.queryByRole('button', { name: 'Stop' })).toBe(null)
  expect(api.callsOf('interrupt')).toHaveLength(2)
})

it('switches the idle chat to Terminal and refuses it while busy', async () => {
  const { api, emit } = await mount()
  const terminal = screen.getByRole('button', { name: 'Terminal' })
  emit([{ ...ref, type: 'status', status: 'busy' }])
  expect(terminal).toHaveProperty('disabled', true)
  expect(terminal.parentElement?.title).toContain('idle')
  fireEvent.click(terminal)
  expect(api.callsOf('setSurface')).toEqual([])
  emit([{ ...ref, type: 'status', status: 'idle' }])
  fireEvent.click(terminal)
  await settle()
  expect(api.callsOf('setSurface')).toEqual([[{ ...ref, surface: 'terminal' }]])
})

it('consumes the approval scenario and disables Terminal even when the agent is idle', async () => {
  const { api, emit } = await mount('approval')
  const terminal = screen.getByRole('button', { name: 'Terminal' })
  expect(terminal).toHaveProperty('disabled', true)
  fireEvent.click(terminal)
  expect(api.callsOf('setSurface')).toEqual([])
  emit([{ ...ref, type: 'pending', prompt: null }])
  expect(terminal).toHaveProperty('disabled', false)
})

it('offers no Terminal button to a chat that cannot switch surface, yet stays interactive with no Watch only badge', async () => {
  const api = new FakeAgentChat()
  render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} terminal={false} />)
  await settle()
  expect(screen.queryByRole('button', { name: 'Terminal' })).toBe(null)
  expect(screen.queryByText('Watch only')).toBe(null)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message Magos' }), { target: { value: 'hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  expect(api.callsOf('send')).toEqual([[{ ...ref, text: 'hi' }]])
})

const FOLDER_KEY = '00000000000000000000000000000001'
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const staged = agentChatScenarios.images.staged ?? []
const thumbnails = (): string[] => within(screen.getByRole('list', { name: 'Attached images' })).queryAllByRole('img')
  .map((image) => image.getAttribute('src') ?? '')

/** The images scenario in a project chat, with every one of its staged images pasted into the composer. */
async function mountWithImages() {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: agentChatScenarios.images.snapshot }
  api.stagedImages = [...staged]
  render(<AgentChat {...ref} folderKey={FOLDER_KEY} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} />)
  await settle()
  const files = staged.map((image, index) => new File([PNG], `shot-${index}.png`, { type: image.mime }))
  fireEvent.paste(screen.getByRole('textbox'), {
    clipboardData: { items: files.map((file) => ({ kind: 'file', type: file.type, getAsFile: () => file })) }
  })
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Adding image' })).toBe(null))
  return { api, send: screen.getByRole('button', { name: 'Send' }) }
}

describe('composer images: staging', () => {
  it('consumes the images scenario: four pasted images stage as plain base64 and show as thumbnails above the text', async () => {
    const { api, send } = await mountWithImages()
    expect(staged).toHaveLength(4)
    expect(api.callsOf('stageImage')).toEqual(staged.map(() => [{ ...ref, data: 'iVBORw0KGgo=' }]))
    expect(thumbnails()).toEqual(staged.map((image) => chatImageUrl(FOLDER_KEY, ref.chatId, image.id)))
    const card = document.querySelector('form.chat-composer') as HTMLFormElement
    const list = within(card).getByRole('list', { name: 'Attached images' })
    expect(list.compareDocumentPosition(screen.getByRole('textbox')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(send).toHaveProperty('disabled', false)
  })

  it('refuses a fifth image inline without staging it, and remove drops a chip', async () => {
    const { api } = await mountWithImages()
    fireEvent.paste(screen.getByRole('textbox'), {
      clipboardData: { items: [{ kind: 'file', type: 'image/png', getAsFile: () => new File([PNG], 'fifth.png', { type: 'image/png' }) }] }
    })
    expect(screen.getByRole('alert').textContent).toBe('At most 4 images can go with one message.')
    expect(api.callsOf('stageImage')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: 'Remove image 1' }))
    expect(thumbnails()).toEqual(staged.slice(1).map((image) => chatImageUrl(FOLDER_KEY, ref.chatId, image.id)))
    expect(screen.queryByRole('alert')).toBe(null)
  })
})

describe('composer images: sending', () => {
  it('sends images alone with empty text and their ids, then clears the chips', async () => {
    const { api, send } = await mountWithImages()
    fireEvent.click(send)
    await settle()
    expect(api.callsOf('send')).toEqual([[{ ...ref, text: '', imageIds: staged.map((image) => image.id) }]])
    expect(screen.queryByRole('list', { name: 'Attached images' })).toBe(null)
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
  })

  it('keeps the chips and the text and shows the error when the send fails', async () => {
    const { api, send } = await mountWithImages()
    api.failures.send = { code: 'conflict', message: 'Session is unavailable.' }
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'See these' } })
    fireEvent.click(send)
    await settle()
    expect(api.callsOf('send')).toEqual([[{ ...ref, text: 'See these', imageIds: staged.map((image) => image.id) }]])
    expect(screen.getByRole('alert').textContent).toBe('Session is unavailable.')
    expect(thumbnails()).toHaveLength(4)
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'See these')
  })

  it('holds Send while an image is still staging', async () => {
    const api = new FakeAgentChat()
    const hold = api.hold('stageImage')
    render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} />)
    await settle()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'With a screenshot' } })
    fireEvent.drop(screen.getByRole('textbox'), { dataTransfer: { files: [new File([PNG], 'a.png', { type: 'image/png' })], types: ['Files'] } })
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
    await act(async () => { hold.resolve() })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', false))
    expect(thumbnails()).toEqual([chatImageUrl(null, ref.chatId, 'ci_00000000000000000000000000')])
  })
})

it('consumes the error scenario and renders the failed transcript notice', async () => {
  await mount('error')
  expect(screen.getByText('The agent process stopped unexpectedly.')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toBe('failed')
  expect(screen.getByRole('textbox')).toHaveProperty('disabled', true)
})

it('labels starting, signed-out and exited status without enabling Terminal', async () => {
  const { emit } = await mount()
  for (const status of ['starting', 'signed_out', 'exited'] as const) {
    emit([{ ...ref, type: 'status', status }])
    expect(screen.getByRole('status').textContent).toBe(status.replace('_', ' '))
    expect(screen.getByRole('button', { name: 'Terminal' })).toHaveProperty('disabled', true)
  }
})

it('pins updates unless scrolled up, then resumes pinning at the bottom', async () => {
  const { emit } = await mount()
  const scroll = screen.getByLabelText('Chat messages')
  Object.defineProperties(scroll, { scrollHeight: { configurable: true, value: 1000 }, clientHeight: { value: 200 } })
  const delta = (text: string): AgentChatEvent => ({ ...ref, type: 'delta', itemId: 'scroll', kind: 'text', text })
  emit([delta('first')])
  expect(scroll.scrollTop).toBe(1000)
  scroll.scrollTop = 100
  fireEvent.scroll(scroll)
  emit([delta(' second')])
  expect(scroll.scrollTop).toBe(100)
  scroll.scrollTop = 800
  fireEvent.scroll(scroll)
  Object.defineProperty(scroll, 'scrollHeight', { value: 1200 })
  emit([delta(' third')])
  expect(scroll.scrollTop).toBe(1200)
})

it('repins viewport-only resizes without moving a person who scrolled up', async () => {
  const observers = new Map<Element, () => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: () => void) {}
    observe(target: Element) { observers.set(target, this.notify) }
    disconnect() { observers.clear() }
  })
  const { unmount } = await mount('tool')
  const scroll = screen.getByLabelText('Chat messages')
  const content = scroll.firstElementChild
  let height = 400
  let top = 600
  Object.defineProperties(scroll, {
    scrollHeight: { value: 1000 },
    clientHeight: { get: () => height },
    scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, 1000 - height) } }
  })
  fireEvent.scroll(scroll)
  expect(observers.has(scroll)).toBe(true)
  expect(observers.has(content!)).toBe(true)
  // No content resize or model update: only the viewport shrinks.
  height = 200
  act(() => observers.get(scroll)!())
  expect(scroll.scrollTop).toBe(800)
  scroll.scrollTop = 100
  fireEvent.scroll(scroll)
  height = 100
  act(() => observers.get(scroll)!())
  expect(scroll.scrollTop).toBe(100)
  // Returning to the bottom restores pinning for subsequent viewport resizes.
  scroll.scrollTop = 900
  fireEvent.scroll(scroll)
  height = 150
  act(() => observers.get(scroll)!())
  expect(scroll.scrollTop).toBe(850)
  unmount()
  expect(observers.size).toBe(0)
})

/** The transcript pane laid out as a browser would: its scroll position clamped to its content and viewport. */
function paneGeometry(pane: HTMLElement, box: { content: number; view: number }): void {
  let top = 0
  Object.defineProperties(pane, {
    scrollHeight: { configurable: true, get: () => box.content },
    clientHeight: { configurable: true, get: () => box.view },
    scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, box.content - box.view)) } }
  })
}

const MAIL_FOLDER = 'C:\\project'

interface MailedChat {
  mail: FakeChatMail
  /** The chat's view, by chat id (another tab shows another chat). */
  chat(chatId: string): JSX.Element
  /** Delivers a resize to every observer the shown view holds. */
  resized(): void
  /** The mail cards the Lexmechanic's mailbox serves. */
  cards: ChatMailEntry[]
}

/** The Lexmechanic's chat in an epic page with the shell's mail store, its resize observers driven by hand. */
function mailedChat(): MailedChat {
  const observers = new Set<() => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private notify: () => void) {}
    observe() { observers.add(this.notify) }
    disconnect() { observers.delete(this.notify) }
  })
  const mail = new FakeChatMail()
  const dm = new FakeDm()
  dm.chats.mail = mail
  vi.stubGlobal('dm', dm)
  const store = createAgentMailStore(mail)
  store.track([MAIL_FOLDER])
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: agentChatScenarios.tool.snapshot }
  const chat = (chatId: string): JSX.Element => (
    <AgentMailContext.Provider value={store}>
      <AgentChat folder={MAIL_FOLDER} chatId={chatId} agentLabel="Lexmechanic" api={api} scheduler={new ManualScheduler()} />
    </AgentMailContext.Provider>
  )
  const resized = (): void => act(() => { for (const notify of observers) notify() })
  return { mail, chat, resized, cards: [] }
}

/** Where the pane stood after each step of `pinnedThrough`, and the newest Sent mail card's text. */
interface PinnedSteps {
  scrolled: number
  grown: number
  shrunk: number
  mailed: number
  newestCard: string | null
}

/**
 * The shown chat's pane at its bottom: its own scroll's event arrives after the viewport shrank, and then a mail card
 * arrives. Returns the pane's scroll position after each step.
 */
async function pinnedThrough({ mail, resized, cards }: MailedChat, body: string): Promise<PinnedSteps> {
  const pane = screen.getByLabelText('Chat messages')
  const box = { content: 1000, view: 400 }
  paneGeometry(pane, box)
  resized()
  const scrolled = pane.scrollTop
  fireEvent.scroll(pane)
  // The view scrolls to its grown bottom; before that scroll's event is dispatched the viewport shrinks by 60 px
  // (an activity line, a prompt card, a taller composer). Browsers dispatch the event before resize observers run.
  box.content = 1100
  resized()
  const grown = pane.scrollTop
  box.view = 340
  fireEvent.scroll(pane)
  resized()
  const shrunk = pane.scrollTop
  // A mail card arrives: a transcript change, which moves only a pinned view.
  box.content = 1190
  cards.push(mailEntry({ id: `mail-${cards.length}`, direction: 'sent', seq: null, from: { label: 'Lexmechanic', kind: 'callsign' }, to: { label: 'Magos', kind: 'callsign' }, body }))
  mail.setConversation(MAIL_FOLDER, 'lex-chat', [...cards])
  act(() => { mail.put({ folder: MAIL_FOLDER, chatId: 'lex-chat' }, true) })
  await settle()
  const newestCard = within(pane).getAllByRole('article', { name: 'Sent mail' }).at(-1)?.querySelector('.chat-mail-body')?.textContent ?? null
  return { scrolled, grown, shrunk, mailed: pane.scrollTop, newestCard }
}

describe('DM-1063: a pinned transcript stays at its newest item', () => {
  it('keeps the bottom through a scroll event its own layout caused, for a new mail card and after switching tabs back', async () => {
    const page = mailedChat()
    const view = render(page.chat('lex-chat'))
    await settle()
    const atBottom = { scrolled: 600, grown: 700, shrunk: 760, mailed: 850 }
    expect(await pinnedThrough(page, 'Fake coordination mail for the orchestrator.'))
      .toEqual({ ...atBottom, newestCard: 'Fake coordination mail for the orchestrator.' })
    // Another tab, then back: the chat's view mounts again.
    view.rerender(page.chat('magos-chat'))
    await settle()
    view.rerender(page.chat('lex-chat'))
    await settle()
    expect(await pinnedThrough(page, 'A second mail for the orchestrator.')).toEqual({ ...atBottom, newestCard: 'A second mail for the orchestrator.' })
  })
})

it('clears local draft and error state when selecting another chat', async () => {
  const view = await mount()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Private draft for first chat' } })
  view.rerender(<AgentChat folder={null} chatId="other-chat" agentLabel="Worker" api={view.api} />)
  await settle()
  expect(screen.getByRole('textbox')).toHaveProperty('value', '')
})

async function mountTree(rail: 'none' | 'toggle', chatId = 'fixture-chat') {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: agentChatScenarios.tree.snapshot }
  const view = render(<AgentChat folder={null} chatId={chatId} agentLabel="Claude Code" api={api} rail={rail} />)
  await settle()
  return { ...view, api }
}

const level = (name: string) => screen.getByRole('treeitem', { name }).getAttribute('aria-level')

describe('Agents rail', () => {
  beforeEach(() => window.localStorage.clear())

  it('offers no Agents button with the default rail', async () => {
    await mountTree('none')
    expect(screen.queryByRole('button', { name: /^Agents/ })).toBe(null)
    expect(screen.queryByRole('complementary', { name: 'Chat agents' })).toBe(null)
  })

  it('opens a named, nested tree of the chat’s subagents', async () => {
    await mountTree('toggle')
    const toggle = screen.getByRole('button', { name: /^Agents/ })
    expect(toggle.textContent).toBe('Agents 4')
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('complementary', { name: 'Chat agents' })).toBe(null)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    const rail = screen.getByRole('complementary', { name: 'Chat agents' })
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(rail)).toBe(true)
    const names = () => within(rail).getAllByRole('treeitem').map((item) => item.getAttribute('aria-label'))
    expect(names()).toEqual(['Claude Code', 'Acolyte:DM-2', 'Inquisitor:DM-2', 'Servitor-1', 'Finished 1'])
    expect([level('Claude Code'), level('Acolyte:DM-2'), level('Inquisitor:DM-2'), level('Servitor-1'), level('Finished 1')])
      .toEqual(['1', '2', '3', '2', '2'])
    fireEvent.click(within(screen.getByRole('treeitem', { name: 'Finished 1' })).getByText('Finished 1'))
    expect(names()).toEqual(['Claude Code', 'Acolyte:DM-2', 'Inquisitor:DM-2', 'Servitor-1', 'Finished 1', 'Acolyte:DM-1'])
    expect(level('Acolyte:DM-1')).toBe('3')
    fireEvent.click(toggle)
    expect(screen.queryByRole('complementary', { name: 'Chat agents' })).toBe(null)
  })
})

describe('Agents rail desktop-control lock (DM-1165 c2)', () => {
  beforeEach(() => window.localStorage.clear())

  it('locks only the chat\'s root row while its desktop control is active, and drops the lock on off', async () => {
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: { ...agentChatScenarios.tree.snapshot, desktopControl: 'active' } }
    render(<AgentChat folder={null} chatId="fixture-chat" agentLabel="Claude Code" api={api} rail="toggle" />)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
    const rail = screen.getByRole('complementary', { name: 'Chat agents' })
    const locks = () => within(rail).queryAllByRole('img', { name: 'Desktop control on' }).map((lock) => lock.closest('[role="treeitem"]')?.getAttribute('aria-label'))
    expect(locks()).toEqual(['Claude Code'])
    act(() => api.emit({ folder: null, chatId: 'fixture-chat', type: 'desktop_control', phase: 'off', reason: 'stop' }))
    await waitFor(() => expect(locks()).toEqual([]))
  })
})

describe('Agents rail selection and memory', () => {
  beforeEach(() => window.localStorage.clear())

  it('reveals a nested subagent’s thread and every enclosing block, scrolling once', async () => {
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    try {
      await mountTree('toggle')
      const thread = (label: string) => screen.getByRole('listitem', { name: `Thread: ${label}` })
      const expanded = (label: string) => within(thread(label)).getAllByRole('button')[0].getAttribute('aria-expanded')
      expect(expanded('Acolyte:DM-2')).toBe('false')
      fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
      const inquisitor = screen.getByRole('treeitem', { name: 'Inquisitor:DM-2' })
      fireEvent.click(inquisitor.querySelector('.at-row')!)
      expect(expanded('Acolyte:DM-2')).toBe('true')
      expect(expanded('Inquisitor:DM-2')).toBe('true')
      expect(expanded('Acolyte:DM-1')).toBe('false')
      expect(inquisitor.getAttribute('aria-selected')).toBe('true')
      expect(scroll.mock.contexts).toEqual([thread('Inquisitor:DM-2')])
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView
    }
  })

  it('remembers the open rail for the same chat id only', async () => {
    const first = await mountTree('toggle')
    fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
    first.unmount()
    const again = await mountTree('toggle')
    expect(screen.getByRole('complementary', { name: 'Chat agents' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Agents/ }).getAttribute('aria-pressed')).toBe('true')
    again.rerender(<AgentChat folder={null} chatId="other-chat" agentLabel="Claude Code" api={again.api} rail="toggle" />)
    await settle()
    expect(screen.queryByRole('complementary', { name: 'Chat agents' })).toBe(null)
    expect(screen.getByRole('button', { name: /^Agents/ }).getAttribute('aria-pressed')).toBe('false')
  })
})

describe('Agents toggle and rail chevron', () => {
  beforeEach(() => window.localStorage.clear())

  it('shares one state between the Agents toggle and the rail chevron', async () => {
    const first = await mountTree('toggle')
    const toggle = () => screen.getByRole('button', { name: /^Agents/ })
    fireEvent.click(toggle())
    expect(toggle().getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: 'Collapse Chat agents' }))
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('complementary', { name: 'Chat agents' })).toBe(null)
    expect(JSON.parse(window.localStorage.getItem('dm.chatRail.v1:fixture-chat')!).collapsed).toBe(true)
    first.unmount()

    await mountTree('toggle')
    expect(toggle().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle())
    expect(screen.getByRole('complementary', { name: 'Chat agents' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Collapse Chat agents' }).getAttribute('aria-expanded')).toBe('true')
  })
})

it('floats a live question and its answer notice on Antics but docks the next approval', async () => {
  // Vitest does not apply imported stylesheets. Use the production rules to check which content leaves normal flow.
  render(<style>{readFileSync('src/renderer/src/agentChat/pendingPrompt.css', 'utf8')}</style>)
  const { emit } = await mount()
  const approval = agentChatScenarios.approval.snapshot.pending!
  emit([{ ...ref, type: 'pending', prompt: {
    ...approval, id: 'branch', kind: 'question', title: 'Which branch?', options: [{ id: 'main', label: 'Main' }]
  } }])
  const chat = screen.getByRole('region', { name: 'Magos chat' })
  const floats = (element: Element): boolean => {
    for (let node: Element | null = element; node && node !== chat; node = node.parentElement) {
      if (getComputedStyle(node).position === 'absolute') return true
    }
    return false
  }
  const question = within(chat).getByRole('alertdialog', { name: 'Which branch?' })
  expect(floats(question)).toBe(true)
  fireEvent.click(within(question).getByRole('radio', { name: 'Main' }))
  fireEvent.click(within(question).getByRole('button', { name: 'Submit' }))
  await settle()
  expect(floats(within(chat).getByText('Answer sent.'))).toBe(true)
  emit([{ ...ref, type: 'pending', prompt: approval }])
  const docked = within(chat).getByRole('alertdialog')
  expect(floats(docked)).toBe(false)
  expect(within(docked).getByRole('button', { name: 'Deny' })).toHaveProperty('disabled', false)
})

it('keeps one record of a form question: waiting beside its card, then Answered with the summary after the one Submit', async () => {
  const { emit, api } = await mount()
  const composer = screen.getByRole('textbox', { name: 'Message Magos' })
  composer.focus()
  const at = '2026-11-27T00:00:00.000Z'
  const form = { fields: [{ id: 'databases', title: 'Which databases?', multi: true, text: 'none' as const, required: false, options: [{ id: 'option_0', label: 'SQLite', preselected: true }] }] }
  emit([
    { ...ref, type: 'status', status: 'busy' },
    { ...ref, type: 'item', item: { kind: 'approval_request', id: 'omp:approval:ui_ask', at, requestId: 'ui_ask', category: 'other', tool: 'select', summary: 'Answer 1 questions', question: true } },
    { ...ref, type: 'pending', prompt: { id: 'ui_ask', kind: 'question', title: 'Answer 1 questions', detail: '', threadId: null, callsign: null,
      attributed: true, arbitration: { state: 'off', reason: null }, options: [], form } }
  ])
  expect(document.activeElement).toBe(composer)
  const record = () => screen.getByRole('article', { name: 'Question: Answer 1 questions' })
  expect(within(record()).getByText('Waiting for your answer')).toBeTruthy()
  expect(screen.queryByText('Not answered')).toBe(null)
  expect(screen.queryByText('Use select')).toBe(null)
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
  await settle()
  expect(screen.getByText('Answer sent.')).toBeTruthy()
  expect(api.callsOf('answer')).toEqual([[{ ...ref, promptId: 'ui_ask', fields: [{ fieldId: 'databases', optionIds: ['option_0'] }] }]])
  emit([
    { ...ref, type: 'item', item: { kind: 'approval_decision', id: 'omp:decision:ui_ask', at, requestId: 'ui_ask', decision: 'allow_once', decidedBy: 'person' } },
    { ...ref, type: 'item', item: { kind: 'user_message', id: 'omp:answer:ui_ask', at, text: 'Which databases?: SQLite' } },
    { ...ref, type: 'pending', prompt: null }
  ])
  expect(within(record()).getByText('Answered')).toBeTruthy()
  expect(screen.getAllByRole('article').filter((card) => card.getAttribute('aria-label')?.startsWith('Question'))).toHaveLength(1)
  expect(screen.queryByText('Not answered')).toBe(null)
  expect(screen.getByText('Which databases?: SQLite')).toBeTruthy()
})

describe('watch only', () => {
  const question = {
    id: 'question', kind: 'question' as const, title: 'Which approach?', detail: 'Choose or explain.', threadId: null, attributed: false,
    callsign: null, arbitration: { state: 'off' as const, reason: null },
    options: [{ id: 'option_0', label: 'Small' }, { id: 'text', label: 'Other' }]
  }

  async function watch(status: 'idle' | 'busy' = 'idle') {
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: { ...agentChatScenarios.streaming.snapshot, status, pending: question } }
    render(<AgentChat {...ref} agentLabel="Acolyte" api={api} scheduler={new ManualScheduler()} rail="toggle" modelCatalog="omp" watchOnly />)
    await settle()
    return api
  }

  it('shows the transcript and the question read-only with a Watch only badge and no controls', async () => {
    await watch()
    expect(screen.getByText('Watch only')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Which approach?' }).textContent).toContain('Choose or explain.')
    expect(screen.getByRole('article', { name: 'You' }).textContent).toContain('Check the chat view.')
    expect(screen.queryByRole('textbox')).toBe(null)
    expect(document.querySelector('form.chat-composer')).toBe(null)
    for (const name of ['Terminal', 'Stop', 'Send', 'Small', 'Other', 'Attach images']) expect(screen.queryByRole('button', { name })).toBe(null)
    expect(screen.queryByRole('button', { name: /model/i })).toBe(null)
    expect(screen.getByRole('button', { name: /^Agents/ })).toBeTruthy()
  })

  it('never starts, sends, interrupts, answers or switches surface, even on Escape while busy', async () => {
    const api = await watch('busy')
    fireEvent.keyDown(screen.getByRole('region', { name: 'Acolyte chat' }), { key: 'Escape' })
    await settle()
    for (const method of ['start', 'send', 'interrupt', 'answer', 'setSurface', 'setModel'] as const) expect(api.callsOf(method)).toEqual([])
    expect(api.callsOf('snapshot').length).toBeGreaterThan(0)
  })
})

it('shows a generic error when a chat command throws something other than an Error', async () => {
  const { api } = await mount()
  api.send = () => Promise.reject('boom')
  fireEvent.change(screen.getByRole('textbox', { name: 'Message Magos' }), { target: { value: 'hi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await settle()
  expect(screen.getByText('The chat command failed.')).toBeTruthy()
})

/** An idle Antigravity chat with `patch` over its snapshot. */
async function antigravity(patch: Partial<AgentChatSnapshot>, props: Partial<Parameters<typeof AgentChat>[0]> = {}) {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: { ...agentChatScenarios.streaming.snapshot, status: 'idle', pending: null, queued: 0, model: 'gemini-4-neon', thinking: 'high', ...patch } }
  api.modelsResult = { ok: true, data: { current: [] } }
  render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} modelCatalog="antigravity" {...props} />)
  await settle()
  return api
}
const modeChip = (): HTMLElement => screen.getByRole('button', { name: /^Mode: / })

describe('an Antigravity chat: model and mode chips', () => {
  const modeItems = (): string[] => within(screen.getByRole('menu', { name: 'Permission mode' })).getAllByRole('menuitemradio').map((item) => item.querySelector('.model-picker-name')?.textContent ?? '')

  it('shows the model chip and the mode chip, and no mode chip for a Skitarii chat', async () => {
    await antigravity({ mode: 'auto', modes: ['default', 'auto'] })
    expect(screen.getByRole('button', { name: /^Model: / })).toBeTruthy()
    expect(modeChip().textContent).toContain('Auto')
    cleanup()
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: agentChatScenarios.streaming.snapshot }
    render(<AgentChat {...ref} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} modelCatalog="omp" />)
    await settle()
    expect(screen.queryByRole('button', { name: /^Mode: / })).toBe(null)
  })

  it('lists Auto only when the session offers it', async () => {
    await antigravity({ mode: 'plan', modes: ['default', 'accept-edits', 'plan'] })
    fireEvent.click(modeChip())
    expect(modeItems()).toEqual(['Ask', 'Accept edits', 'Plan', 'Unattended'])
    cleanup()
    await antigravity({ mode: 'plan', modes: ['default', 'auto', 'plan'] })
    fireEvent.click(modeChip())
    expect(modeItems()).toEqual(['Auto', 'Ask', 'Accept edits', 'Plan', 'Unattended'])
  })

  it('applies a mode by setMode and shows the snapshot it returns', async () => {
    const api = await antigravity({ mode: 'auto', modes: ['default', 'auto', 'plan'] })
    fireEvent.click(modeChip())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Plan/ }))
    await settle()
    expect(api.callsOf('setMode')).toEqual([[{ ...ref, mode: 'plan' }]])
    expect(modeChip().textContent).toContain('Plan')
  })

})

describe('an Antigravity chat: modes that restart the chat', () => {
  it('disables Unattended with its reason while busy in Ask mode, and keeps Plan enabled', async () => {
    const api = await antigravity({ status: 'busy', mode: 'default', modes: ['default', 'plan'] })
    fireEvent.click(modeChip())
    const unattended = screen.getByRole('menuitemradio', { name: /^Unattended/ })
    expect(unattended.getAttribute('aria-disabled')).toBe('true')
    expect(unattended.textContent).toContain('Restarts the chat: wait until it is idle')
    expect(screen.getByRole('menuitemradio', { name: /^Plan/ }).getAttribute('aria-disabled')).toBe(null)
    fireEvent.click(unattended)
    await settle()
    expect(api.callsOf('setMode')).toEqual([])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Plan/ }))
    await settle()
    expect(api.callsOf('setMode')).toEqual([[{ ...ref, mode: 'plan' }]])
  })

  it('refuses every other mode while an unattended chat is busy, since leaving it restarts the chat', async () => {
    await antigravity({ status: 'busy', mode: 'unattended', modes: [] })
    fireEvent.click(modeChip())
    const disabled = within(screen.getByRole('menu', { name: 'Permission mode' })).getAllByRole('menuitemradio')
      .filter((item) => item.getAttribute('aria-disabled') === 'true').map((item) => item.querySelector('.model-picker-name')?.textContent)
    expect(disabled).toEqual(['Ask', 'Accept edits', 'Plan'])
  })

  it('never offers a cult member Unattended, whose restart would end its service, and keeps its other modes', async () => {
    const api = await antigravity({ mode: 'default', modes: ['default', 'plan'] }, { chat: { role: 'worker', cultRunId: 'cr_1' } })
    fireEvent.click(modeChip())
    const unattended = screen.getByRole('menuitemradio', { name: /^Unattended/ })
    expect(unattended.getAttribute('aria-disabled')).toBe('true')
    expect(unattended.textContent).toContain('would end its service in the cult')
    fireEvent.click(unattended)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Plan/ }))
    await settle()
    expect(api.callsOf('setMode')).toEqual([[{ ...ref, mode: 'plan' }]])
  })

  it('shows the refusal main gives a mode change', async () => {
    const api = await antigravity({ mode: 'default', modes: ['default', 'plan'] })
    api.setMode = () => Promise.resolve({ ok: false, error: { code: 'busy', message: 'The chat is busy.' } }) as never
    fireEvent.click(modeChip())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Plan/ }))
    await settle()
    expect(screen.getByRole('alert').textContent).toBe('The chat is busy.')
  })
})

/** A chat on Windows (the toggle's platform), with its desktop control in the snapshot and pushes of main's phases. */
async function open(options: { modelCatalog?: 'omp' | 'codex' | 'antigravity'; phase?: 'off' | 'active'; watchOnly?: boolean; folder?: string; chat?: RailChat } = {}) {
  const api = new FakeAgentChat()
  const scheduler = new ManualScheduler()
  api.snapshotResult = { ok: true, data: { ...agentChatScenarios.empty.snapshot, desktopControl: options.phase ?? 'off' } }
  render(<AgentChat {...ref} {...(options.folder === undefined ? {} : { folder: options.folder })} {...(options.chat === undefined ? {} : { chat: options.chat })}
    agentLabel="Skitarii" api={api} scheduler={scheduler}
    {...(options.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog })} {...(options.watchOnly ? { watchOnly: true } : {})} />)
  await settle()
  const push = (event: { phase: 'off' | 'starting' | 'active' | 'ending'; reason?: string; overlayClosedMs?: number; treeExitedMs?: number }): void => {
    act(() => {
      api.emit({ ...ref, type: 'desktop_control', ...event })
      scheduler.fireTimeouts(33)
    })
  }
  return { api, push }
}
const onWindows = (): void => { Object.defineProperty(window.navigator, 'platform', { value: 'Win32', configurable: true }) }
const offWindows = (): void => { Reflect.deleteProperty(window.navigator, 'platform') }
const header = (): HTMLElement => document.querySelector('header.agent-chat-header') as HTMLElement

describe('desktop control toggle in the header (DM-1165)', () => {
  beforeEach(onWindows)
  afterEach(offWindows)

  it('offers "Desktop control: Off" and no badge for an OMP GUI chat that holds none', async () => {
    await open({ modelCatalog: 'omp' })
    const toggle = within(header()).getByRole('button', { name: 'Desktop control: Off' })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(within(header()).queryByText('Desktop control on')).toBe(null)
    expect(within(header()).queryByRole('button', { name: 'Stop desktop control' })).toBe(null)
  })

  it('offers no toggle for a Claude or Codex chat, off Windows, or to a watch-only chat', async () => {
    await open()
    expect(screen.queryByRole('button', { name: /Desktop control/ })).toBe(null)
    cleanup()
    await open({ modelCatalog: 'codex' })
    expect(screen.queryByRole('button', { name: /Desktop control/ })).toBe(null)
    cleanup()
    await open({ modelCatalog: 'omp', watchOnly: true })
    expect(screen.queryByRole('button', { name: /Desktop control/ })).toBe(null)
    cleanup()
    Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true })
    await open({ modelCatalog: 'omp' })
    expect(screen.queryByRole('button', { name: /Desktop control/ })).toBe(null)
  })

  it('turns control on with setDesktopControl {on:true}', async () => {
    const { api } = await open({ modelCatalog: 'omp' })
    fireEvent.click(screen.getByRole('button', { name: 'Desktop control: Off' }))
    await settle()
    expect(api.callsOf('setDesktopControl')).toEqual([[{ ...ref, on: true }]])
  })
})

describe('desktop control in an Antigravity chat\'s header (DM-1249)', () => {
  beforeEach(onWindows)
  afterEach(() => { offWindows(); vi.unstubAllGlobals() })

  it('offers it for an Antigravity chat of a folder, and not for a summoned chat, a cult member, a project-less chat or off Windows', async () => {
    const dm = new FakeDm()
    vi.stubGlobal('dm', dm)
    const offered = () => screen.queryByRole('button', { name: 'Desktop control: Off' }) !== null
    const antigravity = { modelCatalog: 'antigravity', folder: 'C:\\repo' } as const
    await open(antigravity)
    expect(offered()).toBe(true)
    for (const hidden of [
      { ...antigravity, chat: { role: 'worker', parentChatId: 'parent' } }, { ...antigravity, chat: { role: 'orchestrator', cultRunId: 'cult' } },
      { ...antigravity, watchOnly: true }, { modelCatalog: 'antigravity' }
    ] as const) {
      cleanup()
      await open(hidden)
      expect(offered()).toBe(false)
    }
    cleanup()
    Object.defineProperty(window.navigator, 'platform', { value: 'MacIntel', configurable: true })
    await open(antigravity)
    expect(offered()).toBe(false)
  })

  it('shows the badge and Stop for an Antigravity chat that controls the desktop', async () => {
    const { api } = await open({ modelCatalog: 'antigravity', folder: 'C:\\repo', phase: 'active' })
    expect(within(header()).getByText('Desktop control on')).toBeTruthy()
    fireEvent.click(within(header()).getByRole('button', { name: 'Stop desktop control' }))
    await settle()
    expect(api.callsOf('setDesktopControl')).toEqual([[{ ...ref, folder: 'C:\\repo', on: false }]])
  })
})

describe('desktop control badge, Stop and pushed phases in the header (DM-1165)', () => {
  beforeEach(onWindows)
  afterEach(offWindows)

  it('shows the light red badge and Stop while active, and Stop calls setDesktopControl {on:false}', async () => {
    const { api } = await open({ modelCatalog: 'omp', phase: 'active' })
    const badge = within(header()).getByText('Desktop control on')
    expect(badge.getAttribute('role')).toBe('status')
    expect(badge.className).toBe('agent-chat-desktop-badge')
    expect(within(header()).queryByRole('button', { name: 'Desktop control: Off' })).toBe(null)
    fireEvent.click(within(header()).getByRole('button', { name: 'Stop desktop control' }))
    await settle()
    expect(api.callsOf('setDesktopControl')).toEqual([[{ ...ref, on: false }]])
  })

  it('follows the pushed phases: Starting, then the badge and Stop, then the Ended line with its reason', async () => {
    const { push } = await open({ modelCatalog: 'omp' })
    push({ phase: 'starting' })
    expect(within(header()).getByText('Starting desktop control').getAttribute('role')).toBe('status')
    expect(within(header()).queryByText('Desktop control on')).toBe(null)
    expect(within(header()).queryByRole('button', { name: 'Stop desktop control' })).toBe(null)
    expect(within(header()).queryByRole('button', { name: 'Desktop control: Off' })).toBe(null)
    push({ phase: 'active' })
    expect(within(header()).getByText('Desktop control on')).toBeTruthy()
    expect(within(header()).getByRole('button', { name: 'Stop desktop control' })).toBeTruthy()
    push({ phase: 'ending', reason: 'hook-exited' })
    expect(within(header()).getByText('Ending desktop control')).toBeTruthy()
    expect(within(header()).queryByText('Desktop control on')).toBe(null)
    push({ phase: 'off', reason: 'hook-exited' })
    expect(within(header()).getByText('Ended: the Escape hook exited')).toBeTruthy()
    expect(within(header()).getByRole('button', { name: 'Desktop control: Off' })).toBeTruthy()
    expect(within(header()).queryByRole('button', { name: 'Stop desktop control' })).toBe(null)
    push({ phase: 'starting' })
    expect(within(header()).queryByText(/^Ended:/)).toBe(null)
  })

  it('shows a refusal beside the toggle, and nothing for the person\'s own Cancel', async () => {
    const { api } = await open({ modelCatalog: 'omp' })
    api.failures.setDesktopControl = { code: 'cancelled', message: 'Desktop control was left off.' }
    fireEvent.click(screen.getByRole('button', { name: 'Desktop control: Off' }))
    await settle()
    expect(within(header()).queryByRole('alert')).toBe(null)
    api.failures.setDesktopControl = { code: 'conflict', message: 'Desktop control is already on for chat other; stop it first.' }
    fireEvent.click(screen.getByRole('button', { name: 'Desktop control: Off' }))
    await settle()
    expect(within(header()).getByRole('alert').textContent).toBe('Desktop control is already on for chat other; stop it first.')
  })
})

describe('desktop control end timings in the header (DM-1165 c1)', () => {
  beforeEach(onWindows)
  afterEach(offWindows)

  it('names the kill timings main measured: "Ended: <reason> (overlay <n> ms, tree <m> ms)", and no parenthetical without them', async () => {
    const { push } = await open({ modelCatalog: 'omp' })
    push({ phase: 'active' })
    push({ phase: 'off', reason: 'physical-esc', overlayClosedMs: 12, treeExitedMs: 104.6 })
    expect(within(header()).getByText('Ended: Escape pressed (overlay 12 ms, tree 105 ms)')).toBeTruthy()
    push({ phase: 'off', reason: 'omp-exited', treeExitedMs: 0 })
    expect(within(header()).getByText('Ended: the agent process exited (tree 0 ms)')).toBeTruthy()
    push({ phase: 'off', reason: 'launch-failed' })
    expect(within(header()).getByText('Ended: the agent could not start with control')).toBeTruthy()
  })
})
