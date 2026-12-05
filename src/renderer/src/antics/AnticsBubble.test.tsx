// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnticsBubble, AnticsBubbles, placeBubble, useBubble } from './AnticsBubble'
import { BUBBLE_FIRST_MS, BUBBLE_GAP_MS, BUBBLE_SHOW_MS, NO_LINES } from './bubbles'
import type { DooderSpec } from './engine/behaviors'
import { JOKES } from './jokes'

const RENDERER = join(__dirname, '..')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('the bubble is inert text', () => {
  it('renders a script tag and Markdown as literal text, no element or formatting', () => {
    const text = '<script>alert(1)</script> **bold**'
    const view = render(<AnticsBubble speaker="lead" text={text} />)
    const bubble = view.container.querySelector('.antics-bubble')!
    expect(bubble.textContent).toBe(text)
    expect(bubble.children).toHaveLength(0)
    expect(view.container.querySelector('script, strong, b, em')).toBeNull()
    expect(bubble.innerHTML).toBe('&lt;script&gt;alert(1)&lt;/script&gt; **bold**')
  })

  it('renders a URL, a Markdown link and an image as text, never a link or an image', () => {
    const text = 'see https://example.com [here](https://evil.test) ![x](https://evil.test/x.png)'
    const view = render(<AnticsBubble speaker="lead" text={text} />)
    expect(view.container.querySelector('a, img')).toBeNull()
    expect(view.container.querySelector('.antics-bubble')!.textContent).toBe(text)
  })

  it('sits in an aria-hidden layer that takes no pointer events, at the stage’s level under the glass', () => {
    const view = render(<AnticsBubbles bubble={{ speaker: 'lead', text: 'Hi.', at: 1 }} />)
    const layer = view.container.querySelector<HTMLElement>('.antics-bubbles')!
    expect(layer.getAttribute('aria-hidden')).toBe('true')
    expect(layer.dataset.anticsBubble).toBe('lead')
    expect(layer.querySelectorAll('.antics-bubble')).toHaveLength(1)
    const css = readFileSync(join(RENDERER, 'antics', 'anticsStage.css'), 'utf8')
    const rule = /\.antics-bubbles \{([^}]*)\}/.exec(css)![1]!
    expect(rule).toMatch(/pointer-events: none;/)
    expect(rule).toMatch(/z-index: 0;/)
    expect(rule).toMatch(/position: absolute;/)
    expect(/\.antics-bubble \{([^}]*)\}/.exec(css)![1]).toMatch(/background: var\(--antics-bubble\);/)
  })

  it('shows no bubble with none due', () => {
    const view = render(<AnticsBubbles bubble={null} />)
    expect(view.container.querySelector('.antics-bubble')).toBeNull()
    expect(view.container.querySelector<HTMLElement>('.antics-bubbles')!.dataset.anticsBubble).toBe('none')
  })
})

/** A stage with its scene column at `left` and one drawn actor, and the bubble layer beside it. */
function surface(actor: { left: number; top: number; width: number; height: number; display?: string }, column = { left: 100, width: 600 }) {
  const host = document.createElement('section')
  host.innerHTML = '<div class="antics-stage"><div class="antics-scene"><div class="antics-actors"></div></div></div>'
    + '<div class="antics-bubbles"><div class="antics-bubble" data-speaker="lead" data-placement="above">Hi.</div></div>'
  document.body.append(host)
  const stage = host.querySelector<HTMLElement>('.antics-stage')!
  Object.assign(host.querySelector<HTMLElement>('.antics-scene')!.style, { left: `${column.left}px`, width: `${column.width}px` })
  const element = document.createElement('div')
  element.className = 'antics-actor'
  element.dataset.id = 'lead'
  // The stage moves an actor by transform and reports its box's left and top as data attributes.
  Object.assign(element.dataset, { left: String(actor.left), top: String(actor.top) })
  Object.assign(element.style, { width: `${actor.width}px`, height: `${actor.height}px`, display: actor.display ?? '' })
  stage.querySelector('.antics-actors')!.append(element)
  const bubble = host.querySelector<HTMLElement>('.antics-bubble')!
  Object.defineProperty(bubble, 'offsetWidth', { value: 100 })
  Object.defineProperty(bubble, 'offsetHeight', { value: 30 })
  Object.defineProperty(host.querySelector('.antics-bubbles')!, 'clientHeight', { value: 600 })
  return { stage, bubble }
}

