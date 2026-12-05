import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodePng } from '../../../../scripts/mascotFrames.mjs'
import sceneJson from '../assets/antics/scene/scene.json'
import { buildGraph, findRoute } from './engine/graph'
import type { AnticsScene } from './engine/types'
import { layoutScene, layoutShift, loadSceneMap, MAX_STAGE_HEIGHT, MIN_SCENE_UNIT, SCENE_IMAGES, STATION_GAP, stageHeightFor, type SceneLayout, type SceneMap } from './sceneMap'

const SCENE_DIR = join(__dirname, '..', 'assets', 'antics', 'scene')
const MAP = loadSceneMap(sceneJson)
/** The app's sidebar column (`styles.css`): the scene's stage is the window right of it. */
const SIDEBAR = 272
const WINDOWS = [{ width: 1024, height: 768 }, { width: 1440, height: 900 }, { width: 1920, height: 1080 }, { width: 2560, height: 1440 }]
/**
 * Each window as a whole (the epic Agent tab's stage is close to it) and as the folder chat's stage, the smallest stage,
 * and the short stages that end at the composer or docked prompt (DM-1084: 1024 and 744 wide at 447, 1160 at 607).
 */
const STAGES = [
  ...WINDOWS,
  ...WINDOWS.map(({ width, height }) => ({ width: width - SIDEBAR, height })),
  { width: 1024 - SIDEBAR, height: 680 },
  { width: 1024, height: 447 }, { width: 744, height: 447 }, { width: 1160, height: 607 }
]
/** The ids of every station, door, platform and ladder: what a stage may never drop (only decoration may). */
const ESSENTIAL = MAP.props.filter((item) => item.kind !== 'prop' || item.stations || item.door).map((item) => item.id)

/** A deep copy of scene.json with `edit` applied, for invalid and crowded maps. */
function mapWith(edit: (map: SceneMap) => void): unknown {
  const copy = structuredClone(sceneJson) as unknown as SceneMap
  edit(copy)
  return copy
}

const surfaceY = (scene: AnticsScene, id: string): number => scene.surfaces.find((surface) => surface.id === id)!.y

/** The stage the fitting tests lay out on. */
const WIDE = { width: 1440, height: 900 }
type JsonProp = Record<string, unknown>
const propOf = (id: string): JsonProp => structuredClone(sceneJson.props.find((item) => item.id === id)!) as JsonProp
const CATWALK = propOf('catwalk')
const CATWALK_LADDER = propOf('ladder-catwalk')

/** scene.json's art with only its door and `props` placed, for testing one fitting rule at a time. */
function minimalMap(props: JsonProp[], herd: unknown = { on: 'floor', x: { anchor: 'center', offset: 0 } }): SceneMap {
  return loadSceneMap({ ...sceneJson, props: [propOf('door'), ...props], herd })
}

/** A narrow (about 36 px wide at 900 px) sign standing at an anchored x, optionally with one station at its centre. */
function narrow(id: string, on: string, x: { anchor: string; offset: number }, station: boolean): JsonProp {
  return { kind: 'prop', id, image: 'joke-no-necrons', layer: on === 'floor' ? 'floor' : 'deck', on, x, height: 50,
    ...(station ? { stations: [{ id, at: 0.5, facing: 'left', allows: ['type'] }] } : {}) }
}
const cogs = (id: string, on: string, anchor: string, offset: number): JsonProp => narrow(id, on, { anchor, offset }, true)
const decor = (id: string, on: string, anchor: string, offset: number): JsonProp => narrow(id, on, { anchor, offset }, false)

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

/** Why a door does not stand on the floor or cannot reach a surface, a station or the herd spot through the engine's pathing. */
function unreachable(scene: AnticsScene): string[] {
  const graph = buildGraph(scene)
  const goals = [
    ...scene.surfaces.map((surface) => ({ id: surface.id, surfaceId: surface.id, x: surface.x + surface.width / 2 })),
    ...scene.stations, { id: 'herd', ...scene.herdSpot }
  ]
  return [
    ...graph.rejected.map((id) => `${id} joins nothing`),
    ...scene.doors.flatMap((door) => [
      ...(scene.surfaces.find((surface) => surface.id === door.surfaceId)?.kind === 'floor' ? [] : [`${door.id} is not on the floor`]),
      ...goals.filter((goal) => !findRoute(graph, door, goal, 'walk')).map((goal) => `${door.id} -> ${goal.id}`)
    ])
  ]
}

