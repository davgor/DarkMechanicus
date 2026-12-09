// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DmApi } from '../../../shared/desktop/api'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { ChatComposer } from './ChatComposer'
import { COMPOSER_RESIZE, DEFAULT_HEIGHT, MIN_HEIGHT, MIN_WIDTH } from './ComposerResize'
import { KEY_STEP } from './edgeResize'
import { DESKTOP_LOCK_NOTE } from './useDesktopControlOwners'

// A handle tells a double-click from two drags by `performance.now()`; each test owns that clock.
beforeEach(() => { vi.useFakeTimers({ toFake: ['performance'] }) })
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

function mount(patch: Partial<ComponentProps<typeof ChatComposer>> = {}) {
  const send = vi.fn(async (_text: string) => true)
  const stop = vi.fn()
  const props: ComponentProps<typeof ChatComposer> = {
    id: 'composer', chatId: 'chat_a', label: 'Message Magos', placeholder: 'Message Magos…', agent: 'Magos · Skitarii', context: 'Agent GUI', queued: 0,
    maxLength: 20_000, disabled: false, acting: false, busy: false, error: null, send, stop, ...patch
  }
  const view = render(<div className="agent-chat"><ChatComposer {...props} /></div>)
  const input = screen.getByRole('textbox', { name: 'Message Magos' }) as HTMLTextAreaElement
  return { ...view, props, send, stop, input, rerender: (next: Partial<typeof props>) => view.rerender(<div className="agent-chat"><ChatComposer {...props} {...next} /></div>) }
}

