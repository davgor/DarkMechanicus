// @vitest-environment jsdom
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeAgentChat } from '../__mocks__/fakeAgentChat'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { settle } from '../__mocks__/settle'
import { AgentChat } from '../agentChat/AgentChat'
import { DEFAULT_HEIGHT } from '../agentChat/ComposerResize'
import { idleRecovery } from '../__mocks__/idleRecovery'
import { agentChatScenarios } from '../agentChat/__mocks__/agentChatScenario'
import { AnticsBand, AnticsStage, FLOOR_GAP, MIN_TRANSCRIPT, snappedTransform, STILL_STEPS } from './AnticsStage'
import { ROLE_SHEETS, sheetUrl } from './anticsArt'
import { leadOf, stageSeed } from './cast'
import type { DooderSpec } from './engine/behaviors'
import { createSeek, seekFrames } from './__mocks__/anticsSeek'
import { MAX_STEPS_PER_ADVANCE } from './engine/world'
import { MIN_SCENE_UNIT } from './sceneMap'

const RENDERER = join(__dirname, '..')
let reduced = false
let visible = true
let size = { width: 1200, height: 800 }
const mediaListeners = new Set<() => void>()
const frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1
let requested = 0
const sightings: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = []

let resized: () => void = () => undefined

class SizeObserver {
  constructor(callback: () => void) {
    resized = callback
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class SightObserver {
  constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
    sightings.push(callback)
  }
  observe(): void {}
  disconnect(): void {}
}

/** Runs every pending animation frame at `time`. */
function tick(time: number): void {
  const pending = [...frames.values()]
  frames.clear()
  act(() => pending.forEach((frame) => frame(time)))
}

/** Runs frames from `from` up to `to`, one per `every` ms. */
function run(from: number, to: number, every = 16): void {
  for (let time = from; time <= to; time += every) tick(time)
}

const LEAD: DooderSpec = { id: 'lead', role: 'magos', state: 'working', lead: true }
const HORDE: DooderSpec[] = [
  { id: 'fixture-acolyte', role: 'acolyte', state: 'working' },
  { id: 'fixture-inquisitor', role: 'inquisitor', state: 'working' },
  { id: 'fixture-servitor', role: 'servitor', state: 'working' }
]
const CAST: DooderSpec[] = [LEAD, ...HORDE]

function mount(cast: readonly DooderSpec[] = CAST, seed = 7) {
  const view = render(<AnticsStage cast={cast} seed={seed} />)
  const stage = view.container.querySelector<HTMLElement>('.antics-stage')!
  const actor = (id: string): HTMLElement => stage.querySelector<HTMLElement>(`.antics-actor[data-id="${id}"]`)!
  return { ...view, stage, actor }
}

beforeEach(() => {
  reduced = false
  visible = true
  size = { width: 1200, height: 800 }
  frames.clear()
  nextFrame = 1
  requested = 0
  sightings.length = 0
  vi.stubGlobal('ResizeObserver', SizeObserver)
  // An orchestrator chat reads the open repairs it escalated; none here.
  vi.stubGlobal('dm', { recovery: idleRecovery() })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++
    requested += 1
    frames.set(id, callback)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return reduced },
    addEventListener: (_name: string, callback: () => void) => mediaListeners.add(callback),
    removeEventListener: (_name: string, callback: () => void) => mediaListeners.delete(callback)
  }))
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => size.width })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => size.height })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  mediaListeners.clear()
})