/** Station use-points nearer than `STATION_GAP` to their surface's ends or to each other (between points: a deck may be above). */
function crowdedStations(scene: AnticsScene): string[] {
  const ends = scene.stations.flatMap((station) => {
    const surface = scene.surfaces.find((item) => item.id === station.surfaceId)!
    const room = Math.min(station.x - surface.x, surface.x + surface.width - station.x)
    return room < STATION_GAP ? [`${station.id} is ${room.toFixed(1)} px from an end of ${surface.id}`] : []
  })
  const pairsTooNear = pairs(scene.stations).flatMap(([a, b]) => {
    const apart = Math.hypot(a.x - b.x, surfaceY(scene, a.surfaceId) - surfaceY(scene, b.surfaceId))
    return apart < STATION_GAP ? [`${a.id} and ${b.id} are ${apart.toFixed(1)} px apart`] : []
  })
  return [...ends, ...pairsTooNear]
}

/** Props outside the stage, and station props that overlap. */
function misfits(layout: SceneLayout): string[] {
  const outside = layout.props.filter(({ box }) => box.x < 0 || box.y < 0 || box.x + box.width > layout.width ||
    box.y + box.height > layout.height).map(({ id }) => `${id} leaves the stage`)
  const stationProps = layout.props.filter((prop) => layout.scene.stations.some((station) => station.id === prop.id))
  const overlapping = pairs(stationProps).filter(([{ box: a }, { box: b }]) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
    .map(([a, b]) => `${a.id} overlaps ${b.id}`)
  return [...outside, ...overlapping]
}

/** Ladders not drawn as the one ladder.png with its trimmed art stretched from the floor to above its deck. */
function ladderProblems(layout: SceneLayout): string[] {
  const trim = MAP.art.ladder!.trim
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6
  return layout.scene.ladders.flatMap((ladder) => {
    const prop = layout.props.find((item) => item.id === ladder.id)
    if (!prop) return [`${ladder.id} is not drawn`]
    const { box, imageRect } = prop
    const ok = prop.image === 'ladder' && near(box.y + box.height, ladder.bottom) && box.y < ladder.top &&
      near(box.x + box.width / 2, ladder.x) && near(imageRect.height * (trim[3] - trim[1]), box.height)
    return ok ? [] : [`${ladder.id} is not ladder.png stretched from the floor to its deck`]
  })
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
    expect(scene.doors.length).toBeGreaterThan(0)
    expect(unreachable(scene)).toEqual([])
  })

  it('keeps at least three cogitators, one of them allowing repair, and the carry pair', () => {
    const cogitators = scene.stations.filter((station) => station.id.startsWith('cogitator') && station.allows.includes('type'))
    expect(cogitators.length).toBeGreaterThanOrEqual(3)
    expect(cogitators.some((station) => station.allows.includes('repair'))).toBe(true)
    expect(scene.stations.filter((station) => station.allows.includes('carry')).map((station) => station.id).sort())
      .toEqual(['cargo-hopper', 'crate-stack'])
  })

  it('keeps stations 80 px apart and 80 px from their surface ends', () => {
    expect(STATION_GAP).toBe(80)
    expect(crowdedStations(scene)).toEqual([])
  })

  it('draws every prop inside the stage, and no two station props overlap', () => {
    expect(misfits(layout)).toEqual([])
  })

  it('draws every ladder, of whatever height, with the one ladder.png stretched to the deck it climbs to', () => {
    expect(new Set(scene.ladders.map((ladder) => Math.round(ladder.bottom - ladder.top))).size).toBe(scene.ladders.length)
    expect(ladderProblems(layout)).toEqual([])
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
})

