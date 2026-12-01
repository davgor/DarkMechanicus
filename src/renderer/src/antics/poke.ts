/**
 * Poking and flinging dooders (DM-1086). A press on **empty backdrop space** within `HIT_RADIUS` of a dooder pokes it
 * (released where it was pressed) or flings it with the pointer's release velocity, capped so it never leaves the top
 * of the stage. Everything else is the UI's: the one `pointerdown` listener on the chat's surface looks at a press only
 * once the hit-test says the point is empty, and before that verdict it never calls `preventDefault` or
 * `stopPropagation`, never starts while text is selected or a popup is open, and never moves focus.
 *
 * The stage has no pointer events, so `elementFromPoint` never returns it: a point is empty when its topmost element is
 * one of the surface's transparent containers, or the transcript pane (marked `data-antics-empty`) below everything it
 * shows: the room under a short transcript. Its padding and margins beside the rows are not empty, so a selection drag
 * that starts there is the UI's, and neither is its scrollbar. The floor band has no pointer events either, so a press
 * there hits its container.
 */
import { FALL_ACCELERATION } from '../mascot/motion'
import type { AnticsInput } from './engine/types'

/** How near a dooder (its body, from its feet up to its head) a press must be, in CSS px. */
export const HIT_RADIUS = 48
/** A press that travels less than this before its release is a poke, not a fling. */
export const POKE_SLOP = 6
/** The release velocity is taken over the pointer's last this-many milliseconds. */
const VELOCITY_WINDOW_MS = 80
/** The least time a velocity is measured over, so two samples in one frame never make an infinite throw. */
const MIN_VELOCITY_SPAN_MS = 16

/** The transparent containers of the folder chat and the epic Agent tab, and the marked transcript pane. */
const EMPTY_SPACE = '.agent-chat, .agent-chat-body, .agent-chat-main, .eap, .eap-centre, [data-antics-empty]'
/** The transcript pane: it scrolls, so a press on its scrollbar is the UI's. */
const SCROLLER = '.agent-chat-scroll'
/** An open menu or popover's trigger: while one is open anywhere on the page (the chat, its rail, the sidebar beside
 * it), a press is the UI's: it dismisses the popup. */
const OPEN_POPUP = "[aria-haspopup][aria-expanded='true']"

/** Whether (x, y) lies right of or below `element`'s client box: on its vertical or horizontal scrollbar (or border). */
function offClientBox(element: Element, x: number, y: number): boolean {
  const box = element.getBoundingClientRect()
  return x >= box.left + element.clientLeft + element.clientWidth || y >= box.top + element.clientTop + element.clientHeight
}

/** Whether `y` lies below everything `pane` shows: the bottom of its last rendered content (the transcript's rows). */
function belowContent(pane: Element, y: number): boolean {
  return [...pane.children].every((child) => y >= child.getBoundingClientRect().bottom)
}

/** Whether `hit`, the topmost element at (x, y), makes the point empty backdrop space. */
export function isEmptySpace(hit: Element | null, x: number, y: number): boolean {
  if (hit === null || !hit.matches(EMPTY_SPACE) || offClientBox(hit, x, y)) return false
  return !hit.matches(SCROLLER) || belowContent(hit, y)
}

/** A dooder where the pointer can reach it: its feet in client px, and the fastest it may be thrown (px/s). */
export interface DooderPoint {
  id: string
  x: number
  y: number
  cap: number
}

/**
 * The dooder nearest (x, y) within `HIT_RADIUS` of its body, a vertical line `rise` px from its feet up to its head;
 * null when none is that near.
 */
export function dooderAt(dooders: readonly DooderPoint[], x: number, y: number, rise: number): string | null {
  let nearest: string | null = null
  let best = HIT_RADIUS
  for (const dooder of dooders) {
    const above = dooder.y - rise - y
    const below = y - dooder.y
    const distance = Math.hypot(x - dooder.x, Math.max(above, below, 0))
    if (distance <= best) {
      best = distance
      nearest = dooder.id
    }
  }
  return nearest
}

/**
 * The fastest a dooder whose feet are `feet` px below the stage's top, `rise` px tall, may be thrown: the speed whose
 * straight-up throw just brings its head to the top, `sqrt(2 g h)` under the engine's gravity.
 */
export function flingCap(feet: number, rise: number): number {
  return Math.sqrt(2 * FALL_ACCELERATION * Math.max(0, feet - rise))
}

/** One pointer position, in client px at `t` ms. */
interface PointerSample {
  x: number
  y: number
  t: number
}

/** The pointer's velocity (px/s) over its last `VELOCITY_WINDOW_MS`, scaled down to at most `cap`. */
export function releaseVelocity(samples: readonly PointerSample[], cap: number): { vx: number; vy: number } {
  const last = samples[samples.length - 1]!
  const first = samples.find((sample) => last.t - sample.t <= VELOCITY_WINDOW_MS) ?? last
  const seconds = Math.max(last.t - first.t, MIN_VELOCITY_SPAN_MS) / 1000
  const vx = (last.x - first.x) / seconds
  const vy = (last.y - first.y) / seconds
  const scale = Math.min(1, cap / (Math.hypot(vx, vy) || 1))
  return { vx: vx * scale, vy: vy * scale }
}

