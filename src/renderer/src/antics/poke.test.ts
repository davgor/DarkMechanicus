// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FALL_ACCELERATION } from '../mascot/motion'
import type { AnticsInput } from './engine/types'
import {
  dooderAt, flingCap, HIT_RADIUS, isEmptySpace, listenForPokes, POKE_SLOP, releaseInput, releaseVelocity, type DooderPoint
} from './poke'

/**
 * A folder chat and an epic Agent tab with every kind of element a press can land on, by their real class names. jsdom
 * lays out nothing: every element's client box is 1000 x 800 at (0, 0) unless a test narrows one.
 */
const SURFACES = `
<section class="agent-chat" aria-label="Magos chat">
  <header class="agent-chat-header glass"><h2>Magos</h2><button class="btn agent-chat-agents" type="button">Agents</button></header>
  <div class="agent-chat-body">
    <div class="agent-chat-main">
      <div class="agent-chat-scroll glass-strong" tabindex="0" data-antics-empty="">
        <div class="chat-transcript" role="log" tabindex="0" data-antics-empty="">
          <ol class="chat-rows"><li class="chat-msg"><article><p class="text">The cogitator hums.</p>
            <a class="link" href="#doc">docs</a><pre class="code">npm test</pre></article></li></ol>
        </div>
      </div>
      <div class="antics-band" aria-hidden="true"></div>
      <section class="agent-prompt card"><button class="approve" type="button">Approve</button></section>
      <section class="todo-card"><button class="todo-card-header" type="button">To-dos</button></section>
      <form class="chat-composer"><textarea class="draft" aria-label="Message Magos"></textarea>
        <button class="model-picker-chip" type="button" aria-haspopup="menu" aria-expanded="true">Model</button>
        <div class="model-picker-menu" role="menu"><button role="menuitem" class="item" type="button">Opus</button></div>
        <input class="file" type="file" /><button class="send" type="submit">Send</button></form>
    </div>
    <div class="agent-chat-rail"><aside class="rr"><button class="rr-tab" type="button">Agents</button><div class="rr-body"></div></aside></div>
  </div>
</section>
<section class="eap" aria-label="Agent chat">
  <div class="eap-centre"><div class="ats" role="tablist"><button class="ats-tab" role="tab" type="button">Magos</button></div></div>
  <aside class="rr eap-rail"><div class="rr-body"></div></aside>
</section>`

const $ = (selector: string): HTMLElement => document.querySelector<HTMLElement>(selector)!

beforeEach(() => {
  document.body.innerHTML = SURFACES
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 1000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 800 })
})

afterEach(() => {
  document.body.innerHTML = ''
  document.getSelection()?.removeAllRanges()
  vi.restoreAllMocks()
  Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
  Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight')
  Reflect.deleteProperty(document, 'elementFromPoint')
})

describe('the empty-space hit test', () => {
  it('accepts each named transparent container and the marked transcript and its pane', () => {
    for (const selector of ['.agent-chat', '.agent-chat-body', '.agent-chat-main', '.eap', '.eap-centre', '.chat-transcript', '.agent-chat-scroll']) {
      expect(isEmptySpace($(selector), 300, 200), selector).toBe(true)
    }
  })

  it('rejects text, links, code, buttons, inputs, the composer, menus, cards, tabs, the header and the rail', () => {
    const ui = ['.chat-rows', '.chat-msg', 'article', '.text', '.link', '.code', '.agent-chat-header', 'h2', '.agent-chat-agents', '.approve',
      '.agent-prompt', '.todo-card', '.todo-card-header', '.chat-composer', '.draft', '.model-picker-chip', '.model-picker-menu', '.item',
      '.file', '.send', '.agent-chat-rail', '.rr', '.rr-tab', '.rr-body', '.ats', '.ats-tab', '.eap-rail', '.antics-band']
    for (const selector of ui) expect(isEmptySpace($(selector), 300, 200), selector).toBe(false)
    expect(isEmptySpace(null, 300, 200)).toBe(false)
  })

  it('rejects the transcript pane’s scrollbar strip, right of its client box and below it', () => {
    const scroller = $('.agent-chat-scroll')
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 600 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 })
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 50, 612, 412))
    expect(isEmptySpace(scroller, 699, 200)).toBe(true)
    expect(isEmptySpace(scroller, 700, 200)).toBe(false)
    expect(isEmptySpace(scroller, 705, 200)).toBe(false)
    expect(isEmptySpace(scroller, 300, 450)).toBe(false)
    // The transcript inside the pane: a point on the pane's strip is never empty, whatever the transcript's own box.
    expect(isEmptySpace($('.chat-transcript'), 705, 200)).toBe(false)
    expect(isEmptySpace($('.chat-transcript'), 699, 200)).toBe(true)
  })
})

