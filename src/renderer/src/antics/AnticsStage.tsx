import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import sceneJson from '../assets/antics/scene/scene.json'
import { useMotionPreference, usePageVisible } from '../mascot/motionGuards'
import { spritePlacement, spriteStyle } from '../mascot/sprite'
import { AnticsBubbles, placeBubble, useBubble } from './AnticsBubble'
import { DOODER_RISE, ROLE_SHEETS, sceneArt } from './anticsArt'
import { NO_LINES, type Bubble, type BubbleLines } from './bubbles'
import { addDooder, carriedFlagsOf, carryDooder, createAntics, dooderSpecs, setState, stepAntics, type Antics, type DooderSpec } from './engine/behaviors'
import type { Actor } from './engine/types'
import { advance } from './engine/world'
import { flingCap, listenForPokes } from './poke'
import { layoutScene, layoutShift, loadSceneMap, stageHeightFor, type SceneLayout } from './sceneMap'
import './anticsStage.css'

/**
 * The Antics stage: the laid-out scene and its dooders, drawn behind a chat's panes (the folder GUI chat, or the epic
 * Agent tab's whole stage). One `requestAnimationFrame` loop feeds elapsed time to the engine and redraws only on frames
 * where a step ran; it runs only while the page and the stage are shown, and not at all under reduced motion, which
 * draws one still frame with every dooder at rest. The stage is decoration: `aria-hidden`, never focusable, no pointer
 * events. Its `data-antics-*` attributes are the read-only observation surface the e2e harness and captures read.
 */
const MAP = loadSceneMap(sceneJson)
/** Steps a reduced-motion stage runs before its one still frame, so the dooders stand about the scene, not in the doors. */
export const STILL_STEPS = 240

/**
 * The scene's stage on its surface: `height` is the height the scene is laid out for (its floor line lands on the
 * composer or the card docked above it, the stage's lower part behind them), `band` the floor band's height, 0 when
 * closed, `tier` how far it opened (`BandTier`), and `x`/`span` the visible column the scene is laid out over (the epic
 * Agent tab's centre column, never under its rail; the whole stage elsewhere).
 */
interface Size { width: number; height: number; band: number; tier: BandTier; x: number; span: number }

interface Props {
  /** The dooders, the lead first (`chatCast`). */
  cast: readonly DooderSpec[]
  seed: number
  /** What each dooder may say in a bubble (`bubbleLines` of the chat's items); none: only the joke bank. */
  lines?: BubbleLines
}

/** A resize lays the scene out again (and restarts it) only once the stage has kept its size this long. */
export const RELAYOUT_MS = 150

/**
 * What the floor stands on: the composer and the cards docked above it (the pending prompt, a site prompt, the to-dos).
 * The turn's activity line above them is not one: it stays where it is, drawn over the scene on its own glass plate.
 */
const FLOOR_EDGES = '.chat-composer, .agent-prompt, .todo-card'
/** What moves the floor band's bottom edge when it docks or leaves: the floor edges and the turn's activity line. */
const BAND_EDGES = `${FLOOR_EDGES}, .turn-activity`
/** A rail's cards (the epic rail's Browser tab docks a site prompt) are beside the stage, not under it. */
const RAILS = '.rr, .agent-chat-rail'
/** The floor line's height above the composer's top (or the top of the card docked above it). */
export const FLOOR_GAP = 4
/** Room between the transcript pane's bottom and the top of the tallest floor prop or dooder. */
const HEAD_GAP = 8
/** The least transcript pane height the floor band leaves; a band that would squeeze it lower stays closed. */
export const MIN_TRANSCRIPT = 240

/** How far the floor band opens: over the standing floor props and dooders, over the dooders only, or not at all. */
export type BandTier = 'props' | 'dooders' | 'closed'

