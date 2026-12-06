import { describe, expect, it } from 'vitest'
import { addDooder, carriedFlagsOf, carryDooder, createAntics, setState, stepAntics, type Antics, type DooderSpec } from './behaviors'
import { FIXTURE_SCENE } from './fixtureScene'
import type { AnticsAction, AnticsScene, SurfacePoint } from './types'
import { snapshot } from './world'

const SEED = 0x5eed

const actorOf = (antics: Antics, id: string) => antics.world.actors.find((actor) => actor.id === id)
const mindOf = (antics: Antics, id: string) => antics.minds.find((mind) => mind.id === id)
const stationOf = (id: string) => FIXTURE_SCENE.stations.find((station) => station.id === id)!

function scene(...specs: DooderSpec[]): Antics {
  const antics = createAntics(FIXTURE_SCENE, SEED)
  for (const spec of specs) expect(addDooder(antics, spec)).toBe(true)
  return antics
}

/** Steps until `done`, calling `each` after every step; fails after `limit` steps. Returns the steps taken. */
function until(antics: Antics, done: () => boolean, limit = 3000, each?: () => void): number {
  for (let i = 0; i < limit; i++) {
    if (done()) return i
    stepAntics(antics)
    each?.()
  }
  throw new Error(`not settled within ${limit} steps`)
}

function steps(antics: Antics, count: number, each?: () => void): void {
  for (let i = 0; i < count; i++) {
    stepAntics(antics)
    each?.()
  }
}

/** True when the actor stands at the station's use-point playing `action`. */
function atStation(antics: Antics, id: string, stationId: string, action: AnticsAction): boolean {
  const actor = actorOf(antics, id)
  const station = stationOf(stationId)
  return !!actor && actor.surfaceId === station.surfaceId && Math.abs(actor.x - station.x) < 0.5 &&
    actor.action === action
}

const playing = (antics: Antics, id: string, action: AnticsAction) => actorOf(antics, id)?.action === action

/** Forces a detour to `point`, as a gremlin's own detour would start. */
function sendOff(antics: Antics, id: string, point: SurfacePoint): void {
  Object.assign(mindOf(antics, id)!, { phase: 'errand', stationId: null, errand: { kind: 'point', point } })
}

/** The first spot beside a lead: 56 px to its left, kept 8 px inside its surface, else to its right. */
function besideSpot(lead: { surfaceId: string | null; x: number }): number {
  const surface = FIXTURE_SCENE.surfaces.find((item) => item.id === lead.surfaceId)!
  const onto = (x: number) => Math.min(surface.x + surface.width - 8, Math.max(surface.x + 8, x))
  const left = onto(lead.x - 56)
  return Math.abs(left - lead.x) < 28 ? onto(lead.x + 56) : left
}

describe('arrive', () => {
  it('comes in through its door onto the floor and stands there', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'arrive', doorId: 'door-left' })
    const seen = new Set<AnticsAction>()
    until(antics, () => {
      const actor = actorOf(antics, 'a1')
      return !!actor && mindOf(antics, 'a1')!.phase === 'linger' && actor.action === 'idle'
    }, 600, () => seen.add(actorOf(antics, 'a1')!.action))
    const actor = actorOf(antics, 'a1')!
    expect(actor.surfaceId).toBe('floor')
    expect(actor.x).toBeGreaterThanOrEqual(40 + 100 - 0.5)
    expect(actor.x).toBeLessThanOrEqual(40 + 260)
    expect(seen.has('walk') || seen.has('run') || seen.has('stumble')).toBe(true)
  })

  it('walks or runs in from either door and sometimes hops in; the Techmarine never hops', () => {
    const entries = Array.from({ length: 24 }, (_, seed) => ['acolyte', 'techmarine'].map((role) => {
      const antics = createAntics(FIXTURE_SCENE, seed + 1)
      addDooder(antics, { id: 'd', role: role as 'acolyte', state: 'arrive', doorId: seed % 2 ? 'door-right' : 'door-left' })
      const seen = new Set<AnticsAction>()
      let flew = false
      until(antics, () => mindOf(antics, 'd')!.phase === 'linger' && playing(antics, 'd', 'idle'), 600, () => {
        seen.add(actorOf(antics, 'd')!.action)
        flew ||= actorOf(antics, 'd')!.surfaceId === null
      })
      const actor = actorOf(antics, 'd')!
      const inside = seed % 2 ? actor.x <= 1560 - 99.5 : actor.x >= 40 + 99.5
      return { role, flew, ran: seen.has('run'), walked: seen.has('walk'), inside, floor: actor.surfaceId === 'floor' }
    })).flat()
    expect(entries.every((entry) => entry.inside && entry.floor)).toBe(true)
    expect(entries.some((entry) => entry.role === 'acolyte' && entry.flew)).toBe(true)
    expect(entries.some((entry) => entry.role === 'acolyte' && !entry.flew)).toBe(true)
    expect(entries.some((entry) => entry.ran)).toBe(true)
    expect(entries.some((entry) => entry.walked)).toBe(true)
    expect(entries.filter((entry) => entry.role === 'techmarine' && entry.flew)).toEqual([])
  })
})

