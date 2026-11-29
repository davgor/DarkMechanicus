import { describe, expect, it } from 'vitest'
import { FALL_ACCELERATION } from '../../mascot/motion'
import { FIXTURE_SCENE } from './fixtureScene'
import { CLIMB_SPEED, JUMP_MS, WALK_SPEED } from './graph'
import type { AnticsAction, AnticsEvent, AnticsInput, AnticsRole, AnticsScene, RouteTarget } from './types'
import {
  advance, canPerform, createWorld, drainEvents, fling, frameClock, MAX_ACTORS, MAX_STEPS_PER_ADVANCE, perform, poke,
  random, routeTo, snapshot, step, STEP_MS, STUMBLE_MS, type World
} from './world'

const actorOf = (world: World, id: string) => world.actors.find((actor) => actor.id === id)!

function spawned(role: AnticsRole = 'acolyte', id = 'a1', seed = 7): World {
  const world = createWorld(FIXTURE_SCENE, seed)
  step(world, [{ kind: 'spawn', id, role, doorId: 'door-left' }])
  return world
}

/** Steps until the actor arrives, recording each action it showed; fails after `limit` steps. */
function runUntilArrived(world: World, id: string, limit = 2000): AnticsAction[] {
  const seen: AnticsAction[] = []
  for (let i = 0; i < limit; i++) {
    step(world)
    const actor = actorOf(world, id)
    if (seen[seen.length - 1] !== actor.action) seen.push(actor.action)
    if (drainEvents(world).some((event) => event.kind === 'arrived' && event.id === id)) return seen
  }
  throw new Error(`${id} did not arrive within ${limit} steps`)
}

describe('advance (fixed-step accumulator)', () => {
  it('runs whole 1000/30 ms steps and carries the leftover fraction', () => {
    const world = createWorld(FIXTURE_SCENE, 1)
    expect(advance(world, 20)).toBe(0)
    expect(world.accumulator).toBe(20)
    expect(advance(world, 20)).toBe(1)
    expect(world.step).toBe(1)
    expect(world.accumulator).toBeCloseTo(40 - STEP_MS, 9)
    expect(advance(world, 2 * STEP_MS)).toBe(2)
    expect(world.accumulator).toBeCloseTo(40 - STEP_MS, 9)
  })

  it('caps catch-up at five steps a call and drops the whole steps beyond it', () => {
    const world = createWorld(FIXTURE_SCENE, 1)
    expect(advance(world, 10_000 + 5)).toBe(MAX_STEPS_PER_ADVANCE)
    expect(world.step).toBe(5)
    expect(world.accumulator).toBeLessThan(STEP_MS)
    expect(advance(world, 0)).toBe(0)
    expect(advance(world, Number.NaN)).toBe(0)
    expect(advance(world, -50)).toBe(0)
  })

  it('applies inputs at the next step that runs, never on a frame without one', () => {
    const world = createWorld(FIXTURE_SCENE, 1)
    advance(world, 1, [{ kind: 'spawn', id: 'a1', role: 'acolyte', doorId: 'door-left' }])
    expect(world.actors).toEqual([])
    advance(world, STEP_MS)
    expect(world.actors.map((actor) => actor.id)).toEqual(['a1'])
  })

  it('reads elapsed time from an injectable clock', () => {
    const times = [1000, 1016, 1050]
    const elapsed = frameClock(() => times.shift()!)
    const world = createWorld(FIXTURE_SCENE, 1)
    expect(advance(world, elapsed())).toBe(0)
    expect(advance(world, elapsed())).toBe(0)
    expect(advance(world, elapsed())).toBe(1)
  })

  it('draws [0, 1) from the seeded generator, repeatably per seed', () => {
    const draws = (seed: number) => {
      const world = createWorld(FIXTURE_SCENE, seed)
      return Array.from({ length: 1000 }, () => random(world))
    }
    const first = draws(9)
    expect(draws(9)).toEqual(first)
    expect(draws(10)).not.toEqual(first)
    expect(first.every((value) => value >= 0 && value < 1)).toBe(true)
    expect(new Set(first).size).toBe(first.length)
    expect(createWorld(FIXTURE_SCENE, 0).rng).not.toBe(0)
  })
})