/** A stylesheet's declarations for one selector, from the source file (jsdom applies no imported CSS). */
function declarations(sheet: string, selector: string): Record<string, string> {
  const css = readFileSync(join(RENDERER, sheet), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const block = new RegExp(`(?:^|\\})\\s*${selector.replace(/[.]/g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? ''
  return Object.fromEntries(block.split(';').map((line) => line.split(':').map((part) => part.trim())).filter(([name]) => name)
    .map(([name, ...value]) => [name!, value.join(':')]))
}

describe('the Antics stage behind a folder GUI chat', () => {
  it('is the chat’s first child, under every pane: no stacking context in the chat, the stage at z-index 0 without pointer events', async () => {
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: agentChatScenarios.empty.snapshot }
    const view = render(<AgentChat folder="/work/dm" chatId="chat_1" agentLabel="Magos" api={api} scheduler={new ManualScheduler()}
      chat={{ role: 'orchestrator', runId: 'rn_1' }} />)
    await settle()
    const chat = view.getByRole('region', { name: 'Magos chat' })
    const stage = chat.firstElementChild as HTMLElement
    expect(stage.className).toBe('antics-stage')
    expect(chat.querySelector('.agent-chat-header')!.compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(chat.querySelectorAll('.antics-stage')).toHaveLength(1)
    expect(stage.dataset.anticsLead).toBe('magos')
    expect(declarations('agentChat/agentChat.css', '.agent-chat')).toMatchObject({ position: 'relative' })
    expect(declarations('agentChat/agentChat.css', '.agent-chat')).not.toHaveProperty('isolation')
    expect(declarations('antics/anticsStage.css', '.antics-stage')).toMatchObject({
      position: 'absolute', inset: '0', 'z-index': '0', 'pointer-events': 'none'
    })
  })

  it('draws no stage of its own with backdrop={false}, as inside the epic Agent tab', async () => {
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: agentChatScenarios.empty.snapshot }
    const view = render(<AgentChat folder={null} chatId="chat_1" agentLabel="Magos" api={api} scheduler={new ManualScheduler()} backdrop={false} />)
    await settle()
    expect(view.container.querySelector('.antics-stage')).toBeNull()
  })

  it('is aria-hidden and holds nothing focusable', () => {
    const { stage } = mount()
    expect(stage.getAttribute('aria-hidden')).toBe('true')
    expect(stage.querySelectorAll('a, button, input, [tabindex]')).toHaveLength(0)
    expect(stage.hasAttribute('tabindex')).toBe(false)
  })
})

describe('the speech bubble layer behind a folder GUI chat’s panes', () => {
  it('draws the bubble layer behind every pane (DM-1211): the stage’s next sibling at z-index 0, no pane lifted over it', async () => {
    const api = new FakeAgentChat()
    api.snapshotResult = { ok: true, data: agentChatScenarios.empty.snapshot }
    const view = render(<AgentChat folder="/work/dm" chatId="chat_1" agentLabel="Magos" api={api} scheduler={new ManualScheduler()}
      chat={{ role: 'orchestrator', runId: 'rn_1' }} />)
    await settle()
    const chat = view.getByRole('region', { name: 'Magos chat' })
    const layer = chat.children[1] as HTMLElement
    expect(layer.className).toBe('antics-bubbles')
    expect(layer.previousElementSibling!.className).toBe('antics-stage')
    // Every glass pane (the header, the transcript, the composer) comes after the layer in tree order, inside a child the
    // surface positions at z-index auto (every child but the stage), so it paints over the layer at z-index 0.
    expect([...chat.children].slice(2).map((pane) => pane.className)).toEqual(expect.arrayContaining([expect.stringContaining('agent-chat-header')]))
    const glass = [...chat.querySelectorAll('.glass, .glass-strong')]
    expect(glass.length).toBeGreaterThan(1)
    for (const pane of glass) expect(layer.compareDocumentPosition(pane) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(declarations('antics/anticsStage.css', '.antics-bubbles')).toMatchObject({
      position: 'absolute', inset: '0', 'z-index': '0', 'pointer-events': 'none'
    })
    const css = readFileSync(join(RENDERER, 'antics', 'anticsStage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/:where\(\.agent-chat, \.eap\) > :where\(:not\(\.antics-stage\)\) \{\s*position: relative;\s*\}/)
    // Nothing in the stage's sheet is stacked above the stage's level, and no open-popup rule lifts a pane over the layer.
    expect([...css.matchAll(/z-index:\s*(-?\d+)/g)].map((match) => Number(match[1])).every((z) => z <= 0)).toBe(true)
    expect(css).not.toMatch(/aria-haspopup|aria-expanded/)
  })
})

describe('the dooders drawn on whole device pixels', () => {
  const offsets = (transform: string): number[] => /translate\(([-\d.e]+)px, ([-\d.e]+)px/.exec(transform)!.slice(1, 3).map(Number)
  const whole = (value: number, dpr: number): boolean => Math.abs(value * dpr - Math.round(value * dpr)) < 1e-6

  it.each([1, 1.25, 1.5, 2])('snaps a sprite’s offset to whole device pixels at DPR %s, mirrored about its snapped right edge', (dpr) => {
    for (const left of [10.13, 333.37, -4.71]) {
      const plain = snappedTransform({ left, top: 207.29, width: 64.3, mirrored: false }, dpr)
      expect(offsets(plain.transform).every((value) => whole(value, dpr))).toBe(true)
      expect([plain.left, plain.top]).toEqual(offsets(plain.transform))
      expect(Math.abs(plain.left - left)).toBeLessThanOrEqual(0.5 / dpr + 1e-9)
      const flipped = snappedTransform({ left, top: 207.29, width: 64.3, mirrored: true }, dpr)
      expect(flipped.transform).toMatch(/ scaleX\(-1\)$/)
      // Flipped about its top-left origin, the box spans [x - width, x]: its pixel grid's edge x is on a device pixel.
      const [x] = offsets(flipped.transform)
      expect(whole(x!, dpr)).toBe(true)
      expect(flipped.left).toBeCloseTo(x! - 64.3, 9)
      expect(Math.abs(flipped.left - left)).toBeLessThanOrEqual(0.5 / dpr + 1e-9)
    }
  })

  it('draws every running dooder at a snapped offset (DPR 1.5)', () => {
    vi.stubGlobal('devicePixelRatio', 1.5)
    const { stage } = mount()
    run(0, 3000)
    const actors = [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
    expect(actors).toHaveLength(4)
    for (const actor of actors) {
      const [x, y] = offsets(actor.style.transform)
      expect(whole(x!, 1.5) && whole(y!, 1.5)).toBe(true)
      expect(Number(actor.dataset.top)).toBe(y)
    }
    // No compositor layer of its own: a layer rasters the sprite apart and resamples its pixel art soft.
    expect(declarations('antics/anticsStage.css', '.antics-actor')).toMatchObject({ 'transform-origin': '0 0' })
    expect(declarations('antics/anticsStage.css', '.antics-actor')['will-change']).toBeUndefined()
  })
})

describe('the Antics stage loop', () => {
  it('advancing time moves the dooders, and a frame without a whole step draws nothing new', () => {
    const { stage, actor } = mount()
    expect(frames.size).toBe(1)
    expect(stage.dataset.anticsPaused).toBe('false')
    run(0, 200)
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThan(0)
    expect(actor('fixture-acolyte').style.display).toBe('')
    const left = actor('fixture-acolyte').dataset.left
    run(216, 3000)
    expect(actor('fixture-acolyte').dataset.left).not.toBe(left)
    expect(actor('fixture-acolyte').style.transform).toMatch(/^translate\(/)
    const step = stage.dataset.anticsStep
    const drawn = actor('fixture-acolyte').getAttribute('style')
    tick(3000) // no time passed since the last frame: no step runs
    expect(stage.dataset.anticsStep).toBe(step)
    expect(actor('fixture-acolyte').getAttribute('style')).toBe(drawn)
  })

  it('draws each dooder from its role’s atlas, at its pose', () => {
    const { stage, actor } = mount()
    run(0, 1500)
    expect(stage.dataset.anticsActors).toBe('4')
    for (const spec of CAST) {
      const element = actor(spec.id)
      const action = element.dataset.action!
      expect(element.style.backgroundImage).toBe(`url("${ROLE_SHEETS[spec.role].images[action]}")`)
      expect(parseFloat(element.style.width)).toBeGreaterThan(0)
    }
  })

})

describe('the Antics stage under a capture seek', () => {
  it('a capture seek on the simulated clock reaches its frame in the same engine steps every time for a seed', () => {
    const seekTyping = (seed: number): { frames: number; step: string | undefined } => {
      const { stage, actor, unmount } = mount(CAST, seed)
      const seek = createSeek()
      const parked = (): void => { for (const [id, frame] of frames) seek.pending.set(id, frame) }
      parked()
      frames.clear()
      const reached = seekFrames(seek, () => {
        parked()
        frames.clear()
        return actor('fixture-acolyte')?.dataset.action === 'type'
      }, 6000, () => undefined)
      const result = { frames: reached ? seek.frames : -1, step: stage.dataset.anticsStep }
      unmount()
      return result
    }
    const first = seekTyping(7)
    expect(first.frames).toBeGreaterThan(0)
    // The first frame only starts the stage's clock; every later one runs a full batch of engine steps.
    expect(Number(first.step)).toBe((first.frames - 1) * MAX_STEPS_PER_ADVANCE)
    expect(seekTyping(7)).toEqual(first)
  })
})

describe('the Antics stage pausing and cleanup', () => {
  it('runs no frame while the page is hidden, and resumes when it shows again', () => {
    const { stage } = mount()
    run(0, 100)
    visible = false
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(frames.size).toBe(0)
    expect(stage.dataset.anticsPaused).toBe('true')
    const before = requested
    const step = stage.dataset.anticsStep
    run(116, 2000)
    expect(requested).toBe(before)
    expect(stage.dataset.anticsStep).toBe(step)
    visible = true
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(frames.size).toBe(1)
    expect(stage.dataset.anticsPaused).toBe('false')
  })

  it('runs no frame while the stage is mounted but not shown (a hidden view), and resumes once it is', () => {
    vi.stubGlobal('IntersectionObserver', SightObserver)
    const { stage } = mount()
    expect(frames.size).toBe(1)
    act(() => sightings.at(-1)!([{ isIntersecting: false }]))
    expect(frames.size).toBe(0)
    expect(stage.dataset.anticsPaused).toBe('true')
    act(() => sightings.at(-1)!([{ isIntersecting: true }]))
    expect(frames.size).toBe(1)
  })

  it('under reduced motion schedules no frame and draws one still scene, every dooder at rest', () => {
    reduced = true
    const { stage, actor } = mount()
    expect(requested).toBe(0)
    expect(frames.size).toBe(0)
    expect(stage.dataset.anticsPaused).toBe('true')
    expect(stage.dataset.anticsStep).toBe(String(STILL_STEPS))
    for (const spec of CAST) {
      expect(actor(spec.id).style.display).toBe('')
      expect(actor(spec.id).dataset.action).toBe('idle')
    }
  })
})

describe('the Antics stage cleanup and layout', () => {
  it('cancels its loop on unmount', () => {
    const view = mount()
    run(0, 100)
    expect(frames.size).toBe(1)
    view.unmount()
    expect(frames.size).toBe(0)
  })
})

describe('the Antics stage relayout on resize', () => {
  it('lays the scene out again on each resize of a dragged window edge, at once, carrying its dooders over as the scene runs on', () => {
    const { stage } = mount()
    run(0, 1000)
    const step = Number(stage.dataset.anticsStep)
    expect(step).toBeGreaterThan(0)
    const before = [...stage.querySelectorAll<HTMLElement>('.antics-actor')].map((actor) => [actor.dataset.id, Number(actor.dataset.feetX)] as const)
    const actors = new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))
    // A dragged window edge: a resize every frame. Each one lays the scene out on the new width before the next frame
    // runs, and the scene keeps stepping across them (a restart, or a clock started afresh per layout, would not).
    for (let index = 1; index <= 10; index++) {
      size = { width: 1200 - index * 30, height: 800 }
      act(() => { resized() })
      expect(stage.querySelector<HTMLElement>('.antics-scene')!.style.width).toBe(`${size.width}px`)
      tick(1000 + index * 16)
    }
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThan(step)
    // The very elements stay (no dooder re-enters from a door), each near its place scaled to the narrower stage.
    expect(new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))).toEqual(actors)
    expect(stage.dataset.anticsActors).toBe('4')
    const scale = (1200 - 10 * 30) / 1200
    for (const [id, x] of before) {
      const now = Number(stage.querySelector<HTMLElement>(`.antics-actor[data-id="${id}"]`)!.dataset.feetX)
      expect(Math.abs(now - x * scale)).toBeLessThan(60)
    }
  })

  it('draws the scene but no dooder on a stage too flat for the map’s door, and runs no loop', () => {
    size = { width: 2000, height: 10 }
    const { stage } = mount()
    expect(frames.size).toBe(0)
    expect(stage.querySelectorAll('.antics-prop')).toHaveLength(0)
    expect(stage.dataset.anticsPaused).toBe('true')
  })
})

describe('the Antics stage on the epic Agent tab', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('lays the scene over the centre column, never under the rail: every station left of the rail, the backdrop over all', () => {
    size = { width: 1024, height: 700 }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.matches('.eap-centre') ? 744 : this.matches('.eap') ? size.width : 0
      return { top: 0, bottom: 0, height: 0, left: 0, right: width, width, x: 0, y: 0, toJSON: () => ({}) }
    })
    const view = render(<section className="eap"><AnticsStage cast={CAST} seed={7} /><div className="eap-centre" />
      <aside className="rr" /></section>)
    const stage = view.container.querySelector<HTMLElement>('.antics-stage')!
    const scene = stage.querySelector<HTMLElement>('.antics-scene')!
    expect(scene.style.left).toBe('0px')
    expect(scene.style.width).toBe('744px')
    const props = [...scene.querySelectorAll<HTMLElement>('.antics-prop')]
    expect(props.map((prop) => prop.dataset.prop)).toEqual(expect.arrayContaining(['cogitator-a', 'cogitator-b', 'cogitator-c', 'door']))
    for (const prop of props) expect(parseFloat(prop.style.left) + parseFloat(prop.style.width)).toBeLessThanOrEqual(744)
    // The backdrop still covers the whole stage (1024 wide, a 1.5 aspect): it is sized from the stage, not the column.
    expect(stage.style.backgroundSize).toBe('1050px 700px')
    // A wider rail can change only the backdrop's width. The art's 1.5:1 cover now sets its height.
    size.width = 1440
    act(() => { resized() })
    expect(scene.style.width).toBe('744px')
    expect(stage.style.backgroundSize).toBe('1440px 960px')
    expect(stage.dataset.anticsFloor).toBe('550')
    // At the same width, a taller surface translates the width-bound backdrop down, bringing the floor with it.
    size.height = 800
    act(() => { resized() })
    expect(stage.style.backgroundPosition).toBe('center -160px')
    expect(stage.dataset.anticsFloor).toBe('650')
  })
})

/**
 * A chat surface 800 tall at y = 40 (jsdom lays out nothing, so each box is mocked): the transcript pane from y = 100
 * down to the floor band, the band (`--antics-band` tall) ending at the composer's top, `edge.top` px down the surface,
 * or at a docked card's 300 px above it; with `activity`, the turn's 32 px activity line stands between the band and
 * them. A stage is mounted unless `stage` is false.
 */
function chatSurface(cast: readonly DooderSpec[], stage = true, activity = false): JSX.Element {
  return <section className="agent-chat">{stage && <AnticsStage cast={cast} seed={7} />}
    <div className="agent-chat-main"><div className="agent-chat-scroll" /><AnticsBand />{activity && <div className="turn-activity" />}
      <form className="chat-composer" style={{ paddingTop: 12 }}><textarea className="chat-composer-input" /></form></div>
    <aside className="rr"><section className="agent-prompt" /></aside></section>
}

const mockBox = (top: number, height = 0): DOMRect =>
  ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) })

/** The turn activity line's height in the mocked surface. */
const ACTIVITY = 32

/** The mocked box of `element` in a surface whose composer's top is `edge.top` px down (see `chatSurface`). */
function surfaceBox(element: HTMLElement, surface: HTMLElement | null, edge: { top: number }, defaultTop: number): DOMRect {
  const docked = surface?.querySelector('.agent-chat-main > .agent-prompt') != null
  const under = 40 + edge.top - (docked ? 300 : 0)
  const activity = surface?.querySelector('.agent-chat-main > .turn-activity') != null ? ACTIVITY : 0
  const band = parseFloat(surface?.style.getPropertyValue('--antics-band') ?? '') || 0
  const boxes: Array<[string, DOMRect]> = [
    ['.agent-chat', mockBox(40, size.height)], ['.chat-composer', mockBox(40 + edge.top, defaultTop + 133 - edge.top)],
    ['.chat-composer-input', mockBox(40 + defaultTop + 2 + 12, DEFAULT_HEIGHT)],
    ['.agent-chat-main > .agent-prompt', mockBox(under, 300)], ['.turn-activity', mockBox(under - activity, activity)],
    ['.antics-band', mockBox(under - activity - band, band)], ['.agent-chat-scroll', mockBox(100, under - activity - band - 100)]
  ]
  // Anything else (the rail's card, beside the stage) never sets the edge.
  return boxes.find(([selector]) => element.matches(selector))?.[1] ?? mockBox(0)
}

function mountOnSurface(edge: { top: number }, cast: readonly DooderSpec[] = CAST, activity = false, defaultTop = edge.top) {
  let surface: HTMLElement | null = null
  // jsdom has no layout: the composer's 2 px top border precedes its 12 px padding in the input box below.
  vi.spyOn(Element.prototype, 'clientTop', 'get').mockImplementation(function (this: Element) {
    return this.matches('.chat-composer') ? 2 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return surfaceBox(this, surface, edge, defaultTop)
  })
  const view = render(chatSurface(cast, true, activity))
  surface = view.container.querySelector<HTMLElement>('.agent-chat')!
  // The first measure ran before the band existed in the mocked boxes; measure again.
  act(() => { resized() })
  return { ...view, surface, stage: surface.querySelector<HTMLElement>('.antics-stage')! }
}

/** The band's span down the surface (its top and bottom), from the mocked boxes. */
function bandSpan(surface: HTMLElement): { top: number; bottom: number } {
  const box = surface.querySelector('.antics-band')!.getBoundingClientRect()
  return { top: box.top - 40, bottom: box.bottom - 40 }
}

/** Fake timers (no bubble timer runs on its own) and the box mocks, per test. */
function withSurfaceTimers(): void {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

describe('the Antics floor band', () => {
  withSurfaceTimers()

  it('opens only while a stage is mounted, from the composer up past the scene’s tallest standing floor prop, and is gone with the stage', () => {
    const { surface, stage, rerender } = mountOnSurface({ top: 600 })
    const band = Number(stage.dataset.anticsBand)
    // The door (240 units at a unit of about 0.7) stands tallest of the standing props: the band opens to clear it.
    expect(stage.dataset.anticsBandTier).toBe('props')
    expect(band).toBeGreaterThan(150)
    expect(band).toBeLessThan(220)
    expect(surface.style.getPropertyValue('--antics-band')).toBe(`${band}px`)
    rerender(chatSurface(CAST, false))
    expect(surface.style.getPropertyValue('--antics-band')).toBe('')
    // With no stage the band takes no room: its flex basis falls back to 0, so the chat lays out as without Antics. It
    // shrinks far ahead of a sized transcript pane (flex-shrink 1), so a pane dragged taller closes it before giving way.
    expect(declarations('antics/anticsStage.css', '.antics-band')).toMatchObject({ flex: '0 1000 var(--antics-band, 0px)', 'min-height': '0', 'pointer-events': 'none' })
    expect(surface.querySelector('.antics-band')!.getAttribute('aria-hidden')).toBe('true')
    expect(surface.querySelector('.antics-band')!.children).toHaveLength(0)
  })

  it('rests the floor line on the composer, ends the transcript pane above every standing floor prop and dooder, and stands every station on the floor', () => {
    const { surface, stage } = mountOnSurface({ top: 600 })
    const floor = Number(stage.dataset.anticsFloor)
    expect(floor).toBe(600 - FLOOR_GAP)
    expect(FLOOR_GAP).toBeLessThanOrEqual(8)
    const paneBottom = surface.querySelector('.agent-chat-scroll')!.getBoundingClientRect().bottom - 40
    expect(paneBottom).toBe(bandSpan(surface).top)
    run(0, 6000, 50)
    for (const prop of stage.querySelectorAll<HTMLElement>('.antics-prop[data-prop="door"], .antics-prop[data-prop^="cogitator-"], .antics-prop[data-prop="crate-stack"], .antics-prop[data-prop="cargo-hopper"]')) {
      if (prop.dataset.prop === 'cogitator-b') continue // on the catwalk, not the floor
      expect(parseFloat(prop.style.top) + parseFloat(prop.style.height)).toBeCloseTo(floor, 6)
    }
    // Every standing floor prop (the door stands tallest) is below the pane, the tallest 8 px clear of it; the ladders
    // climb behind the pane to their platforms by design.
    const standing = [...stage.querySelectorAll<HTMLElement>('.antics-prop:not([data-prop="ladder"])')].filter((prop) =>
      Math.abs(parseFloat(prop.style.top) + parseFloat(prop.style.height) - floor) < 1e-6)
    const tallest = Math.min(...standing.map((prop) => parseFloat(prop.style.top)))
    expect(standing.find((prop) => parseFloat(prop.style.top) === tallest)?.dataset.prop).toBe('door')
    expect(tallest - paneBottom).toBeGreaterThanOrEqual(8)
    expect(tallest - paneBottom).toBeLessThan(9)
    // Every dooder's feet stand on the floor line or higher on a platform; each one on the floor has its head below the pane.
    const actors = [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
    expect(actors).toHaveLength(4)
    for (const actor of actors) expect(Number(actor.dataset.feet)).toBeLessThanOrEqual(floor + 1)
    const onFloor = actors.filter((actor) => Math.abs(Number(actor.dataset.feet) - floor) <= 1)
    expect(onFloor.length).toBeGreaterThan(0)
    // The drawn box's top (the cell's top, above the head) lies at or below the pane's bottom.
    for (const actor of onFloor) expect(Number(actor.dataset.top)).toBeGreaterThanOrEqual(paneBottom)
  })
})

describe('the Antics floor band under the transcript rule', () => {
  withSurfaceTimers()

  it('absorbs a new activity line into the band without moving the floor or shortening the transcript', async () => {
    const { surface, stage, rerender } = mountOnSurface({ top: 600 })
    const pane = surface.querySelector('.agent-chat-scroll')!
    const paneBottom = pane.getBoundingClientRect().bottom
    await act(async () => { rerender(chatSurface(CAST, true, true)) })
    expect(Number(stage.dataset.anticsFloor)).toBe(600 - FLOOR_GAP)
    const line = surface.querySelector('.turn-activity')!.getBoundingClientRect()
    expect(line.top - 40).toBeLessThan(600 - FLOOR_GAP)
    // The band ends on the line's top; the pane still ends where it did without the line.
    expect(bandSpan(surface).bottom).toBe(line.top - 40)
    expect(pane.getBoundingClientRect().bottom).toBe(paneBottom)
  })
})

describe('the Antics floor band shrinking the scene', () => {
  withSurfaceTimers()

  it(`shrinks the scene so the props tier fits with the transcript at ${MIN_TRANSCRIPT} px, and shuts below MIN_SCENE_UNIT`, () => {
    // At 600 px down the scene's own unit fits: nothing shrinks.
    const tall = mountOnSurface({ top: 600 })
    expect([tall.stage.dataset.anticsBandTier, tall.stage.dataset.anticsShrink]).toEqual(['props', 'none'])
    const own = Number(tall.stage.dataset.anticsUnit)
    tall.unmount()
    // The composer 450 px down: clearing the door at the scene's own unit would leave the pane about 160 px, so the
    // scene shrinks until the door clears the pane by HEAD_GAP and the pane keeps 240 px; the floor still rests on the
    // composer.
    const short = mountOnSurface({ top: 450 })
    expect([short.stage.dataset.anticsBandTier, short.stage.dataset.anticsShrink]).toEqual(['props', 'fit'])
    const unit = Number(short.stage.dataset.anticsUnit)
    expect(unit).toBeLessThan(own)
    expect(unit).toBeGreaterThanOrEqual(MIN_SCENE_UNIT)
    expect(Number(short.stage.dataset.anticsFloor)).toBe(450 - FLOOR_GAP)
    const pane = short.surface.querySelector('.agent-chat-scroll')!.getBoundingClientRect()
    expect(pane.height).toBeGreaterThanOrEqual(MIN_TRANSCRIPT)
    const door = short.stage.querySelector<HTMLElement>('.antics-prop[data-prop="door"]')!
    expect(parseFloat(door.style.top) - (pane.bottom - 40)).toBeGreaterThanOrEqual(8)
    short.unmount()
    // 360 px down: the props tier would need a unit under MIN_SCENE_UNIT and even the dooder band at the scene's own
    // unit would leave the pane under 240 px, so it stays shut, the scene at its own unit, and the pane keeps its height.
    const shorter = mountOnSurface({ top: 360 })
    expect([shorter.stage.dataset.anticsBandTier, shorter.stage.dataset.anticsShrink]).toEqual(['closed', 'bound'])
    expect(shorter.stage.dataset.anticsBand).toBe('0')
    expect(Number(shorter.stage.dataset.anticsUnit)).toBeGreaterThan(MIN_SCENE_UNIT)
    expect(Number(shorter.stage.dataset.anticsFloor)).toBe(360 - FLOOR_GAP)
    expect(shorter.surface.querySelector('.agent-chat-scroll')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(MIN_TRANSCRIPT)
  })
})

describe('the Antics floor band with a card docked', () => {
  withSurfaceTimers()

  it('keeps the composer-anchored floor, band and scene unit when a question opens and closes', async () => {
    const { surface, stage } = mountOnSurface({ top: 600 })
    const geometry = () => [stage.dataset.anticsFloor, stage.dataset.anticsBand, stage.dataset.anticsUnit]
    const before = geometry()
    const layer = Object.assign(document.createElement('div'), { className: 'agent-question-layer' })
    layer.append(Object.assign(document.createElement('section'), { className: 'agent-prompt' }))
    await act(async () => { surface.querySelector('.agent-chat-main')!.prepend(layer) })
    expect(geometry()).toEqual(before)
    await act(async () => { layer.remove() })
    expect(geometry()).toEqual(before)
  })

  it(`collapses when it would leave the transcript under ${MIN_TRANSCRIPT} px (a card docked at 1024x768), and reopens after`, async () => {
    const { surface, stage } = mountOnSurface({ top: 600 })
    expect(Number(stage.dataset.anticsBand)).toBeGreaterThan(0)
    const card = Object.assign(document.createElement('section'), { className: 'agent-prompt' })
    await act(async () => { surface.querySelector('.agent-chat-main')!.prepend(card) })
    // The card's top is 300 px down: a band would leave the pane under 240 px, so it stays shut and the floor rests
    // on the card.
    expect(stage.dataset.anticsBand).toBe('0')
    expect(Number(stage.dataset.anticsFloor)).toBe(300 - FLOOR_GAP)
    await act(async () => { card.remove() })
    expect(Number(stage.dataset.anticsBand)).toBeGreaterThan(0)
  })
})

/**
 * A short epic Agent tab at 1024x768 (jsdom lays out nothing, so each box is mocked): the stage's surface (`.eap`)
 * 620 px tall at y = 40 with its 744 px centre column beside the rail; in the column the transcript pane runs from
 * 200 px down to the floor band, which ends at the composer's top 617 px down (the floor line at 613, as the 1024x768
 * capture lays it out), or at the top of an 80 px card docked above the composer.
 */
const EPIC = { top: 40, height: 620, centre: 744, paneTop: 200, composer: 617, card: 80 }

function epicBox(element: HTMLElement, surface: HTMLElement | null): DOMRect {
  const docked = surface?.querySelector('.agent-chat-main > .agent-prompt') != null
  const under = EPIC.top + EPIC.composer - (docked ? EPIC.card : 0)
  const band = parseFloat(surface?.style.getPropertyValue('--antics-band') ?? '') || 0
  const wide = (box: DOMRect, width: number): DOMRect => ({ ...box, width, right: width })
  const boxes: Array<[string, DOMRect]> = [
    ['.eap', wide(mockBox(EPIC.top, EPIC.height), 1024)], ['.eap-centre', wide(mockBox(EPIC.top, EPIC.height), EPIC.centre)],
    ['.chat-composer', mockBox(EPIC.top + EPIC.composer, 100)], ['.agent-chat-main > .agent-prompt', mockBox(under, EPIC.card)],
    ['.antics-band', mockBox(under - band, band)], ['.agent-chat-scroll', mockBox(EPIC.top + EPIC.paneTop, under - band - EPIC.top - EPIC.paneTop)]
  ]
  return boxes.find(([selector]) => element.matches(selector))?.[1] ?? mockBox(0)
}

function mountEpic(docked: boolean) {
  size = { width: 1024, height: EPIC.height }
  let surface: HTMLElement | null = null
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return epicBox(this, surface)
  })
  const view = render(<section className="eap"><AnticsStage cast={CAST} seed={7} />
    <div className="eap-centre"><div className="agent-chat-main"><div className="agent-chat-scroll" /><AnticsBand />
      {docked && <section className="agent-prompt" />}<form className="chat-composer" /></div></div>
    <aside className="rr" /></section>)
  surface = view.container.querySelector<HTMLElement>('.eap')!
  act(() => { resized() })
  const stage = surface.querySelector<HTMLElement>('.antics-stage')!
  const pane = surface.querySelector('.agent-chat-scroll')!.getBoundingClientRect()
  const floor = Number(stage.dataset.anticsFloor)
  // The standing floor props (ladders climb behind the pane by design), in the surface's own box like the pane.
  const standing = [...stage.querySelectorAll<HTMLElement>('.antics-prop:not([data-prop="ladder"])')]
    .filter((prop) => Math.abs(parseFloat(prop.style.top) + parseFloat(prop.style.height) - floor) < 1e-6)
  return { ...view, stage, pane: { height: pane.height, bottom: pane.bottom - EPIC.top }, floor, tallest: Math.min(...standing.map((prop) => parseFloat(prop.style.top))) }
}

describe('the Antics floor band on a short epic stage (1024x768)', () => {
  withSurfaceTimers()

  it.each([['without a card docked', false, EPIC.composer], ['with a card docked above the composer', true, EPIC.composer - EPIC.card]])(
    `shrinks the scene so the pane ends above every standing floor prop and keeps ${MIN_TRANSCRIPT} px, %s`, (_name, docked, edge) => {
      const { stage, pane, floor, tallest } = mountEpic(docked)
      expect(floor).toBe(edge - FLOOR_GAP)
      expect([stage.dataset.anticsBandTier, stage.dataset.anticsShrink]).toEqual(['props', 'fit'])
      const unit = Number(stage.dataset.anticsUnit)
      // The scene's own unit on this 744 px column is about 0.74; the band shrinks it, never under the bound.
      expect(unit).toBeLessThan(0.74)
      expect(unit).toBeGreaterThanOrEqual(MIN_SCENE_UNIT)
      expect(pane.height).toBeGreaterThanOrEqual(MIN_TRANSCRIPT)
      expect(tallest - pane.bottom).toBeGreaterThanOrEqual(8)
      expect(stage.querySelector('.antics-prop[data-prop="door"]')).not.toBeNull()
    })
})

describe('the Antics stage when the band shrinks the scene', () => {
  withSurfaceTimers()

  it('carries every dooder over the new unit and keeps counting steps: the scene never restarts', () => {
    const edge = { top: 600 }
    const { stage } = mountOnSurface(edge)
    run(0, 2000, 50)
    const own = Number(stage.dataset.anticsUnit)
    const step = Number(stage.dataset.anticsStep)
    const actors = new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))
    edge.top = 450
    act(() => { resized() })
    expect(stage.dataset.anticsShrink).toBe('fit')
    expect(Number(stage.dataset.anticsUnit)).toBeLessThan(own)
    // The step count goes on from where it was (a restart would start it again from 0), and the very elements stay.
    expect(Number(stage.dataset.anticsStep)).toBe(step)
    run(2050, 2500, 50)
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThan(step)
    expect(new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))).toEqual(actors)
    expect(stage.dataset.anticsActors).toBe('4')
  })
})

describe('the Antics stage at the default composer scale', () => {
  withSurfaceTimers()

  it('translates the scene at its default scale, even when first mounted with a screenshot already staged', () => {
    size = { width: 1200, height: 920 }
    const edge = { top: 688 }
    const { stage } = mountOnSurface(edge, CAST, false, 760)
    run(0, 6000, 50)
    const art = () => ({
      unit: stage.dataset.anticsUnit,
      backdrop: stage.style.backgroundSize,
      door: stage.querySelector<HTMLElement>('[data-prop="door"]')!.style.height,
      cast: [...stage.querySelectorAll<HTMLElement>('.antics-actor')].map((actor) =>
        [actor.dataset.action, actor.dataset.feetX, Number(actor.dataset.feet) - Number(stage.dataset.anticsFloor), actor.style.height])
    })
    const staged = art()
    // The unstaged floor is at 756: the art's 27/32 floor line on an 896 px tall backdrop. This is
    // height-bound (1200 / 1.5 = 800), so using the staged edge or a wrong composer inset changes its size.
    expect(staged.backdrop).toBe('1344px 896px')
    expect(staged.unit).toBe((896 / 900).toFixed(4))
    expect(stage.style.backgroundPosition).toBe('center -72px')
    expect(stage.dataset.anticsFloor).toBe('684')
    // Removing the 72 px chip row, then dragging the input taller: neither needs a smaller scene.
    for (const [top, offset] of [[760, 0], [715, -45]] as const) {
      edge.top = top
      act(() => { resized() })
      expect(stage.dataset.anticsFloor).toBe(String(top - FLOOR_GAP))
      expect(stage.style.backgroundPosition).toBe(`center ${offset}px`)
      expect(art()).toEqual(staged)
    }
  })
})

describe('the Antics stage following a dragged composer', () => {
  withSurfaceTimers()

  it('relays out in the same frame when the composer’s edge moves: the floor, the band and the dooders follow before any frame runs', () => {
    const edge = { top: 600 }
    const { surface, stage } = mountOnSurface(edge)
    run(0, 1000)
    const step = Number(stage.dataset.anticsStep)
    const onFloor = [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
      .filter((actor) => Math.abs(Number(actor.dataset.feet) - (600 - FLOOR_GAP)) <= 1).map((actor) => actor.dataset.id)
    expect(onFloor.length).toBeGreaterThan(0)
    // The composer grows (a long message, or its height handle dragged): the edge rises 100 px, one resize observed.
    edge.top = 500
    act(() => { resized() })
    expect(Number(stage.dataset.anticsFloor)).toBe(500 - FLOOR_GAP)
    // The band is sized for the new layout and still ends on the composer, the pane ending on its top.
    expect(surface.style.getPropertyValue('--antics-band')).toBe(`${stage.dataset.anticsBand}px`)
    expect(bandSpan(surface).bottom).toBe(500)
    expect(surface.querySelector('.agent-chat-scroll')!.getBoundingClientRect().bottom - 40).toBe(bandSpan(surface).top)
    // Every dooder that stood on the old floor is drawn on the new one already, and the door stands on it.
    for (const id of onFloor) expect(Math.abs(Number(stage.querySelector<HTMLElement>(`.antics-actor[data-id="${id}"]`)!.dataset.feet) - (500 - FLOOR_GAP))).toBeLessThanOrEqual(1)
    const door = stage.querySelector<HTMLElement>('.antics-prop[data-prop="door"]')!
    expect(parseFloat(door.style.top) + parseFloat(door.style.height)).toBeCloseTo(500 - FLOOR_GAP, 6)
    tick(1016)
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThanOrEqual(step)
    expect(stage.dataset.anticsActors).toBe('4')
  })

  it('runs the scene on while the composer is dragged a frame at a time: the floor follows each frame, no dooder re-enters', () => {
    const edge = { top: 600 }
    const { stage } = mountOnSurface(edge)
    run(0, 2000)
    const step = Number(stage.dataset.anticsStep)
    const actors = new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))
    // Twenty frames of a dragged height handle, the composer's top rising 8 px a frame (some relayouts shrink the scene).
    for (let index = 1; index <= 20; index++) {
      edge.top = 600 - index * 8
      act(() => { resized() })
      expect(Number(stage.dataset.anticsFloor)).toBe(edge.top - FLOOR_GAP)
      tick(2000 + index * 16)
    }
    // Twenty frames are 320 ms, about ten engine steps: the scene kept stepping through the drag.
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThanOrEqual(step + 8)
    expect(new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))).toEqual(actors)
    expect(stage.dataset.anticsActors).toBe('4')
  })
})

describe('the Antics stage across relayouts', () => {
  withSurfaceTimers()

  it('keeps every dooder where it stands, in its state, when a card docks and leaves: the floor moves, the scene never restarts', async () => {
    const { surface, stage } = mountOnSurface({ top: 600 })
    run(0, 3000, 50)
    const pose = () => [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
      .map((actor) => ({ id: actor.dataset.id, x: Number(actor.dataset.feetX), above: Number(stage.dataset.anticsFloor) - Number(actor.dataset.feet) }))
    const states = stage.dataset.anticsStates
    const before = pose()
    const step = Number(stage.dataset.anticsStep)
    const ids = new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))
    const card = Object.assign(document.createElement('section'), { className: 'agent-prompt' })
    await act(async () => { surface.querySelector('.agent-chat-main')!.prepend(card) })
    expect(Number(stage.dataset.anticsFloor)).toBe(300 - FLOOR_GAP)
    // The very elements stay (none removed and drawn again), each at its x and height over the moved floor.
    expect(new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))).toEqual(ids)
    expect(pose()).toEqual(before)
    expect(stage.dataset.anticsStates).toBe(states)
    await act(async () => { card.remove() })
    tick(3050)
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThanOrEqual(step)
    expect(new Set(stage.querySelectorAll<HTMLElement>('.antics-actor'))).toEqual(ids)
  })
})

describe('the Antics stage carrying dooders over a relayout', () => {
  withSurfaceTimers()

  it('a dooder sent off mid-walk still walks out at a door after a relayout the floor move cannot absorb', () => {
    const edge = { top: 600 }
    const { stage, rerender } = mountOnSurface(edge)
    run(0, 3000, 50)
    rerender(chatSurface([LEAD, HORDE[1]!, HORDE[2]!]))
    run(3050, 3400, 50)
    const door = parseFloat(stage.querySelector<HTMLElement>('.antics-prop[data-prop="door"]')!.style.left)
    // The window narrows mid-walk: a new width, a new layout; the leaver is carried over, still on its way out.
    size = { width: 900, height: 800 }
    act(() => { resized() })
    tick(3450)
    const carried = stage.querySelector<HTMLElement>('.antics-actor[data-id="fixture-acolyte"]')
    expect(carried).not.toBeNull()
    let last = Number(carried!.dataset.feetX)
    for (let time = 3500; time <= 40_000 && stage.querySelector('.antics-actor[data-id="fixture-acolyte"]'); time += 50) {
      last = Number(stage.querySelector<HTMLElement>('.antics-actor[data-id="fixture-acolyte"]')!.dataset.feetX)
      tick(time)
    }
    expect(stage.querySelector('.antics-actor[data-id="fixture-acolyte"]')).toBeNull()
    const doorCentre = door + parseFloat(stage.querySelector<HTMLElement>('.antics-prop[data-prop="door"]')!.style.width) / 2
    expect(Math.abs(last - doorCentre)).toBeLessThan(12)
    expect(stage.dataset.anticsActors).toBe('3')
  })
})

describe('the Antics stage fling cap over a moved floor', () => {
  withSurfaceTimers()

  it('caps a straight-up fling at the moved floor: with a card docked the flung head never passes the stage top', async () => {
    // 600 px wide with the floor 892 px down, then 592 with the card: the unit is held by the width (0.6) both times,
    // so the docked card only shifts the floor (dy = -300) and keeps the engine.
    size = { width: 600, height: 1100 }
    const { surface, stage } = mountOnSurface({ top: 900 }, [LEAD])
    run(0, 3000, 50)
    const card = Object.assign(document.createElement('section'), { className: 'agent-prompt' })
    await act(async () => { surface.querySelector('.agent-chat-main')!.prepend(card) })
    tick(3050)
    const lead = stage.querySelector<HTMLElement>('.antics-actor[data-id="lead"]')!
    const feet = { x: Number(lead.dataset.feetX), y: Number(lead.dataset.feet) }
    const rise = parseFloat(lead.style.height) * 0.8
    const gutter = surface.querySelector('.agent-chat-main')!
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => gutter })
    try {
      const at = (type: string, y: number, timeStamp: number): PointerEvent => Object.defineProperty(
        new PointerEvent(type, { bubbles: true, cancelable: true, clientX: feet.x, clientY: y, pointerId: 1, isPrimary: true, button: 0 }), 'timeStamp', { value: timeStamp })
      gutter.dispatchEvent(at('pointerdown', feet.y - 10, 1000))
      window.dispatchEvent(at('pointermove', feet.y - 400, 1010))
      act(() => { window.dispatchEvent(at('pointerup', feet.y - 800, 1020)) })
      expect(stage.dataset.anticsLastPoke).toBe('fling lead')
      let highest = feet.y
      for (let time = 3100; time <= 6000; time += 16) {
        tick(time)
        highest = Math.min(highest, Number(lead.dataset.feet))
      }
      expect(Number(stage.dataset.anticsFloor)).toBe(900 - 300 - FLOOR_GAP)
      expect(highest).toBeLessThan(feet.y - 50)
      expect(highest - rise).toBeGreaterThanOrEqual(-1)
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint')
    }
  })

  it('never restarts the scene for a cast change', () => {
    const { stage, rerender } = mountOnSurface({ top: 600 })
    run(0, 1000)
    const step = Number(stage.dataset.anticsStep)
    rerender(chatSurface([...CAST, { id: 'late', role: 'servitor', state: 'working' }]))
    run(1016, 1100)
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThan(step)
    expect(stage.dataset.anticsActors).toBe('5')
  })
})

describe('the Antics stage art', () => {

  it('lays out the scene map’s props from their scene images', () => {
    const { stage } = mount()
    const props = [...stage.querySelectorAll<HTMLElement>('.antics-prop')]
    expect(props.length).toBeGreaterThan(5)
    expect(props.map((prop) => prop.dataset.prop)).toContain('door')
    for (const prop of props) expect(prop.style.backgroundImage).toMatch(/^url\(".+\.png"\)$/)
    expect(stage.style.backgroundImage).toMatch(/backdrop.*\.png/)
  })
})

describe('the observation surface', () => {
  it('reports the actors, roles, states, lead, seed, step, pause, last poke and poke count', () => {
    const { stage } = mount(CAST, 42)
    run(0, 500)
    expect(stage.dataset).toMatchObject({
      anticsActors: '4', anticsRoles: 'magos acolyte inquisitor servitor', anticsStates: 'working working working working',
      anticsLead: 'magos', anticsSeed: '42', anticsPaused: 'false', anticsLastPoke: 'none', anticsPokeSeq: '0'
    })
    expect(Number(stage.dataset.anticsStep)).toBeGreaterThan(0)
  })

  it('reports a Techmarine lead repairing, then fixed, and no lead for a worker chat', () => {
    const techmarine = { role: 'orchestrator' as const, repairIncidentId: 'ti_1' }
    const repairing = mount([leadOf(techmarine)!, ...HORDE]).stage
    run(0, 100)
    expect(repairing.dataset).toMatchObject({ anticsLead: 'techmarine', anticsRoles: 'techmarine acolyte inquisitor servitor' })
    expect(repairing.dataset.anticsStates!.split(' ')[0]).toBe('repairing')
    cleanup()
    const fixed = mount([leadOf(techmarine, 'fixed')!, ...HORDE]).stage
    run(0, 100)
    expect(fixed.dataset.anticsStates!.split(' ')[0]).toBe('fixed')
    cleanup()
    expect(mount(HORDE).stage.dataset.anticsLead).toBe('none')
  })
})

describe('the stage’s cast changes', () => {
  it('adds, retasks and sends off dooders without restarting the scene', () => {
    const view = mount([LEAD, HORDE[0]!])
    run(0, 2000)
    const step = Number(view.stage.dataset.anticsStep)
    const x = parseFloat(view.actor('lead').dataset.left!)
    view.rerender(<AnticsStage cast={[LEAD, { ...HORDE[0]!, state: 'waiting' }, HORDE[1]!]} seed={7} />)
    run(2016, 2100)
    // The scene kept running: its step count went on, and the lead is a few steps on from where it was, not back at a door.
    expect(Number(view.stage.dataset.anticsStep)).toBeGreaterThan(step)
    expect(Math.abs(parseFloat(view.actor('lead').dataset.left!) - x)).toBeLessThan(30)
    expect(view.stage.dataset.anticsActors).toBe('3')
    view.rerender(<AnticsStage cast={[LEAD, HORDE[1]!]} seed={7} />)
    // The dropped Acolyte walks out to a door and is gone; its element goes with it.
    run(2116, 40_000, 100)
    expect(view.stage.dataset.anticsActors).toBe('2')
    expect(view.actor('fixture-acolyte')).toBeNull()
  })

  it('never brings in a dooder first listed leaving or failed', () => {
    const { stage } = mount([LEAD, { ...HORDE[0]!, state: 'leave' }, { ...HORDE[1]!, state: 'failed' }])
    run(0, 500)
    expect(stage.dataset.anticsActors).toBe('1')
  })
})

describe('the chat’s lead and seed', () => {
  it('leads with the chat record’s root role, the Techmarine first; other chats have none', () => {
    expect(leadOf({ role: 'orchestrator', runId: 'rn_1' })).toEqual({ id: 'lead', role: 'magos', state: 'working', lead: true })
    expect(leadOf({ role: 'orchestrator' })).toEqual({ id: 'lead', role: 'magos', state: 'working', lead: true })
    expect(leadOf({ role: 'planner' })).toMatchObject({ role: 'lexmechanic', lead: true })
    expect(leadOf({ role: 'orchestrator', repairIncidentId: 'ti_1' })).toMatchObject({ role: 'techmarine', state: 'repairing' })
    expect(leadOf({ role: 'reviewer' })).toBeNull()
  })

  it('seeds each chat in its folder alike every time, and two chats or folders apart', () => {
    expect(stageSeed('/w', 'c1')).toBe(stageSeed('/w', 'c1'))
    expect(stageSeed('/w', 'c1')).not.toBe(stageSeed('/w', 'c2'))
    expect(stageSeed('/src', 'c1')).not.toBe(stageSeed('/w', 'c1'))
    expect(stageSeed(null, 'c1')).toBeGreaterThan(0)
  })
})

describe('the Antics art', () => {
  it('resolves every role’s atlas images, the Magos’s ../../magos/*.png included', () => {
    for (const sheet of Object.values(ROLE_SHEETS)) {
      for (const action of Object.keys(sheet.atlas.actions)) expect(sheet.images[action], action).toMatch(/\.png$/)
    }
    expect(ROLE_SHEETS.magos.images.idle).toMatch(/magos\/idle\.png$/)
    expect(ROLE_SHEETS.magos.images.idle).not.toMatch(/antics\/magos/)
    expect(ROLE_SHEETS.magos.images.herd).toMatch(/magos\/speak\.png$/)
    expect(ROLE_SHEETS.acolyte.images.wave).toMatch(/mascot\/wave\.png$/)
  })

  it('refuses an atlas path that names no bundled image', () => {
    const art = new Map([['/antics/magos/walk.png', 'walk-url'], ['/magos/idle.png', 'idle-url']])
    expect(sheetUrl('antics/magos', 'walk.png', art)).toBe('walk-url')
    expect(sheetUrl('antics/magos', '../../magos/idle.png', art)).toBe('idle-url')
    expect(() => sheetUrl('antics/magos', '../magos/idle.png', art)).toThrow(/resolves to no bundled image/)
  })
})

/**
 * The packaged app's renderer build bundles only what the code imports, never an `atlas.json` path string, so a Vite
 * build of the loader must emit every sheet each atlas names, the Magos's `../../magos/*.png` included (no 404). The
 * build runs in its own Node process: Vite's esbuild refuses this file's jsdom globals.
 */
describe('a Vite build of the Antics art', () => {
  it('emits every atlas.json image path of every role as the very sheet it names', () => {
    const script = join(RENDERER, '..', '..', '..', 'scripts', 'antics', 'art-build.mjs')
    const built = JSON.parse(execFileSync(process.execPath, [script], { encoding: 'utf8' })) as {
      roles: Record<string, Record<string, { url: string; emitted: boolean; sha256: string | null }>>
    }
    const assets = join(RENDERER, 'assets')
    const sha = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')
    const folders: Record<string, string> = { acolyte: join(assets, 'mascot') }
    for (const [role, sheet] of Object.entries(ROLE_SHEETS)) {
      const folder = folders[role] ?? join(assets, 'antics', role)
      const atlas = JSON.parse(readFileSync(join(folder, 'atlas.json'), 'utf8')) as { actions: Record<string, { image: string }> }
      expect(Object.keys(built.roles[role as keyof typeof built.roles]).sort()).toEqual(Object.keys(sheet.atlas.actions).sort())
      for (const [action, clip] of Object.entries(atlas.actions)) {
        const image = built.roles[role as keyof typeof built.roles][action]!
        expect(image.emitted, `${role} ${action}: ${image.url}`).toBe(true)
        expect(image.sha256, `${role} ${action}: ${clip.image}`).toBe(sha(resolve(folder, clip.image)))
      }
    }
    expect(built.roles.magos.idle!.sha256).toBe(sha(join(assets, 'magos', 'idle.png')))
    expect(built.roles.magos.herd!.sha256).toBe(sha(join(assets, 'magos', 'speak.png')))
  })
})