/**
 * How far the scene rises above its floor line, in px, at each tier the floor band may open to, in the order tried:
 * `props`, the top of the tallest standing floor prop as laid out (the door, a cogitator, the crates, the hopper) or
 * dooder, and `dooders`, the tallest dooder at the scene's unit (`DOODER_RISE`, the DM-1084 band). Ladders and
 * platforms are climbable surfaces that run up behind the pane by design: no floor prop.
 */
export function floorRises(layout: SceneLayout): Array<{ tier: BandTier; rise: number }> {
  const dooder = DOODER_RISE * layout.unit
  const standing = layout.props.filter((prop) => prop.layer === 'floor' && prop.image !== 'ladder')
  return [{ tier: 'props', rise: Math.max(dooder, ...standing.map((prop) => layout.floorY - prop.box.y)) }, { tier: 'dooders', rise: dooder }]
}

/** The elements matching `selector` in the surface's centre column (not in a rail). */
function centre(surface: HTMLElement, selector: string): HTMLElement[] {
  return [...surface.querySelectorAll<HTMLElement>(selector)].filter((element) => element.closest(RAILS) === null)
}

/**
 * The column the scene is laid out over, in the surface's own box: the epic Agent tab's centre column (`.eap-centre`),
 * so no station stands under its rail; the whole surface anywhere else.
 */
function sceneColumn(surface: HTMLElement): { x: number; span: number } {
  const column = surface.querySelector<HTMLElement>(':scope > .eap-centre')
  if (column === null) return { x: 0, span: surface.clientWidth }
  const left = surface.getBoundingClientRect().left + surface.clientLeft
  const box = column.getBoundingClientRect()
  return { x: Math.round(box.left - left), span: Math.round(box.width) }
}

/**
 * The stage on its surface. With a composer (or a card docked above it) the scene's floor line lands `FLOOR_GAP` px
 * above the highest of their tops, measured in the surface's own box. The floor band then opens by the first tier that
 * leaves the transcript pane `MIN_TRANSCRIPT` px (`floorRises`): `props`, the pane ending `HEAD_GAP` px above the
 * tallest standing floor prop (the door, the cogitators, the crates and the hopper; ladders and platforms are
 * climbable surfaces that run up behind the pane by design) and floor dooder; else `dooders`, the DM-1084 band over the
 * tallest dooder; else it stays `closed`. Whatever stands between the band and the floor (the turn's activity line) is
 * drawn over the scene. A surface with no composer (a terminal chat) is the stage whole, no band.
 */
function measureStage(surface: HTMLElement): Size {
  const width = surface.clientWidth
  const { x, span } = sceneColumn(surface)
  const whole: Size = { width, height: surface.clientHeight, band: 0, tier: 'closed', x, span }
  const edges = centre(surface, FLOOR_EDGES)
  if (edges.length === 0) return whole
  const top = surface.getBoundingClientRect().top + surface.clientTop
  const floorY = Math.round(Math.min(...edges.map((element) => element.getBoundingClientRect().top)) - top) - FLOOR_GAP
  if (floorY <= 0) return whole
  const shut: Size = { ...whole, height: stageHeightFor(MAP, width, floorY) }
  const band = centre(surface, '.antics-band')[0]
  const pane = centre(surface, '.agent-chat-scroll')[0]
  const layout = band === undefined || pane === undefined ? null : sceneLayout(shut)
  if (layout === null) return shut
  // The band's bottom stays put as it opens (the pane above it gives the room), so it opens up to the scene's top.
  const box = band!.getBoundingClientRect()
  const shutPane = pane!.getBoundingClientRect().height + box.height
  for (const { tier, rise } of floorRises(layout)) {
    const wanted = Math.max(0, Math.ceil(box.bottom - top - (layout.floorY - rise - HEAD_GAP)))
    if (shutPane - wanted >= MIN_TRANSCRIPT) return { ...shut, band: wanted, tier }
  }
  return shut
}

