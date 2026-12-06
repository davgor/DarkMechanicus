/**
 * Dooder behaviours over the Antics world. Each dooder has a target state set from outside (its agent's live activity)
 * and acts it out on the scene; the lead (the Magos, the Lexmechanic or the Techmarine of its own repair chat) herds the
 * gremlin horde back to work. Pure TypeScript; every random choice draws from the world's seeded generator, so the same
 * seed, dooders and states always give the same scene.
 */
import { findRoute } from './graph'
import type {
  Actor, AnticsInput, AnticsRole, AnticsScene, Pace, RouteTarget, StationAction, SurfacePoint, WalkSurface
} from './types'
import { createWorld, fling, perform, placeActor, random, routeTo, step, STEP_MS, targetPoint, type World } from './world'

/** What a dooder's agent is doing; the chat sets it (`DooderSpec['state']`), the dooder acts it out. */
type DooderState = 'arrive' | 'working' | 'waiting' | 'failed' | 'idle' | 'leave' | 'repairing' | 'fixed'

/** Roles that may lead a scene. Worker and reviewer chats have no lead, so nobody herds there. */
const LEAD_ROLES: Partial<Record<AnticsRole, true>> = { magos: true, lexmechanic: true, artis: true, techmarine: true }
/** The station actions a role works at, best first; a role falls back to a later action when no station offers one. */
const WORK_ACTIONS: Record<AnticsRole, StationAction[]> = {
  acolyte: ['type'], inquisitor: ['inspect', 'type'], servitor: ['carry', 'type'], techmarine: ['repair', 'type'],
  magos: ['type'], lexmechanic: ['type'],
  artis: []
}
/** The lead herds only while it is about its own business. */
const HERDING_STATES: Partial<Record<DooderState, true>> = { working: true, idle: true, repairing: true }

/** A work slot at a station lasts this long plus up to the jitter; a carry is one pick-up or drop. */
const WORK_MS = 3000
const WORK_JITTER_MS = 5000
const CARRY_MS = 1400
/** After a work slot a gremlin wanders off with this chance. */
const DETOUR_CHANCE = 0.45
/** How long a detour or a lead's potter lingers at its spot. */
const LINGER_MS = 1000
const LINGER_JITTER_MS = 2000
/** A herded dooder runs back and makes no detour for this long. */
const HERDED_GRACE_MS = 8000
/** The lead's herd clip; it herds a dooder within this distance on the same surface, from this gap. */
const HERD_MS = 1000
const HERD_RANGE = 90
const HERD_GAP = 48
/** The lead leaves a dooder it cannot reach alone for this long. */
const UNREACHABLE_SKIP_MS = 3000
/** A dooder with nowhere to go tries again after this long. */
const RETRY_MS = 1000
/** A failed dooder stays down this long after its stumble before it leaves. */
const DOWN_MS = 900
/** One salute. */
const SALUTE_MS = 1200
/** Dooders beside the lead stand this far from it, each further pair one slot further out. */
const BESIDE_GAP = 56
const BESIDE_SLOT = 40
/**
 * A dooder heading beside the lead counts as there within `REGROUP` of its spot; standing there, it follows only once
 * the spot is `STAY` away, so a lead pottering nearby does not tug it to and fro.
 */
const REGROUP = 40
const STAY = 80
/** The Techmarine salutes only once it stands this close to its spot beside the lead. */
const SALUTE_REACH = 4
/** The Techmarine stands at ease this far behind a cogitator's use-point. */
const AT_EASE_GAP = 44
/** A dooder walks this far plus up to the spread into the scene from its door; some run, gremlins sometimes hop. */
const ENTRY_MIN = 100
const ENTRY_SPREAD = 160
const RUN_CHANCE = 0.3
const HOP_CHANCE = 0.2
const HOP_VX = 200
const HOP_VY = -320
/** Detour and potter spots keep this far inside a surface's ends. */
const EDGE = 8
/** A station or door counts as reached within this distance (the world's own arrival tolerance). */
const ARRIVED = 0.5
/** A crowding gremlin stands this far plus up to the spread beside a busy station. */
const CROWD_GAP = 24
const CROWD_SPREAD = 16