describe('the dooder under a press', () => {
  const dooders: DooderPoint[] = [{ id: 'near', x: 100, y: 400, cap: 900 }, { id: 'far', x: 400, y: 400, cap: 900 }]

  it('is the nearest within HIT_RADIUS of its body, feet to head', () => {
    expect(dooderAt(dooders, 100 - 20, 380, 60)).toBe('near')
    // Over its head, beside its feet, and as far as the radius reaches.
    expect(dooderAt(dooders, 100, 400 - 60 - HIT_RADIUS, 60)).toBe('near')
    expect(dooderAt(dooders, 100 + HIT_RADIUS, 400, 60)).toBe('near')
    expect(dooderAt(dooders, 380, 410, 60)).toBe('far')
  })

  it('is none beyond the radius', () => {
    expect(dooderAt(dooders, 100 - HIT_RADIUS - 1, 380, 60)).toBeNull()
    expect(dooderAt(dooders, 100, 400 + HIT_RADIUS + 1, 60)).toBeNull()
    expect(dooderAt([], 100, 400, 60)).toBeNull()
  })
})

describe('the drag velocity', () => {
  it('maps the pointer’s last 80 ms to a fling in px/s', () => {
    const samples = [{ x: 0, y: 0, t: 0 }, { x: 50, y: 0, t: 100 }, { x: 60, y: -10, t: 150 }, { x: 100, y: -50, t: 200 }]
    expect(releaseVelocity(samples, 10_000)).toEqual({ vx: 800, vy: -800 })
  })

  it('caps the speed at the limit, keeping the direction', () => {
    const { vx, vy } = releaseVelocity([{ x: 0, y: 0, t: 0 }, { x: 300, y: -400, t: 50 }], 1000)
    expect(Math.hypot(vx, vy)).toBeCloseTo(1000)
    expect(vx / vy).toBeCloseTo(-0.75)
  })

  it('never divides by a zero span: two samples in one frame count over 16 ms', () => {
    expect(releaseVelocity([{ x: 0, y: 0, t: 5 }, { x: 16, y: 0, t: 5 }], 10_000)).toEqual({ vx: 1000, vy: 0 })
  })

  it('caps a throw so its head just reaches the stage top: sqrt(2 g h)', () => {
    expect(flingCap(500, 100)).toBeCloseTo(Math.sqrt(2 * FALL_ACCELERATION * 400))
    expect(flingCap(50, 100)).toBe(0)
  })

  it('is a poke when the pointer stayed within POKE_SLOP, a capped fling beyond it', () => {
    expect(releaseInput('a', [{ x: 0, y: 0, t: 0 }, { x: POKE_SLOP - 1, y: 0, t: 40 }, { x: 0, y: 0, t: 80 }], 900)).toEqual({ kind: 'poke', id: 'a' })
    const fling = releaseInput('a', [{ x: 0, y: 0, t: 0 }, { x: 200, y: -200, t: 40 }], 900)
    if (fling.kind !== 'fling') throw new Error(`expected a fling, got ${fling.kind}`)
    expect(fling.id).toBe('a')
    expect(Math.hypot(fling.vx, fling.vy)).toBeCloseTo(900)
  })
})

/** A pointer event at (x, y) at `t` ms (its time stamp set; jsdom stamps events itself). */
function pointer(type: string, at: { x: number; y: number; t: number }, init: PointerEventInit = {}): PointerEvent {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, pointerId: 1, isPrimary: true, button: 0, ...init })
  Object.defineProperty(event, 'timeStamp', { value: at.t })
  return event
}

const LEAD: DooderPoint = { id: 'lead', x: 300, y: 500, cap: 1000 }
const sent: AnticsInput[] = []
let hit: HTMLElement
let stop: () => void
let seen: PointerEvent[]

/** Listens for pokes on `surface`, its one dooder `LEAD`; the hit test answers `hit`, and every press is kept in `seen`. */
function listenOn(surface: string): void {
  sent.length = 0
  seen = []
  hit = $('.chat-transcript')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => hit })
  stop = listenForPokes($(surface), { rise: 60, dooders: () => [LEAD], send: (input) => sent.push(input) })
  document.addEventListener('pointerdown', (event) => seen.push(event))
}

/** Presses on `target` at (x, y) (the hit test answers `target`), then releases there; returns the press. */
function click(target: HTMLElement, x = 280, y = 480): PointerEvent {
  hit = target
  const down = pointer('pointerdown', { x, y, t: 0 })
  target.dispatchEvent(down)
  window.dispatchEvent(pointer('pointerup', { x, y, t: 30 }))
  return down
}

