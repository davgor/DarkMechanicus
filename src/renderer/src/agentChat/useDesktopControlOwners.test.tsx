// @vitest-environment jsdom
import { act, cleanup, render, type RenderResult } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { settle } from '../__mocks__/settle'
import { DESKTOP_LOCK_ELSEWHERE_NOTE, DESKTOP_LOCK_NOTE, noteDesktopControl, useDesktopControlOwners, useDesktopLock } from './useDesktopControlOwners'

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