describe('placing the bubble over its speaker', () => {
  it('anchors over the dooder’s head, in the surface’s box (the scene column’s offset added)', () => {
    const { stage, bubble } = surface({ left: 200, top: 400, width: 80, height: 100 })
    placeBubble(stage, bubble)
    // Head x: 100 + 200 + 40 = 340; head y: 400 + 20 = 420; bubble 100 x 30 above it with a 6 px gap.
    expect(bubble.style.left).toBe('290px')
    expect(bubble.style.top).toBe('384px')
    expect(bubble.dataset.placement).toBe('above')
    expect(bubble.style.visibility).toBe('')
  })

  it('flips below a head at the top edge and shifts clear of the column’s right edge (the rail side)', () => {
    const { stage, bubble } = surface({ left: 560, top: -10, width: 80, height: 100 })
    placeBubble(stage, bubble)
    expect(bubble.dataset.placement).toBe('below')
    expect(Number.parseFloat(bubble.style.top)).toBeGreaterThanOrEqual(8)
    expect(Number.parseFloat(bubble.style.left) + 100).toBeLessThanOrEqual(100 + 600 - 8)
  })

  it('hides the bubble while its speaker is not drawn', () => {
    const { stage, bubble } = surface({ left: 0, top: 0, width: 10, height: 10, display: 'none' })
    placeBubble(stage, bubble)
    expect(bubble.style.visibility).toBe('hidden')
  })
})

describe('placing a bubble whose speaker is missing or not yet boxed', () => {
  it('hides a bubble that names no speaker', () => {
    const { stage, bubble } = surface({ left: 200, top: 400, width: 80, height: 100 })
    delete bubble.dataset.speaker
    placeBubble(stage, bubble)
    expect(bubble.style.visibility).toBe('hidden')
  })

  it('anchors a speaker the stage has not boxed yet (no data-left/top) at the column’s top-left, never at NaN', () => {
    const { stage, bubble } = surface({ left: 200, top: 400, width: 80, height: 100 })
    const actor = stage.querySelector<HTMLElement>('.antics-actor')!
    delete actor.dataset.left
    delete actor.dataset.top
    placeBubble(stage, bubble)
    // Head x: 100 + 0 + 40 = 140, the 100 px bubble kept 8 px inside the column; head y 20, so it flips below.
    expect(bubble.style.left).toBe('108px')
    expect(bubble.dataset.placement).toBe('below')
    expect(bubble.style.visibility).toBe('')
  })
})

describe('the bubble hook', () => {
  const CAST: DooderSpec[] = [{ id: 'lead', role: 'magos', state: 'working', lead: true }]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  it('shows one joke for 4 s, then none for 15 s, then the next, while running', () => {
    const view = renderHook(({ running }) => useBubble(CAST, NO_LINES, 7, running), { initialProps: { running: true } })
    expect(view.result.current).toBeNull()
    act(() => { vi.advanceTimersByTime(BUBBLE_FIRST_MS) })
    const first = view.result.current!
    expect(first.speaker).toBe('lead')
    expect(JOKES).toContain(first.text)
    act(() => { vi.advanceTimersByTime(BUBBLE_SHOW_MS - 1) })
    expect(view.result.current).toBe(first)
    act(() => { vi.advanceTimersByTime(1) })
    expect(view.result.current).toBeNull()
    act(() => { vi.advanceTimersByTime(BUBBLE_GAP_MS - 1) })
    expect(view.result.current).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(view.result.current).not.toBeNull()
  })

  it('says nothing while the stage is out of sight', () => {
    const view = renderHook(({ running }) => useBubble(CAST, NO_LINES, 7, running), { initialProps: { running: false } })
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(view.result.current).toBeNull()
    view.rerender({ running: true })
    act(() => { vi.advanceTimersByTime(0) })
    expect(view.result.current).not.toBeNull()
  })

  it('starts the clock afresh for a new seed (another chat’s stage)', () => {
    const view = renderHook(({ seed }) => useBubble(CAST, NO_LINES, seed, true), { initialProps: { seed: 7 } })
    act(() => { vi.advanceTimersByTime(BUBBLE_FIRST_MS - 1000) })
    view.rerender({ seed: 8 })
    act(() => { vi.advanceTimersByTime(BUBBLE_FIRST_MS - 1) })
    expect(view.result.current).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(view.result.current?.speaker).toBe('lead')
  })
})