describe('actors and pathing', () => {
  it('routes from the door to the station over the ladder and a jump, arriving in the expected step count', () => {
    const world = spawned()
    expect(routeTo(world, 'a1', { kind: 'station', id: 'cogitator-1' })).toBe(true)
    const startStep = world.step
    const seen = runUntilArrived(world, 'a1')
    const totalMs = (360 + 280 + 210) / WALK_SPEED * 1000 + 150 / CLIMB_SPEED * 1000 + JUMP_MS
    expect(world.step - startStep).toBe(Math.ceil(totalMs / STEP_MS))
    expect(seen).toEqual(['walk', 'climb', 'walk', 'jump', 'walk', 'idle'])
    expect(actorOf(world, 'a1')).toMatchObject({ x: 1000, y: 360, surfaceId: 'upper', facing: 'right',
      action: 'idle', route: [], target: null })
  })

  it('routes a Techmarine to the repair cogitator, facing it, where repair is allowed', () => {
    const world = spawned('techmarine', 't1')
    step(world, [{ kind: 'route', id: 't1', target: { kind: 'station', id: 'cogitator-repair' }, pace: 'run' }])
    const seen = runUntilArrived(world, 't1')
    expect(seen).toEqual(['run', 'climb', 'run', 'idle'])
    const techmarine = actorOf(world, 't1')
    expect(techmarine).toMatchObject({ role: 'techmarine', x: 550, y: 450, surfaceId: 'gantry', facing: 'left' })
    expect(canPerform(world, 't1', 'repair')).toBe(true)
    expect(canPerform(world, 't1', 'carry')).toBe(false)
    expect(perform(world, 't1', 'repair')).toBe(true)
    expect(techmarine.action).toBe('repair')
    expect(perform(world, 't1', 'salute')).toBe(true)
    expect(techmarine.action).toBe('salute')
  })

  it('allows repair only at a station that allows it', () => {
    const world = spawned()
    routeTo(world, 'a1', { kind: 'station', id: 'cogitator-1' })
    expect(canPerform(world, 'a1', 'type')).toBe(false)
    runUntilArrived(world, 'a1')
    expect(canPerform(world, 'a1', 'type')).toBe(true)
    expect(canPerform(world, 'a1', 'repair')).toBe(false)
    step(world, [{ kind: 'perform', id: 'a1', action: 'repair' }])
    expect(drainEvents(world)).toEqual([{ kind: 'rejected', id: 'a1', reason: 'not-allowed' }])
  })
})

describe('actors: unreachable targets, re-routing and the actor cap', () => {
  it('reports unreachable targets and unknown ids', () => {
    const world = spawned()
    const crate: RouteTarget = { kind: 'station', id: 'crate' }
    step(world, [{ kind: 'route', id: 'a1', target: crate }, { kind: 'route', id: 'a1', target: { kind: 'door', id: 'nope' } }])
    expect(drainEvents(world)).toEqual([
      { kind: 'unreachable', id: 'a1', target: crate },
      { kind: 'unreachable', id: 'a1', target: { kind: 'door', id: 'nope' } }
    ])
    expect(actorOf(world, 'a1').route).toEqual([])
  })

  it('re-routes mid-climb from the top of the ladder', () => {
    const world = spawned()
    routeTo(world, 'a1', { kind: 'station', id: 'cogitator-1' })
    while (actorOf(world, 'a1').action !== 'climb') step(world)
    step(world)
    routeTo(world, 'a1', { kind: 'herd' })
    expect(actorOf(world, 'a1').route.map((leg) => leg.kind)).toEqual(['climb', 'climb', 'walk'])
    runUntilArrived(world, 'a1')
    expect(actorOf(world, 'a1')).toMatchObject({ x: 700, y: 600, surfaceId: 'floor' })
  })

  it('spawns at most twelve actors and despawns them', () => {
    const world = createWorld(FIXTURE_SCENE, 3)
    const spawns: AnticsInput[] = Array.from({ length: MAX_ACTORS + 1 }, (_, i) => ({ kind: 'spawn', id: `a${i}`,
      role: 'acolyte', doorId: 'door-right' }))
    step(world, [...spawns, { kind: 'spawn', id: 'a0', role: 'servitor', doorId: 'door-left' },
      { kind: 'spawn', id: 'x', role: 'servitor', doorId: 'nope' }])
    expect(MAX_ACTORS).toBe(12)
    expect(world.actors).toHaveLength(MAX_ACTORS)
    expect(drainEvents(world)).toEqual([
      { kind: 'rejected', id: `a${MAX_ACTORS}`, reason: 'full' },
      { kind: 'rejected', id: 'a0', reason: 'duplicate' },
      { kind: 'rejected', id: 'x', reason: 'unknown-door' }
    ])
    step(world, [{ kind: 'despawn', id: 'a0' }, { kind: 'despawn', id: 'a0' }])
    expect(world.actors).toHaveLength(MAX_ACTORS - 1)
    expect(drainEvents(world)).toEqual([{ kind: 'rejected', id: 'a0', reason: 'unknown-actor' }])
  })
})

