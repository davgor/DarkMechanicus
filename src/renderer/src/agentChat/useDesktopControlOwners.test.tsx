// @vitest-environment jsdom
import { act, cleanup, render, type RenderResult } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { settle } from '../__mocks__/settle'
import { DESKTOP_LOCK_ELSEWHERE_NOTE, DESKTOP_LOCK_NOTE, lockRefusal, noteDesktopControl, useDesktopControlOwners, useDesktopLock, useFailureNote, type LockRefusal } from './useDesktopControlOwners'

afterEach(cleanup)

function Owners({ api }: { api: FakeAgentChat }): JSX.Element {
  return <output>{[...useDesktopControlOwners(api)].sort().join(',')}</output>
}

function mount() {
  const api = new FakeAgentChat()
  const view = render(<Owners api={api} />)
  const owners = (): string => view.container.querySelector('output')?.textContent ?? ''
  const push = (chatId: string, phase: 'off' | 'starting' | 'active' | 'ending'): void => {
    act(() => api.emit({ folder: '/repo', chatId, type: 'desktop_control', phase }))
  }
  return { api, owners, push }
}

describe('useDesktopControlOwners (DM-1165 c2)', () => {
  it('learns an owner from an active push and drops it on ending and on off', () => {
    const { owners, push } = mount()
    expect(owners()).toBe('')
    push('chat_a', 'starting')
    expect(owners()).toBe('')
    push('chat_a', 'active')
    push('chat_b', 'active')
    expect(owners()).toBe('chat_a,chat_b')
    push('chat_a', 'ending')
    expect(owners()).toBe('chat_b')
    push('chat_b', 'off')
    expect(owners()).toBe('')
  })

  it('learns an owner from a chat snapshot whose start it never saw pushed, and drops it on a later off', () => {
    const { api, owners, push } = mount()
    act(() => noteDesktopControl(api, 'chat_a', 'active'))
    expect(owners()).toBe('chat_a')
    push('chat_a', 'off')
    expect(owners()).toBe('')
  })

  it('keeps one store per bridge: a second reader sees the owners the first one learned', () => {
    const { api, push } = mount()
    push('chat_a', 'active')
    const second = render(<Owners api={api} />)
    expect(second.container.querySelector('output')?.textContent).toBe('chat_a')
  })
})

function Lock({ api, chatId }: { api: FakeAgentChat; chatId?: string }): JSX.Element {
  return <output>{useDesktopLock(chatId, api) ?? 'open'}</output>
}

describe('useDesktopLock (dc-lock-ui)', () => {
  const lockOf = (view: RenderResult): string | null | undefined => view.container.querySelector('output')?.textContent

  it('locks with the note while any chat of this window is active, sparing only the named owner chat', () => {
    const api = new FakeAgentChat()
    const any = render(<Lock api={api} />), owner = render(<Lock api={api} chatId="chat_a" />), other = render(<Lock api={api} chatId="chat_b" />)
    expect([lockOf(any), lockOf(owner), lockOf(other)]).toEqual(['open', 'open', 'open'])
    act(() => api.emit({ folder: '/repo', chatId: 'chat_a', type: 'desktop_control', phase: 'active' }))
    expect([lockOf(any), lockOf(owner), lockOf(other)]).toEqual([DESKTOP_LOCK_NOTE, 'open', DESKTOP_LOCK_NOTE])
    act(() => api.emit({ folder: '/repo', chatId: 'chat_a', type: 'desktop_control', phase: 'off' }))
    expect([lockOf(any), lockOf(owner), lockOf(other)]).toEqual(['open', 'open', 'open'])
  })

  it('names another window from its push, for every chat, and unlocks when it is free', () => {
    const api = new FakeAgentChat()
    const any = render(<Lock api={api} />), chat = render(<Lock api={api} chatId="chat_a" />)
    act(() => api.emit({ type: 'desktop_control_elsewhere', held: true }))
    expect([lockOf(any), lockOf(chat)]).toEqual([DESKTOP_LOCK_ELSEWHERE_NOTE, DESKTOP_LOCK_ELSEWHERE_NOTE])
    act(() => api.emit({ type: 'desktop_control_elsewhere', held: false }))
    expect([lockOf(any), lockOf(chat)]).toEqual(['open', 'open'])
  })

  it('starts from main\'s answer when the window opens while another instance holds control; a later push wins', async () => {
    const api = new FakeAgentChat()
    api.elsewhereResult = { ok: true, data: true }
    const view = render(<Lock api={api} />)
    await act(settle)
    expect(lockOf(view)).toBe(DESKTOP_LOCK_ELSEWHERE_NOTE)
    act(() => api.emit({ type: 'desktop_control_elsewhere', held: false }))
    expect(lockOf(view)).toBe('open')
  })
})

function Failure({ api, failure }: { api: FakeAgentChat; failure: string | LockRefusal | null }): JSX.Element {
  return <output>{useFailureNote(failure, api) ?? 'none'}</output>
}

describe('useFailureNote (DM-1152)', () => {
  const noteOf = (view: RenderResult): string | null | undefined => view.container.querySelector('output')?.textContent
  const elsewhere = (api: FakeAgentChat, held: boolean): void => act(() => api.emit({ type: 'desktop_control_elsewhere', held }))
  const owner = (api: FakeAgentChat, phase: 'active' | 'off'): void => act(() => api.emit({ folder: '/repo', chatId: 'chat_a', type: 'desktop_control', phase }))

  it('shows an ordinary failure as its message whatever the lock does, and nothing without one', () => {
    const api = new FakeAgentChat()
    const message = render(<Failure api={api} failure="Not now" />), none = render(<Failure api={api} failure={null} />)
    elsewhere(api, true)
    expect([noteOf(message), noteOf(none)]).toEqual(['Not now', 'none'])
    elsewhere(api, false)
    expect([noteOf(message), noteOf(none)]).toEqual(['Not now', 'none'])
  })

  it('shows a refusal while another window holds control with its wording, and clears it when that window frees it', () => {
    const api = new FakeAgentChat()
    // The window's lock store exists from its first reader, before any push.
    render(<Lock api={api} />)
    elsewhere(api, true)
    const view = render(<Failure api={api} failure={lockRefusal(api)} />)
    expect(noteOf(view)).toBe(DESKTOP_LOCK_ELSEWHERE_NOTE)
    elsewhere(api, false)
    expect(noteOf(view)).toBe('none')
  })

  it('shows a refusal while this window owns control as the lock note, and clears it on the off push', () => {
    const api = new FakeAgentChat()
    render(<Lock api={api} />)
    owner(api, 'active')
    const view = render(<Failure api={api} failure={lockRefusal(api)} />)
    expect(noteOf(view)).toBe(DESKTOP_LOCK_NOTE)
    owner(api, 'off')
    expect(noteOf(view)).toBe('none')
  })

  it('shows a refusal that arrived before its push as the lock note, then follows the pushes', () => {
    const api = new FakeAgentChat()
    const view = render(<Failure api={api} failure={lockRefusal(api)} />)
    expect(noteOf(view)).toBe(DESKTOP_LOCK_NOTE)
    elsewhere(api, true)
    expect(noteOf(view)).toBe(DESKTOP_LOCK_ELSEWHERE_NOTE)
    elsewhere(api, false)
    expect(noteOf(view)).toBe('none')
  })
})
