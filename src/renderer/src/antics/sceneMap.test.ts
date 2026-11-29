import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng } from '../../../../scripts/mascotFrames.mjs'
import sceneJson from '../assets/antics/scene/scene.json'
import { buildGraph, findRoute } from './engine/graph'
import type { AnticsScene } from './engine/types'
import { layoutScene, loadSceneMap, SCENE_IMAGES, STATION_GAP, type SceneLayout, type SceneMap } from './sceneMap'

const SCENE_DIR = join(__dirname, '..', 'assets', 'antics', 'scene')
const MAP = loadSceneMap(sceneJson)
/** The app's sidebar column (`styles.css`): the scene's stage is the window right of it. */
const SIDEBAR = 272
const WINDOWS = [{ width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }]
/** Each window as a whole (the epic Agent tab's stage is close to it) and as the folder chat's stage, plus the smallest stage. */
const STAGES = [
  ...WINDOWS,
  ...WINDOWS.map(({ width, height }) => ({ width: width - SIDEBAR, height })),
  { width: 1024 - SIDEBAR, height: 680 }
]

/** A deep copy of scene.json with `edit` applied, for invalid and crowded maps. */
function mapWith(edit: (map: SceneMap) => void): unknown {
  const copy = structuredClone(sceneJson) as unknown as SceneMap
  edit(copy)
  return copy
}

const surfaceY = (scene: AnticsScene, id: string): number => scene.surfaces.find((surface) => surface.id === id)!.y

/** Every unordered pair of `items`. */
const pairs = <T>(items: T[]): Array<[T, T]> => items.flatMap((a, i) => items.slice(i + 1).map((b): [T, T] => [a, b]))

/** The alpha > 16 box of a decoded PNG as fractions of its size: left, top, right, bottom. */
function alphaBox(img: { width: number; height: number; data: Uint8Array }): number[] {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1
  for (let i = 0; i < img.width * img.height; i++) {
    if (img.data[i * 4 + 3]! <= 16) continue
    const x = i % img.width, y = Math.floor(i / img.width)
    x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1)
  }
  return [x0 / img.width, y0 / img.height, x1 / img.width, y1 / img.height]
}

/** Every surface, station and the herd spot reached from every door through the engine's pathing. */
function expectReachable(scene: AnticsScene): void {
  const graph = buildGraph(scene)
  expect(graph.rejected).toEqual([])
  expect(scene.doors.length).toBeGreaterThan(0)
  const goals = [
    ...scene.surfaces.map((surface) => ({ id: surface.id, surfaceId: surface.id, x: surface.x + surface.width / 2 })),
    ...scene.stations, { id: 'herd', ...scene.herdSpot }
  ]
  for (const door of scene.doors) {
    expect(scene.surfaces.find((surface) => surface.id === door.surfaceId)?.kind).toBe('floor')
    for (const goal of goals) expect(findRoute(graph, door, goal, 'walk'), `${door.id} -> ${goal.id}`).not.toBeNull()
  }
}

/** Station use-points `STATION_GAP` from their surface's ends and from each other (between points, so a deck may be above). */
function expectStationSpacing(scene: AnticsScene): void {
  for (const station of scene.stations) {
    const surface = scene.surfaces.find((item) => item.id === station.surfaceId)!
    expect(station.x - surface.x, `${station.id} from ${surface.id}'s left end`).toBeGreaterThanOrEqual(STATION_GAP)
    expect(surface.x + surface.width - station.x, `${station.id} from ${surface.id}'s right end`).toBeGreaterThanOrEqual(STATION_GAP)
  }
  for (const [a, b] of pairs(scene.stations)) {
    const apart = Math.hypot(a.x - b.x, surfaceY(scene, a.surfaceId) - surfaceY(scene, b.surfaceId))
    expect(apart, `${a.id} to ${b.id}`).toBeGreaterThanOrEqual(STATION_GAP)
  }
}

/** Every prop inside the stage, and no two station props overlapping. */
function expectPropsFit(layout: SceneLayout): void {
  for (const { id, box } of layout.props) {
    expect(box.x, id).toBeGreaterThanOrEqual(0)
    expect(box.y, id).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, id).toBeLessThanOrEqual(layout.width)
    expect(box.y + box.height, id).toBeLessThanOrEqual(layout.height)
  }
  const stationProps = layout.props.filter((prop) => layout.scene.stations.some((station) => station.id === prop.id))
  for (const [{ id: aId, box: a }, { id: bId, box: b }] of pairs(stationProps)) {
    const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
    expect(apart, `${aId} and ${bId}`).toBe(true)
  }
}

