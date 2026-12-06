/**
 * The Antics engine's contract: the scene the background map fills (`s6-scene-map`) and the actors the renderer draws.
 * Coordinates are CSS pixels in scene space, x to the right and y down; an actor's `y` is its feet line, as in
 * `mascot/motion.ts`, so `sprite.ts`'s `frameForMotion`/`spritePlacement` draw an actor's pose unchanged.
 */
import type { MotionFacing } from '../../mascot/motion'

/** The chibi dooders. Acolytes (workers) are the existing mascot; the lead is the Magos or the Lexmechanic. */
export type AnticsRole = 'magos' | 'lexmechanic' | 'artis' | 'acolyte' | 'inquisitor' | 'servitor' | 'techmarine'

/** The six motions every dooder's atlas set has (the mascot's `MotionAction`). */
type AnticsMotion = 'idle' | 'walk' | 'run' | 'jump' | 'climb' | 'stumble'

/** What an actor can do at a station's use-point. `carry` is a crate pick-up or drop; `repair` is the Techmarine's. */
export type StationAction = 'type' | 'inspect' | 'carry' | 'drill' | 'repair'

/** What an actor can do anywhere: wave at the lead for approval, herd the horde, salute a delivered fix. */
export type FreeAction = 'wave' | 'herd' | 'salute'

/** Every action an actor shows; each names one atlas (art and behaviours follow these names). */
export type AnticsAction = AnticsMotion | StationAction | FreeAction

/** A walkable top line: the floor or a platform top, spanning `x` to `x + width` at height `y`. */
export interface WalkSurface {
  id: string
  kind: 'floor' | 'platform'
  x: number
  y: number
  width: number
}

/** A ladder at column `x` from the surface whose top is `bottom` up to the surface whose top is `top`. */
export interface Ladder {
  id: string
  x: number
  top: number
  bottom: number
}

/** A point on a walk surface. */
export interface SurfacePoint {
  surfaceId: string
  x: number
}

/** A jump between two surfaces, usable in each direction only within the mascot's reach (see `jumpWithinReach`). */
export interface JumpLink {
  id: string
  a: SurfacePoint
  b: SurfacePoint
}

/** A cogitator or prop: where to stand (`x` on `surfaceId`), which way to face, and what may be done there. */
interface Station extends SurfacePoint {
  id: string
  facing: MotionFacing
  allows: StationAction[]
}

/** Where dooders enter and leave the scene. */
interface Door extends SurfacePoint {
  id: string
  facing: MotionFacing
}

export interface AnticsScene {
  width: number
  height: number
  surfaces: WalkSurface[]
  ladders: Ladder[]
  jumps: JumpLink[]
  stations: Station[]
  /** Where the lead stands to herd the horde. */
  herdSpot: SurfacePoint
  doors: Door[]
}

export type RouteTarget =
  | { kind: 'station'; id: string }
  | { kind: 'door'; id: string }
  | { kind: 'herd' }
  | { kind: 'point'; point: SurfacePoint }

export type Pace = 'walk' | 'run'

export interface RouteLeg {
  kind: 'walk' | 'run' | 'climb' | 'jump'
  fromX: number
  fromY: number
  toX: number
  toY: number
  /** The surface the actor stands on when the leg ends. */
  surfaceId: string
  durationMs: number
}

/** One dooder. `action`, `elapsed`, `progress`, `facing`, `x` and `y` are the sprite pose. */
export interface Actor {
  id: string
  role: AnticsRole
  x: number
  y: number
  facing: MotionFacing
  action: AnticsAction
  /** Milliseconds in the current action (drives looping clips). */
  elapsed: number
  /** Normalized progress of the current leg or stumble (drives jump and stumble frames). */
  progress: number
  /** The surface under the feet; null while flung through the air. */
  surfaceId: string | null
  route: RouteLeg[]
  legIndex: number
  legElapsed: number
  /** Where the current route ends, kept so a flung actor resumes it after recovering. */
  target: RouteTarget | null
  pace: Pace
  /** Velocity in px/s while airborne. */
  vx: number
  vy: number
  /** Milliseconds of stumble left after a landing. */
  stumbleMs: number
}

export type AnticsInput =
  | { kind: 'spawn'; id: string; role: AnticsRole; doorId: string }
  | { kind: 'despawn'; id: string }
  | { kind: 'route'; id: string; target: RouteTarget; pace?: Pace }
  | { kind: 'perform'; id: string; action: StationAction | FreeAction | 'idle' }
  | { kind: 'fling'; id: string; vx: number; vy: number }
  | { kind: 'poke'; id: string }

export type AnticsEvent =
  | { kind: 'arrived'; id: string; target: RouteTarget }
  | { kind: 'unreachable'; id: string; target: RouteTarget }
  | { kind: 'landed'; id: string; surfaceId: string }
  | { kind: 'recovered'; id: string }
  | { kind: 'rejected'; id: string; reason: 'full' | 'duplicate' | 'unknown-door' | 'unknown-actor' | 'not-allowed' }