describe('the pointer listener on the folder chat: empty space', () => {
  beforeEach(() => listenOn('.agent-chat'))
  afterEach(() => stop())

  it('pokes from empty space near a dooder, taking only that press, and lets it bubble on', () => {
    const down = click($('.chat-transcript'))
    expect(down.defaultPrevented).toBe(true)
    expect(seen).toContain(down)
    expect(sent).toEqual([{ kind: 'poke', id: 'lead' }])
    expect(document.activeElement).toBe(document.body)
  })

  it('flings with the drag’s velocity, and keeps text from being selected only during the drag', () => {
    hit = $('.agent-chat-main')
    $('.agent-chat-main').dispatchEvent(pointer('pointerdown', { x: 300, y: 480, t: 0 }))
    window.dispatchEvent(pointer('pointermove', { x: 330, y: 470, t: 20 }))
    const selecting = new Event('selectstart', { bubbles: true, cancelable: true })
    $('.text').dispatchEvent(selecting)
    expect(selecting.defaultPrevented).toBe(true)
    window.dispatchEvent(pointer('pointermove', { x: 360, y: 460, t: 40 }))
    window.dispatchEvent(pointer('pointerup', { x: 380, y: 450, t: 60 }))
    expect(sent).toEqual([{ kind: 'fling', id: 'lead', vx: expect.closeTo(1000 * 80 / Math.hypot(80, 30)),
      vy: expect.closeTo(-1000 * 30 / Math.hypot(80, 30)) }])
    const after = new Event('selectstart', { bubbles: true, cancelable: true })
    $('.text').dispatchEvent(after)
    expect(after.defaultPrevented).toBe(false)
  })

  it('sends nothing for a cancelled press, and nothing once stopped', () => {
    hit = $('.agent-chat')
    $('.agent-chat').dispatchEvent(pointer('pointerdown', { x: 280, y: 480, t: 0 }))
    window.dispatchEvent(pointer('pointercancel', { x: 280, y: 480, t: 20 }))
    window.dispatchEvent(pointer('pointerup', { x: 280, y: 480, t: 30 }))
    stop()
    expect(click($('.chat-transcript')).defaultPrevented).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('the pointer listener on the folder chat: the UI’s presses', () => {
  beforeEach(() => listenOn('.agent-chat'))
  afterEach(() => stop())

  it('never takes a press on text, a link, a button, an input, the composer, a menu, a card, a tab or the rail', () => {
    for (const selector of ['.text', '.link', '.code', '.approve', '.todo-card-header', '.draft', '.send', '.model-picker-chip', '.item',
      '.file', '.chat-composer', '.agent-prompt', '.rr-tab', '.rr-body', '.agent-chat-agents']) {
      const down = click($(selector))
      expect(down.defaultPrevented, selector).toBe(false)
      expect(seen, selector).toContain(down)
    }
    expect(sent).toEqual([])
  })

  it('never takes a press on the transcript pane’s scrollbar, so a scrollbar drag never flings', () => {
    const scroller = $('.agent-chat-scroll')
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 290 })
    hit = scroller
    const down = pointer('pointerdown', { x: 295, y: 480, t: 0 })
    scroller.dispatchEvent(down)
    window.dispatchEvent(pointer('pointermove', { x: 295, y: 300, t: 20 }))
    window.dispatchEvent(pointer('pointerup', { x: 295, y: 200, t: 40 }))
    expect(down.defaultPrevented).toBe(false)
    expect(sent).toEqual([])
  })

  it('never takes a press far from every dooder, of another button, modified, from a second pointer or while text is selected', () => {
    expect(click($('.chat-transcript'), 300 - HIT_RADIUS - 2, 480).defaultPrevented).toBe(false)
    for (const init of [{ button: 2 }, { shiftKey: true }, { ctrlKey: true }, { isPrimary: false }]) {
      hit = $('.chat-transcript')
      const down = pointer('pointerdown', { x: 280, y: 480, t: 0 }, init)
      hit.dispatchEvent(down)
      window.dispatchEvent(pointer('pointerup', { x: 280, y: 480, t: 30 }, init))
      expect(down.defaultPrevented, JSON.stringify(init)).toBe(false)
    }
    const range = document.createRange()
    range.selectNodeContents($('.text'))
    document.getSelection()!.addRange(range)
    expect(click($('.chat-transcript')).defaultPrevented).toBe(false)
    expect(sent).toEqual([])
  })
})

describe('the pointer listener on the epic Agent tab', () => {
  beforeEach(() => listenOn('.eap'))
  afterEach(() => stop())

  it('takes the empty centre column, never its tabs or rail', () => {
    expect(click($('.eap-centre')).defaultPrevented).toBe(true)
    expect(click($('.eap')).defaultPrevented).toBe(true)
    expect(click($('.ats-tab')).defaultPrevented).toBe(false)
    expect(click($('.eap-rail')).defaultPrevented).toBe(false)
    // A hit outside the surface listened on is not its empty space.
    expect(click($('.agent-chat-main')).defaultPrevented).toBe(false)
    expect(sent).toEqual([{ kind: 'poke', id: 'lead' }, { kind: 'poke', id: 'lead' }])
  })
})
