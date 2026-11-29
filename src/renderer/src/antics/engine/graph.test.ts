import { describe, expect, it } from 'vitest'
import { MIN_SIDE_JUMP_REACH, TOP_JUMP_REACH } from '../../mascot/motion'
import { FIXTURE_SCENE } from './fixtureScene'
import { buildGraph, CLIMB_SPEED, findRoute, JUMP_MS, jumpWithinReach, RUN_SPEED, WALK_SPEED } from './graph'
import type { AnticsScene } from './types'

describe('jumpWithinReach', () => {
  it('follows the mascot reach rules: rises up to TOP_JUMP_REACH, spans up to MIN_SIDE_JUMP_REACH, drops any height', () => {
    expect(jumpWithinReach(600, 600 - TOP_JUMP_REACH, MIN_SIDE_JUMP_REACH)).toBe(true)
    expect(jumpWithinReach(600, 600 - TOP_JUMP_REACH - 1, 10)).toBe(false)
    expect(jumpWithinReach(600, 500, -MIN_SIDE_JUMP_REACH - 1)).toBe(false)
    expect(jumpWithinReach(200, 600, 60)).toBe(true)
  })
})

describe('buildGraph', () => {
  it('joins the fixture ladder and both jump links', () => {
    expect(buildGraph(FIXTURE_SCENE).rejected).toEqual([])
  })

  it('rejects a ladder that ends on no surface and a jump out of reach both ways', () => {
    const scene: AnticsScene = {
      ...FIXTURE_SCENE,
      ladders: [{ id: 'dangling', x: 900, top: 300, bottom: 600 }],
      jumps: [{ id: 'too-far', a: { surfaceId: 'floor', x: 100 }, b: { surfaceId: 'gantry', x: 650 } }]
    }
    expect(buildGraph(scene).rejected).toEqual(['dangling', 'too-far'])
  })
})

describe('findRoute', () => {
  const graph = buildGraph(FIXTURE_SCENE)

  it('routes floor → ladder → gantry → jump → upper deck to the station, with leg times from the speeds', () => {
    const legs = findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'upper', x: 1000 }, 'walk')!
    expect(legs.map((leg) => leg.kind)).toEqual(['walk', 'climb', 'walk', 'jump', 'walk'])
    expect(legs.map((leg) => [leg.toX, leg.toY, leg.surfaceId])).toEqual([
      [400, 600, 'floor'], [400, 450, 'gantry'], [680, 450, 'gantry'], [790, 360, 'upper'], [1000, 360, 'upper']
    ])
    expect(legs.map((leg) => leg.durationMs)).toEqual([
      360 / WALK_SPEED * 1000, 150 / CLIMB_SPEED * 1000, 280 / WALK_SPEED * 1000, JUMP_MS, 210 / WALK_SPEED * 1000
    ])
  })

  it('walks straight along one surface, and runs at run speed', () => {
    const legs = findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'floor', x: 400 }, 'run')!
    expect(legs).toEqual([{ kind: 'run', fromX: 40, fromY: 600, toX: 400, toY: 600, surfaceId: 'floor',
      durationMs: 360 / RUN_SPEED * 1000 }])
    expect(findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'floor', x: 40 }, 'walk')).toEqual([])
  })

  it('uses a jump link only within reach: the shelf is unreachable from below but drops to the gantry', () => {
    expect(findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'shelf', x: 180 }, 'walk')).toBeNull()
    const down = findRoute(graph, { surfaceId: 'shelf', x: 180 }, { surfaceId: 'floor', x: 40 }, 'walk')!
    expect(down.map((leg) => leg.kind)).toEqual(['walk', 'jump', 'walk', 'climb', 'walk'])
  })

  it('reports a surface nothing links to, and points off any surface, as unreachable', () => {
    expect(findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'ledge', x: 1300 }, 'walk')).toBeNull()
    expect(findRoute(graph, { surfaceId: 'floor', x: 40 }, { surfaceId: 'gantry', x: 900 }, 'walk')).toBeNull()
    expect(findRoute(graph, { surfaceId: 'nowhere', x: 40 }, { surfaceId: 'floor', x: 90 }, 'walk')).toBeNull()
  })
})