/**
 * `start`: choose what to do next. `go`: heading to the claimed station. `work`: at it. `errand`: heading to `errand`
 * (a detour, a potter or a spot to stand at). `linger`: at it. `queue`: nothing free, retrying. `down`/`rest`: a failed
 * dooder's fall and pause. `salute`: the Techmarine's one salute. `herd-go`/`herding`: the lead after a stray. `gone`:
 * leaving the scene.
 */
type Phase = 'start' | 'go' | 'work' | 'errand' | 'linger' | 'queue' | 'down' | 'rest' | 'salute' | 'herd-go' |
  'herding' | 'gone'

interface Mind {
  id: string
  role: AnticsRole
  lead: boolean
  state: DooderState
  phase: Phase
  /** Milliseconds left in a timed phase. */
  timerMs: number
  /** The station this dooder holds; no other dooder takes it. */
  stationId: string | null
  /** The station it works at, kept through detours so the lead can tell how far it strayed. */
  homeId: string | null
  /** A Servitor's other carry station. */
  carryToId: string | null
  /** Where the current errand ends. */
  errand: RouteTarget | null
  pace: Pace
  /** Milliseconds of the herded grace (no detours) left. */
  graceMs: number
  /** The `fixed` salute is played once. */
  saluted: boolean
  /** Strays the lead cannot reach, with the step it tries them again. */
  skipUntil: Map<string, number>
  /** The step the spawn was queued at; the mind is dropped when its actor is gone after it. */
  queuedAt: number
}

export interface Antics {
  world: World
  minds: Mind[]
}

export interface DooderSpec {
  id: string
  role: AnticsRole
  state: DooderState
  /** The scene's lead: a Magos, Lexmechanic or Techmarine, at most one. */
  lead?: boolean
  /** Where it comes in; one the world's generator picks when omitted. */
  doorId?: string
}

type Errand = 'there' | 'moving' | 'unreachable'

export function createAntics(scene: AnticsScene, seed: number): Antics {
  return { world: createWorld(scene, seed), minds: [] }
}

/** Brings a dooder in through a door at the next step. False for a known id or door, or a lead that cannot lead. */
export function addDooder(antics: Antics, spec: DooderSpec): boolean {
  const { world } = antics
  if (antics.minds.some((mind) => mind.id === spec.id)) return false
  if (spec.lead && (!LEAD_ROLES[spec.role] || antics.minds.some((mind) => mind.lead))) return false
  const { doors } = world.scene
  const doorId = spec.doorId ?? doors[Math.floor(random(world) * doors.length)]?.id
  if (!doors.some((door) => door.id === doorId)) return false
  world.pending.push({ kind: 'spawn', id: spec.id, role: spec.role, doorId: doorId! })
  antics.minds.push({ id: spec.id, role: spec.role, lead: spec.lead === true, state: spec.state, phase: 'start',
    timerMs: 0, stationId: null, homeId: null, carryToId: null, errand: null, pace: 'walk', graceMs: 0,
    saluted: false, skipUntil: new Map(), queuedAt: world.step })
  return true
}

/** Sets a dooder's target state; it drops what it was doing and acts the new state out. False for an unknown id. */
export function setState(antics: Antics, id: string, state: DooderState): boolean {
  const mind = antics.minds.find((item) => item.id === id)
  if (!mind) return false
  if (mind.state === state) return true
  mind.state = state
  mind.phase = 'start'
  mind.stationId = null
  mind.carryToId = null
  mind.errand = null
  mind.saluted = false
  return true
}

/** What a carried dooder has already done in its state: on its way out, saluted (fixed), stumbled (failed). */
interface CarriedFlags { leaving: boolean; saluted: boolean; stumbled: boolean }

/** The phase a carried dooder resumes in: out the door, resting after its stumble, or starting its state afresh. */
function carriedPhase({ leaving, stumbled }: CarriedFlags): Phase {
  if (leaving) return 'errand'
  return stumbled ? 'rest' : 'start'
}

/**
 * Carries a dooder over from an earlier layout of the scene (a relayout the stage could not just shift): it stands at
 * once at `at` (x clamped onto that surface) and acts out `spec.state` from there, keeping what it already did once in
 * that state (`carriedFlagsOf`): a leaver heads straight for a door, a fixed Techmarine that saluted never salutes
 * again, and a failed dooder past its stumble only rests and leaves. False for a known id, a lead that cannot lead,
 * or no room.
 */