const sameSize = (a: Size, b: Size): boolean => a.width === b.width && a.height === b.height && a.band === b.band
  && a.tier === b.tier && a.x === b.x && a.span === b.span

/**
 * The stage's size: measured at once on mount, then on the trailing edge of each burst of changes: a resize of the
 * surface, the composer or a docked card (a dragged window edge, a growing message), or a card docking or leaving.
 * An unchanged size keeps the layout, so the scene restarts only when the stage really moved.
 */
function useStageSize(stage: RefObject<HTMLElement>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0, band: 0, tier: 'closed', x: 0, span: 0 })
  useEffect(() => {
    const surface = stage.current!.parentElement!
    const measure = (): void => {
      const next = measureStage(surface)
      setSize((old) => sameSize(old, next) ? old : next)
    }
    measure()
    // An environment without the observer keeps the first measure.
    if (typeof ResizeObserver === 'undefined') return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = (): void => {
      clearTimeout(timer)
      timer = setTimeout(measure, RELAYOUT_MS)
    }
    const resizes = new ResizeObserver(later)
    let edges = centre(surface, BAND_EDGES)
    // The epic centre column narrows when its rail opens without the surface resizing.
    const column = surface.querySelector<HTMLElement>(':scope > .eap-centre')
    for (const element of [surface, ...(column === null ? [] : [column]), ...edges]) resizes.observe(element)
    // A card docking or leaving (or the turn's activity line showing or going) moves an edge without resizing anything
    // observed; other changes (a streaming transcript) leave the edges as they were and schedule nothing.
    const docking = new MutationObserver(() => {
      const next = centre(surface, BAND_EDGES)
      if (next.length === edges.length && next.every((element, index) => element === edges[index])) return
      for (const element of edges) if (!next.includes(element)) resizes.unobserve(element)
      for (const element of next) resizes.observe(element)
      edges = next
      later()
    })
    docking.observe(surface, { childList: true, subtree: true })
    return () => {
      clearTimeout(timer)
      resizes.disconnect()
      docking.disconnect()
    }
  }, [stage])
  return size
}

/** Whether the stage is on screen: false inside a hidden view (`.main-view[hidden]`) or a pane that is not shown. */
function useStageShown(stage: RefObject<HTMLElement>): boolean {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver((entries) => setShown(entries.at(-1)!.isIntersecting))
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [stage])
  return shown
}

/** The scene laid out on the stage; null before the stage has a size, or when no door of the map fits it. */
function sceneLayout(size: Size): SceneLayout | null {
  if (size.span <= 0 || size.height <= 0) return null
  try {
    return layoutScene(MAP, size, { x: size.x, width: size.span })
  } catch {
    return null
  }
}

/**
 * One running scene: its engine (laid out for `base`), the state each dooder was last told, the cast its still frame
 * (reduced motion) shows, and `dy`, how far the stage's current layout lies below `base` (a floor-only move, drawn by
 * offsetting every dooder rather than restarting the scene).
 */
interface Scene {
  antics: Antics
  told: Map<string, DooderSpec['state']>
  still: string | null
  base: SceneLayout
  dy: number
}

/**
 * The surface of `to`'s scene a dooder standing on `from`'s surface `surfaceId` at `x` lands on, and its x there: the
 * same surface (a deck by id, or the floor), at the same fraction of its width; the floor for one in the air or on a
 * deck the new layout dropped.
 */
function carriedPoint(from: SceneLayout, to: SceneLayout, surfaceId: string | null, x: number): { surfaceId: string; x: number } {
  const old = from.scene.surfaces.find((surface) => surface.id === surfaceId)
  const next = old === undefined ? undefined : to.scene.surfaces.find((surface) => surface.id === old.id)
  const [a, b] = old !== undefined && next !== undefined ? [old, next] : [{ x: 0, width: from.width }, { id: 'floor', x: 0, width: to.width }]
  return { surfaceId: 'id' in b ? b.id : 'floor', x: b.x + (a.width > 0 ? (x - a.x) / a.width : 0) * b.width }
}