it('keeps its height while lines are typed and after a send, sending the two lines once on Enter', async () => {
  const { input, send } = mount()
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
  fireEvent.change(input, { target: { value: 'First line' } })
  expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true)
  fireEvent.change(input, { target: { value: Array.from({ length: 10 }, (_, line) => `line ${line}`).join('\n') } })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
  fireEvent.change(input, { target: { value: 'First line\nSecond line' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  expect(send.mock.calls).toEqual([['First line\nSecond line']])
  expect(input.value).toBe('')
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
})

it('never sends from an IME composition, a blank draft or a failed send, and keeps the draft on failure', async () => {
  const { input, send } = mount()
  fireEvent.change(input, { target: { value: 'にほんご' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  send.mockResolvedValueOnce(false)
  fireEvent.change(input, { target: { value: 'Keep me' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
  expect(send.mock.calls).toEqual([['Keep me']])
  expect(input.value).toBe('Keep me')
})

it('keeps text typed while a send was in flight and sends once for a double Enter', async () => {
  // The renderer's lib (ES2022) has no Promise.withResolvers.
  let resolve: (taken: boolean) => void = () => undefined
  const { input, send } = mount()
  send.mockImplementationOnce(() => new Promise<boolean>((settle) => { resolve = settle }))
  fireEvent.change(input, { target: { value: 'First' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: 'Next' } })
  await act(async () => { resolve(true) })
  expect(send).toHaveBeenCalledTimes(1)
  expect(input.value).toBe('Next')
})

it('shows a round Send while idle and a square Stop while busy, and Stop calls stop', () => {
  const view = mount()
  const sendButton = screen.getByRole('button', { name: 'Send' })
  expect(sendButton.className).toBe('chat-composer-send')
  expect(sendButton).toHaveProperty('disabled', true)
  expect(sendButton.getAttribute('title')).toBe('Enter to send · Shift+Enter for a new line')
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
  view.rerender({ busy: true, queued: 2 })
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  const stopButton = screen.getByRole('button', { name: 'Stop' })
  expect(stopButton.className).toBe('chat-composer-stop')
  fireEvent.click(stopButton)
  expect(view.stop).toHaveBeenCalledTimes(1)
  view.rerender({ busy: true, acting: true })
  expect(screen.getByRole('button', { name: 'Stop' })).toHaveProperty('disabled', true)
})

it('still sends on Enter while busy, so a message queues behind the running turn', async () => {
  const { input, send } = mount({ busy: true })
  fireEvent.change(input, { target: { value: 'Steer' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
  expect(send.mock.calls).toEqual([['Steer']])
})

it('shows the agent, context and queue chips, with no queue chip at zero and no context chip without one', () => {
  const view = mount({ queued: 2 })
  expect(screen.getByLabelText('Agent: Magos · Skitarii').textContent).toBe('Magos · Skitarii')
  expect(screen.getByLabelText('Context: Agent GUI').textContent).toBe('Agent GUI')
  expect(screen.getByLabelText('Queued messages').textContent).toBe('2 queued')
  view.rerender({ queued: 0, context: null })
  expect(screen.queryByLabelText('Queued messages')).toBeNull()
  expect(screen.queryByLabelText(/^Context:/)).toBeNull()
})

it('uses the placeholder it is given and says the keys as the text area description, not as visible text', () => {
  const view = mount()
  expect(view.input.placeholder).toBe('Message Magos…')
  view.rerender({ placeholder: 'Reply to Magos…' })
  expect(view.input.placeholder).toBe('Reply to Magos…')
  const described = document.getElementById(view.input.getAttribute('aria-describedby') ?? '')
  expect(described?.className).toBe('sr-only')
  expect(described?.textContent).toBe('Enter to send · Shift+Enter for a new line')
  view.rerender({ note: 'Your message goes through Magos.' })
  expect(described?.textContent).toBe('Your message goes through Magos. Enter to send · Shift+Enter for a new line')
})

/** jsdom lays nothing out: the chat pane is `pane` tall and the card's column `column` wide; the card measures `cardWidth` wide. */
function stubLayout({ pane = 1_000, column = 800, cardWidth = 760 } = {}): void {
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('agent-chat') ? pane : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('agent-chat') ? column : 0
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const width = this.classList.contains('chat-composer') ? cardWidth : 0
    return { width, height: 0, x: 0, y: 0, top: 0, left: 0, right: width, bottom: 0, toJSON: () => ({}) } as DOMRect
  })
}

const heightHandle = (): HTMLElement => screen.getByRole('separator', { name: 'Resize message height' })
const widthHandle = (): HTMLElement => screen.getByRole('separator', { name: 'Resize message width' })
const card = (input: HTMLElement): HTMLElement => input.closest<HTMLElement>('.chat-composer') as HTMLElement

/** A separate drag: a second past the last press, so it is never taken for a double-click. */
function drag(handle: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }): void {
  vi.advanceTimersByTime(1_000)
  fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: from.x, clientY: from.y })
  fireEvent.pointerMove(handle, { pointerId: 1, clientX: to.x, clientY: to.y })
  fireEvent.pointerUp(handle, { pointerId: 1, clientX: to.x, clientY: to.y })
}

/** Two presses `gap` ms and `shift` px apart, released where pressed: a double-click when both are small. */
function pressTwice(handle: HTMLElement, gap = 200, shift = 0): void {
  vi.advanceTimersByTime(1_000)
  for (const at of [0, shift]) {
    fireEvent.pointerDown(handle, { pointerId: 1, button: 0, clientX: at, clientY: at })
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: at, clientY: at })
    vi.advanceTimersByTime(gap)
  }
}

it('drags the bottom edge down to grow the height and up to the one-line floor, capped at 60% of the chat pane', () => {
  stubLayout({ pane: 500 })
  const { input } = mount()
  drag(heightHandle(), { x: 0, y: 100 }, { x: 0, y: 180 })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT + 80}px`)
  drag(heightHandle(), { x: 0, y: 180 }, { x: 0, y: -500 })
  expect(input.style.height).toBe(`${MIN_HEIGHT}px`)
  drag(heightHandle(), { x: 0, y: 0 }, { x: 0, y: 2_000 })
  expect(input.style.height).toBe('300px')
  expect(heightHandle().getAttribute('aria-valuenow')).toBe('300')
})

it('drags the right edge left to narrow the centred card by twice the travel, clamped to the minimum and the column', () => {
  stubLayout({ column: 800, cardWidth: 760 })
  const { input } = mount()
  expect(card(input).style.width).toBe('')
  drag(widthHandle(), { x: 500, y: 0 }, { x: 440, y: 0 })
  expect(card(input).style.width).toBe('640px')
  drag(widthHandle(), { x: 440, y: 0 }, { x: -1_000, y: 0 })
  expect(card(input).style.width).toBe(`${MIN_WIDTH}px`)
  drag(widthHandle(), { x: 0, y: 0 }, { x: 2_000, y: 0 })
  expect(card(input).style.width).toBe('760px')
})

it('caps the width at a narrow column less its gutters, and a tiny column still allows the minimum width', () => {
  stubLayout({ column: 500, cardWidth: 468 })
  const view = mount()
  drag(widthHandle(), { x: 0, y: 0 }, { x: 2_000, y: 0 })
  expect(card(view.input).style.width).toBe('468px')
  view.unmount()
  vi.restoreAllMocks()
  stubLayout({ column: 200, cardWidth: 168 })
  const narrow = mount()
  drag(widthHandle(), { x: 0, y: 0 }, { x: 2_000, y: 0 })
  expect(card(narrow.input).style.width).toBe(`${MIN_WIDTH}px`)
})

it('ignores a pointer that is not the dragging one and a drag that never pressed', () => {
  stubLayout()
  const { input } = mount()
  fireEvent.pointerMove(heightHandle(), { pointerId: 1, clientY: 400 })
  fireEvent.pointerDown(heightHandle(), { pointerId: 1, button: 2, clientY: 0 })
  fireEvent.pointerMove(heightHandle(), { pointerId: 1, clientY: 400 })
  fireEvent.pointerDown(heightHandle(), { pointerId: 1, button: 0, clientY: 0 })
  fireEvent.pointerMove(heightHandle(), { pointerId: 2, clientY: 400 })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
})

it('lands a drag at the release point when the last move was coalesced into it, and a cancelled drag keeps its last move', () => {
  stubLayout()
  const { input } = mount()
  fireEvent.pointerDown(heightHandle(), { pointerId: 1, button: 0, clientY: 0 })
  fireEvent.pointerUp(heightHandle(), { pointerId: 1, clientY: 40 })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT + 40}px`)
  vi.advanceTimersByTime(1_000)
  fireEvent.pointerDown(heightHandle(), { pointerId: 1, button: 0, clientY: 0 })
  fireEvent.pointerMove(heightHandle(), { pointerId: 1, clientY: 10 })
  fireEvent.pointerCancel(heightHandle(), { pointerId: 1, clientY: 300 })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT + 50}px`)
})

it('keeps the size across a send and a remount', async () => {
  stubLayout()
  const first = mount()
  drag(heightHandle(), { x: 0, y: 0 }, { x: 0, y: 300 - DEFAULT_HEIGHT })
  drag(widthHandle(), { x: 0, y: 0 }, { x: -200, y: 0 })
  fireEvent.change(first.input, { target: { value: 'Hello' } })
  await act(async () => { fireEvent.keyDown(first.input, { key: 'Enter' }) })
  expect(first.input.style.height).toBe('300px')
  expect(card(first.input).style.width).toBe('360px')
  expect(JSON.parse(localStorage.getItem(COMPOSER_RESIZE.key) ?? 'null')).toEqual({ height: 300, width: 360 })
  first.unmount()
  const second = mount()
  expect(second.input.style.height).toBe('300px')
  expect(card(second.input).style.width).toBe('360px')
})

it('falls back to the default size when the stored size is malformed', () => {
  localStorage.setItem(COMPOSER_RESIZE.key, JSON.stringify({ height: 2, width: 'wide' }))
  const { input } = mount()
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
  expect(card(input).style.width).toBe('')
})

it('steps each edge with the arrow keys and restores its default on a double-click, made of its own presses', () => {
  stubLayout()
  const { input } = mount()
  fireEvent.keyDown(heightHandle(), { key: 'ArrowDown' })
  fireEvent.keyDown(heightHandle(), { key: 'ArrowDown' })
  fireEvent.keyDown(heightHandle(), { key: 'ArrowUp' })
  fireEvent.keyDown(heightHandle(), { key: 'ArrowLeft' })
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT + KEY_STEP}px`)
  fireEvent.keyDown(widthHandle(), { key: 'ArrowLeft' })
  expect(card(input).style.width).toBe(`${760 - KEY_STEP}px`)
  // Too slow, or too far apart: two clicks, not a double-click.
  pressTwice(heightHandle(), 600)
  pressTwice(heightHandle(), 200, 10)
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT + KEY_STEP}px`)
  pressTwice(heightHandle())
  pressTwice(widthHandle())
  expect(input.style.height).toBe(`${DEFAULT_HEIGHT}px`)
  expect(card(input).style.width).toBe('')
})

it('honours maxLength on the text area and refuses to send an over-long draft', () => {
  const { input, send } = mount({ maxLength: 5 })
  expect(input.getAttribute('maxlength')).toBe('5')
  fireEvent.change(input, { target: { value: 'too long' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
})

it('disables the text area while the agent is not ready and shows a send error', () => {
  mount({ disabled: true, error: 'Session is unavailable.' })
  expect(screen.getByRole('textbox')).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toBe('Session is unavailable.')
})

it('renders the leading and trailing slots around the chips and nothing of its own there', () => {
  const view = mount()
  const row = view.container.querySelector('.chat-composer-row')!
  expect([...row.children].map((child) => child.className)).toEqual(['chat-composer-chip', 'chat-composer-chip', 'chat-composer-spacer', 'chat-composer-send'])
  view.rerender({ leading: <button type="button">Attach</button>, trailing: <span>Model</span> })
  const names = [...row.children].map((child) => child.textContent)
  expect(names[0]).toBe('Attach')
  expect(names.at(-2)).toBe('Model')
  expect(view.container.querySelector('form')?.className).toBe('chat-composer glass')
})

it('puts image chips above the text, takes paste and drop on the card, and sends images alone as empty text', async () => {
  const intake = { onPaste: vi.fn(), onDrop: vi.fn(), onDragOver: vi.fn() }
  const attachments = { chips: <ul aria-label="Attached images" />, count: 0, staging: false, intake }
  const view = mount({ attachments })
  const form = view.container.querySelector('form')!
  expect(form.firstElementChild?.getAttribute('aria-label')).toBe('Attached images')
  fireEvent.paste(view.input)
  fireEvent.drop(view.input)
  expect([intake.onPaste.mock.calls.length, intake.onDrop.mock.calls.length]).toEqual([1, 1])
  fireEvent.change(view.input, { target: { value: '   ' } })
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
  view.rerender({ attachments: { ...attachments, count: 1, staging: true } })
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
  view.rerender({ attachments: { ...attachments, count: 1 } })
  await act(async () => { fireEvent.keyDown(view.input, { key: 'Enter' }) })
  expect(view.send.mock.calls).toEqual([['']])
  expect(view.input.value).toBe('')
})

it('locks every chat but the owner with the note while desktop control is on, keeping Stop, and unlocks with control (dc-lock-ui)', () => {
  const agentChat = new FakeAgentChat()
  window.dm = { agentChat } as Pick<DmApi, 'agentChat'> as DmApi
  try {
    const view = mount({ busy: true })
    const pushed = (chatId: string, phase: 'active' | 'off'): void => act(() => agentChat.emit({ type: 'desktop_control', folder: null, chatId, phase }))
    pushed('chat_b', 'active')
    expect(view.input.disabled).toBe(true)
    expect(screen.getByRole('note').textContent).toBe(DESKTOP_LOCK_NOTE)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(view.stop).toHaveBeenCalledOnce()
    // The owner chat's own composer stays open.
    view.rerender({ chatId: 'chat_b', busy: false })
    expect(view.input.disabled).toBe(false)
    expect(screen.queryByRole('note')).toBeNull()
    view.rerender({ chatId: 'chat_a' })
    expect(view.input.disabled).toBe(true)
    pushed('chat_b', 'off')
    expect(view.input.disabled).toBe(false)
    expect(screen.queryByRole('note')).toBeNull()
  } finally {
    window.dm = undefined as unknown as DmApi
  }
})
