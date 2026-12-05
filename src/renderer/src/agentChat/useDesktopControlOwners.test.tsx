// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { noteDesktopControl, useDesktopControlOwners } from './useDesktopControlOwners'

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