export function carryDooder(antics: Antics, spec: DooderSpec, at: { surfaceId: string; x: number; facing: Actor['facing'] },
  flags: CarriedFlags = { leaving: false, saluted: false, stumbled: false }): boolean {
  const { world } = antics
  if (antics.minds.some((mind) => mind.id === spec.id)) return false
  if (spec.lead && (!LEAD_ROLES[spec.role] || antics.minds.some((mind) => mind.lead))) return false
  if (!placeActor(world, { id: spec.id, role: spec.role, ...at })) return false
  antics.minds.push({ id: spec.id, role: spec.role, lead: spec.lead === true, state: spec.state, phase: carriedPhase(flags),
    timerMs: 0, stationId: null, homeId: null, carryToId: null, errand: null, pace: 'walk', graceMs: 0,
    saluted: flags.saluted, skipUntil: new Map(), queuedAt: world.step })
  return true
}

/** What dooder `id` already did in its state, for `carryDooder`: leaving (or failed past its rest), saluted, stumbled. */
export function carriedFlagsOf(antics: Antics, id: string): CarriedFlags {
  const mind = antics.minds.find((item) => item.id === id)
  if (mind === undefined) return { leaving: false, saluted: false, stumbled: false }
  const failedOut = mind.state === 'failed' && (mind.phase === 'errand' || mind.phase === 'gone')
  return { leaving: mind.state === 'leave' || failedOut, saluted: mind.saluted, stumbled: mind.state === 'failed' && mind.phase !== 'start' }
}

/** The dooders' specs as the engine holds them (role, state, lead), in order. */
export function dooderSpecs(antics: Antics): DooderSpec[] {
  return antics.minds.filter((mind) => mind.phase !== 'gone').map((mind) => ({ id: mind.id, role: mind.role, state: mind.state, lead: mind.lead }))
}

/**
 * Runs one fixed step: the world applies `inputs` (pokes, flings) and moves, then every dooder decides, so a dooder that
 * arrives this step already shows what it does there when the step is drawn.
 */
export function stepAntics(antics: Antics, inputs: readonly AnticsInput[] = []): void {
  step(antics.world, inputs)
  think(antics)
}

const actorOf = (world: World, id: string): Actor | undefined => world.actors.find((actor) => actor.id === id)

/** The surface a point, a station, a door or a grounded actor stands on. */
function surfaceOf(world: World, at: { surfaceId: string | null }): WalkSurface {
  return world.graph.surfaces.get(at.surfaceId!)!
}

/** `x` kept `EDGE` inside the surface's ends. */
function onto(surface: WalkSurface, x: number): number {
  return Math.min(surface.x + surface.width - EDGE, Math.max(surface.x + EDGE, x))
}

function sameTarget(left: RouteTarget, right: RouteTarget, slack: number): boolean {
  if (left.kind === 'point' && right.kind === 'point') {
    return left.point.surfaceId === right.point.surfaceId && Math.abs(left.point.x - right.point.x) <= slack
  }
  if (left.kind === 'herd' || right.kind === 'herd') return left.kind === right.kind
  return left.kind === right.kind && left.kind !== 'point' && right.kind !== 'point' && left.id === right.id
}

/** True when the actor stands still within `slack` of the point. */
function standsAt(actor: Actor, point: { surfaceId: string | null; x: number }, slack: number): boolean {
  return actor.route.length === 0 && actor.surfaceId === point.surfaceId && Math.abs(actor.x - point.x) < slack
}

/**
 * Heads for `target` unless already there or on the way. With a `slack` (for point targets), a point within it counts
 * as there, and a route already ending within it of the point is kept.
 */
function go(world: World, actor: Actor, target: RouteTarget, options: { pace?: Pace; slack?: number } = {}): Errand {
  const point = targetPoint(world, target)
  if (!point) return 'unreachable'
  const slack = options.slack ?? ARRIVED
  if (actor.route.length > 0 && actor.target && sameTarget(actor.target, target, slack)) return 'moving'
  if (standsAt(actor, point, slack)) return 'there'
  return routeTo(world, actor.id, target, options.pace ?? 'walk') ? 'moving' : 'unreachable'
}

function show(world: World, actor: Actor, action: StationAction | 'wave' | 'herd' | 'salute' | 'idle'): void {
  if (actor.action !== action) perform(world, actor.id, action)
}

