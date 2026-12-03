/**
 * The Antics simulation: a fixed 30 Hz step over a scene's surfaces. Pure TypeScript (no React, no DOM); all
 * randomness comes from the world's seeded generator, so the same seed and inputs always give the same states.
 */
import { FALL_ACCELERATION } from '../../mascot/motion'
import { buildGraph, findRoute, type PathGraph } from './graph'
import type {
  Actor, AnticsAction, AnticsEvent, AnticsInput, AnticsRole, AnticsScene, FreeAction, Pace, RouteTarget, StationAction,
  SurfacePoint, WalkSurface
} from './types'

export const STEP_MS = 1000 / 30
/** A long frame (a hidden tab, a debugger pause) runs at most this many steps and drops the rest. */
export const MAX_STEPS_PER_ADVANCE = 5
export const MAX_ACTORS = 12
/** A landing's stumble lasts this long plus up to `STUMBLE_JITTER_MS` drawn from the world's generator. */
export const STUMBLE_MS = 480
const STUMBLE_JITTER_MS = 240
/** A jump link's arc height, as the mascot's side jump. */
const JUMP_ARC = 36
/** A poke hops the actor up and a little to one side. */
const POKE_HOP = 260
const POKE_DRIFT = 90
/** A wall keeps this share of a flung actor's sideways speed, reversed. */
const WALL_BOUNCE = 0.5

export interface World {
  scene: AnticsScene
  graph: PathGraph
  actors: Actor[]
  step: number
  /** xorshift32 state; never 0. */
  rng: number
  accumulator: number
  /** Inputs given to `advance` before a step ran; the next step applies them. */
  pending: AnticsInput[]
  /** Events since the last `drainEvents`. */
  events: AnticsEvent[]
}

type WorldSnapshot = Pick<World, 'step' | 'rng' | 'accumulator' | 'actors'>

const NO_EVENTS: readonly AnticsEvent[] = []
const FREE_ACTIONS: Record<FreeAction | 'idle', true> = { wave: true, herd: true, salute: true, idle: true }

export function createWorld(scene: AnticsScene, seed: number): World {
  return { scene, graph: buildGraph(scene), actors: [], step: 0, rng: (seed | 0) || 0x2545f491, accumulator: 0,
    pending: [], events: [] }
}

/** The next draw in [0, 1) from the world's seeded xorshift32 generator. */
export function random(world: World): number {
  let seed = world.rng
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  world.rng = seed | 0
  return (world.rng >>> 0) / 4_294_967_296
}

const findActor = (world: World, id: string): Actor | undefined => world.actors.find((actor) => actor.id === id)

function setAction(actor: Actor, action: AnticsAction): void {
  if (actor.action === action) return
  actor.action = action
  actor.elapsed = 0
}

function clearRoute(actor: Actor): void {
  actor.route = []
  actor.legIndex = 0
  actor.legElapsed = 0
}

/** Where a route target stands: a station's use-point, a door, the herd spot or a point. */
export function targetPoint(world: World, target: RouteTarget): SurfacePoint | undefined {
  const { scene } = world
  if (target.kind === 'herd') return scene.herdSpot
  if (target.kind === 'point') return target.point
  const list: Array<SurfacePoint & { id: string }> = target.kind === 'station' ? scene.stations : scene.doors
  return list.find((item) => item.id === target.id)
}

/** The point a new route starts from: where the actor stands, or where its climb or jump in flight ends. */
function routeStart(actor: Actor): { start: SurfacePoint; keep: Actor['route'] } {
  const leg = actor.route[actor.legIndex]
  if (leg && actor.legElapsed > 0 && (leg.kind === 'climb' || leg.kind === 'jump')) {
    return { start: { surfaceId: leg.surfaceId, x: leg.toX }, keep: [leg] }
  }
  return { start: { surfaceId: actor.surfaceId!, x: actor.x }, keep: [] }
}

/**
 * Sends an actor along the fastest route to a target. False when the target is unknown or cannot be reached. An actor
 * in the air or stumbling keeps the target and sets off once it recovers.
 */
export function routeTo(world: World, id: string, target: RouteTarget, pace: Pace = 'walk'): boolean {
  const actor = findActor(world, id)
  const goal = targetPoint(world, target)
  if (!actor || !goal) return false
  if (actor.surfaceId === null || actor.stumbleMs > 0) {
    actor.target = target
    actor.pace = pace
    return true
  }
  const { start, keep } = routeStart(actor)
  const legs = findRoute(world.graph, start, goal, pace)
  if (!legs) return false
  const legElapsed = keep.length > 0 ? actor.legElapsed : 0
  actor.route = [...keep, ...legs]
  actor.legIndex = 0
  actor.legElapsed = legElapsed
  actor.target = target
  actor.pace = pace
  return true
}

