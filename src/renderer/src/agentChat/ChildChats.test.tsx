// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentChatSnapshot, AttentionItem, PendingPrompt } from '../../../shared/agents/agentChat'
import type { ChatItem } from '../../../shared/agents/chat'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentChat } from './AgentChat'
import { childOf } from './ChildChats'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

const AT = '2026-12-05T10:00:00.000Z'
const PARENT = 'chat_parent'
const CHILD = 'chat_child'
const callsign = { role: 'Acolyte', ticketKey: 'DM-9', ordinal: null, purpose: null, ticketVerified: true } as const
const thread: ChatItem = { id: `child:${CHILD}`, at: AT, kind: 'thread', parentItemId: null, label: 'Acolyte:DM-9 lint', state: 'running', callsign,
  childChatId: CHILD, childHost: 'antigravity' }
const approval: PendingPrompt = { id: 'approval-9', kind: 'approval', title: 'Run npm test?', detail: '', request: { kind: 'command', outsideSandbox: false, text: 'command: "npm test"', missing: 0 }, threadId: null, callsign: null, attributed: false,
  arbitration: { state: 'off', reason: null }, tool: { name: 'Bash', input: { command: 'npm test' } },
  options: [{ id: 'allow_once', label: 'Allow' }, { id: 'deny', label: 'Deny' }] }

function snapshot(items: ChatItem[], pending: PendingPrompt | null = null): AgentChatSnapshot {
  return { items, status: 'idle', pending, queued: 0, surface: 'gui', todos: [] }
}

/** A parent chat that summoned one child; each chat reads its own transcript. */
async function mount(child: AgentChatSnapshot, parentItems: ChatItem[] = [thread]) {
  const api = new FakeAgentChat()
  const read = api.snapshot.bind(api)
  api.snapshot = (request) => {
    api.snapshotResult = { ok: true, data: request.chatId === CHILD ? child : snapshot([{ id: 'u1', at: AT, kind: 'user_message', text: 'Go' }, ...parentItems]) }
    return read(request)
  }
  render(<AgentChat folder="/repo" chatId={PARENT} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} rail="toggle" />)
  await settle()
  return api
}