function faceTowards(actor: Actor, x: number): void {
  if (x !== actor.x) actor.facing = x > actor.x ? 'right' : 'left'
}

function linger(world: World, mind: Mind): void {
  mind.phase = 'linger'
  mind.timerMs = LINGER_MS + random(world) * LINGER_JITTER_MS
}

function think(antics: Antics): void {
  const { world } = antics
  antics.minds = antics.minds.filter((mind) => actorOf(world, mind.id) || world.step <= mind.queuedAt)
  for (const mind of antics.minds) {
    const actor = actorOf(world, mind.id)
    if (!actor || mind.phase === 'gone') continue
    mind.timerMs -= STEP_MS
    mind.graceMs = Math.max(0, mind.graceMs - STEP_MS)
    // In the air or stumbling, the world has the actor; it carries on once it stands again.
    if (actor.surfaceId === null || actor.stumbleMs > 0) continue
    if (mind.lead && herds(antics, mind, actor)) continue
    behave(antics, mind, actor)
  }
}

type Behaviour = (antics: Antics, mind: Mind, actor: Actor) => void

/** What each state does; the lead potters about instead of working or idling. */
const BEHAVIOURS: Record<DooderState, Behaviour> = {
  arrive: (antics, mind, actor) => arrive(antics.world, mind, actor),
  working: (antics, mind, actor) => mind.lead ? potter(antics.world, mind, actor) : work(antics, mind, actor),
  repairing: work,
  waiting: waitForLead,
  fixed,
  failed: (antics, mind, actor) => fail(antics.world, mind, actor),
  leave: (antics, mind, actor) => leave(antics.world, mind, actor),
  idle: (antics, mind, actor) => mind.lead ? potter(antics.world, mind, actor) : standAside(antics.world, mind, actor)
}

function behave(antics: Antics, mind: Mind, actor: Actor): void {
  BEHAVIOURS[mind.state](antics, mind, actor)
}

function idle(world: World, actor: Actor): void {
  if (actor.route.length === 0) show(world, actor, 'idle')
}

/** `idle`: a dooder left on a station's use-point steps to one side of it, freeing it for others, and stands there. */
function standAside(world: World, mind: Mind, actor: Actor): void {
  if (!mind.errand) {
    const station = world.scene.stations.find((item) => standsAt(actor, item, ARRIVED))
    if (station) mind.errand = { kind: 'point', point: besideStation(world, station) }
  }
  if (mind.errand && go(world, actor, mind.errand) === 'moving') return
  idle(world, actor)
}

/** Walks (or runs, or hops) in from its door and stands there. */
function arrive(world: World, mind: Mind, actor: Actor): void {
  if (mind.phase === 'start') {
    const doors = world.scene.doors.filter((item) => item.surfaceId === actor.surfaceId)
    const door = doors.reduce((near, item) => Math.abs(item.x - actor.x) < Math.abs(near.x - actor.x) ? item : near,
      doors[0] ?? world.scene.doors[0]!)
    const inward = door.facing === 'right' ? 1 : -1
    const x = onto(surfaceOf(world, door), door.x + inward * (ENTRY_MIN + random(world) * ENTRY_SPREAD))
    mind.errand = { kind: 'point', point: { surfaceId: door.surfaceId, x } }
    mind.pace = random(world) < RUN_CHANCE ? 'run' : 'walk'
    mind.phase = 'errand'
    if (mind.role !== 'techmarine' && random(world) < HOP_CHANCE) {
      fling(world, actor.id, inward * HOP_VX, HOP_VY)
      return
    }
  }
  if (mind.phase !== 'errand') return idle(world, actor)
  if (go(world, actor, mind.errand!, { pace: mind.pace }) !== 'moving') mind.phase = 'linger'
}

const stationById = (world: World, id: string) => world.scene.stations.find((station) => station.id === id)!

const heldByOther = (antics: Antics, mind: Mind, stationId: string): boolean =>
  antics.minds.some((other) => other !== mind && other.stationId === stationId)

/** The role's best action the station allows, or undefined. */
function actionAt(mind: Mind, stationId: string, world: World): StationAction | undefined {
  const allows = stationById(world, stationId).allows
  return (mind.state === 'repairing' ? ['repair' as const] : WORK_ACTIONS[mind.role])
    .find((action) => allows.includes(action))
}