/**
 * A new engine for `layout` that carries `previous`'s dooders over instead of starting from the doors: each keeps its
 * role, state, lead and facing, at its place mapped onto the new layout (`carriedPoint`); a leaver keeps heading out.
 * The step count carries on, so the scene never reads as restarted. Deterministic for the seed.
 */
function carriedScene(previous: Scene, layout: SceneLayout, seed: number): Scene {
  const antics = createAntics(layout.scene, seed)
  const old = previous.antics
  antics.world.step = old.world.step
  for (const spec of dooderSpecs(old)) {
    const actor = old.world.actors.find((item) => item.id === spec.id)
    if (actor === undefined) addDooder(antics, spec)
    else carryDooder(antics, spec, { ...carriedPoint(previous.base, layout, actor.surfaceId, actor.x), facing: actor.facing }, carriedFlagsOf(old, spec.id))
  }
  return { antics, told: new Map(previous.told), still: null, base: layout, dy: 0 }
}

/**
 * The scene for a new layout: the same engine shifted when only the floor line moved (`layoutShift`), the previous
 * dooders carried over into a new engine for any other relayout, and a fresh scene the first time.
 */
function nextScene(previous: Scene | null, layout: SceneLayout, seed: number): Scene {
  if (previous === null) return { antics: createAntics(layout.scene, seed), told: new Map(), still: null, base: layout, dy: 0 }
  const dy = layoutShift(previous.base, layout)
  return dy === null ? carriedScene(previous, layout, seed) : { ...previous, dy }
}

const EXITING: ReadonlySet<DooderSpec['state']> = new Set(['failed', 'leave'])

/**
 * Brings the engine's dooders in line with the cast without restarting the scene: a newcomer comes in through a door,
 * a dooder whose state changed acts out the new one, and one dropped from the cast leaves. A dooder first listed
 * already leaving or failed is never brought in; one that has gone out comes back in only for a new, live state.
 */
function syncCast(scene: Scene, cast: readonly DooderSpec[]): void {
  const { antics, told } = scene
  const listed = new Set<string>()
  for (const spec of cast) {
    listed.add(spec.id)
    if (told.get(spec.id) === spec.state) continue
    told.set(spec.id, spec.state)
    if (antics.minds.some((mind) => mind.id === spec.id)) setState(antics, spec.id, spec.state)
    else if (!EXITING.has(spec.state)) addDooder(antics, spec)
  }
  for (const [id, state] of told) {
    if (listed.has(id) || state === 'leave') continue
    told.set(id, 'leave')
    setState(antics, id, 'leave')
  }
}

/** The inline values last written to each actor element, so a frame writes only what changed. */
const written = new WeakMap<HTMLElement, Map<string, string>>()

/** Writes `value` to the element's style property or data attribute `key` only when it differs from the last write. */
function writeChanged(element: HTMLElement, values: Record<string, string>): void {
  let last = written.get(element)
  if (last === undefined) written.set(element, last = new Map())
  for (const [key, value] of Object.entries(values)) {
    if (last.get(key) === value) continue
    last.set(key, value)
    if (key.startsWith('data-')) element.setAttribute(key, value)
    else element.style.setProperty(key, value)
  }
}

/** `value` (CSS px) rounded to the nearest whole device pixel at `dpr`. */
function snapToDevice(value: number, dpr: number): number {
  return Math.round(value * dpr) / dpr
}

/**
 * The transform that draws a sprite box `width` wide at (`left`, `top`) on whole device pixels, so its pixel art is
 * never resampled at a fractional offset; with the actor layer's `transform-origin: 0 0`. A mirrored sprite is flipped
 * about its snapped right edge (`translate` there, then `scaleX(-1)`), so its own pixels land on whole device pixels
 * too. Returns the transform and the drawn box's left and top (the bubble anchors on them).
 */