describe('layoutScene on short stages', () => {
  it('drops no station, door, platform or ladder on any scene span from 540 to 2560 px wide and 440 to 1440 px high', () => {
    const widths = [540, 563, 600, 640, 744, 1024, 1160, 1440, 1920, 1940, 2560, ...Array.from({ length: 102 }, (_, i) => 540 + i * 20)]
    const lost = widths.flatMap((width) => Array.from({ length: 501 }, (_, i) => 440 + i * 2)
      .flatMap((height) => layoutScene(MAP, { width, height }).dropped.filter((id) => ESSENTIAL.includes(id))
        .map((id) => `${id} at ${width}x${height}`)))
    expect(lost).toEqual([])
  })

  it(`never draws the scene above its committed size: one unit is at most ${MAX_STAGE_HEIGHT} / designHeight = 1.2 px on any stage`, () => {
    expect(MAX_STAGE_HEIGHT / MAP.designHeight).toBe(1.2)
    const widths = [540, 1024, 1440, 1920, 2560, 3840, ...Array.from({ length: 102 }, (_, i) => 540 + i * 20)]
    const over = widths.flatMap((width) => Array.from({ length: 51 }, (_, i) => 440 + i * 40)
      .map((height) => ({ width, height, unit: layoutScene(MAP, { width, height }).unit })).filter(({ unit }) => unit > 1.2 + 1e-9)
      .map(({ width, height, unit }) => `${unit} at ${width}x${height}`))
    expect(over).toEqual([])
    // A 1920x1080 stage reaches the cap; a 2560x1440 one keeps it, its floor line still from its own height.
    expect(layoutScene(MAP, { width: 1920, height: 1080 }).unit).toBeCloseTo(1.2, 9)
    const tall = layoutScene(MAP, { width: 2560, height: 1440 })
    expect(tall.unit).toBeCloseTo(1.2, 9)
    expect(tall.floorY).toBeGreaterThan(layoutScene(MAP, { width: 1920, height: 1080 }).floorY)
  })

  it('lays the scene over a region of the stage: its own width, starting at the region, the floor from the whole stage', () => {
    const whole = layoutScene(MAP, { width: 1440, height: 640 })
    const column = layoutScene(MAP, { width: 1440, height: 640 }, { x: 0, width: 1160 })
    expect(column.x).toBe(0)
    expect(column.width).toBe(1160)
    expect(column.floorY).toBe(whole.floorY)
    expect(column.dropped.filter((id) => ESSENTIAL.includes(id))).toEqual([])
    const repair = column.scene.stations.find((station) => station.allows.includes('repair'))!
    expect(repair.x).toBeLessThan(1160)
    expect(layoutScene(MAP, { width: 1440, height: 640 }, { x: 40, width: 1160 }).x).toBe(40)
  })

  it('keeps the stations apart on a short stage by spreading floor offsets over its width, not its shrunken unit', () => {
    const short = layoutScene(MAP, { width: 1024, height: 447 })
    const tall = layoutScene(MAP, { width: 1024, height: 900 })
    expect(short.unit).toBeLessThan(tall.unit)
    const x = (layout: SceneLayout, id: string): number => layout.scene.stations.find((station) => station.id === id)!.x
    // Floor stations anchored to the stage keep their place across its width though the props shrink.
    expect(x(short, 'cogitator-c')).toBeCloseTo(x(tall, 'cogitator-c'), 0)
    expect(x(short, 'cogitator-a')).toBeCloseTo(x(tall, 'cogitator-a'), 0)
  })
})

describe('layoutScene with a capped unit (a short chat floor band, DM-1106)', () => {
  it(`shrinks a short epic stage's scene to a capped unit, down to MIN_SCENE_UNIT (${MIN_SCENE_UNIT}), losing no essential prop`, () => {
    // The epic Agent tab at 1024x768: a 744 px centre column, the floor line on the composer (613) or on a card docked
    // above it (533, 481).
    for (const floorY of [613, 533, 481]) {
      const viewport = { width: 1024, height: stageHeightFor(MAP, 1024, floorY) }
      const own = layoutScene(MAP, viewport, { x: 0, width: 744 })
      const door = (layout: SceneLayout): number => layout.floorY - layout.props.find((prop) => prop.id === 'door')!.box.y
      for (const cap of [MIN_SCENE_UNIT, 0.37, 0.45, 0.6]) {
        const small = layoutScene(MAP, { ...viewport, maxUnit: cap }, { x: 0, width: 744 })
        expect(small.unit, `${cap} at ${floorY}`).toBe(Math.min(cap, own.unit))
        // Only the props and dooders shrink: the floor line stays on the backdrop's, the door scales with the unit.
        expect(small.floorY).toBe(own.floorY)
        expect(door(small)).toBeCloseTo(door(own) * small.unit / own.unit, 6)
        expect(small.dropped.filter((id) => ESSENTIAL.includes(id)), `${cap} at ${floorY}`).toEqual([])
        expect(small.scene.doors.length).toBeGreaterThan(0)
      }
    }
  })

  it('keeps the catwalk station cogitator-b on a short epic stage down to MIN_SCENE_UNIT: the station gap shrinks with the unit', () => {
    const viewport = { width: 1024, height: stageHeightFor(MAP, 1024, 613) }
    for (const cap of [MIN_SCENE_UNIT, 0.358, 0.42]) {
      const small = layoutScene(MAP, { ...viewport, maxUnit: cap }, { x: 0, width: 744 })
      expect(small.dropped, `at ${cap}`).not.toContain('cogitator-b')
      expect(small.scene.stations.some((station) => station.id.startsWith('cogitator-b')), `at ${cap}`).toBe(true)
    }
  })

  it('never raises the unit past its own bounds for a cap above them: the 1.2 px cap holds', () => {
    expect(layoutScene(MAP, { width: 1920, height: 1080, maxUnit: 5 }).unit).toBeCloseTo(1.2, 9)
    expect(layoutScene(MAP, { width: 1024, height: 447, maxUnit: 5 }).unit).toBe(layoutScene(MAP, { width: 1024, height: 447 }).unit)
  })
})