/**
 * Claims a station offering the role's best available action: a free floor station first, then the nearest. A Servitor
 * takes a carry station only when a second, reachable one is free to carry to.
 */
function claimStation(antics: Antics, mind: Mind, actor: Actor): boolean {
  const { world } = antics
  const actions = mind.state === 'repairing' ? ['repair' as const] : WORK_ACTIONS[mind.role]
  const free = world.scene.stations.filter((station) => !heldByOther(antics, mind, station.id))
  const rank = (stationId: string) => actions.indexOf(actionAt(mind, stationId, world)!)
  // A free floor station before a platform one for the same action, so dooders work in sight in the floor band.
  const tier = (station: SurfacePoint) => surfaceOf(world, station).kind === 'floor' ? 0 : 1
  const distance = (point: SurfacePoint) => Math.abs(point.x - actor.x) + Math.abs(surfaceOf(world, point).y - actor.y)
  const candidates = free.filter((station) => actionAt(mind, station.id, world))
    .sort((left, right) => rank(left.id) - rank(right.id) || tier(left) - tier(right) || distance(left) - distance(right))
  for (const station of candidates) {
    const carryTo = actionAt(mind, station.id, world) === 'carry'
      ? candidates.find((other) => other !== station && actionAt(mind, other.id, world) === 'carry' &&
        findRoute(world.graph, station, other, 'walk'))
      : undefined
    if (actionAt(mind, station.id, world) === 'carry' && !carryTo) continue
    if (go(world, actor, { kind: 'station', id: station.id }, { pace: mind.pace }) === 'unreachable') continue
    mind.stationId = station.id
    mind.homeId = station.id
    mind.carryToId = carryTo?.id ?? null
    mind.phase = 'go'
    return true
  }
  return false
}

const mayDetour = (mind: Mind): boolean =>
  mind.state === 'working' && mind.role !== 'techmarine' && !mind.lead && mind.graceMs <= 0

const pick = <T>(world: World, list: readonly T[]): T | undefined => list[Math.floor(random(world) * list.length)]

/** A spot a little to one side of a station's use-point. */
function besideStation(world: World, station: SurfacePoint): SurfacePoint {
  const side = random(world) < 0.5 ? -1 : 1
  return { surfaceId: station.surfaceId,
    x: onto(surfaceOf(world, station), station.x + side * (CROWD_GAP + random(world) * CROWD_SPREAD)) }
}

function wanderSpot(world: World, here: WalkSurface): SurfacePoint {
  return { surfaceId: here.id, x: onto(here, here.x + random(world) * here.width) }
}

/** The top of a ladder, when it leads off the current surface. */
function ladderTop(antics: Antics, here: WalkSurface): SurfacePoint | undefined {
  const { scene } = antics.world
  const ladder = pick(antics.world, scene.ladders)
  if (!ladder) return undefined
  const top = scene.surfaces.find((surface) => Math.abs(surface.y - ladder.top) < 1 &&
    ladder.x >= surface.x && ladder.x <= surface.x + surface.width)
  return top && top.id !== here.id ? { surfaceId: top.id, x: ladder.x } : undefined
}

/** The far end of a jump link. */
function jumpEnd(antics: Antics, here: WalkSurface): SurfacePoint | undefined {
  const jump = pick(antics.world, antics.world.scene.jumps)
  return jump && (jump.a.surfaceId === here.id ? jump.b : jump.a)
}

/** Beside a cogitator someone is working at (any station when nobody is). */
function crowdSpot(antics: Antics): SurfacePoint | undefined {
  const { stations } = antics.world.scene
  const busy = stations.filter((station) => antics.minds.some((mind) => mind.stationId === station.id))
  const station = pick(antics.world, busy.length > 0 ? busy : stations)
  return station && besideStation(antics.world, station)
}

const DETOURS: Array<(antics: Antics, here: WalkSurface) => SurfacePoint | undefined> = [ladderTop, jumpEnd, crowdSpot]

/** A gremlin errand: climb a ladder, jump to a platform, crowd a cogitator or wander its surface. */
function detourTarget(antics: Antics, actor: Actor): SurfacePoint {
  const here = surfaceOf(antics.world, actor)
  const detour = DETOURS[Math.floor(random(antics.world) * (DETOURS.length + 1))]
  return detour?.(antics, here) ?? wanderSpot(antics.world, here)
}