/** A poke or fling impulse for the engine. */
type PokeInput = Extract<AnticsInput, { kind: 'poke' | 'fling' }>

/** What a released press does to dooder `id`: a poke when the pointer stayed within `POKE_SLOP`, else a capped fling. */
export function releaseInput(id: string, samples: readonly PointerSample[], cap: number): PokeInput {
  const start = samples[0]!
  const travel = Math.max(...samples.map((sample) => Math.hypot(sample.x - start.x, sample.y - start.y)))
  return travel < POKE_SLOP ? { kind: 'poke', id } : { kind: 'fling', id, ...releaseVelocity(samples, cap) }
}

/** The stage's side of a poke: its dooders where they are drawn now, how tall they stand, and where an impulse goes. */
interface PokeTarget {
  dooders(): readonly DooderPoint[]
  /** The tallest dooder's height above its feet, in client px. */
  rise: number
  send(input: PokeInput): void
}

/**
 * Whether a press may be a poke at all: the primary pointer's main button, no modifier (shift extends a selection), and
 * no text selected (the press clears it). Every other press is the UI's.
 */
function plainPress(event: PointerEvent, document: Document): boolean {
  const modified = event.shiftKey || event.ctrlKey || event.altKey || event.metaKey
  return event.button === 0 && event.isPrimary && !modified && document.getSelection()?.isCollapsed !== false
}

/**
 * The dooder a press pokes: the nearest within `HIT_RADIUS` of a plain press on empty backdrop space inside `surface`;
 * null for every press that is the UI's. While a menu or popover is open anywhere on the page, every press is the UI's:
 * taking one would suppress the `mousedown` its dismiss handler waits for.
 */
function pokedDooder(surface: HTMLElement, target: PokeTarget, event: PointerEvent): DooderPoint | null {
  const document = surface.ownerDocument
  if (!plainPress(event, document) || document.querySelector(OPEN_POPUP) !== null) return null
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  if (hit === null || !surface.contains(hit) || !isEmptySpace(hit, event.clientX, event.clientY)) return null
  const dooders = target.dooders()
  const id = dooderAt(dooders, event.clientX, event.clientY, target.rise)
  return dooders.find((dooder) => dooder.id === id) ?? null
}

/**
 * Follows a taken press on the window to its release, which sends `dooder` its poke or fling, or to its cancel; no text
 * selection starts meanwhile. Either one stops following it and calls `ended` with the impulse (null for a cancel).
 * Returns the gesture's end, for a cleanup that stops it early.
 */
function followPress(window: Window, press: PointerEvent, dooder: DooderPoint, ended: (input: PokeInput | null) => void): () => void {
  const samples: PointerSample[] = [{ x: press.clientX, y: press.clientY, t: press.timeStamp }]
  const own = (event: PointerEvent): boolean => event.pointerId === press.pointerId
  const move = (event: PointerEvent): void => {
    if (own(event)) samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp })
  }
  const release = (event: PointerEvent): void => {
    if (!own(event)) return
    samples.push({ x: event.clientX, y: event.clientY, t: event.timeStamp })
    end()
    ended(releaseInput(dooder.id, samples, dooder.cap))
  }
  const cancel = (event: PointerEvent): void => {
    if (!own(event)) return
    end()
    ended(null)
  }
  const noSelection = (event: Event): void => event.preventDefault()
  const end = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', release)
    window.removeEventListener('pointercancel', cancel)
    window.document.removeEventListener('selectstart', noSelection)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', cancel)
  window.document.addEventListener('selectstart', noSelection)
  return end
}

/**
 * Listens on `surface` for presses on empty backdrop space near a dooder. Only such a press is taken: its default is
 * prevented only after that verdict (no text selection starts, no compatibility mouse events), and its moves and its
 * release (a poke or a fling) or cancel are followed on the window. Every other press passes untouched. Returns the
 * cleanup.
 */
export function listenForPokes(surface: HTMLElement, target: PokeTarget): () => void {
  const window = surface.ownerDocument.defaultView!
  let ending: (() => void) | null = null
  const press = (event: PointerEvent): void => {
    const dooder = ending === null ? pokedDooder(surface, target, event) : null
    if (dooder === null) return
    event.preventDefault()
    // A release and a cancel both end the gesture here, so the next press is looked at afresh.
    ending = followPress(window, event, dooder, (input) => {
      ending = null
      if (input !== null) target.send(input)
    })
  }
  surface.addEventListener('pointerdown', press)
  return () => {
    surface.removeEventListener('pointerdown', press)
    ending?.()
    ending = null
  }
}