export function snappedTransform({ left, top, width, mirrored }: { left: number; top: number; width: number; mirrored: boolean }, dpr: number): { transform: string; left: number; top: number } {
  const y = snapToDevice(top, dpr)
  if (!mirrored) {
    const x = snapToDevice(left, dpr)
    return { transform: `translate(${x}px, ${y}px)`, left: x, top: y }
  }
  const right = snapToDevice(left + width, dpr)
  return { transform: `translate(${right}px, ${y}px) scaleX(-1)`, left: right - width, top: y }
}

/**
 * Places one actor's element at its pose, the scene's `dy` below its engine position; a role without the action's atlas
 * shows its idle. The box moves by a 2D `transform` (no layout per frame), painted into the stage with no compositor
 * layer of its own, its offset snapped to whole device pixels (`snappedTransform`) so the pixel art stays sharp; its
 * drawn left and top are reported as `data-left`/`data-top`.
 */
function drawActor(element: HTMLElement, actor: Actor, { base, dy }: Scene, still: boolean): void {
  const sheet = ROLE_SHEETS[actor.role]
  const action = still || !(actor.action in sheet.atlas.actions) ? 'idle' : actor.action
  const pose = spritePlacement({ action, elapsed: still ? 0 : actor.elapsed, progress: actor.progress, facing: actor.facing,
    x: actor.x, y: actor.y + dy, scale: base.unit }, sheet)
  const style = spriteStyle(pose)
  const drawn = snappedTransform(pose, window.devicePixelRatio || 1)
  writeChanged(element, {
    display: '', width: `${pose.width}px`, height: `${pose.height}px`, transform: drawn.transform,
    'background-image': style.backgroundImage!, 'background-size': String(style.backgroundSize),
    'background-position': String(style.backgroundPosition),
    'data-left': String(drawn.left), 'data-top': String(drawn.top), 'data-action': action,
    // The feet on the stage, for the observation surface (the drawn box runs a little below them).
    'data-feet-x': String(Math.round(actor.x)), 'data-feet': String(Math.round(actor.y + dy))
  })
}

/**
 * Draws every dooder from the engine's state, one element each in the actor layer, writes the observation surface and
 * keeps the shown bubble (if any) over its speaker's head.
 */
function draw(stage: HTMLElement, scene: Scene, still: boolean, bubble: BubbleRef): void {
  const { world } = scene.antics
  const layer = stage.querySelector<HTMLElement>('.antics-actors')!
  const stale = new Map([...layer.querySelectorAll<HTMLElement>('.antics-actor')].map((element) => [element.dataset.id, element]))
  for (const actor of world.actors) {
    let element = stale.get(actor.id)
    stale.delete(actor.id)
    if (element === undefined) {
      element = document.createElement('div')
      element.className = 'antics-actor'
      element.dataset.id = actor.id
      element.dataset.role = actor.role
      layer.append(element)
    }
    drawActor(element, actor, scene, still)
  }
  for (const element of stale.values()) element.remove()
  stage.dataset.anticsActors = String(world.actors.length)
  stage.dataset.anticsStep = String(world.step)
  if (bubble.current !== null) placeBubble(stage, bubble.current)
}

/** The shown bubble's element, kept by the stage so a frame never looks it up; null with none shown. */
interface BubbleRef { current: HTMLElement | null }

/**
 * The engine for this layout and seed, run by one animation loop while `active`, else drawn once (still under reduced
 * motion). A new layout moves the scene (`nextScene`): it never starts it again from the doors; a cast change only
 * adds, retasks and sends off dooders.
 */