function startDetour(antics: Antics, mind: Mind, actor: Actor): void {
  const { world } = antics
  mind.stationId = null
  mind.pace = random(world) < RUN_CHANCE ? 'run' : 'walk'
  mind.errand = { kind: 'point', point: detourTarget(antics, actor) }
  mind.phase = 'errand'
  if (go(world, actor, mind.errand, { pace: mind.pace }) !== 'unreachable') return
  mind.errand = { kind: 'point', point: wanderSpot(world, surfaceOf(world, actor)) }
  go(world, actor, mind.errand, { pace: mind.pace })
}

function startWork(antics: Antics, mind: Mind, actor: Actor): void {
  const { world } = antics
  const station = stationById(world, mind.stationId!)
  const action = actionAt(mind, station.id, world)!
  actor.facing = station.facing
  show(world, actor, action)
  mind.phase = 'work'
  mind.pace = 'walk'
  mind.timerMs = mind.state === 'repairing' ? Infinity
    : action === 'carry' ? CARRY_MS : WORK_MS + random(world) * WORK_JITTER_MS
}

/** A work slot ended: carry to the other end, wander off, or keep at it. */
function endSlot(antics: Antics, mind: Mind, actor: Actor): void {
  const { world } = antics
  if (mayDetour(mind) && random(world) < DETOUR_CHANCE) return startDetour(antics, mind, actor)
  const other = mind.carryToId
  if (!other) {
    mind.timerMs = WORK_MS + random(world) * WORK_JITTER_MS
    return
  }
  if (heldByOther(antics, mind, other)) {
    mind.timerMs = RETRY_MS
    return
  }
  mind.carryToId = mind.stationId
  mind.stationId = other
  mind.homeId = other
  mind.phase = 'go'
  if (go(world, actor, { kind: 'station', id: other }) === 'unreachable') mind.phase = 'start'
}

/** Nothing claimed: take a free station, or, with none, a gremlin wanders off or crowds one and the rest wait a turn. */
function seekStation(antics: Antics, mind: Mind, actor: Actor): void {
  mind.stationId = null
  if (claimStation(antics, mind, actor)) return
  if (mayDetour(mind) && random(antics.world) < 0.5) return startDetour(antics, mind, actor)
  mind.phase = 'queue'
  mind.timerMs = RETRY_MS
}

function toStation(antics: Antics, mind: Mind, actor: Actor): void {
  const errand = go(antics.world, actor, { kind: 'station', id: mind.stationId! }, { pace: mind.pace })
  if (errand === 'there') startWork(antics, mind, actor)
  else if (errand === 'unreachable') mind.phase = 'start'
}

/** At work; knocked off its station (a poke, a fling), it heads back. */
function atWork(antics: Antics, mind: Mind, actor: Actor): void {
  if (go(antics.world, actor, { kind: 'station', id: mind.stationId! }) !== 'there') mind.phase = 'go'
  else if (mind.timerMs <= 0) endSlot(antics, mind, actor)
}

/** `working` and `repairing`: get to a free station of the right kind and work there, with gremlin detours. */
function work(antics: Antics, mind: Mind, actor: Actor): void {
  const { world } = antics
  if (mind.phase === 'go') return toStation(antics, mind, actor)
  if (mind.phase === 'work') return atWork(antics, mind, actor)
  if (mind.phase === 'errand') {
    if (go(world, actor, mind.errand!, { pace: mind.pace }) !== 'moving') linger(world, mind)
    return
  }
  if (mind.phase !== 'linger' && mind.phase !== 'queue') return seekStation(antics, mind, actor)
  idle(world, actor)
  if (mind.timerMs <= 0) mind.phase = 'start'
}

/** The lead with nobody to herd potters from cogitator to cogitator. */
function potter(world: World, mind: Mind, actor: Actor): void {
  if (mind.phase === 'errand') {
    if (go(world, actor, mind.errand!) !== 'moving') linger(world, mind)
    return
  }
  if (mind.phase === 'linger' && mind.timerMs > 0) return idle(world, actor)
  const station = pick(world, world.scene.stations)
  if (!station) return idle(world, actor)
  mind.errand = { kind: 'point', point: besideStation(world, station) }
  mind.phase = 'errand'
  if (go(world, actor, mind.errand) === 'unreachable') {
    mind.phase = 'linger'
    mind.timerMs = RETRY_MS
  }
}

