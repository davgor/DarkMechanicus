import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import sceneJson from '../assets/antics/scene/scene.json'
import { useMotionPreference, usePageVisible } from '../mascot/motionGuards'
import { spritePlacement, spriteStyle } from '../mascot/sprite'
import { ROLE_SHEETS, sceneArt } from './anticsArt'
import { addDooder, createAntics, stepAntics, type Antics, type DooderSpec } from './engine/behaviors'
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

function createStage(layout: SceneLayout, cast: readonly DooderSpec[], seed: number): Antics {
  const antics = createAntics(layout.scene, seed)
  for (const spec of cast) addDooder(antics, spec)
  return antics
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

/** Draws every dooder from the engine's state and writes the observation surface. */
function draw(stage: HTMLElement, antics: Antics, unit: number, still: boolean): void {
  const { world } = antics
  for (const element of stage.querySelectorAll<HTMLElement>('.antics-actor')) {
    const actor = world.actors.find((item) => item.id === element.dataset.id)
    if (actor === undefined) element.style.display = 'none'
    else drawActor(element, actor, unit, still)
  }
  stage.dataset.anticsActors = String(world.actors.length)
  stage.dataset.anticsStep = String(world.step)
}

/** The engine for this layout and cast, run by one animation loop while `active`, else drawn once (still under reduced motion). */
function useStageLoop(stage: RefObject<HTMLElement>, layout: SceneLayout | null, cast: Props, motion: { active: boolean; reduced: boolean }): void {
  const castKey = JSON.stringify(cast)
  const antics = useMemo(() => layout === null ? null : createStage(layout, cast.cast, cast.seed),
    // The cast is compared by value (`castKey`): a parent's new array with the same dooders keeps the scene playing.
    [layout, castKey])
  const { active, reduced } = motion
  useEffect(() => {
    const element = stage.current!
    if (antics === null || layout === null) return undefined
    if (reduced) {
      for (let index = antics.world.step; index < STILL_STEPS; index++) stepAntics(antics)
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
  }, [stage, antics, layout, active, reduced])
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
      {cast.map((spec) => <div key={spec.id} className="antics-actor" data-id={spec.id} data-role={spec.role} style={{ display: 'none' }} />)}
    </div>
  )
}