describe('working', () => {
  it('sends an Acolyte to a free cogitator, where it plays type', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    until(antics, () => playing(antics, 'a1', 'type'))
    const home = mindOf(antics, 'a1')!.stationId!
    expect(stationOf(home).allows).toContain('type')
    expect(atStation(antics, 'a1', home, 'type')).toBe(true)
    expect(actorOf(antics, 'a1')!.facing).toBe(stationOf(home).facing)
  })

  it('sends an Inquisitor to a station it can inspect at, where it plays inspect', () => {
    const antics = scene({ id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-left' })
    until(antics, () => playing(antics, 'i1', 'inspect'))
    const home = mindOf(antics, 'i1')!.stationId!
    expect(atStation(antics, 'i1', home, 'inspect')).toBe(true)
  })

  it('has a Servitor carry back and forth between a pick-up and a drop point, and type with no pair to carry between',
    () => {
      const carryScene: AnticsScene = { ...FIXTURE_SCENE, stations: [...FIXTURE_SCENE.stations,
        { id: 'pick-up', surfaceId: 'floor', x: 200, facing: 'left', allows: ['carry'] },
        { id: 'drop', surfaceId: 'floor', x: 600, facing: 'right', allows: ['carry'] }] }
      const antics = createAntics(carryScene, SEED)
      addDooder(antics, { id: 's1', role: 'servitor', state: 'working', doorId: 'door-left' })
      // No detours, so every carry run is the swap between the two ends.
      mindOf(antics, 's1')!.graceMs = Infinity
      const visits: number[] = []
      until(antics, () => visits.length === 4, 3000, () => {
        const actor = actorOf(antics, 's1')!
        if (actor.action === 'carry' && visits[visits.length - 1] !== actor.x) visits.push(actor.x)
      })
      expect(visits).toEqual([200, 600, 200, 600])

      // The fixture's only crate sits on a shelf nothing climbs to.
      const typing = scene({ id: 's1', role: 'servitor', state: 'working', doorId: 'door-left' })
      until(typing, () => playing(typing, 's1', 'type'))
      expect(atStation(typing, 's1', mindOf(typing, 's1')!.stationId!, 'type')).toBe(true)
    })
})

/**
 * True for a detour that ends beside a station another dooder holds, on a surface the gremlin is not on: only a crowd
 * detour does that (a wander stays on its own surface, and ladder tops and jump ends sit nowhere near a station).
 */
function crowds(antics: Antics, id: string, point: SurfacePoint): boolean {
  return point.surfaceId !== actorOf(antics, id)!.surfaceId && FIXTURE_SCENE.stations.some((station) =>
    station.surfaceId === point.surfaceId && Math.abs(station.x - point.x) >= 24 &&
    Math.abs(station.x - point.x) <= 40 && antics.minds.some((other) => other.stationId === station.id))
}

describe('working: detours', () => {
  it('makes gremlin detours (wander, ladder, jump, crowding a cogitator) and always gets back to its task', () => {
    const antics = scene(
      { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' },
      { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' },
      { id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-left' })
    const errands: SurfacePoint[] = []
    const backAtWork = new Set<string>()
    const detoured = new Set<string>()
    let crowded = 0
    steps(antics, 9000, () => {
      for (const mind of antics.minds) {
        if (mind.phase === 'errand' && mind.errand?.kind === 'point' && !errands.includes(mind.errand.point)) {
          const point = mind.errand.point
          errands.push(point)
          detoured.add(mind.id)
          if (crowds(antics, mind.id, point)) crowded++
        }
        if (mind.phase === 'work' && detoured.has(mind.id)) backAtWork.add(mind.id)
      }
    })
    expect([...detoured].sort()).toEqual(['a1', 'a2', 'i1'])
    expect([...backAtWork].sort()).toEqual(['a1', 'a2', 'i1'])
    const ladder = FIXTURE_SCENE.ladders[0]!
    expect(errands.some((point) => point.surfaceId === 'gantry' && point.x === ladder.x)).toBe(true)
    const jumpEnds = FIXTURE_SCENE.jumps.flatMap((jump) => [jump.a, jump.b])
    expect(errands.some((point) => jumpEnds.includes(point))).toBe(true)
    expect(crowded).toBeGreaterThan(0)
    expect(errands.some((point) => !jumpEnds.includes(point) && point.x !== ladder.x)).toBe(true)
  })
})

describe('working: station contention', () => {
  it('never lets two dooders work one cogitator: the other waits or detours', () => {
    const single: AnticsScene = { ...FIXTURE_SCENE, stations: [stationOf('cogitator-1'), stationOf('drill-rig')] }
    const antics = createAntics(single, SEED)
    addDooder(antics, { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    addDooder(antics, { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' })
    const typed = new Set<string>()
    const waitedOrDetoured = new Set<string>()
    let overlaps = 0
    steps(antics, 6000, () => {
      const atCogitator = ['a1', 'a2'].filter((id) => atStation(antics, id, 'cogitator-1', 'type'))
      if (atCogitator.length > 1) overlaps++
      atCogitator.forEach((id) => typed.add(id))
      const typist = atCogitator[0]
      for (const mind of antics.minds) {
        if (typist && mind.id !== typist && ['queue', 'errand', 'linger'].includes(mind.phase)) waitedOrDetoured.add(mind.id)
      }
    })
    expect(overlaps).toBe(0)
    expect([...typed].sort()).toEqual(['a1', 'a2'])
    expect([...waitedOrDetoured].sort()).toEqual(['a1', 'a2'])
  })
})

describe('working: floor stations first', () => {
  /** Two floor cogitators and one on the gantry, all allowing type and inspect. */
  const tiered: AnticsScene = {
    ...FIXTURE_SCENE,
    stations: [
      { id: 'cog-a', surfaceId: 'floor', x: 200, facing: 'right', allows: ['type', 'inspect'] },
      { id: 'cog-b', surfaceId: 'gantry', x: 550, facing: 'left', allows: ['type', 'inspect'] },
      { id: 'cog-c', surfaceId: 'floor', x: 1300, facing: 'left', allows: ['type', 'inspect'] }
    ]
  }
  const claimOf = (antics: Antics, id: string): string | null | undefined => {
    until(antics, () => mindOf(antics, id)?.stationId != null, 400)
    return mindOf(antics, id)!.stationId
  }

  it('takes a free floor station over a nearer platform one allowing the same action', () => {
    const antics = createAntics(tiered, SEED)
    addDooder(antics, { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    until(antics, () => mindOf(antics, 'a1')?.stationId === 'cog-a' && playing(antics, 'a1', 'type'))
    addDooder(antics, { id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-left' })
    expect(claimOf(antics, 'i1')).toBe('cog-c')
  })

  it('uses the platform station once every floor station for the action is taken', () => {
    const antics = createAntics(tiered, SEED)
    addDooder(antics, { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    addDooder(antics, { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' })
    until(antics, () => ['a1', 'a2'].every((id) => playing(antics, id, 'type')
      && ['cog-a', 'cog-c'].includes(mindOf(antics, id)!.stationId ?? '')))
    addDooder(antics, { id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-left' })
    expect(claimOf(antics, 'i1')).toBe('cog-b')
  })
})
describe('working: roles without station actions', () => {
  it('keeps Artis off the workstations', () => {
    const antics = scene({ id: 'artis', role: 'artis', state: 'working', doorId: 'door-left' })
    steps(antics, 600)
    expect(mindOf(antics, 'artis')?.stationId).toBeNull()
    expect(playing(antics, 'artis', 'type')).toBe(false)
  })
})

describe('waiting', () => {
  it('walks a waiting Inquisitor to stand beside the lead, facing it and playing wave', () => {
    const antics = scene({ id: 'm', role: 'magos', state: 'idle', lead: true, doorId: 'door-left' },
      { id: 'i1', role: 'inquisitor', state: 'waiting', doorId: 'door-right' })
    until(antics, () => playing(antics, 'i1', 'wave'))
    const lead = actorOf(antics, 'm')!, waiter = actorOf(antics, 'i1')!
    expect(waiter.surfaceId).toBe(lead.surfaceId)
    expect(Math.abs(waiter.x - lead.x)).toBeLessThanOrEqual(56 + 40)
    expect(waiter.facing).toBe(lead.x > waiter.x ? 'right' : 'left')
    // Until the state changes it keeps waving by the lead, walking after it whenever the lead potters off (an arrival
    // that finds the lead gone on shows idle for that one step before it sets off again).
    const shown = new Set<AnticsAction>()
    let waves = 0
    let idleRun = 0
    let longestIdle = 0
    steps(antics, 1200, () => {
      const action = actorOf(antics, 'i1')!.action
      shown.add(action)
      if (action === 'wave') waves++
      idleRun = action === 'idle' ? idleRun + 1 : 0
      longestIdle = Math.max(longestIdle, idleRun)
    })
    expect([...shown].filter((action) => !['wave', 'walk', 'run', 'climb', 'jump', 'idle'].includes(action))).toEqual([])
    expect(longestIdle).toBeLessThanOrEqual(1)
    expect(waves).toBeGreaterThan(200)
    setState(antics, 'i1', 'working')
    until(antics, () => playing(antics, 'i1', 'inspect'))
  })
})

describe('failed and leave', () => {
  it('plays stumble on failure, stays down a moment, then leaves through a door and is removed', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    until(antics, () => playing(antics, 'a1', 'type'))
    setState(antics, 'a1', 'failed')
    const seen: AnticsAction[] = []
    let lastX = 0
    let downSteps = 0
    until(antics, () => !actorOf(antics, 'a1'), 3000, () => {
      const actor = actorOf(antics, 'a1')
      if (!actor) return
      lastX = actor.x
      if (seen[seen.length - 1] !== actor.action) seen.push(actor.action)
      if (seen.length === 2 && actor.action === 'idle') downSteps++
    })
    expect(seen[0]).toBe('stumble')
    expect(seen[1]).toBe('idle')
    // Down for DOWN_MS (900 ms, 27 steps) after the stumble before it sets off.
    expect(downSteps).toBeGreaterThanOrEqual(26)
    expect(seen).toContain('walk')
    expect(FIXTURE_SCENE.doors.some((door) => Math.abs(door.x - lastX) < 0.5)).toBe(true)
    stepAntics(antics)
    expect(mindOf(antics, 'a1')).toBeUndefined()
  })

  it('leaves through the nearest door it can reach and is removed', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'arrive', doorId: 'door-right' })
    until(antics, () => mindOf(antics, 'a1')!.phase === 'linger' && playing(antics, 'a1', 'idle'))
    setState(antics, 'a1', 'leave')
    let lastX = 0
    until(antics, () => !actorOf(antics, 'a1'), 1000, () => { lastX = actorOf(antics, 'a1')?.x ?? lastX })
    expect(lastX).toBe(1560)
    expect(antics.world.events.filter((event) => event.kind === 'rejected')).toEqual([])
  })

  it('removes a dooder stranded where no door can be reached', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'arrive', doorId: 'door-right' })
    stepAntics(antics)
    Object.assign(actorOf(antics, 'a1')!, { surfaceId: 'ledge', x: 1300, y: 520, route: [], target: null })
    setState(antics, 'a1', 'leave')
    steps(antics, 2)
    expect(actorOf(antics, 'a1')).toBeUndefined()
  })
})

/** A Magos lead with two Acolytes at work, both sent off on detours: a1 near its cogitator, a2 far. */
function strays(): Antics {
  const antics = scene({ id: 'm', role: 'magos', state: 'working', lead: true, doorId: 'door-left' },
    { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' },
    { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' })
  until(antics, () => playing(antics, 'a1', 'type') && playing(antics, 'a2', 'type'))
  sendOff(antics, 'a1', { surfaceId: 'gantry', x: 420 })
  sendOff(antics, 'a2', { surfaceId: 'floor', x: 1500 })
  return antics
}

describe('the lead herding', () => {
  it('herds the most off-task dooder first, which drops its detour and returns to its task', () => {
    const antics = strays()
    const herdedNear: string[] = []
    until(antics, () => herdedNear.length > 0, 2000, () => {
      if (!playing(antics, 'm', 'herd')) return
      const lead = actorOf(antics, 'm')!
      herdedNear.push(...['a1', 'a2'].filter((id) => {
        const actor = actorOf(antics, id)!
        return actor.surfaceId === lead.surfaceId && Math.abs(actor.x - lead.x) <= 90
      }))
    })
    expect(herdedNear).toEqual(['a2'])
    const a2 = mindOf(antics, 'a2')!
    expect(a2.phase).not.toBe('errand')
    expect(a2.phase).not.toBe('linger')
    expect(a2.graceMs).toBeGreaterThan(0)
    until(antics, () => mindOf(antics, 'a2')!.phase === 'work' && playing(antics, 'a2', 'type'), 2000)
    // Then the lead goes after the other stray.
    until(antics, () => mindOf(antics, 'a1')!.phase === 'work' && playing(antics, 'a1', 'type'), 3000)
  })

  it('cuts a detour short: a herded dooder is back at work before an unherded one', () => {
    const herdedAntics = strays()
    const herdedSteps = until(herdedAntics, () => mindOf(herdedAntics, 'a2')!.phase === 'work', 3000)
    const loose = scene({ id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' },
      { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' })
    until(loose, () => playing(loose, 'a1', 'type') && playing(loose, 'a2', 'type'))
    sendOff(loose, 'a2', { surfaceId: 'floor', x: 1500 })
    const looseSteps = until(loose, () => mindOf(loose, 'a2')!.phase === 'work', 3000)
    expect(herdedSteps).toBeLessThan(looseSteps)
  })
})

describe('the lead without strays, and chats without a lead', () => {
  it('potters between the cogitators when there is nobody to herd', () => {
    const antics = scene({ id: 'm', role: 'magos', state: 'working', lead: true, doorId: 'door-left' })
    const spots = new Set<string>()
    const actions = new Set<AnticsAction>()
    steps(antics, 3000, () => {
      const mind = mindOf(antics, 'm')!
      if (mind.errand?.kind === 'point') spots.add(`${mind.errand.point.surfaceId}:${mind.errand.point.x}`)
      actions.add(actorOf(antics, 'm')!.action)
    })
    expect(spots.size).toBeGreaterThan(2)
    expect(actions.has('herd')).toBe(false)
    expect(actions.has('idle')).toBe(true)
  })

  it('has no lead in a worker or reviewer chat: nobody herds', () => {
    const antics = scene({ id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' },
      { id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-right' })
    expect(addDooder(antics, { id: 'x', role: 'acolyte', state: 'working', lead: true })).toBe(false)
    const actions = new Set<AnticsAction>()
    steps(antics, 3000, () => antics.world.actors.forEach((actor) => actions.add(actor.action)))
    expect(actions.has('herd')).toBe(false)
  })

  it('accepts one lead only, and only a Magos, Lexmechanic or Techmarine', () => {
    const antics = createAntics(FIXTURE_SCENE, SEED)
    expect(addDooder(antics, { id: 'l', role: 'lexmechanic', state: 'idle', lead: true })).toBe(true)
    expect(addDooder(antics, { id: 'm', role: 'magos', state: 'idle', lead: true })).toBe(false)
    expect(addDooder(antics, { id: 'l', role: 'acolyte', state: 'idle' })).toBe(false)
    expect(addDooder(antics, { id: 'z', role: 'acolyte', state: 'idle', doorId: 'nope' })).toBe(false)
    expect(setState(antics, 'nope', 'idle')).toBe(false)
  })
})

describe('the Techmarine at work', () => {
  it('repairing: reaches a repair-capable cogitator and plays repair there, never detouring', () => {
    const antics = scene({ id: 'm', role: 'magos', state: 'working', lead: true, doorId: 'door-left' },
      { id: 't', role: 'techmarine', state: 'repairing', doorId: 'door-left' })
    until(antics, () => playing(antics, 't', 'repair'))
    expect(atStation(antics, 't', 'cogitator-repair', 'repair')).toBe(true)
    let away = 0
    steps(antics, 3000, () => {
      if (!atStation(antics, 't', 'cogitator-repair', 'repair')) away++
      if (mindOf(antics, 't')!.phase === 'errand') away++
    })
    expect(away).toBe(0)
  })

  it('working: never makes a gremlin detour', () => {
    const antics = scene({ id: 't', role: 'techmarine', state: 'working', doorId: 'door-left' })
    const phases = new Set<string>()
    steps(antics, 6000, () => phases.add(mindOf(antics, 't')!.phase))
    expect(phases.has('work')).toBe(true)
    expect(phases.has('errand')).toBe(false)
  })

  it('braces with a stumble when poked or flung, then returns to its repair', () => {
    const antics = scene({ id: 't', role: 'techmarine', state: 'repairing', doorId: 'door-left' })
    until(antics, () => playing(antics, 't', 'repair'))
    stepAntics(antics, [{ kind: 'fling', id: 't', vx: -300, vy: -200 }])
    const seen = new Set<AnticsAction>()
    until(antics, () => atStation(antics, 't', 'cogitator-repair', 'repair'), 2000,
      () => seen.add(actorOf(antics, 't')!.action))
    expect(seen.has('stumble')).toBe(true)
    stepAntics(antics, [{ kind: 'poke', id: 't' }])
    until(antics, () => atStation(antics, 't', 'cogitator-repair', 'repair'), 2000)
  })
})

describe('the Techmarine fixed, and leading its repair chat', () => {
  it('fixed: walks to the lead, salutes once facing it, then stands at ease by the cogitator', () => {
    const antics = scene({ id: 'm', role: 'magos', state: 'idle', lead: true, doorId: 'door-left' },
      { id: 't', role: 'techmarine', state: 'repairing', doorId: 'door-left' })
    until(antics, () => playing(antics, 't', 'repair'))
    setState(antics, 't', 'fixed')
    let salutes = 0
    let facedLead = false
    let offSpot = Infinity
    let previous: AnticsAction = 'repair'
    steps(antics, 2400, () => {
      const actor = actorOf(antics, 't')!, lead = actorOf(antics, 'm')!
      if (actor.action === 'salute' && previous !== 'salute') {
        salutes++
        facedLead = actor.surfaceId === lead.surfaceId && actor.facing === (lead.x > actor.x ? 'right' : 'left')
        offSpot = Math.abs(actor.x - besideSpot(lead))
      }
      previous = actor.action
    })
    expect(salutes).toBe(1)
    expect(facedLead).toBe(true)
    // It salutes from its spot beside the lead, not from anywhere near it.
    expect(offSpot).toBeLessThanOrEqual(4)
    const station = stationOf('cogitator-repair')
    expect(actorOf(antics, 't')).toMatchObject({ surfaceId: 'gantry', x: station.x + 44, action: 'idle',
      facing: station.facing })
  })

  it('leads its own repair chat: herds a stray worker back to work, playing herd', () => {
    const antics = scene({ id: 't', role: 'techmarine', state: 'repairing', lead: true, doorId: 'door-left' },
      { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' },
      { id: 'i1', role: 'inquisitor', state: 'working', doorId: 'door-right' })
    until(antics, () => playing(antics, 't', 'repair') && playing(antics, 'a1', 'type'))
    sendOff(antics, 'a1', { surfaceId: 'floor', x: 1400 })
    until(antics, () => playing(antics, 't', 'herd'), 2000)
    const lead = actorOf(antics, 't')!, stray = actorOf(antics, 'a1')!
    expect(stray.surfaceId).toBe(lead.surfaceId)
    expect(Math.abs(stray.x - lead.x)).toBeLessThanOrEqual(90)
    expect(mindOf(antics, 'a1')!.graceMs).toBeGreaterThan(0)
    until(antics, () => playing(antics, 'a1', 'type'), 2000)
    // Back to its own repair afterwards.
    until(antics, () => atStation(antics, 't', 'cogitator-repair', 'repair'), 2000)
  })
})

describe('a dooder carried over a relayout keeps what it did once in its state', () => {
  /** A new engine on the same scene with every dooder carried over where it stands, as the stage does on a relayout. */
  function carried(old: Antics): Antics {
    const next = createAntics(FIXTURE_SCENE, SEED)
    for (const mind of old.minds) {
      const actor = actorOf(old, mind.id)!
      expect(carryDooder(next, { id: mind.id, role: mind.role, state: mind.state, lead: mind.lead },
        { surfaceId: actor.surfaceId ?? 'floor', x: actor.x, facing: actor.facing }, carriedFlagsOf(old, mind.id))).toBe(true)
    }
    return next
  }

  it('a fixed Techmarine that saluted never salutes again after the carry', () => {
    const old = scene({ id: 'm', role: 'magos', state: 'idle', lead: true, doorId: 'door-left' },
      { id: 't', role: 'techmarine', state: 'repairing', doorId: 'door-left' })
    until(old, () => playing(old, 't', 'repair'))
    setState(old, 't', 'fixed')
    until(old, () => playing(old, 't', 'salute'), 2400)
    until(old, () => !playing(old, 't', 'salute'), 200)
    expect(carriedFlagsOf(old, 't').saluted).toBe(true)
    const next = carried(old)
    let salutes = 0
    steps(next, 1200, () => { if (playing(next, 't', 'salute')) salutes++ })
    expect(salutes).toBe(0)
  })

  it('a failed dooder past its stumble never stumbles again after the carry: it rests, then leaves', () => {
    const old = scene({ id: 'a', role: 'acolyte', state: 'working', doorId: 'door-left' })
    until(old, () => playing(old, 'a', 'type'))
    setState(old, 'a', 'failed')
    until(old, () => mindOf(old, 'a')!.phase === 'rest', 300)
    expect(carriedFlagsOf(old, 'a')).toEqual({ leaving: false, saluted: false, stumbled: true })
    const next = carried(old)
    let stumbles = 0
    until(next, () => actorOf(next, 'a') === undefined, 3000, () => { if (playing(next, 'a', 'stumble')) stumbles++ })
    expect(stumbles).toBe(0)
  })

  it('a fresh carry with no flags acts its state out from the start, as before', () => {
    const old = scene({ id: 'a', role: 'acolyte', state: 'working', doorId: 'door-left' })
    steps(old, 5)
    expect(carriedFlagsOf(old, 'a')).toEqual({ leaving: false, saluted: false, stumbled: false })
    expect(mindOf(carried(old), 'a')!.phase).toBe('start')
  })
})

describe('the Techmarine salute', () => {
  it('fixed: standing near the lead is not enough; it walks onto its spot before it salutes', () => {
    // The lead waits at the herd spot (floor, x 700), so its first beside spot is x 644.
    const antics = scene({ id: 'm', role: 'magos', state: 'waiting', lead: true, doorId: 'door-left' },
      { id: 't', role: 'techmarine', state: 'idle', doorId: 'door-left' })
    until(antics, () => playing(antics, 'm', 'wave'))
    until(antics, () => actorOf(antics, 't')!.route.length === 0 && mindOf(antics, 't')!.phase === 'start')
    Object.assign(actorOf(antics, 't')!, { surfaceId: 'floor', x: 674, y: 600 })
    setState(antics, 't', 'fixed')
    until(antics, () => playing(antics, 't', 'salute'), 300)
    expect(actorOf(antics, 't')!.x).toBeCloseTo(644, 0)
  })
})

describe('idle', () => {
  it('frees its station: an idle dooder drops its claim and steps off the use-point for the next one', () => {
    const single: AnticsScene = { ...FIXTURE_SCENE, stations: [stationOf('cogitator-1'), stationOf('drill-rig')] }
    const antics = createAntics(single, SEED)
    addDooder(antics, { id: 'a1', role: 'acolyte', state: 'working', doorId: 'door-left' })
    addDooder(antics, { id: 'a2', role: 'acolyte', state: 'working', doorId: 'door-right' })
    until(antics, () => atStation(antics, 'a1', 'cogitator-1', 'type') || atStation(antics, 'a2', 'cogitator-1', 'type'))
    const typist = atStation(antics, 'a1', 'cogitator-1', 'type') ? 'a1' : 'a2'
    const other = typist === 'a1' ? 'a2' : 'a1'
    setState(antics, typist, 'idle')
    expect(mindOf(antics, typist)!.stationId).toBeNull()
    const cogitator = stationOf('cogitator-1')
    let shared = 0
    const countShared = () => {
      const onPoint = antics.world.actors.filter((actor) => actor.surfaceId === cogitator.surfaceId &&
        Math.abs(actor.x - cogitator.x) < 0.5)
      if (onPoint.length > 1) shared++
    }
    until(antics, () => atStation(antics, other, 'cogitator-1', 'type'), 2000, countShared)
    steps(antics, 300, countShared)
    expect(shared).toBe(0)
    const idler = actorOf(antics, typist)!
    expect(idler).toMatchObject({ action: 'idle', surfaceId: cogitator.surfaceId })
    expect(Math.abs(idler.x - cogitator.x)).toBeGreaterThanOrEqual(24)
    expect(Math.abs(idler.x - cogitator.x)).toBeLessThanOrEqual(40)
  })
})

describe('the lead: herded grace and its own waiting', () => {
  it('lets a herded dooder make no detour during its grace, then detour again', () => {
    const antics = strays()
    // The lead herds a2 (furthest) first, then a1, whose cogitator is close by.
    until(antics, () => mindOf(antics, 'a1')!.graceMs > 0, 3000)
    const a1 = mindOf(antics, 'a1')!
    let detoursInGrace = 0
    let slotsEndedInGrace = 0
    // Every work slot ends at once: without the grace a 45% detour chance per slot would show almost at once.
    until(antics, () => a1.graceMs <= 0, 300, () => {
      if (a1.phase === 'work') {
        a1.timerMs = 0
        slotsEndedInGrace++
      }
      if (a1.phase === 'errand') detoursInGrace++
    })
    expect(slotsEndedInGrace).toBeGreaterThan(100)
    expect(detoursInGrace).toBe(0)
    until(antics, () => a1.phase === 'errand', 300, () => { if (a1.phase === 'work') a1.timerMs = 0 })
  })

  it('does not herd while it is itself waiting, and waves at the herd spot instead', () => {
    const antics = strays()
    setState(antics, 'm', 'waiting')
    let herds = 0
    steps(antics, 900, () => { if (playing(antics, 'm', 'herd')) herds++ })
    expect(herds).toBe(0)
    expect(playing(antics, 'm', 'wave')).toBe(true)
    expect(actorOf(antics, 'm')).toMatchObject({ surfaceId: FIXTURE_SCENE.herdSpot.surfaceId })
  })
})

describe('determinism', () => {
  it('gives the same scene for the same seed and states', () => {
    const run = () => {
      const antics = scene({ id: 'm', role: 'magos', state: 'working', lead: true, doorId: 'door-left' },
        { id: 'a1', role: 'acolyte', state: 'working' }, { id: 'a2', role: 'acolyte', state: 'arrive' },
        { id: 'i1', role: 'inquisitor', state: 'waiting' }, { id: 's1', role: 'servitor', state: 'working' },
        { id: 't', role: 'techmarine', state: 'repairing' })
      steps(antics, 1500)
      setState(antics, 'a2', 'failed')
      setState(antics, 't', 'fixed')
      steps(antics, 1500, () => undefined)
      return { world: snapshot(antics.world), minds: antics.minds }
    }
    expect(run()).toEqual(run())
  })
})