function onUpperDeck(): World {
  const world = spawned()
  routeTo(world, 'a1', { kind: 'station', id: 'cogitator-1' })
  runUntilArrived(world, 'a1')
  return world
}

describe('impulses: flings', () => {
  it('flings an actor off the upper deck: ballistic flight, landing on the first surface below, stumble, recovery', () => {
    const world = onUpperDeck()
    expect(fling(world, 'a1', 400, -300)).toBe(true)
    const actor = actorOf(world, 'a1')
    const heights: number[] = []
    let events: readonly AnticsEvent[] = []
    while (events.length === 0) {
      step(world)
      heights.push(actor.y)
      events = drainEvents(world)
    }
    expect(events).toEqual([{ kind: 'landed', id: 'a1', surfaceId: 'ledge' }])
    const apex = Math.min(...heights)
    expect(apex).toBeLessThan(360)
    expect(heights.indexOf(apex)).toBeGreaterThan(0)
    expect(actor).toMatchObject({ y: 520, surfaceId: 'ledge', action: 'stumble', facing: 'right' })
    expect(actor.x).toBeGreaterThan(1150)
    expect(actor.x).toBeLessThan(1500)
    const stumbleSteps = Math.ceil(actor.stumbleMs / STEP_MS)
    expect(actor.stumbleMs).toBeGreaterThanOrEqual(STUMBLE_MS)
    for (let i = 1; i < stumbleSteps; i++) step(world)
    expect(actor.action).toBe('stumble')
    expect(actor.progress).toBeGreaterThan(0.8)
    step(world)
    expect(actor).toMatchObject({ action: 'idle', stumbleMs: 0 })
    expect(drainEvents(world)).toEqual([{ kind: 'recovered', id: 'a1' }])
  })

  it('resumes its route after recovering, or reports it unreachable from where it landed', () => {
    const world = onUpperDeck()
    routeTo(world, 'a1', { kind: 'herd' })
    step(world)
    fling(world, 'a1', 0, -100)
    for (let i = 0; i < 200 && actorOf(world, 'a1').action !== 'walk'; i++) step(world)
    expect(actorOf(world, 'a1').target).toEqual({ kind: 'herd' })
    const kinds = drainEvents(world).map((event) => event.kind)
    expect(kinds).toEqual(['landed', 'recovered'])

    fling(world, 'a1', 600, -200)
    for (let i = 0; i < 200 && !actorOf(world, 'a1').surfaceId; i++) step(world)
    expect(actorOf(world, 'a1').surfaceId).toBe('ledge')
    for (let i = 0; i < 40; i++) step(world)
    expect(drainEvents(world).map((event) => event.kind)).toEqual(['landed', 'recovered', 'unreachable'])
    expect(actorOf(world, 'a1').target).toBeNull()
  })
})

/** Steps a flung actor until it lands, returning each step's start and end feet points and the landing surface. */
function flight(world: World, id: string): { path: Array<{ x: number; y: number }>; surfaceId: string } {
  const actor = actorOf(world, id)
  const path = [{ x: actor.x, y: actor.y }]
  for (let i = 0; i < 300 && actor.surfaceId === null; i++) {
    step(world)
    path.push({ x: actor.x, y: actor.y })
  }
  return { path, surfaceId: actor.surfaceId! }
}