describe('layoutShift', () => {
  it('reads a floor-only move as a pure vertical shift: same unit, same props at the same x and size, all moved with the floor', () => {
    // A chat at 1024x768 (scene span 600, unit capped by the span) with a card docked and gone: only the floor line moves.
    const at = (floorY: number): SceneLayout => layoutScene(MAP, { width: 600, height: stageHeightFor(MAP, 600, floorY) })
    const open = at(642)
    const docked = at(460)
    expect(docked.unit).toBe(open.unit)
    expect(layoutShift(open, docked)).toBeCloseTo(460 - 642, 6)
    expect(layoutShift(docked, open)).toBeCloseTo(642 - 460, 6)
    for (const [index, prop] of open.props.entries()) {
      expect(docked.props[index]!.box.x).toBeCloseTo(prop.box.x, 6)
      expect(docked.props[index]!.box.y).toBeCloseTo(prop.box.y + 460 - 642, 6)
    }
  })

  it('moves a height-scaled scene without resizing it, until actual platform headroom runs out', () => {
    const viewport = { width: 1440, height: stageHeightFor(MAP, 1440, 847) }
    const base = layoutScene(MAP, viewport)
    const staged = layoutScene(MAP, { ...viewport, floorY: 775 })
    expect(layoutShift(base, staged)).toBeCloseTo(-72)
    expect(staged.unit).toBe(base.unit)
    // The translated stage keeps the original depth of the backdrop and the fall boundary below its floor.
    expect(staged.height).toBeCloseTo(viewport.height - 72)
    expect(staged.scene.height - staged.floorY).toBeCloseTo(base.scene.height - base.floorY)
    const cramped = layoutScene(MAP, { ...viewport, floorY: 300 })
    expect(cramped.unit).toBeLessThan(base.unit)
    expect(cramped.props.find((prop) => prop.id === 'girder')!.box.y).toBeCloseTo(0)
    expect(cramped.floorY).toBe(300)
  })

  it('reads any other relayout as no shift: a new unit, a new width or another column', () => {
    const tall = layoutScene(MAP, { width: 1128, height: stageHeightFor(MAP, 1128, 642) })
    expect(layoutShift(tall, layoutScene(MAP, { width: 1128, height: stageHeightFor(MAP, 1128, 460) }))).toBeNull()
    expect(layoutShift(tall, layoutScene(MAP, { width: 1000, height: stageHeightFor(MAP, 1000, 642) }))).toBeNull()
    expect(layoutShift(tall, layoutScene(MAP, { width: 1128, height: tall.height }, { x: 40, width: 1128 }))).toBeNull()
    expect(layoutShift(tall, layoutScene(MAP, { width: 1128, height: tall.height }))).toBe(0)
  })
})