/** Every ladder drawn with the one ladder.png, its trimmed art stretched from the floor to above its deck. */
function expectLadders(layout: SceneLayout): void {
  const { ladders } = layout.scene
  const drawn = layout.props.filter((prop) => ladders.some((ladder) => ladder.id === prop.id))
  expect(drawn.length).toBe(ladders.length)
  expect(new Set(ladders.map((ladder) => Math.round(ladder.bottom - ladder.top))).size, 'ladder heights').toBe(ladders.length)
  const trim = MAP.art.ladder!.trim
  for (const prop of drawn) {
    const ladder = ladders.find((item) => item.id === prop.id)!
    expect(prop.image).toBe('ladder')
    expect(prop.box.y + prop.box.height).toBeCloseTo(ladder.bottom, 6)
    expect(prop.box.y).toBeLessThan(ladder.top)
    expect(prop.box.x + prop.box.width / 2).toBeCloseTo(ladder.x, 6)
    expect(prop.imageRect.height * (trim[3] - trim[1])).toBeCloseTo(prop.box.height, 6)
  }
}

describe('scene.json and the scene art', () => {
  it('names exactly the PNGs in assets/antics/scene', () => {
    const files = readdirSync(SCENE_DIR).filter((file) => file.endsWith('.png')).map((file) => file.slice(0, -4)).sort()
    expect([...SCENE_IMAGES].sort()).toEqual(files)
  })

  it("gives every prop image's aspect ratio and alpha > 16 box as fractions of the image's own size", () => {
    for (const [name, art] of Object.entries(MAP.art)) {
      const img = decodePng(readFileSync(join(SCENE_DIR, `${name}.png`)))
      expect(art.aspect, name).toBeCloseTo(img.width / img.height, 3)
      // Fractions, not pixels: a downscale of the art (DM-1174) keeps them within this tolerance.
      alphaBox(img).forEach((value, i) => expect(Math.abs(art.trim[i]! - value), `${name} trim[${i}]`).toBeLessThan(0.005))
    }
  })
})

describe.each(STAGES)('layoutScene at $width x $height', (stage) => {
  const layout: SceneLayout = layoutScene(MAP, stage)
  const { scene } = layout

  it('reaches every surface, station and the herd spot from every door through the engine pathing, with doors on the floor', () => {
    expectReachable(scene)
  })

  it('keeps at least three cogitators, one of them allowing repair, and the carry pair', () => {
    const cogitators = scene.stations.filter((station) => station.id.startsWith('cogitator') && station.allows.includes('type'))
    expect(cogitators.length).toBeGreaterThanOrEqual(3)
    expect(cogitators.some((station) => station.allows.includes('repair'))).toBe(true)
    expect(scene.stations.filter((station) => station.allows.includes('carry')).map((station) => station.id).sort())
      .toEqual(['cargo-hopper', 'crate-stack'])
  })

  it(`keeps stations ${STATION_GAP} px apart and ${STATION_GAP} px from their surface's ends`, () => {
    expectStationSpacing(scene)
  })

  it('draws every prop inside the stage, and no two station props overlap', () => {
    expectPropsFit(layout)
  })

  it('draws every ladder, of whatever height, with the one ladder.png stretched to the deck it climbs to', () => {
    expectLadders(layout)
  })

  it('stands the stations on the surfaces their props are drawn on', () => {
    for (const station of scene.stations) {
      const prop = layout.props.find((item) => item.id === station.id)!
      expect(prop.box.y + prop.box.height, station.id).toBeCloseTo(surfaceY(scene, station.surfaceId), 6)
      expect(station.x).toBeGreaterThan(prop.box.x)
      expect(station.x).toBeLessThan(prop.box.x + prop.box.width)
    }
  })
})