describe('impulses: landing where the flight path crosses a surface top', () => {
  it('lands on the ledge when the path crosses its top inside the span but the step ends past its end', () => {
    const world = onUpperDeck()
    fling(world, 'a1', 655, -300)
    const { path, surfaceId } = flight(world, 'a1')
    expect(surfaceId).toBe('ledge')
    const landing = path[path.length - 1]!
    expect(landing.y).toBe(520)
    expect(landing.x).toBeGreaterThan(1490)
    expect(landing.x).toBeLessThanOrEqual(1500)
    const before = path[path.length - 2]!
    expect(before.x + 655 * STEP_MS / 1000).toBeGreaterThan(1500)
  })

  it('lands back on the upper deck near its left end rather than falling through to the gantry', () => {
    const world = onUpperDeck()
    fling(world, 'a1', -560, -300)
    const { path, surfaceId } = flight(world, 'a1')
    expect(surfaceId).toBe('upper')
    expect(path[path.length - 1]).toMatchObject({ y: 360 })
    expect(path[path.length - 1]!.x).toBeGreaterThanOrEqual(760)
    expect(path[path.length - 2]!.x - 560 * STEP_MS / 1000).toBeLessThan(760)
  })

  it('lands a very fast fling on a platform narrower than one step of travel', () => {
    const open: AnticsScene = { ...FIXTURE_SCENE, width: 4000, surfaces: [{ id: 'floor', kind: 'floor', x: 0, y: 600,
      width: 4000 }], ladders: [], jumps: [], stations: [] }
    const dry = createWorld(open, 5)
    step(dry, [{ kind: 'spawn', id: 'a1', role: 'servitor', doorId: 'door-left' }])
    fling(dry, 'a1', 2400, -600)
    const { path } = flight(dry, 'a1')
    const index = path.findIndex((point, i) => i > 0 && path[i - 1]!.y < 520 && point.y >= 520 && point.y > path[i - 1]!.y)
    const from = path[index - 1]!, to = path[index]!
    const crossX = from.x + (to.x - from.x) * (520 - from.y) / (to.y - from.y)
    const pin = { id: 'pin', kind: 'platform' as const, x: crossX - 5, y: 520, width: 10 }
    expect(Math.abs(to.x - crossX)).toBeGreaterThan(5)
    expect(Math.abs(from.x - crossX)).toBeGreaterThan(5)

    const world = createWorld({ ...open, surfaces: [...open.surfaces, pin] }, 5)
    step(world, [{ kind: 'spawn', id: 'a1', role: 'servitor', doorId: 'door-left' }])
    fling(world, 'a1', 2400, -600)
    const landed = flight(world, 'a1')
    expect(landed.surfaceId).toBe('pin')
    expect(landed.path[landed.path.length - 1]!.x).toBeCloseTo(crossX, 6)
    expect(landed.path).toHaveLength(index + 1)
  })
})

describe('impulses: wall corners', () => {
  it('lands a fling into the right wall–floor corner on the floor, never dipping below it', () => {
    const world = createWorld(FIXTURE_SCENE, 7)
    step(world, [{ kind: 'spawn', id: 'a1', role: 'acolyte', doorId: 'door-right' }])
    fling(world, 'a1', 100, -300)
    const { path, surfaceId } = flight(world, 'a1')
    expect(surfaceId).toBe('floor')
    expect(Math.max(...path.map((point) => point.y))).toBeLessThanOrEqual(600)
    expect(path[path.length - 1]!.y).toBe(600)
    expect(path[path.length - 1]!.x).toBeCloseTo(1600, 6)
  })

  it('catches a fall into the corner on a platform that touches the wall', () => {
    const scene: AnticsScene = { ...FIXTURE_SCENE, surfaces: [...FIXTURE_SCENE.surfaces,
      { id: 'wall-shelf', kind: 'platform', x: 1450, y: 450, width: 150 }] }
    const world = createWorld(scene, 7)
    step(world, [{ kind: 'spawn', id: 'a1', role: 'acolyte', doorId: 'door-right' }])
    fling(world, 'a1', 300, 300)
    Object.assign(actorOf(world, 'a1'), { x: 1595, y: 440 })
    step(world)
    expect(actorOf(world, 'a1')).toMatchObject({ surfaceId: 'wall-shelf', y: 450 })
    expect(actorOf(world, 'a1').x).toBeGreaterThan(1595)
    expect(actorOf(world, 'a1').x).toBeLessThanOrEqual(1600)
  })
})