/** True when the actor stands still and may do `action` here: free actions anywhere, station actions at a use-point. */
export function canPerform(world: World, id: string, action: StationAction | FreeAction | 'idle'): boolean {
  const actor = findActor(world, id)
  if (!actor || actor.surfaceId === null || actor.stumbleMs > 0 || actor.route.length > 0) return false
  if (action in FREE_ACTIONS) return true
  return world.scene.stations.some((station) => station.surfaceId === actor.surfaceId &&
    Math.abs(station.x - actor.x) < 0.5 && station.allows.includes(action as StationAction))
}

export function perform(world: World, id: string, action: StationAction | FreeAction | 'idle'): boolean {
  if (!canPerform(world, id, action)) return false
  const actor = findActor(world, id)!
  setAction(actor, action)
  actor.progress = 0
  return true
}

/** Throws an actor at (vx, vy) px/s. It flies under gravity, lands on the first surface below and stumbles. */
export function fling(world: World, id: string, vx: number, vy: number): boolean {
  const actor = findActor(world, id)
  if (!actor) return false
  clearRoute(actor)
  actor.surfaceId = null
  actor.vx = vx
  actor.vy = vy
  actor.stumbleMs = 0
  actor.progress = 0
  if (vx !== 0) actor.facing = vx > 0 ? 'right' : 'left'
  setAction(actor, 'stumble')
  return true
}

/** A small hop to a side the world's generator picks. */
export function poke(world: World, id: string): boolean {
  if (!findActor(world, id)) return false
  return fling(world, id, (random(world) < 0.5 ? -1 : 1) * POKE_DRIFT, -POKE_HOP)
}

function spawn(world: World, input: { id: string; role: AnticsRole; doorId: string }): AnticsEvent | null {
  const door = world.scene.doors.find((item) => item.id === input.doorId)
  const surface = door && world.graph.surfaces.get(door.surfaceId)
  if (!door || !surface) return { kind: 'rejected', id: input.id, reason: 'unknown-door' }
  if (findActor(world, input.id)) return { kind: 'rejected', id: input.id, reason: 'duplicate' }
  if (world.actors.length >= MAX_ACTORS) return { kind: 'rejected', id: input.id, reason: 'full' }
  world.actors.push({ id: input.id, role: input.role, x: door.x, y: surface.y, facing: door.facing, action: 'idle',
    elapsed: 0, progress: 0, surfaceId: surface.id, route: [], legIndex: 0, legElapsed: 0, target: null,
    pace: 'walk', vx: 0, vy: 0, stumbleMs: 0 })
  return null
}

/**
 * Puts an actor down at once on surface `surfaceId`, at `x` clamped onto it (a relaid-out scene carrying a dooder
 * over, `relayAntics`). False for an unknown surface, a known id or a full world.
 */
export function placeActor(world: World, input: { id: string; role: AnticsRole; surfaceId: string; x: number; facing: Actor['facing'] }): boolean {
  const surface = world.graph.surfaces.get(input.surfaceId)
  if (!surface || findActor(world, input.id) || world.actors.length >= MAX_ACTORS) return false
  const x = Math.min(surface.x + surface.width, Math.max(surface.x, input.x))
  world.actors.push({ id: input.id, role: input.role, x, y: surface.y, facing: input.facing, action: 'idle',
    elapsed: 0, progress: 0, surfaceId: surface.id, route: [], legIndex: 0, legElapsed: 0, target: null,
    pace: 'walk', vx: 0, vy: 0, stumbleMs: 0 })
  return true
}

function despawn(world: World, id: string): AnticsEvent | null {
  const index = world.actors.findIndex((actor) => actor.id === id)
  if (index < 0) return { kind: 'rejected', id, reason: 'unknown-actor' }
  world.actors.splice(index, 1)
  return null
}

type ActorCommand = Extract<AnticsInput, { kind: 'perform' | 'fling' | 'poke' }>

function applyCommand(world: World, input: ActorCommand): AnticsEvent | null {
  const done = input.kind === 'perform' ? perform(world, input.id, input.action)
    : input.kind === 'fling' ? fling(world, input.id, input.vx, input.vy) : poke(world, input.id)
  if (done) return null
  return { kind: 'rejected', id: input.id, reason: input.kind === 'perform' ? 'not-allowed' : 'unknown-actor' }
}