describe('layoutScene fitting', () => {
  it('keeps every prop on a wide stage and drops only decoration on the smallest', () => {
    expect(layoutScene(MAP, { width: 1440, height: 900 }).dropped).toEqual([])
    const small = layoutScene(MAP, { width: 1024 - SIDEBAR, height: 680 })
    const decoration = MAP.props.filter((item) => item.kind === 'prop' && !item.stations && !item.door).map((item) => item.id)
    for (const id of small.dropped) expect(decoration).toContain(id)
    expect(small.scene.stations).toHaveLength(5)
  })

  it(`drops a station prop crowded within ${STATION_GAP} px of another, never squeezing it`, () => {
    const crowded = loadSceneMap(mapWith((map) => {
      map.props.find((item) => item.id === 'cargo-hopper')!.x = { anchor: 'center', offset: 40 }
    }))
    const layout = layoutScene(crowded, { width: 1440, height: 900 })
    expect(layout.dropped).toEqual(['cargo-hopper'])
    expect(layout.scene.stations.map((station) => station.id)).not.toContain('cargo-hopper')
    expect(layout.props.map((prop) => prop.id)).not.toContain('cargo-hopper')
  })

  it(`drops a station within ${STATION_GAP} px of its surface's end with its prop`, () => {
    const edge = loadSceneMap(mapWith((map) => {
      map.props.find((item) => item.id === 'cogitator-b')!.x = { anchor: 'right', offset: 70 }
    }))
    const layout = layoutScene(edge, { width: 1440, height: 900 })
    expect(layout.dropped).toContain('cogitator-b')
    expect(layout.scene.stations.map((station) => station.id)).not.toContain('cogitator-b')
  })

  it('drops a platform no door can reach with everything on it', () => {
    const noLadder = loadSceneMap(mapWith((map) => {
      map.props.find((item) => item.id === 'ladder-catwalk')!.x = { anchor: 'left', offset: -40 }
    }))
    const layout = layoutScene(noLadder, { width: 1440, height: 900 })
    expect(layout.dropped).toEqual(expect.arrayContaining(['ladder-catwalk', 'catwalk', 'cogitator-b', 'joke-rite-7']))
    expect(layout.scene.surfaces.map((surface) => surface.id)).toEqual(['floor', 'girder'])
  })
})

describe('loadSceneMap', () => {
  it('refuses an unknown prop, naming it', () => {
    const json = mapWith((map) => { Object.assign(map.props[5]!, { image: 'necron-overlord' }) })
    expect(() => loadSceneMap(json)).toThrow(/props\.5\.image: unknown prop "necron-overlord"/)
  })

  it('refuses an unknown station action, naming it', () => {
    const json = mapWith((map) => {
      const cogitator = map.props.find((item) => item.id === 'cogitator-a')!
      if (cogitator.kind === 'prop') Object.assign(cogitator.stations![0]!, { allows: ['type', 'reanimate'] })
    })
    expect(() => loadSceneMap(json)).toThrow(/unknown action "reanimate"/)
  })

  it('refuses a ladder drawn with any image but ladder.png', () => {
    const json = mapWith((map) => { Object.assign(map.props.find((item) => item.id === 'ladder-girder')!, { image: 'platform-girder' }) })
    expect(() => loadSceneMap(json)).toThrow(/every ladder draws ladder\.png/)
  })

  it('refuses broken references: an unknown platform, a duplicate station, a station on the wall, no door', () => {
    expect(() => loadSceneMap(mapWith((map) => {
      const ladder = map.props.find((item) => item.id === 'ladder-girder')!
      if (ladder.kind === 'ladder') ladder.to = 'gantry'
    }))).toThrow(/climbs to "gantry", which is not an earlier platform/)
    expect(() => loadSceneMap(mapWith((map) => {
      const station = map.props.find((item) => item.id === 'cogitator-c')!
      if (station.kind === 'prop') station.stations![0]!.id = 'cogitator-a'
    }))).toThrow(/duplicate station id "cogitator-a"/)
    expect(() => loadSceneMap(mapWith((map) => {
      const skull = map.props.find((item) => item.id === 'servo-skull')!
      if (skull.kind === 'prop') skull.stations = [{ id: 'skull', at: 0.5, facing: 'left', allows: ['inspect'] }]
    }))).toThrow(/a wall prop has no station or door/)
    expect(() => loadSceneMap(mapWith((map) => {
      const door = map.props.find((item) => item.id === 'door')!
      if (door.kind === 'prop') delete door.door
    }))).toThrow(/the map has no door/)
  })

  it('refuses image pixels where fractions belong, and unknown fields', () => {
    expect(() => loadSceneMap(mapWith((map) => { map.art['cogitator-a']!.trim = [47, 133, 1207, 1124] }))).toThrow(/art\.cogitator-a\.trim/)
    expect(() => loadSceneMap(mapWith((map) => { Object.assign(map, { floorY: 864 }) }))).toThrow(/floorY/)
  })
})