function useStageLoop(stage: RefObject<HTMLElement>, layout: SceneLayout | null, { cast, seed }: Props, motion: { active: boolean; reduced: boolean; bubble: BubbleRef }): Scene | null {
  // The cast is compared by value: a parent's new array with the same dooders changes nothing.
  const castKey = JSON.stringify(cast)
  const last = useRef<{ scene: Scene; seed: number } | null>(null)
  const scene = useMemo<Scene | null>(() => {
    if (layout === null) return null
    const previous = last.current?.seed === seed ? last.current.scene : null
    const next = nextScene(previous, layout, seed)
    last.current = { scene: next, seed }
    return next
  }, [layout, seed])
  const { active, reduced, bubble } = motion
  useEffect(() => {
    const element = stage.current!
    if (scene === null) return undefined
    const { antics } = scene
    syncCast(scene, JSON.parse(castKey) as DooderSpec[])
    if (reduced) {
      // One still frame per cast, a little after it changed, so the dooders stand about the scene, not in the doors.
      if (scene.still !== castKey) for (let index = 0; index < STILL_STEPS; index++) stepAntics(antics)
      scene.still = castKey
      draw(element, scene, true, bubble)
      return undefined
    }
    draw(element, scene, false, bubble)
    if (!active) return undefined
    let handle = 0
    let previous: number | null = null
    const frame = (time: number): void => {
      const steps = advance(antics.world, previous === null ? 0 : time - previous, [], () => stepAntics(antics))
      previous = time
      if (steps > 0) draw(element, scene, false, bubble)
      handle = requestAnimationFrame(frame)
    }
    handle = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(handle)
  }, [stage, scene, active, reduced, castKey, bubble])
  return scene
}

/**
 * Lets the person poke and fling the running scene's dooders from empty backdrop space on the stage's surface
 * (`poke.ts`); the impulse goes to the engine's next step, and the stage reports it as `data-antics-last-poke`
 * (`poke <id>` or `fling <id>`) and counts it in `data-antics-poke-seq` (so a repeat poke of the same dooder shows).
 * Never while the scene is still (reduced motion) or out of sight: a still frame shows no fling.
 */
function usePokes(stage: RefObject<HTMLElement>, scene: Scene | null, active: boolean): { last: string; seq: number } {
  const [last, setLast] = useState({ last: 'none', seq: 0 })
  useEffect(() => {
    const element = stage.current!
    if (!active || scene === null) return undefined
    const rise = DOODER_RISE * scene.base.unit
    return listenForPokes(element.parentElement!, {
      rise,
      dooders: () => {
        const origin = element.querySelector('.antics-scene')!.getBoundingClientRect()
        return scene.antics.world.actors.map((actor) => ({ id: actor.id, x: origin.left + actor.x, y: origin.top + actor.y + scene.dy,
          cap: flingCap(actor.y + scene.dy, rise) }))
      },
      send: (input) => {
        scene.antics.world.pending.push(input)
        setLast((previous) => ({ last: `${input.kind} ${input.id}`, seq: previous.seq + 1 }))
      }
    })
  }, [stage, scene, active])
  return last
}

/**
 * Opens the floor band (`.antics-band`, sized by `--antics-band`) in the stage's surface while the stage is mounted;
 * unmounted, the band is 0 and the surface's layout is as without Antics.
 */
function useFloorBand(stage: RefObject<HTMLElement>, band: number): void {
  useEffect(() => {
    const surface = stage.current!.parentElement!
    surface.style.setProperty('--antics-band', `${band}px`)
    return () => { surface.style.removeProperty('--antics-band') }
  }, [stage, band])
}

/**
 * The backdrop's CSS `cover` over the whole stage (rail included), bottom-aligned on the laid-out stage height (which may
 * run below the surface's box).
 */
function backdropStyle(size: Size, layout: SceneLayout | null): { backgroundSize?: string; backgroundPosition?: string } {
  if (layout === null) return {}
  const height = Math.max(size.width / MAP.backdrop.aspect, layout.height)
  return { backgroundSize: `${height * MAP.backdrop.aspect}px ${height}px`, backgroundPosition: `center ${layout.height - height}px` }
}