function applyInput(world: World, input: AnticsInput): AnticsEvent | null {
  if (input.kind === 'spawn') return spawn(world, input)
  if (input.kind === 'despawn') return despawn(world, input.id)
  if (input.kind !== 'route') return applyCommand(world, input)
  return routeTo(world, input.id, input.target, input.pace)
    ? null : { kind: 'unreachable', id: input.id, target: input.target }
}

/** `atWall`: the feet met this top beyond a wall, so the landing is on the path clamped at the wall. */
interface Crossing { surface: WalkSurface; x: number; atWall: boolean }

interface Point { x: number; y: number }

const crossX = (from: Point, to: Point, y: number): number => from.x + (to.x - from.x) * (y - from.y) / (to.y - from.y)

/**
 * The highest surface top the feet crossed going down this step, and the x where they crossed it: a fast actor whose
 * step starts and ends beyond a platform's ends still lands on it. Each top is crossed where the unclamped path meets
 * its height when that lies inside the scene (0..`width`); only a path that meets it beyond a wall is checked along
 * the path clamped at that wall, which catches a fall into a wall–surface corner.
 */
function firstCrossed(surfaces: WalkSurface[], width: number, from: Point, path: { unclamped: Point; clamped: Point }):
  Crossing | undefined {
  const { unclamped, clamped } = path
  let found: Crossing | undefined
  for (const surface of surfaces) {
    if (surface.y < from.y || surface.y > unclamped.y || (found && surface.y >= found.surface.y)) continue
    const inside = crossX(from, unclamped, surface.y)
    const atWall = inside < 0 || inside > width
    const x = atWall ? crossX(from, clamped, surface.y) : inside
    if (x >= surface.x && x <= surface.x + surface.width) found = { surface, x, atWall }
  }
  return found
}

/** Below the scene with nothing crossed: the nearest point of the lowest surface. */
function catchFall(world: World, actor: Actor): WalkSurface {
  const lowest = world.scene.surfaces.reduce((low, surface) => surface.y > low.y ? surface : low)
  actor.x = Math.min(lowest.x + lowest.width, Math.max(lowest.x, actor.x))
  return lowest
}

function land(world: World, actor: Actor, surface: WalkSurface): void {
  actor.y = surface.y
  actor.surfaceId = surface.id
  actor.vx = 0
  actor.vy = 0
  actor.stumbleMs = STUMBLE_MS + random(world) * STUMBLE_JITTER_MS
  actor.progress = 0
  actor.elapsed = 0
  world.events.push({ kind: 'landed', id: actor.id, surfaceId: surface.id })
}

function bounceOffWalls(world: World, actor: Actor): void {
  const { width } = world.scene
  if (actor.x >= 0 && actor.x <= width) return
  actor.x = actor.x < 0 ? 0 : width
  actor.vx = -actor.vx * WALL_BOUNCE
  if (actor.vx !== 0) actor.facing = actor.vx > 0 ? 'right' : 'left'
}

function fly(world: World, actor: Actor): void {
  const dt = STEP_MS / 1000
  const from = { x: actor.x, y: actor.y }
  actor.vy += FALL_ACCELERATION * dt
  actor.x += actor.vx * dt
  actor.y += actor.vy * dt
  const unclamped = { x: actor.x, y: actor.y }
  const facing = actor.facing
  bounceOffWalls(world, actor)
  const crossing = actor.vy > 0
    ? firstCrossed(world.scene.surfaces, world.scene.width, from, { unclamped, clamped: actor }) : undefined
  if (crossing) {
    // Landing before the feet reach the wall: the bounce never happened, so neither did its turn.
    if (!crossing.atWall) actor.facing = facing
    actor.x = crossing.x
    land(world, actor, crossing.surface)
    return
  }
  if (actor.y > world.scene.height) land(world, actor, catchFall(world, actor))
}

function recover(world: World, actor: Actor): void {
  actor.stumbleMs -= STEP_MS
  actor.progress = Math.min(1, actor.elapsed / (actor.elapsed + Math.max(0, actor.stumbleMs)))
  if (actor.stumbleMs > 0) return
  actor.stumbleMs = 0
  setAction(actor, 'idle')
  actor.progress = 0
  world.events.push({ kind: 'recovered', id: actor.id })
  const target = actor.target
  if (target && !routeTo(world, actor.id, target, actor.pace)) {
    actor.target = null
    world.events.push({ kind: 'unreachable', id: actor.id, target })
  }
}