/**
 * Where a dooder stands beside the lead, and the lead's x to face: one side and then the other, each further pair a slot
 * further out. The herd spot when the scene has no other lead; null while the lead is in the air.
 */
function besideLead(antics: Antics, mind: Mind): { point: SurfacePoint; faceX: number } | null {
  const { world } = antics
  const leadMind = antics.minds.find((other) => other.lead && other !== mind)
  const lead = leadMind && actorOf(world, leadMind.id)
  if (!lead) return { point: world.scene.herdSpot, faceX: world.scene.herdSpot.x }
  if (lead.surfaceId === null) return null
  const beside = antics.minds.filter((other) => !other.lead && (other.state === 'waiting' || other.state === 'fixed'))
  const slot = Math.max(0, beside.indexOf(mind))
  const surface = surfaceOf(world, lead)
  const side = slot % 2 === 0 ? -1 : 1
  const gap = BESIDE_GAP + Math.floor(slot / 2) * BESIDE_SLOT
  let x = onto(surface, lead.x + side * gap)
  if (Math.abs(x - lead.x) < BESIDE_GAP / 2) x = onto(surface, lead.x - side * gap)
  return { point: { surfaceId: surface.id, x }, faceX: lead.x }
}

/**
 * Heads beside the lead; true once it stands within `reach` of its spot (or cannot get there), facing the lead. A dooder
 * already standing within `reach` stays put, so a lead pottering nearby does not tug it to and fro.
 */
function reachLead(antics: Antics, mind: Mind, actor: Actor, reach = STAY): boolean {
  const spot = besideLead(antics, mind)
  if (!spot) return false
  const errand = standsAt(actor, spot.point, reach) ? 'there'
    : go(antics.world, actor, { kind: 'point', point: spot.point }, { slack: Math.min(REGROUP, reach) })
  if (errand === 'moving') return false
  faceTowards(actor, spot.faceX)
  return true
}

/** `waiting`: beside the lead, waving for its approval until the state changes. Stranded, it waves from where it is. */
function waitForLead(antics: Antics, mind: Mind, actor: Actor): void {
  if (reachLead(antics, mind, actor)) show(antics.world, actor, 'wave')
}

/** `fixed`: one salute beside the lead, then at ease by the cogitator it repaired. */
function fixed(antics: Antics, mind: Mind, actor: Actor): void {
  const { world } = antics
  if (mind.phase === 'salute') {
    if (mind.timerMs <= 0) mind.phase = 'errand'
    return
  }
  if (!mind.saluted) {
    if (!reachLead(antics, mind, actor, SALUTE_REACH)) return
    show(world, actor, 'salute')
    mind.saluted = true
    mind.phase = 'salute'
    mind.timerMs = SALUTE_MS
    return
  }
  const station = (mind.homeId && stationById(world, mind.homeId)) ||
    world.scene.stations.find((item) => item.allows.includes('repair'))
  if (!station) return idle(world, actor)
  const behind = station.facing === 'right' ? -AT_EASE_GAP : AT_EASE_GAP
  const point = { surfaceId: station.surfaceId, x: onto(surfaceOf(world, station), station.x + behind) }
  if (go(world, actor, { kind: 'point', point }) === 'moving') return
  actor.facing = station.facing
  idle(world, actor)
}

/** `failed`: a stumble where it stands, a moment down, then out through the nearest door. */
function fail(world: World, mind: Mind, actor: Actor): void {
  if (mind.phase === 'start') {
    fling(world, actor.id, 0, 0)
    mind.phase = 'down'
  } else if (mind.phase === 'down') {
    mind.phase = 'rest'
    mind.timerMs = DOWN_MS
  } else if (mind.phase !== 'rest' || mind.timerMs <= 0) {
    mind.phase = 'errand'
    leave(world, mind, actor)
  }
}