describe('layoutScene fitting rules', () => {
  it(`drops a station prop within ${STATION_GAP} px of another use-point though their boxes are apart, never squeezing it`, () => {
    const crowded = layoutScene(minimalMap([cogs('a', 'floor', 'center', 0), cogs('b', 'floor', 'center', 60), cogs('c', 'floor', 'center', -85)]), WIDE)
    expect(crowded.dropped).toEqual(['b'])
    expect(crowded.scene.stations.map((station) => station.id)).toEqual(['a', 'c'])
    // The same prop without a station fits there: only the 80 px rule drops it.
    const fits = layoutScene(minimalMap([cogs('a', 'floor', 'center', 0), decor('b', 'floor', 'center', 60)]), WIDE)
    expect(fits.dropped).toEqual([])
  })

  it(`drops a station within ${STATION_GAP} px of an end of the floor or of a deck, though its prop fits`, () => {
    const layout = layoutScene(minimalMap([
      CATWALK, CATWALK_LADDER,
      cogs('floor-near', 'floor', 'right', 60), cogs('floor-ok', 'floor', 'right', 200),
      cogs('deck-near', 'catwalk', 'right', 60), cogs('deck-ok', 'catwalk', 'right', 120)
    ]), WIDE)
    expect(layout.dropped).toEqual(['floor-near', 'deck-near'])
    expect(layout.scene.stations.map((station) => station.id)).toEqual(['floor-ok', 'deck-ok'])
  })

  it('drops a prop that overlaps a placed one, or leaves the stage', () => {
    const layout = layoutScene(minimalMap([
      decor('first', 'floor', 'center', 0), decor('overlapping', 'floor', 'center', 4), decor('off-stage', 'floor', 'right', -2)
    ]), WIDE)
    expect(layout.dropped).toEqual(['overlapping', 'off-stage'])
  })

  it('drops a ladder centred off its deck and a prop hanging off its deck', () => {
    const offDeck = { ...CATWALK_LADDER, id: 'ladder-off', x: { anchor: 'left', offset: -40 } }
    const layout = layoutScene(minimalMap([CATWALK, CATWALK_LADDER, offDeck, decor('hanging', 'catwalk', 'right', -3)]), WIDE)
    expect(layout.dropped).toEqual(['ladder-off', 'hanging'])
    expect(buildGraph(layout.scene).rejected).toEqual([])
  })
})

describe('layoutScene geometry and dependants', () => {
  it("puts the floor on the backdrop's floor line and each deck its elevation above it, on the art's deck line", () => {
    const layout = layoutScene(MAP, WIDE)
    // cover: the 1536x1024 backdrop drawn 1440 wide is 960 tall, its floor line 0.84375 down, anchored at the bottom.
    expect(layout.floorY).toBeCloseTo(900 - 960 * (1 - 0.84375), 6)
    for (const item of MAP.props) {
      if (item.kind !== 'platform') continue
      const surface = layout.scene.surfaces.find((entry) => entry.id === item.id)!
      const box = layout.props.find((prop) => prop.id === item.id)!.box
      expect(surface.y).toBeCloseTo(layout.floorY - item.elevation * layout.unit, 6)
      expect(box.y + item.deck.y * box.height).toBeCloseTo(surface.y, 6)
      expect(surface.x).toBeCloseTo(box.x + item.deck.left * box.width, 6)
      expect(surface.x + surface.width).toBeCloseTo(box.x + item.deck.right * box.width, 6)
    }
  })

  it('drops a platform no door can reach with everything on it', () => {
    const noLadder = loadSceneMap(mapWith((map) => {
      map.props.find((item) => item.id === 'ladder-catwalk')!.x = { anchor: 'left', offset: -40 }
    }))
    const layout = layoutScene(noLadder, { width: 1440, height: 900 })
    expect(layout.dropped).toEqual(expect.arrayContaining(['ladder-catwalk', 'catwalk', 'cogitator-b', 'joke-rite-7']))
    expect(layout.scene.surfaces.map((surface) => surface.id)).toEqual(['floor', 'girder'])
  })

  it('herds on its platform, and on the floor once that platform is dropped as unreachable', () => {
    const herd = { on: 'catwalk', x: { anchor: 'center', offset: 0 } }
    expect(layoutScene(minimalMap([CATWALK, CATWALK_LADDER], herd), WIDE).scene.herdSpot.surfaceId).toBe('catwalk')
    // The catwalk's ladder is off the stage: the catwalk is placed, then dropped as unreachable.
    const offStage = { ...CATWALK_LADDER, x: { anchor: 'left', offset: -2000 } }
    const layout = layoutScene(minimalMap([CATWALK, offStage], herd), WIDE)
    expect(layout.dropped).toEqual(['catwalk', 'ladder-catwalk'])
    expect(layout.scene.herdSpot.surfaceId).toBe('floor')
    expect(layout.scene.surfaces.map((surface) => surface.id)).toEqual(['floor'])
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
    expect(() => loadSceneMap(mapWith((map) => {
      Object.assign(map.props.find((item) => item.id === 'joke-rite-7')!, { door: { id: 'deck-door', facing: 'left' } })
    }))).toThrow(/props\[\d+\] "joke-rite-7": a door stands on the floor/)
  })

  it('refuses image pixels where fractions belong, and unknown fields', () => {
    expect(() => loadSceneMap(mapWith((map) => { map.art['cogitator-a']!.trim = [47, 133, 1207, 1124] }))).toThrow(/art\.cogitator-a\.trim/)
    expect(() => loadSceneMap(mapWith((map) => { Object.assign(map, { floorY: 864 }) }))).toThrow(/floorY/)
  })
})
