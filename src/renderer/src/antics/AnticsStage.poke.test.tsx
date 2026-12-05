// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import hostCatalog from '../../../main/agentChat/__fixtures__/omp/models.json'
import { chatModelOptions } from '../../../shared/agents/models'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { idleRecovery } from '../__mocks__/idleRecovery'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentChat } from '../agentChat/AgentChat'
import { Menu } from '../components/Menu'
import { agentChatScenarios } from '../agentChat/__mocks__/agentChatScenario'

/**
 * Poking a folder chat's dooders from the transcript's empty gutter, while every press on the UI (transcript text, the
 * Send button, the composer) reaches it unchanged. jsdom lays out nothing and has no `elementFromPoint`: every box is
 * at (0, 0), so a dooder's client position is its scene position, and each test answers the hit test with the element
 * the press lands on in the built app.
 */
let reduced = false
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1
let hit: Element | null = null

class SizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** Runs frames from `from` up to `to`, one per 16 ms. */
function run(from: number, to: number): void {
  for (let time = from; time <= to; time += 16) {
    const pending = [...frames.values()]
    frames.clear()
    act(() => pending.forEach((frame) => frame(time)))
  }
}

beforeEach(() => {
  reduced = false
  hit = null
  frames.clear()
  nextFrame = 1
  vi.stubGlobal('ResizeObserver', SizeObserver)
  vi.stubGlobal('dm', { recovery: idleRecovery() })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('matchMedia', () => ({ get matches() { return reduced }, addEventListener() {}, removeEventListener() {} }))
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1200 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.getSelection()?.removeAllRanges()
  Reflect.deleteProperty(document, 'elementFromPoint')
})

/** A Magos folder chat with a short conversation and its model chip, its scene run until the lead stands on the stage. */
async function mountChat() {
  const api = new FakeAgentChat()
  api.snapshotResult = { ok: true, data: { ...agentChatScenarios.images.snapshot, model: 'anthropic/claude-opus-5-5', thinking: 'high' } }
  api.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } }
  const view = render(<AgentChat folder="/work/dm" chatId="chat_1" agentLabel="Magos" api={api} scheduler={new ManualScheduler()}
    chat={{ role: 'orchestrator', runId: 'rn_1' }} modelCatalog="omp" />)
  await settle()
  run(0, 3000)
  const stage = view.container.querySelector<HTMLElement>('.antics-stage')!
  const lead = stage.querySelector<HTMLElement>('.antics-actor[data-id="lead"]')!
  const feet = { x: Number(lead.dataset.feetX), y: Number(lead.dataset.feet) }
  // The chat column's gutter beside the floor band, where the dooders stand (the band itself takes no pointer events).
  const gutter = stage.parentElement!.querySelector('.agent-chat-main')!
  return { api, view, stage, lead, feet, gutter, calls: () => api.calls.length }
}

/** A press at (x, y) on `target`, the element the hit test answers, released after `drag` px; returns the press. */
function press(target: Element, x: number, y: number, drag = { x: 0, y: 0 }): PointerEvent {
  hit = target
  const down = new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0 })
  target.dispatchEvent(down)
  if (drag.x !== 0 || drag.y !== 0) {
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x + drag.x / 2, clientY: y + drag.y / 2, pointerId: 1 }))
  }
  // The release sends the impulse and sets the stage's last-poke attribute, a React state update.
  act(() => { window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: x + drag.x, clientY: y + drag.y, pointerId: 1 })) })
  return down
}

