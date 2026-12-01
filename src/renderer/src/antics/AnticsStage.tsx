import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import sceneJson from '../assets/antics/scene/scene.json'
import { useMotionPreference, usePageVisible } from '../mascot/motionGuards'
import { spritePlacement, spriteStyle } from '../mascot/sprite'
import { AnticsBubbles, placeBubble, useBubble } from './AnticsBubble'
import { DOODER_RISE, ROLE_SHEETS, sceneArt } from './anticsArt'
import { NO_LINES, type Bubble, type BubbleLines } from './bubbles'
import { addDooder, createAntics, setState, stepAntics, type Antics, type DooderSpec } from './engine/behaviors'
import type { Actor } from './engine/types'
import { advance } from './engine/world'
import { flingCap, listenForPokes } from './poke'
import { layoutScene, loadSceneMap, sceneUnit, stageHeightFor, type SceneLayout } from './sceneMap'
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
 * The scene's stage on its surface: `height` is the height the scene is laid out for (its floor line lands just above
 * the composer, the stage's lower part behind the composer glass), `band` the floor band's height, 0 when closed, and
 * `x`/`span` the visible column the scene is laid out over (the epic Agent tab's centre column, never under its rail;
 * the whole stage elsewhere).
 */
interface Size { width: number; height: number; band: number; x: number; span: number }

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
 * What stands under the floor band and so sets its bottom edge: the composer, the cards docked above it (the pending
 * prompt, a site prompt, the to-dos) and the turn's activity line over them.
 */
const FLOOR_EDGES = '.chat-composer, .agent-prompt, .todo-card, .turn-activity'
/** A rail's cards (the epic rail's Browser tab docks a site prompt) are beside the stage, not under it. */
const RAILS = '.rr, .agent-chat-rail'
/** The floor line's height above the band's bottom edge (or the composer's top, with no band). */
export const FLOOR_GAP = 8
/** Room in the band over the tallest dooder's head. */
const HEAD_GAP = 8
/** The least transcript pane height the floor band leaves; a band that would squeeze it lower stays closed. */
export const MIN_TRANSCRIPT = 240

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
 * above the floor band's bottom edge (the composer's top where the chat has no band), measured in the surface's own
 * box, and the band opens to the tallest dooder at that scene's unit plus a little room, unless it would leave the
 * transcript pane under `MIN_TRANSCRIPT` px. A surface with no composer (a terminal chat) is the stage whole, no band.
 */
function measureStage(surface: HTMLElement): Size {
  const width = surface.clientWidth
  const { x, span } = sceneColumn(surface)
  const whole = { width, height: surface.clientHeight, band: 0, x, span }
  const edges = centre(surface, FLOOR_EDGES)
  if (edges.length === 0) return whole
  const top = surface.getBoundingClientRect().top + surface.clientTop
  const band = centre(surface, '.antics-band')[0]
  const bottom = band === undefined ? Math.min(...edges.map((element) => element.getBoundingClientRect().top)) : band.getBoundingClientRect().bottom
  const floorY = Math.round(bottom - top) - FLOOR_GAP
  if (floorY <= 0) return whole
  const height = stageHeightFor(MAP, width, floorY)
  const wanted = Math.ceil(DOODER_RISE * sceneUnit(MAP, { width, height }, span)) + FLOOR_GAP + HEAD_GAP
  // The pane gives the band its room: its height with the band shut, less the band wanted.
  const pane = centre(surface, '.agent-chat-scroll')[0]
  const room = band === undefined || pane === undefined ? -1
    : pane.getBoundingClientRect().height + band.getBoundingClientRect().height - wanted
  return { width, height, band: room >= MIN_TRANSCRIPT ? wanted : 0, x, span }
}

const sameSize = (a: Size, b: Size): boolean => a.width === b.width && a.height === b.height && a.band === b.band
  && a.x === b.x && a.span === b.span

/**
 * The stage's size: measured at once on mount, then on the trailing edge of each burst of changes: a resize of the
 * surface, the composer or a docked card (a dragged window edge, a growing message), or a card docking or leaving.
 * An unchanged size keeps the layout, so the scene restarts only when the stage really moved.
 */