describe('a summoned agent in a folder chat', () => {
  it('opens the child’s own chat from its tree node, sends to the child, and goes back to the parent', async () => {
    const api = await mount(snapshot([{ id: 'c1', at: AT, kind: 'assistant_text', text: 'Linting the renderer' }]))
    fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
    const node = screen.getByRole('treeitem', { name: 'Acolyte:DM-9' })
    expect(node.querySelector('.at-host')?.textContent).toBe('Antigravity')
    fireEvent.click(node.querySelector('.at-row')!)
    const chat = await screen.findByRole('region', { name: 'Acolyte:DM-9 chat' })
    expect(within(chat).getByText('Linting the renderer')).toBeTruthy()
    expect(screen.queryByText('Go')).toBeNull()
    expect(node.getAttribute('aria-selected')).toBe('true')
    fireEvent.change(within(chat).getByRole('textbox', { name: 'Message Acolyte:DM-9' }), { target: { value: 'Also the tests' } })
    fireEvent.click(within(chat).getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(api.callsOf('send')).toEqual([[{ folder: '/repo', chatId: CHILD, text: 'Also the tests' }]]))
    fireEvent.click(screen.getByRole('button', { name: '← Back to Magos' }))
    expect(screen.queryByRole('region', { name: 'Acolyte:DM-9 chat' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Magos chat' })).toBeTruthy()
  })

  it('docks the child’s approval in the parent’s view under its callsign and answers on the child', async () => {
    const api = await mount(snapshot([], approval))
    const card = await screen.findByRole('alertdialog', { name: 'Acolyte:DM-9 wants to run a command' })
    fireEvent.click(within(card).getByRole('button', { name: 'Allow' }))
    await waitFor(() => expect(api.callsOf('answer')).toEqual([[{ folder: '/repo', chatId: CHILD, promptId: 'approval-9', optionId: 'allow_once' }]]))
  })

})

describe('a summoned agent’s node and prompts in a folder chat', () => {
  it('dots the child’s node for its shown prompt, and not for a prompt the Magos is still deciding or one on the parent’s own thread', async () => {
    const prompt = { chatId: PARENT, promptId: 'p', kind: 'approval', threadId: `child:${CHILD}`, callsign, arbitration: 'off', title: 'Run npm test?', shown: true } as const
    let remount = 0
    const dotted = async (items: AttentionItem[]): Promise<string | null> => {
      cleanup()
      const parent = `${PARENT}_${remount++}`
      const api = new FakeAgentChat()
      api.attentionResult = { ok: true, data: items.map((item) => ({ ...item, chatId: parent })) }
      const read = api.snapshot.bind(api)
      api.snapshot = (request) => {
        api.snapshotResult = { ok: true, data: snapshot(request.chatId === CHILD ? [] : [thread]) }
        return read(request)
      }
      render(<AgentChat folder="/repo" chatId={parent} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} rail="toggle" />)
      await settle()
      fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
      await settle()
      return screen.getByRole('treeitem', { name: 'Acolyte:DM-9' }).querySelector('.at-status')?.getAttribute('aria-label') ?? null
    }
    expect(await dotted([prompt])).toBe('Needs you')
    expect(await dotted([{ ...prompt, arbitration: 'deciding' }])).toBe('Running')
    expect(await dotted([{ ...prompt, threadId: null }])).toBe('Running')
    expect(await dotted([{ ...prompt, shown: false }])).toBe('Running')
  })

  it('names a child without a recorded host by its callsign alone, and closes it when another thread is selected', async () => {
    const hostless = { ...thread, childHost: undefined } as ChatItem
    const plain: ChatItem = { id: 'th_plain', at: AT, kind: 'thread', parentItemId: null, label: 'Servitor scout', state: 'running' }
    await mount(snapshot([]), [hostless, plain])
    fireEvent.click(screen.getByRole('button', { name: /^Agents/ }))
    fireEvent.click(screen.getByRole('treeitem', { name: 'Acolyte:DM-9' }).querySelector('.at-row')!)
    await screen.findByRole('region', { name: 'Acolyte:DM-9 chat' })
    expect(screen.getByRole('button', { name: '← Back to Magos' }).parentElement?.querySelector('.chat-chip')).toBeNull()
    fireEvent.click(screen.getByRole('treeitem', { name: 'Servitor-1' }).querySelector('.at-row')!)
    expect(screen.queryByRole('region', { name: 'Acolyte:DM-9 chat' })).toBeNull()
    expect(screen.getByRole('treeitem', { name: 'Servitor-1' }).getAttribute('aria-selected')).toBe('true')
  })

  it('docks nothing for a finished child', async () => {
    const api = new FakeAgentChat()
    const done: ChatItem = { ...thread, state: 'done' } as ChatItem
    api.snapshotResult = { ok: true, data: snapshot([done]) }
    render(<AgentChat folder="/repo" chatId={PARENT} agentLabel="Magos" api={api} scheduler={new ManualScheduler()} />)
    await settle()
    expect(api.callsOf('snapshot').map(([request]) => (request as { chatId: string }).chatId)).toEqual([PARENT])
  })
})

describe('childOf', () => {
  it('names a child by its main-stamped callsign, else by its label, and finds none for a CLI subagent or another id', () => {
    const unstamped = { ...thread, callsign: undefined, label: 'Scout the repo' } as ChatItem
    const plain: ChatItem = { id: 'th_plain', at: AT, kind: 'thread', parentItemId: null, label: 'Servitor scout', state: 'running' }
    expect(childOf([thread], thread.id)).toEqual({ chatId: CHILD, threadId: thread.id, name: 'Acolyte:DM-9', host: 'Antigravity' })
    expect(childOf([unstamped], thread.id)).toMatchObject({ name: 'Scout the repo' })
    expect(childOf([plain], 'th_plain')).toBeNull()
    expect(childOf([plain], 'missing')).toBeNull()
  })
})