/** Spends one step's time on the route's legs; a finished leg's leftover time carries into the next. */
function walkLegs(actor: Actor): void {
  let remaining = STEP_MS
  while (remaining > 0 && actor.legIndex < actor.route.length) {
    const leg = actor.route[actor.legIndex]!
    const rest = leg.durationMs - actor.legElapsed
    if (remaining < rest) {
      actor.legElapsed += remaining
      return
    }
    remaining -= rest
    actor.surfaceId = leg.surfaceId
    actor.legIndex++
    actor.legElapsed = 0
  }
}

function poseOnLeg(actor: Actor): void {
  const leg = actor.route[actor.legIndex]!
  const t = actor.legElapsed / leg.durationMs
  actor.x = leg.fromX + (leg.toX - leg.fromX) * t
  actor.y = leg.fromY + (leg.toY - leg.fromY) * t - (leg.kind === 'jump' ? 4 * JUMP_ARC * t * (1 - t) : 0)
  if (leg.toX !== leg.fromX && leg.kind !== 'climb') actor.facing = leg.toX > leg.fromX ? 'right' : 'left'
  setAction(actor, leg.kind)
  actor.progress = t
}

function arrive(world: World, actor: Actor, target: RouteTarget): void {
  const last = actor.route[actor.route.length - 1]
  if (last) {
    actor.x = last.toX
    actor.y = last.toY
  }
  clearRoute(actor)
  actor.target = null
  const station = target.kind === 'station' ? world.scene.stations.find((item) => item.id === target.id) : undefined
  if (station) actor.facing = station.facing
  setAction(actor, 'idle')
  actor.progress = 0
  world.events.push({ kind: 'arrived', id: actor.id, target })
}

function follow(world: World, actor: Actor): void {
  walkLegs(actor)
  if (actor.legIndex < actor.route.length) poseOnLeg(actor)
  else if (actor.target) arrive(world, actor, actor.target)
}

function updateActor(world: World, actor: Actor): void {
  actor.elapsed += STEP_MS
  if (actor.surfaceId === null) fly(world, actor)
  else if (actor.stumbleMs > 0) recover(world, actor)
  else if (actor.target) follow(world, actor)
}

/** Runs one fixed step: queued inputs, then `inputs`, in order, then every actor. */
export function step(world: World, inputs: readonly AnticsInput[] = []): void {
  const queued = world.pending
  if (queued.length > 0) world.pending = []
  for (const input of queued) pushEvent(world, applyInput(world, input))
  for (const input of inputs) pushEvent(world, applyInput(world, input))
  for (const actor of world.actors) updateActor(world, actor)
  world.step++
}

function pushEvent(world: World, event: AnticsEvent | null): void {
  if (event) world.events.push(event)
}

/**
 * Adds real elapsed time and runs the whole steps it covers, at most `MAX_STEPS_PER_ADVANCE`; the fraction of a step
 * left over carries to the next call. `inputs` apply at the next step that runs. Returns the steps run: a frame with
 * none has nothing new to draw. `run` is the step itself: the world's own by default, or the behaviours'
 * (`stepAntics`), which steps the world and then lets every dooder decide.
 */
export function advance(world: World, elapsedMs: number, inputs: readonly AnticsInput[] = [],
  run: (world: World) => void = step): number {
  if (inputs.length > 0) world.pending.push(...inputs)
  world.accumulator += Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0
  const steps = Math.min(MAX_STEPS_PER_ADVANCE, Math.floor(world.accumulator / STEP_MS))
  for (let i = 0; i < steps; i++) run(world)
  world.accumulator -= steps * STEP_MS
  if (world.accumulator >= STEP_MS) world.accumulator %= STEP_MS
  return steps
}

/** Milliseconds since the previous call, read from an injectable clock so tests and captures never use wall time. */
export function frameClock(now: () => number): () => number {
  let last: number | null = null
  return () => {
    const time = now()
    const elapsed = last === null ? 0 : time - last
    last = time
    return elapsed
  }
}

/** The events since the previous drain, oldest first. */
export function drainEvents(world: World): readonly AnticsEvent[] {
  if (world.events.length === 0) return NO_EVENTS
  const events = world.events
  world.events = []
  return events
}

/** A deep, plain copy of the simulation state, for determinism checks and captures. */
export function snapshot(world: World): WorldSnapshot {
  return JSON.parse(JSON.stringify({ step: world.step, rng: world.rng, accumulator: world.accumulator,
    actors: world.actors })) as WorldSnapshot
}