function useStageSize(stage: RefObject<HTMLElement>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0, band: 0, x: 0, span: 0 })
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
    let edges = centre(surface, FLOOR_EDGES)
    // The epic centre column narrows when its rail opens without the surface resizing.
    const column = surface.querySelector<HTMLElement>(':scope > .eap-centre')
    for (const element of [surface, ...(column === null ? [] : [column]), ...edges]) resizes.observe(element)
    // A card docking or leaving moves the edge without resizing anything observed; other changes (a streaming
    // transcript) leave the edges as they were and schedule nothing.
    const docking = new MutationObserver(() => {
      const next = centre(surface, FLOOR_EDGES)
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

/** One laid-out scene's engine, the state each dooder was last told, and the cast its still frame (reduced motion) shows. */
interface Scene {
  antics: Antics
  told: Map<string, DooderSpec['state']>
  still: string | null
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

/** Places one actor's element at its pose; a role without the action's atlas shows its idle. */
function drawActor(element: HTMLElement, actor: Actor, unit: number, still: boolean): void {
  const sheet = ROLE_SHEETS[actor.role]
  const action = still || !(actor.action in sheet.atlas.actions) ? 'idle' : actor.action
  const pose = spritePlacement({ action, elapsed: still ? 0 : actor.elapsed, progress: actor.progress, facing: actor.facing,
    x: actor.x, y: actor.y, scale: unit }, sheet)
  const style = spriteStyle(pose)
  Object.assign(element.style, {
    display: '', left: `${pose.left}px`, top: `${pose.top}px`, width: `${pose.width}px`, height: `${pose.height}px`,
    backgroundImage: style.backgroundImage, backgroundSize: style.backgroundSize, backgroundPosition: style.backgroundPosition,
    transform: style.transform ?? ''
  })
  element.dataset.action = action
  // The feet on the stage, for the observation surface (the drawn box runs a little below them).
  element.dataset.feetX = String(Math.round(actor.x))
  element.dataset.feet = String(Math.round(actor.y))
}

/**
 * Draws every dooder from the engine's state, one element each in the actor layer, writes the observation surface and
 * keeps the shown bubble over its speaker's head.
 */
function draw(stage: HTMLElement, antics: Antics, unit: number, still: boolean): void {
  const { world } = antics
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
    drawActor(element, actor, unit, still)
  }
  for (const element of stale.values()) element.remove()
  stage.dataset.anticsActors = String(world.actors.length)
  stage.dataset.anticsStep = String(world.step)
  placeBubble(stage)
}

/**
 * The engine for this layout and seed, run by one animation loop while `active`, else drawn once (still under reduced
 * motion). A new layout lays the scene out afresh; a cast change only adds, retasks and sends off dooders.
 */
function useStageLoop(stage: RefObject<HTMLElement>, layout: SceneLayout | null, { cast, seed }: Props, motion: { active: boolean; reduced: boolean }): Scene | null {
  // The cast is compared by value: a parent's new array with the same dooders changes nothing.
  const castKey = JSON.stringify(cast)
  const scene = useMemo<Scene | null>(() => layout === null ? null : { antics: createAntics(layout.scene, seed), told: new Map(), still: null },
    [layout, seed])
  const { active, reduced } = motion
  useEffect(() => {
    const element = stage.current!
    if (scene === null || layout === null) return undefined
    const { antics } = scene
    syncCast(scene, JSON.parse(castKey) as DooderSpec[])
    if (reduced) {
      // One still frame per cast, a little after it changed, so the dooders stand about the scene, not in the doors.
      if (scene.still !== castKey) for (let index = 0; index < STILL_STEPS; index++) stepAntics(antics)
      scene.still = castKey
      draw(element, antics, layout.unit, true)
      return undefined
    }
    draw(element, antics, layout.unit, false)
    if (!active) return undefined
    let handle = 0
    let previous: number | null = null
    const frame = (time: number): void => {
      const steps = advance(antics.world, previous === null ? 0 : time - previous, [], () => stepAntics(antics))
      previous = time
      if (steps > 0) draw(element, antics, layout.unit, false)
      handle = requestAnimationFrame(frame)
    }
    handle = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(handle)
  }, [stage, scene, layout, active, reduced, castKey])
  return scene
}

/**
 * Lets the person poke and fling the running scene's dooders from empty backdrop space on the stage's surface
 * (`poke.ts`); the impulse goes to the engine's next step, and the stage reports it as `data-antics-last-poke`
 * (`poke <id>` or `fling <id>`). Never while the scene is still (reduced motion) or out of sight: a still frame shows no
 * fling.
 */
function usePokes(stage: RefObject<HTMLElement>, scene: Scene | null, layout: SceneLayout | null, active: boolean): string {
  const [last, setLast] = useState('none')
  useEffect(() => {
    const element = stage.current!
    if (!active || scene === null || layout === null) return undefined
    const rise = DOODER_RISE * layout.unit
    return listenForPokes(element.parentElement!, {
      rise,
      dooders: () => {
        const origin = element.querySelector('.antics-scene')!.getBoundingClientRect()
        return scene.antics.world.actors.map((actor) => ({ id: actor.id, x: origin.left + actor.x, y: origin.top + actor.y,
          cap: flingCap(actor.y, rise) }))
      },
      send: (input) => {
        scene.antics.world.pending.push(input)
        setLast(`${input.kind} ${input.id}`)
      }
    })
  }, [stage, scene, layout, active])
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
 * The stage's speech bubble (`AnticsBubble.tsx`), placed over its speaker as it appears and on each drawn frame. Bubbles
 * keep coming under reduced motion, over the still frame; never while the stage is out of sight or not laid out.
 */
function useStageBubble(stage: RefObject<HTMLElement>, { cast, seed, lines = NO_LINES }: Props, layout: SceneLayout | null, running: boolean): Bubble | null {
  const bubble = useBubble(cast, lines, seed, running && layout !== null)
  useLayoutEffect(() => placeBubble(stage.current!), [stage, bubble, layout])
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
  const scene = useStageLoop(stage, layout, { cast, seed }, { active, reduced })
  const lastPoke = usePokes(stage, scene, layout, active)
  useFloorBand(stage, size.band)
  const bubble = useStageBubble(stage, props, layout, visible && shown)
  const backdrop = sceneArt('backdrop')
  return (
    <>
      <div ref={stage} className="antics-stage" aria-hidden="true" data-antics-paused={String(!active)} data-antics-seed={seed}
        data-antics-roles={cast.map((spec) => spec.role).join(' ')} data-antics-lead={cast.find((spec) => spec.lead)?.role ?? 'none'}
        data-antics-states={cast.map((spec) => spec.state).join(' ')} data-antics-band={size.band}
        data-antics-floor={layout === null ? 'none' : Math.round(layout.floorY)}
        data-antics-last-poke={lastPoke} style={{ backgroundImage: backdrop === undefined ? undefined : `url("${backdrop}")`, ...backdropStyle(size, layout) }}>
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