describe('poking a dooder from empty backdrop space', () => {
  it('a click on the chat’s gutter 20 px from a dooder pokes it; no UI handler runs and focus stays', async () => {
    const { stage, lead, feet, gutter, calls } = await mountChat()
    const before = calls()
    const focused = document.activeElement
    const clicked = vi.fn()
    stage.parentElement!.addEventListener('click', clicked)
    const down = press(gutter, feet.x - 20, feet.y - 10)
    fireEvent.click(gutter, { clientX: feet.x - 20, clientY: feet.y - 10 })
    expect(down.defaultPrevented).toBe(true)
    expect(stage.dataset.anticsLastPoke).toBe('poke lead')
    expect(stage.dataset.anticsPokeSeq).toBe('1')
    // The engine takes the poke on its next step: the lead hops off its feet line and stumbles.
    run(3016, 3100)
    expect(lead.dataset.action).toBe('stumble')
    expect(Number(lead.dataset.feet)).toBeLessThan(feet.y)
    // Nothing the chat does ran: no bridge call, the click reached the chat untouched, focus is where it was.
    expect(calls()).toBe(before)
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(clicked.mock.calls[0]![0]).toHaveProperty('defaultPrevented', false)
    expect(document.activeElement).toBe(focused)
  })

  it('counts each poke in data-antics-poke-seq, so a repeat poke of the same dooder shows', async () => {
    const { stage, feet, gutter } = await mountChat()
    expect(stage.dataset.anticsPokeSeq).toBe('0')
    press(gutter, feet.x - 20, feet.y - 10)
    press(gutter, feet.x - 20, feet.y - 10)
    expect(stage.dataset.anticsLastPoke).toBe('poke lead')
    expect(stage.dataset.anticsPokeSeq).toBe('2')
  })

  it('a drag from empty space flings the dooder with the pointer’s velocity, and it lands back on a surface', async () => {
    const { stage, lead, feet, gutter } = await mountChat()
    press(gutter, feet.x + 10, feet.y - 20, { x: 120, y: -80 })
    expect(stage.dataset.anticsLastPoke).toBe('fling lead')
    run(3016, 3200)
    expect(lead.dataset.action).toBe('stumble')
    expect(Number(lead.dataset.feetX)).toBeGreaterThan(feet.x + 10)
    run(3216, 9000)
    expect(lead.dataset.action).not.toBe('stumble')
  })

  it('takes nothing under reduced motion: the still scene is never flung', async () => {
    reduced = true
    const { stage, feet, gutter } = await mountChat()
    const down = press(gutter, feet.x - 20, feet.y - 10)
    expect(down.defaultPrevented).toBe(false)
    expect(stage.dataset.anticsLastPoke).toBe('none')
  })
})

describe('a press on the UI near a dooder reaches the UI unchanged', () => {
  it('clicking transcript text still selects it; no poke', async () => {
    const { stage, feet, gutter } = await mountChat()
    const text = screen.getByText('Check the chat view.')
    const down = press(text, feet.x - 20, feet.y - 10)
    expect(down.defaultPrevented).toBe(false)
    const selecting = new Event('selectstart', { bubbles: true, cancelable: true })
    text.dispatchEvent(selecting)
    expect(selecting.defaultPrevented).toBe(false)
    const range = document.createRange()
    range.selectNodeContents(text)
    document.getSelection()!.addRange(range)
    expect(document.getSelection()!.toString()).toBe('Check the chat view.')
    // With text selected, even a press on empty space is the UI's (it clears the selection).
    expect(press(gutter, feet.x - 20, feet.y - 10).defaultPrevented).toBe(false)
    expect(stage.dataset.anticsLastPoke).toBe('none')
  })

  it('the Send button still sends, and the composer still focuses; no poke', async () => {
    const { api, stage, feet } = await mountChat()
    const draft = screen.getByRole('textbox', { name: 'Message Magos' })
    expect(press(draft, feet.x, feet.y).defaultPrevented).toBe(false)
    draft.focus()
    expect(document.activeElement).toBe(draft)
    fireEvent.change(draft, { target: { value: 'Pat the servitor' } })
    const send = screen.getByRole('button', { name: 'Send' })
    expect(press(send, feet.x, feet.y).defaultPrevented).toBe(false)
    fireEvent.click(send)
    await settle()
    expect(api.callsOf('send')).toEqual([[{ folder: '/work/dm', chatId: 'chat_1', text: 'Pat the servitor' }]])
    expect(stage.dataset.anticsLastPoke).toBe('none')
    expect(stage.dataset.anticsPokeSeq).toBe('0')
  })

  it('a press on the transcript pane’s scrollbar never flings', async () => {
    const { stage, feet } = await mountChat()
    const scroller = stage.parentElement!.querySelector<HTMLElement>('.agent-chat-scroll')!
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: feet.x - 10 })
    const down = press(scroller, feet.x - 5, feet.y - 10, { x: 0, y: -200 })
    expect(down.defaultPrevented).toBe(false)
    expect(stage.dataset.anticsLastPoke).toBe('none')
  })
})