/** The scene's column: its laid-out props, then the layer the dooders are drawn in. */
function AnticsScene({ layout }: { layout: SceneLayout | null }): JSX.Element {
  return (
    <div className="antics-scene" style={{ left: layout?.x ?? 0, width: layout?.width ?? 0 }}>
      {layout?.props.map((prop) => <div key={prop.id} className="antics-prop" data-prop={prop.image} style={{
        left: prop.box.x, top: prop.box.y, width: prop.box.width, height: prop.box.height,
        backgroundImage: `url("${sceneArt(prop.image)}")`,
        backgroundSize: `${prop.imageRect.width}px ${prop.imageRect.height}px`,
        backgroundPosition: `${prop.imageRect.x - prop.box.x}px ${prop.imageRect.y - prop.box.y}px`
      }} />)}
      <div className="antics-actors" />
    </div>
  )
}

/**
 * The stage's speech bubble (`AnticsBubble.tsx`), placed over its speaker as it appears and, while it is shown, on each
 * drawn frame (`shown` keeps its element for the loop). Bubbles keep coming under reduced motion, over the still frame;
 * never while the stage is out of sight or not laid out.
 */
function useStageBubble(stage: RefObject<HTMLElement>, { cast, seed, lines = NO_LINES }: Props, layout: SceneLayout | null, { running, shown }: { running: boolean; shown: BubbleRef }): Bubble | null {
  const bubble = useBubble(cast, lines, seed, running && layout !== null)
  useLayoutEffect(() => {
    const element = stage.current!
    shown.current = element.parentElement?.querySelector<HTMLElement>(':scope > .antics-bubbles > .antics-bubble') ?? null
    if (shown.current !== null) placeBubble(element, shown.current)
  }, [stage, bubble, layout, shown])
  return bubble
}

export function AnticsStage(props: Props): JSX.Element {
  const { cast, seed } = props
  const stage = useRef<HTMLDivElement>(null)
  const size = useStageSize(stage)
  const shown = useStageShown(stage)
  const visible = usePageVisible()
  const reduced = useMotionPreference()
  const layout = useMemo(() => sceneLayout(size), [size])
  const active = visible && shown && !reduced && layout !== null
  const shownBubble = useRef<HTMLElement | null>(null)
  const scene = useStageLoop(stage, layout, { cast, seed }, { active, reduced, bubble: shownBubble })
  const poke = usePokes(stage, scene, active)
  useFloorBand(stage, size.band)
  const bubble = useStageBubble(stage, props, layout, { running: visible && shown, shown: shownBubble })
  const backdrop = sceneArt('backdrop')
  return (
    <>
      <div ref={stage} className="antics-stage" aria-hidden="true" data-antics-paused={String(!active)} data-antics-seed={seed}
        data-antics-roles={cast.map((spec) => spec.role).join(' ')} data-antics-lead={cast.find((spec) => spec.lead)?.role ?? 'none'}
        data-antics-states={cast.map((spec) => spec.state).join(' ')} data-antics-band={size.band} data-antics-band-tier={size.tier}
        data-antics-floor={layout === null ? 'none' : Math.round(layout.floorY)}
        data-antics-last-poke={poke.last} data-antics-poke-seq={poke.seq} style={{ backgroundImage: backdrop === undefined ? undefined : `url("${backdrop}")`, ...backdropStyle(size, layout) }}>
        <AnticsScene layout={layout} />
      </div>
      <AnticsBubbles bubble={bubble} />
    </>
  )
}

/**
 * The floor band between a chat's transcript pane and its composer or docked cards: empty, aria-hidden, no pointer
 * targets, so the Antics floor and its dooders show through it. `--antics-band` (set by a mounted stage) sizes it; it is
 * 0 without one.
 */
export function AnticsBand(): JSX.Element {
  return <div className="antics-band" aria-hidden="true" />
}
