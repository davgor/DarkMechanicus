// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatRecord } from '../../../shared/agents/chat'
import { chatRecord } from '../__mocks__/fixtures'
import { ChatRow } from './ChatRow'

afterEach(cleanup)

function row(chat: ChatRecord): HTMLElement {
  render(<ChatRow chat={chat} agents={[]} signInWaiting={false} selected={false} onOpen={() => undefined} onRename={() => undefined} onDelete={() => undefined} />)
  return document.querySelector<HTMLElement>('.chat-row-main')!
}

describe('ChatRow Techmarine icon', () => {
  it('puts the Techmarine icon before a tooling repair chat’s title', () => {
    const button = row(chatRecord({ id: 'r', role: 'orchestrator', title: 'Techmarine: get_ticket', repairIncidentId: 'ti_1' }))
    const icon = screen.getByRole('img', { name: 'Techmarine' })
    expect(button.contains(icon)).toBe(true)
    expect(icon.nextElementSibling?.className).toBe('chat-row-title')
    const art = icon.querySelector('svg.role-art')!
    expect([art.getAttribute('width'), art.getAttribute('aria-hidden')]).toEqual(['16', 'true'])
    expect(art.querySelector('.ra-stroke-techmarine')).not.toBeNull()
  })

  it.each([
    ['a run orchestrator', chatRecord({ id: 'o', role: 'orchestrator', runId: 'rn_1', title: 'Orchestrator · Plan' })],
    ['a planner', chatRecord({ id: 'p', role: 'planner', title: 'Planner' })],
    ['an ordinary chat', chatRecord({ id: 'c', role: 'worker', title: 'Fix the build' })]
  ])('shows no Techmarine icon for %s', (_kind, chat) => {
    const button = row(chat)
    expect(screen.queryByRole('img', { name: 'Techmarine' })).toBeNull()
    expect(button.querySelector('svg.role-art')).toBeNull()
  })
})