describe('impulses: near-wall flights', () => {
  it('lands a near-wall fling where its unclamped path crosses a narrow platform, and only there', () => {
    const scene: AnticsScene = { ...FIXTURE_SCENE, surfaces: [...FIXTURE_SCENE.surfaces,
      { id: 'pin', kind: 'platform', x: 1520, y: 520, width: 10 }] }
    const dt = STEP_MS / 1000
    // One step from (1510, 515) at 3000 px/s runs 100 px, past the wall at 1600; it meets y 520 at `crossAt`.
    const oneStepFrom = (crossAt: number) => {
      const world = createWorld(scene, 7)
      step(world, [{ kind: 'spawn', id: 'a1', role: 'acolyte', doorId: 'door-right' }])
      const drop = 5 * 100 / (crossAt - 1510)
      fling(world, 'a1', 3000, drop / dt - FALL_ACCELERATION * dt)
      Object.assign(actorOf(world, 'a1'), { x: 1510, y: 515 })
      step(world)
      return actorOf(world, 'a1')
    }
    const landed = oneStepFrom(1520.5)
    // Flung right and landed before the wall: it never bounced, so it still faces right.
    expect(landed).toMatchObject({ surfaceId: 'pin', y: 520, facing: 'right' })
    expect(landed.x).toBeCloseTo(1520.5, 6)
    const missed = oneStepFrom(1531)
    expect(missed.surfaceId).toBeNull()
    expect(missed.x).toBe(1600)
  })

  it('never puts an airborne actor below the floor across a grid of flings from both doors', () => {
    const speeds = Array.from({ length: 25 }, (_, i) => -3000 + i * 250)
    const lifts = Array.from({ length: 13 }, (_, i) => -1200 + i * 100)
    const grid = ['door-left', 'door-right'].flatMap((doorId) =>
      speeds.flatMap((vx) => lifts.map((vy) => ({ doorId, vx, vy }))))
    const dipped = grid.filter(({ doorId, vx, vy }) => {
      const world = createWorld(FIXTURE_SCENE, 7)
      step(world, [{ kind: 'spawn', id: 'a1', role: 'acolyte', doorId }])
      fling(world, 'a1', vx, vy)
      const { path, surfaceId } = flight(world, 'a1')
      return !surfaceId || path.some((point) => point.y > 600)
    })
    expect(grid).toHaveLength(650)
    expect(dipped).toEqual([])
  })
})

describe('impulses: walls and pokes', () => {
  it('bounces off the scene walls and lands on the floor when nothing else is below', () => {
    const world = spawned()
    fling(world, 'a1', -900, -100)
    for (let i = 0; i < 100 && actorOf(world, 'a1').surfaceId === null; i++) step(world)
    expect(actorOf(world, 'a1')).toMatchObject({ surfaceId: 'floor', y: 600, facing: 'right' })
    expect(actorOf(world, 'a1').x).toBeGreaterThanOrEqual(0)
  })

  it('pokes an actor into a small hop to a seeded side', () => {
    const world = spawned()
    expect(poke(world, 'a1')).toBe(true)
    expect(actorOf(world, 'a1').surfaceId).toBeNull()
    expect(Math.abs(actorOf(world, 'a1').vx)).toBeGreaterThan(0)
    for (let i = 0; i < 60 && actorOf(world, 'a1').surfaceId === null; i++) step(world)
    expect(actorOf(world, 'a1')).toMatchObject({ surfaceId: 'floor', action: 'stumble' })
    expect(poke(world, 'nope')).toBe(false)
  })
})

describe('determinism', () => {
  const roles: AnticsRole[] = ['magos', 'acolyte', 'acolyte', 'inquisitor', 'servitor', 'techmarine']
  const errands: RouteTarget[] = [{ kind: 'station', id: 'cogitator-1' }, { kind: 'herd' },
    { kind: 'station', id: 'cogitator-repair' }, { kind: 'door', id: 'door-right' }, { kind: 'station', id: 'drill-rig' }]

  function scripted(world: World, index: number): AnticsInput[] {
    const inputs: AnticsInput[] = []
    if (index === 0) roles.forEach((role, i) => inputs.push({ kind: 'spawn', id: `d${i}`, role, doorId: 'door-left' }))
    if (index % 90 === 1) world.actors.forEach((actor, i) => inputs.push({ kind: 'route', id: actor.id,
      target: errands[(i + Math.floor(index / 90)) % errands.length]!, pace: i % 2 ? 'run' : 'walk' }))
    if (index % 250 === 120) inputs.push({ kind: 'poke', id: `d${index % roles.length}` })
    if (index % 400 === 300) inputs.push({ kind: 'fling', id: `d${index % roles.length}`, vx: 350, vy: -420 })
    return inputs
  }

  function run(seed: number) {
    const world = createWorld(FIXTURE_SCENE, seed)
    for (let i = 0; world.step < 3000; i++) {
      advance(world, i % 3 === 0 ? 50 : 25, scripted(world, i))
      drainEvents(world)
    }
    return snapshot(world)
  }

  it('gives identical snapshots after 3 000 steps for the same seed and inputs, and different ones for another seed', () => {
    const first = run(42)
    const second = run(42)
    expect(first.step).toBeGreaterThanOrEqual(3000)
    expect(second).toEqual(first)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(run(43).actors).not.toEqual(first.actors)
  })
})