describe('an open menu and a selection drag from the transcript margin stay the UI’s', () => {
  it('a press beside a dooder while the model menu is open closes the menu, and is no poke', async () => {
    const { stage, feet, gutter } = await mountChat()
    fireEvent.click(screen.getByRole('button', { name: /^Model: / }))
    await settle()
    expect(screen.getByRole('menu', { name: 'Model and effort' })).toBeTruthy()
    const down = press(gutter, feet.x - 20, feet.y - 10)
    expect(down.defaultPrevented).toBe(false)
    // The press was not taken, so the browser follows it with the mousedown the menu's dismiss handler listens for.
    fireEvent.mouseDown(gutter, { clientX: feet.x - 20, clientY: feet.y - 10 })
    await settle()
    expect(screen.queryByRole('menu', { name: 'Model and effort' })).toBeNull()
    expect(stage.dataset.anticsLastPoke).toBe('none')
    // With the menu closed, the same press pokes.
    expect(press(gutter, feet.x - 20, feet.y - 10).defaultPrevented).toBe(true)
    expect(stage.dataset.anticsLastPoke).toBe('poke lead')
  })
})

describe('a popup open outside the chat stays dismissable', () => {
  it('a press beside a dooder while a sidebar row menu is open outside the chat closes it, and is no poke', async () => {
    const { stage, feet, gutter } = await mountChat()
    // The sidebar beside the chat (App.tsx), its row's Actions menu open, as ChatRow and FolderRow render it.
    const sidebar = document.body.appendChild(document.createElement('nav'))
    const onOpenChange = vi.fn()
    const row = render(<Menu label="Actions for dm" open items={[{ id: 'rename', label: 'Rename', onSelect: () => undefined }]}
      onOpenChange={onOpenChange} />, { container: sidebar })
    expect(stage.parentElement!.contains(sidebar)).toBe(false)
    const down = press(gutter, feet.x - 20, feet.y - 10)
    expect(down.defaultPrevented).toBe(false)
    // Not taken, so the browser's follow-on mousedown reaches the menu's dismiss handler.
    fireEvent.mouseDown(gutter, { clientX: feet.x - 20, clientY: feet.y - 10 })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(stage.dataset.anticsLastPoke).toBe('none')
    row.rerender(<Menu label="Actions for dm" open={false} items={[]} onOpenChange={onOpenChange} />)
    expect(press(gutter, feet.x - 20, feet.y - 10).defaultPrevented).toBe(true)
    expect(stage.dataset.anticsLastPoke).toBe('poke lead')
  })

  it('a selection drag from the transcript pane’s margin beside the last line is the UI’s; the blank room below the rows pokes', async () => {
    const { stage, feet } = await mountChat()
    const scroller = stage.parentElement!.querySelector<HTMLElement>('.agent-chat-scroll')!
    const transcript = scroller.querySelector('.chat-transcript')!
    // The pane's last row ends 20 px above the dooder's head; its left padding runs beside it.
    const rowsBottom = feet.y - 60
    vi.spyOn(scroller.firstElementChild!, 'getBoundingClientRect').mockReturnValue(new DOMRect(feet.x - 10, 0, 600, rowsBottom))
    const margin = press(scroller, feet.x - 20, rowsBottom - 5)
    expect(margin.defaultPrevented).toBe(false)
    const selecting = new Event('selectstart', { bubbles: true, cancelable: true })
    transcript.dispatchEvent(selecting)
    expect(selecting.defaultPrevented).toBe(false)
    expect(stage.dataset.anticsLastPoke).toBe('none')
    expect(press(scroller, feet.x - 20, rowsBottom + 10).defaultPrevented).toBe(true)
    expect(stage.dataset.anticsLastPoke).toBe('poke lead')
  })
})
