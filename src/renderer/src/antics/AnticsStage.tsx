import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import sceneJson from '../assets/antics/scene/scene.json'
import { useMotionPreference, usePageVisible } from '../mascot/motionGuards'
import { spritePlacement, spriteStyle } from '../mascot/sprite'
import { ROLE_SHEETS, sceneArt } from './anticsArt'
import { addDooder, createAntics, setState, stepAntics, type Antics, type DooderSpec } from './engine/behaviors'
import type { Actor } from './engine/types'
import { advance } from './engine/world'
import { layoutScene, loadSceneMap, type SceneLayout } from './sceneMap'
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

interface Size { width: number; height: number }

interface Props {
  /** The dooders, the lead first (`chatCast`). */
  cast: readonly DooderSpec[]
  seed: number
}

/** A resize lays the scene out again (and restarts it) only once the stage has kept its size this long. */
export const RELAYOUT_MS = 150

/** The stage's size: measured at once on mount, then on the trailing edge of each burst of resizes (a dragged window edge). */
function useStageSize(stage: RefObject<HTMLElement>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  useEffect(() => {
    const element = stage.current!
    const measure = (): void => setSize({ width: element.clientWidth, height: element.clientHeight })
    measure()
    // An environment without the observer (a test DOM) keeps the first measure.
    if (typeof ResizeObserver === 'undefined') return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(measure, RELAYOUT_MS)
    })
    observer.observe(element)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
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
  if (size.width <= 0 || size.height <= 0) return null
  try {
    return layoutScene(MAP, size)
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
}

/** Draws every dooder from the engine's state, one element each in the actor layer, and writes the observation surface. */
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
}

/**
 * The engine for this layout and seed, run by one animation loop while `active`, else drawn once (still under reduced
 * motion). A new layout lays the scene out afresh; a cast change only adds, retasks and sends off dooders.
 */
function useStageLoop(stage: RefObject<HTMLElement>, layout: SceneLayout | null, { cast, seed }: Props, motion: { active: boolean; reduced: boolean }): void {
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
}

export function AnticsStage({ cast, seed }: Props): JSX.Element {
  const stage = useRef<HTMLDivElement>(null)
  const size = useStageSize(stage)
  const shown = useStageShown(stage)
  const visible = usePageVisible()
  const reduced = useMotionPreference()
  const layout = useMemo(() => sceneLayout(size), [size])
  const active = visible && shown && !reduced && layout !== null
  useStageLoop(stage, layout, { cast, seed }, { active, reduced })
  const backdrop = sceneArt('backdrop')
  return (
    <div ref={stage} className="antics-stage" aria-hidden="true" data-antics-paused={String(!active)} data-antics-seed={seed}
      data-antics-roles={cast.map((spec) => spec.role).join(' ')} data-antics-lead={cast.find((spec) => spec.lead)?.role ?? 'none'}
      data-antics-states={cast.map((spec) => spec.state).join(' ')}
      data-antics-last-poke="none" style={{ backgroundImage: backdrop === undefined ? undefined : `url("${backdrop}")` }}>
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