/** `leave`: out through the nearest door it can reach, and gone; a dooder stranded out of reach just goes. */
function leave(world: World, mind: Mind, actor: Actor): void {
  if (mind.errand?.kind === 'door') {
    const errand = go(world, actor, mind.errand, { pace: mind.pace })
    if (errand === 'moving') return
    // Flung off its way out where that door is out of reach: look for another.
    if (errand === 'unreachable') mind.errand = null
  }
  if (mind.errand?.kind !== 'door') {
    const cost = (door: SurfacePoint) => Math.abs(door.x - actor.x) + Math.abs(surfaceOf(world, door).y - actor.y)
    const doors = [...world.scene.doors].sort((left, right) => cost(left) - cost(right))
    for (const door of doors) {
      const target = { kind: 'door' as const, id: door.id }
      const errand = go(world, actor, target, { pace: mind.pace })
      if (errand === 'unreachable') continue
      mind.errand = target
      if (errand === 'moving') return
      break
    }
  }
  world.pending.push({ kind: 'despawn', id: actor.id })
  mind.phase = 'gone'
}

/**
 * Off-task score: how far a detouring dooder is, or is heading, from its station; 0 while on task. Scoring the detour's
 * end too lets the lead go after the gremlin heading furthest away, not the one that strayed first.
 */
function offTask(antics: Antics, mind: Mind): number {
  if (mind.lead || mind.state !== 'working' || (mind.phase !== 'errand' && mind.phase !== 'linger')) return 0
  const actor = actorOf(antics.world, mind.id)
  return actor && actor.surfaceId !== null ? 1 + strayDistance(antics.world, mind, actor) : 0
}

/** How far the actor, or the end of its errand, is from its home station (0 with no home). */
function strayDistance(world: World, mind: Mind, actor: Actor): number {
  if (!mind.homeId) return 0
  const home = stationById(world, mind.homeId)
  const homeY = surfaceOf(world, home).y
  const away = (x: number, y: number) => Math.abs(x - home.x) + Math.abs(y - homeY)
  const end = mind.errand && targetPoint(world, mind.errand)
  return Math.max(away(actor.x, actor.y), end ? away(end.x, surfaceOf(world, end).y) : 0)
}

/** The stray furthest off task the lead has not given up on, or undefined. */
function pickStray(antics: Antics, lead: Mind): Mind | undefined {
  let best: Mind | undefined
  let bestScore = 0
  for (const mind of antics.minds) {
    const score = offTask(antics, mind)
    if (score > bestScore && (lead.skipUntil.get(mind.id) ?? -1) < antics.world.step) {
      best = mind
      bestScore = score
    }
  }
  return best
}

/** A herded dooder drops its detour and runs back to work, and makes no detour for a while. */
function herded(mind: Mind): void {
  mind.phase = 'start'
  mind.errand = null
  mind.pace = 'run'
  mind.graceMs = HERDED_GRACE_MS
}

/**
 * The lead herds: it goes to the dooder furthest off task and plays `herd` beside it, which sends it back to work.
 * True while herding takes the lead's step; false lets it go about its own state.
 */
function herds(antics: Antics, lead: Mind, actor: Actor): boolean {
  if (lead.phase === 'herding' && lead.timerMs > 0) return true
  const stray = HERDING_STATES[lead.state] ? pickStray(antics, lead) : undefined
  if (stray && approach(antics, lead, actor, stray)) return true
  if (lead.phase === 'herding' || lead.phase === 'herd-go') lead.phase = 'start'
  return false
}

/** Herds the stray once beside it, else heads there; false when the stray cannot be reached. */
function approach(antics: Antics, lead: Mind, actor: Actor, stray: Mind): boolean {
  const { world } = antics
  const target = actorOf(world, stray.id)!
  if (standsAt(actor, target, HERD_RANGE)) {
    faceTowards(actor, target.x)
    show(world, actor, 'herd')
    herded(stray)
    lead.phase = 'herding'
    lead.timerMs = HERD_MS
    return true
  }
  const surface = surfaceOf(world, target)
  const point = { surfaceId: surface.id, x: onto(surface, target.x + (actor.x < target.x ? -HERD_GAP : HERD_GAP)) }
  if (go(world, actor, { kind: 'point', point }, { pace: 'run', slack: HERD_GAP / 2 }) === 'unreachable') {
    lead.skipUntil.set(stray.id, world.step + Math.ceil(UNREACHABLE_SKIP_MS / STEP_MS))
    return false
  }
  lead.phase = 'herd-go'
  return true
}
