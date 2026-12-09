// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentChatEvent } from '../../../shared/agents/agentChat'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentChat } from './AgentChat'
import { agentChatScenarios } from './__mocks__/agentChatScenario'
import { KEY_STEP } from './edgeResize'
import { TRANSCRIPT_MIN_HEIGHT, TRANSCRIPT_MIN_WIDTH, TRANSCRIPT_RESIZE } from './TranscriptResize'

// A handle tells a double-click from two drags by `performance.now()`; each test owns that clock.
beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

/** jsdom lays nothing out: the chat's message column is 900 x 700 and the filling pane measures 868 x 500. */
function stubLayout(): void {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('agent-chat-main') ? 700 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('agent-chat-main') ? 900 : 0
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const [width, height] = this.classList.contains('agent-chat-pane') ? [868, 500] : [0, 0]
    return { width, height, x: 0, y: 0, top: 0, left: 0, right: width, bottom: height, toJSON: () => ({}) } as DOMRect
  })
}

async function mount() {
  stubLayout()
  const api = new FakeAgentChat()
  const scheduler = new ManualScheduler()
  api.snapshotResult = { ok: true, data: agentChatScenarios.empty.snapshot }
  const view = render(<AgentChat folder={null} chatId="fixture-chat" agentLabel="Magos" api={api} scheduler={scheduler} />)
  await settle()
  const emit = (events: AgentChatEvent[]) => act(() => {
    for (const event of events) api.emit(event)
    scheduler.fireTimeouts(33)
  })
  const pane = screen.getByLabelText('Chat messages').parentElement as HTMLElement
  return { ...view, emit, pane }
}

const handle = (axis: 'height' | 'width'): HTMLElement => screen.getByRole('separator', { name: TRANSCRIPT_RESIZE.labels[axis] })

/** A separate drag: a second past the last press, so it is never taken for a double-click. */
function drag(target: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }): void {
  vi.advanceTimersByTime(1_000)
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y })
  fireEvent.pointerMove(target, { pointerId: 1, clientX: to.x, clientY: to.y })
  fireEvent.pointerUp(target, { pointerId: 1, clientX: to.x, clientY: to.y })
}

/** A double-click made of the handle's own presses (it cancels pointerdown, so the browser fires no dblclick). */
function doubleClick(target: HTMLElement): void {
  vi.advanceTimersByTime(1_000)
  for (let press = 0; press < 2; press++) {
    fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: 5, clientY: 5 })
    fireEvent.pointerUp(target, { pointerId: 1, clientX: 5, clientY: 5 })
    vi.advanceTimersByTime(150)
  }
}

it('fills the chat with no size of its own until the person sets one, its scroller inside the pane', async () => {
  const { pane } = await mount()
  expect(pane.className).toBe('agent-chat-pane')
  expect([pane.style.height, pane.style.width, pane.style.flex]).toEqual(['', '', ''])
  expect(pane.firstElementChild?.classList.contains('agent-chat-scroll')).toBe(true)
})

it('leaves an unset axis to the layout when an edge is only clicked, so a filling pane keeps filling', async () => {
  const { pane } = await mount()
  for (const axis of ['height', 'width'] as const) drag(handle(axis), { x: 5, y: 5 }, { x: 5, y: 5 })
  expect([pane.style.height, pane.style.width, pane.style.flex]).toEqual(['', '', ''])
  expect(localStorage.getItem(TRANSCRIPT_RESIZE.key)).toBe(JSON.stringify({ height: null, width: null }))
})

it('drags the bottom edge up to shorten the pane from its laid-out height, clamped to the minimum and the column', async () => {
  const { pane } = await mount()
  drag(handle('height'), { x: 0, y: 500 }, { x: 0, y: 350 })
  expect(pane.style.height).toBe('350px')
  expect(pane.style.flex).toBe('0 1 auto')
  drag(handle('height'), { x: 0, y: 0 }, { x: 0, y: 5_000 })
  expect(pane.style.height).toBe(`${700 - 12}px`)
  drag(handle('height'), { x: 0, y: 0 }, { x: 0, y: -5_000 })
  expect(pane.style.height).toBe(`${TRANSCRIPT_MIN_HEIGHT}px`)
  expect(pane.style.width).toBe('')
})

it('drags the right edge with the pointer one to one, clamped to the minimum and the column less its gutters', async () => {
  const { pane } = await mount()
  drag(handle('width'), { x: 868, y: 0 }, { x: 668, y: 0 })
  expect(pane.style.width).toBe('668px')
  drag(handle('width'), { x: 0, y: 0 }, { x: -5_000, y: 0 })
  expect(pane.style.width).toBe(`${TRANSCRIPT_MIN_WIDTH}px`)
  drag(handle('width'), { x: 0, y: 0 }, { x: 5_000, y: 0 })
  expect(pane.style.width).toBe(`${900 - 32}px`)
  expect(pane.style.flex).toBe('')
})

it('keeps its size while the composer fills with lines and messages stream in', async () => {
  const { pane, emit } = await mount()
  drag(handle('height'), { x: 0, y: 500 }, { x: 0, y: 400 })
  fireEvent.change(screen.getByRole('textbox', { name: 'Message Magos' }), { target: { value: Array.from({ length: 10 }, (_, line) => `line ${line}`).join('\n') } })
  emit(agentChatScenarios.streaming.events)
  expect(pane.style.height).toBe('400px')
})

it('remembers the size across a remount, steps it with the arrow keys and fills the chat again on double-click', async () => {
  const first = await mount()
  drag(handle('height'), { x: 0, y: 500 }, { x: 0, y: 300 })
  expect(JSON.parse(localStorage.getItem(TRANSCRIPT_RESIZE.key) ?? 'null')).toEqual({ height: 300, width: null })
  first.unmount()
  vi.restoreAllMocks()
  const { pane } = await mount()
  expect(pane.style.height).toBe('300px')
  fireEvent.keyDown(handle('height'), { key: 'ArrowDown' })
  fireEvent.keyDown(handle('height'), { key: 'ArrowRight' })
  expect(pane.style.height).toBe(`${300 + KEY_STEP}px`)
  fireEvent.keyDown(handle('width'), { key: 'ArrowLeft' })
  expect(pane.style.width).toBe(`${868 - KEY_STEP}px`)
  doubleClick(handle('height'))
  doubleClick(handle('width'))
  expect([pane.style.height, pane.style.width, pane.style.flex]).toEqual(['', '', ''])
})
