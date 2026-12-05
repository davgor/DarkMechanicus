/**
 * The Antics scene map: `assets/antics/scene/scene.json` places the DM-1079 scene art and names the engine surfaces each
 * prop provides (platform decks, ladders, cogitator stations with use-points, the carry pair, the door, the herd spot).
 * `loadSceneMap` validates it; `layoutScene` lays it out for one stage rectangle, in CSS pixels, and returns the props to
 * draw and the engine's `AnticsScene`.
 *
 * Units. Nothing in `scene.json` is an image pixel, so a downscale of the art leaves it valid: `art` gives each image's
 * aspect ratio and its alpha > 16 box as fractions of its own size; lengths are scene units, one unit being
 * `min(min(stage height, MAX_STAGE_HEIGHT) / designHeight, stage width / minWidth)` pixels, so a narrow stage shrinks
 * the scene rather than losing it and a tall one never draws the art above its committed size; a deck line or a
 * use-point is a fraction of its prop's trimmed box. An `x` offset from the stage's own
 * anchor (a platform, or a prop on the floor or wall) is in the stage's spread, `max(unit, min(1, stage width /
 * minWidth))` px: a short stage shrinks the props but keeps their spacing across its unchanged width, so the fixed
 * `STATION_GAP` still holds between floor stations. An offset on a deck shrinks with the deck, in units. A stage may
 * cap the unit lower (`maxUnit`, a short chat's floor band): the scene then shrinks as a whole, the station gap with
 * it, on the spread and floor line of its own unit.
 *
 * Fitting. Props are placed in file order. A prop is dropped, never squeezed, when it would leave the stage, overlap a
 * placed prop it does not stand on or climb to, stand on a dropped platform or off its deck, or put a station nearer
 * than `STATION_GAP` px (shrunk with a capped unit) to another station or to an end of its surface. A platform no door
 * can reach is then dropped with everything on it.
 */
import { z } from 'zod'
import { buildGraph, findRoute } from './engine/graph'
import type { AnticsScene, Ladder, StationAction, SurfacePoint, WalkSurface } from './engine/types'

/** Every image in `assets/antics/scene/`; `scene.json` may name no other. */
export const SCENE_IMAGES = [
  'backdrop', 'cargo-hopper', 'cog-pile', 'cogitator-a', 'cogitator-b', 'cogitator-c', 'crate-stack', 'door',
  'incense-burner', 'joke-do-not-wake', 'joke-file-a-ticket', 'joke-lost-and-found', 'joke-no-necrons', 'joke-rite-7',
  'joke-tomb-tours', 'ladder', 'platform-catwalk', 'platform-girder', 'servo-skull'
] as const
type SceneImage = (typeof SCENE_IMAGES)[number]

/** Minimum px between two station use-points and between a use-point and an end of its surface (DM-1081 review). */
export const STATION_GAP = 80

const STATION_ACTIONS = ['type', 'inspect', 'carry', 'drill', 'repair'] as const satisfies readonly StationAction[]

const fraction = z.number().min(0).max(1)
const units = z.number().nonnegative()
const id = z.string().regex(/^[a-z][a-z0-9-]*$/, 'ids are lower-case words joined by hyphens')
const image = z.enum(SCENE_IMAGES, { error: (issue) => `unknown prop "${String(issue.input)}"` })
const action = z.enum(STATION_ACTIONS, { error: (issue) => `unknown action "${String(issue.input)}"` })
const facing = z.enum(['left', 'right'])

/** A horizontal position: the trimmed box's centre, `offset` in from the stage's (spread) or a platform deck's (units) anchor. */
const anchorX = z.strictObject({ anchor: z.enum(['left', 'center', 'right']), offset: z.number() })
/** Draw order, back to front: wall signs, floor props and ladders, platforms, props standing on platforms. */
const layer = z.enum(['wall', 'floor', 'platform', 'deck'])

const station = z.strictObject({
  id,
  /** The use-point, as a fraction of the prop's trimmed width from its left edge. */
  at: fraction,
  facing,
  allows: z.array(action).min(1)
})

const art = z.strictObject({
  /** Image width over height. */
  aspect: z.number().positive(),
  /** The alpha > 16 box as fractions of the image: left, top, right, bottom. */
  trim: z.tuple([fraction, fraction, fraction, fraction])
}).refine(({ trim: [x0, y0, x1, y1] }) => x0 < x1 && y0 < y1, 'trim must be left < right and top < bottom')

const base = { id, image, layer, x: anchorX }

const platform = z.strictObject({
  ...base,
  kind: z.literal('platform'),
  /** The trimmed width, in units. */
  width: units,
  /** The deck line's height above the floor, in units. */
  elevation: units,
  /** The walkable deck: its line and ends as fractions of the trimmed box. */
  deck: z.strictObject({ y: fraction, left: fraction, right: fraction })
})

const ladder = z.strictObject({
  ...base,
  kind: z.literal('ladder'),
  image: z.literal('ladder', { error: 'every ladder draws ladder.png' }),
  /** The platform it climbs to from the floor. */
  to: id,
  /** The trimmed width, in units; the height spans the floor to `above` units over the deck (ladder.png is stretched to it). */
  width: units,
  above: units
})

const prop = z.strictObject({
  ...base,
  kind: z.literal('prop'),
  /** `floor`, `wall` or the id of a platform placed earlier. */
  on: id,
  /** The trimmed height, in units. */
  height: units,
  /** For a `wall` prop, its bottom's height above the floor, in units. */
  elevation: units.optional(),
  stations: z.array(station).optional(),
  door: z.strictObject({ id, facing }).optional()
})

const sceneMapSchema = z.strictObject({
  $comment: z.string().optional(),
  /** The stage height, in px, at which one unit is one pixel. */
  designHeight: z.number().positive(),
  /** The narrowest stage the layout is drawn for, in units; a narrower stage has smaller units. */
  minWidth: z.number().positive(),
  /** The backdrop is laid out with CSS `cover` anchored at the bottom; `floor` is its floor line, a fraction of its height. */
  backdrop: z.strictObject({ image: z.literal('backdrop'), aspect: z.number().positive(), floor: fraction }),
  art: z.partialRecord(image, art),
  props: z.array(z.discriminatedUnion('kind', [platform, ladder, prop])).min(1),
  herd: z.strictObject({ on: id, x: anchorX })
})

export type SceneMap = z.infer<typeof sceneMapSchema>
type MapProp = SceneMap['props'][number]
type PlatformProp = Extract<MapProp, { kind: 'platform' }>

type StandingProp = Extract<MapProp, { kind: 'prop' }>

/** What a wall prop gets wrong: it needs an elevation and carries no station or door. */
function wallErrors(item: StandingProp, at: string): string[] {
  const missing = item.elevation === undefined ? [`${at}: every wall prop needs an elevation`] : []
  return item.stations?.length || item.door ? [...missing, `${at}: a wall prop has no station or door`] : missing
}

/** What a standing prop (`kind: 'prop'`) gets wrong about its ground, wall elevation, stations or door. */
function standingErrors(item: StandingProp, at: string, platforms: Set<string>): string[] {
  if (item.on === 'wall') return wallErrors(item, at)
  return [
    ...(item.on !== 'floor' && !platforms.has(item.on) ? [`${at}: stands on "${item.on}", which is not floor, wall or an earlier platform`] : []),
    ...(item.elevation !== undefined ? [`${at}: elevation is for wall props only`] : []),
    ...(item.door && item.on !== 'floor' ? [`${at}: a door stands on the floor`] : [])
  ]
}

/** The cross-references zod cannot see: unique ids, known grounds and platforms, art for every image, wall-only fields. */
function referenceErrors(map: SceneMap): string[] {
  const errors: string[] = []
  const ids = new Set<string>()
  const unique = (kind: string, value: string): void => {
    if (ids.has(`${kind}:${value}`)) errors.push(`duplicate ${kind} id "${value}"`)
    ids.add(`${kind}:${value}`)
  }
  const platforms = new Set<string>()
  map.props.forEach((item, i) => {
    const at = `props[${i}] "${item.id}"`
    unique('prop', item.id)
    if (!map.art[item.image]) errors.push(`${at}: no art entry for "${item.image}"`)
    if (item.kind === 'platform') platforms.add(item.id)
    if (item.kind === 'ladder' && !platforms.has(item.to)) errors.push(`${at}: climbs to "${item.to}", which is not an earlier platform`)
    if (item.kind !== 'prop') return
    errors.push(...standingErrors(item, at, platforms))
    for (const entry of item.stations ?? []) unique('station', entry.id)
    if (item.door) unique('door', item.door.id)
  })
  if (map.herd.on !== 'floor' && !platforms.has(map.herd.on)) errors.push(`herd: stands on "${map.herd.on}", which is not floor or a platform`)
  if (!map.props.some((item) => item.kind === 'prop' && item.door)) errors.push('the map has no door')
  return errors
}

/** Validates a parsed `scene.json`; throws one error listing every problem (an unknown prop or action names it). */
export function loadSceneMap(json: unknown): SceneMap {
  const parsed = sceneMapSchema.safeParse(json)
  if (!parsed.success) {
    const lines = parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    throw new Error(`scene.json is invalid:\n${lines.join('\n')}`)
  }
  const errors = referenceErrors(parsed.data)
  if (errors.length > 0) throw new Error(`scene.json is invalid:\n${errors.join('\n')}`)
  return parsed.data
}

interface Rect { x: number; y: number; width: number; height: number }

/**
 * A prop to draw: `box` is its trimmed art on the stage and `imageRect` the whole image's rectangle (the background size
 * and position that show the trimmed art in `box`). A ladder's `imageRect` is ladder.png stretched to its height.
 */
interface PlacedProp {
  id: string
  image: SceneImage
  layer: SceneMap['props'][number]['layer']
  box: Rect
  imageRect: Rect
}

export interface SceneLayout {
  /** The scene's left edge on the stage: every x in the layout and its engine scene is from here. */
  x: number
  width: number
  height: number
  /** Pixels per scene unit. */
  unit: number
  floorY: number
  /** In draw order (`layer`, then file order). */
  props: PlacedProp[]
  /** Props that did not fit this stage, with everything that depended on them. */
  dropped: string[]
  scene: AnticsScene
}

interface Placed { item: MapProp; box: Rect; imageRect: Rect; surface?: WalkSurface }

interface Stage {
  map: SceneMap
  width: number
  height: number
  unit: number
  /** Pixels per unit of an offset from the stage's own anchors (see the file header). */
  spread: number
  /** The px between stations and from a station to a surface end: `STATION_GAP`, shrunk with a capped unit. */
  gap: number
  floorY: number
  placed: Map<string, Placed>
  stations: Array<{ x: number; surface: WalkSurface }>
}

const LAYERS: Record<PlacedProp['layer'], number> = { wall: 0, floor: 1, platform: 2, deck: 3 }

function anchoredX(x: SceneMap['herd']['x'], from: number, to: number, scale: number): number {
  if (x.anchor === 'left') return from + x.offset * scale
  if (x.anchor === 'right') return to - x.offset * scale
  return (from + to) / 2 + x.offset * scale
}

/** The whole image's box for a trimmed box `box` (`scaleY` differs from the width's only for a stretched ladder). */
function imageBox(box: Rect, trim: readonly [number, number, number, number]): Rect {
  const width = box.width / (trim[2] - trim[0])
  const height = box.height / (trim[3] - trim[1])
  return { x: box.x - trim[0] * width, y: box.y - trim[1] * height, width, height }
}

const overlaps = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** Float slack for a box laid exactly on a stage edge (the headroom cap puts the highest platform's top at y = 0). */
const EDGE_SLACK = 1e-6

const insideStage = (stage: Stage, box: Rect): boolean => box.x >= -EDGE_SLACK && box.y >= -EDGE_SLACK &&
  box.x + box.width <= stage.width + EDGE_SLACK && box.y + box.height <= stage.height + EDGE_SLACK

/**
 * The surface a prop stands on, the span it is anchored in and the px per unit of its offset: the floor or the wall
 * (the stage, in its spread) or a placed platform's deck (in units).
 */
function groundOf(stage: Stage, on: string): { surface?: WalkSurface; from: number; to: number; y: number; scale: number } | null {
  if (on === 'floor' || on === 'wall') {
    return { surface: on === 'floor' ? floorSurface(stage) : undefined, from: 0, to: stage.width, y: stage.floorY, scale: stage.spread }
  }
  const surface = stage.placed.get(on)?.surface
  return surface ? { surface, from: surface.x, to: surface.x + surface.width, y: surface.y, scale: stage.unit } : null
}

const floorSurface = (stage: Stage): WalkSurface => ({ id: 'floor', kind: 'floor', x: 0, y: stage.floorY, width: stage.width })

function placePlatform(stage: Stage, item: PlatformProp): Placed {
  const { trim, aspect } = stage.map.art[item.image]!
  const width = item.width * stage.unit
  // The trimmed box's height follows from its width and the image's own aspect ratio.
  const height = width / aspect * (trim[3] - trim[1]) / (trim[2] - trim[0])
  const deckY = stage.floorY - item.elevation * stage.unit
  const centre = anchoredX(item.x, 0, stage.width, stage.spread)
  const box = { x: centre - width / 2, y: deckY - item.deck.y * height, width, height }
  const left = box.x + item.deck.left * width
  const surface: WalkSurface = { id: item.id, kind: 'platform', x: left, y: deckY, width: (item.deck.right - item.deck.left) * width }
  return { item, box, imageRect: imageBox(box, trim), surface }
}

function placeLadder(stage: Stage, item: Extract<MapProp, { kind: 'ladder' }>): Placed | null {
  const deck = stage.placed.get(item.to)?.surface
  if (!deck) return null
  const width = item.width * stage.unit
  const centre = anchoredX(item.x, deck.x, deck.x + deck.width, stage.unit)
  const top = deck.y - item.above * stage.unit
  const box = { x: centre - width / 2, y: top, width, height: stage.floorY - top }
  if (centre < deck.x || centre > deck.x + deck.width) return null
  return { item, box, imageRect: imageBox(box, stage.map.art.ladder!.trim) }
}

function placeProp(stage: Stage, item: StandingProp): Placed | null {
  const ground = groundOf(stage, item.on)
  if (!ground) return null
  const { trim, aspect } = stage.map.art[item.image]!
  const height = item.height * stage.unit
  const width = height * aspect * (trim[2] - trim[0]) / (trim[3] - trim[1])
  const centre = anchoredX(item.x, ground.from, ground.to, ground.scale)
  const bottom = ground.y - (item.elevation ?? 0) * stage.unit
  const box = { x: centre - width / 2, y: bottom - height, width, height }
  if (ground.surface && ground.surface.kind === 'platform' && (box.x < ground.from || box.x + width > ground.to)) return null
  return { item, box, imageRect: imageBox(box, trim), surface: ground.surface }
}

/** A placed prop may overlap the platform it stands on or climbs to; nothing else. */
function related(a: MapProp, b: MapProp): boolean {
  const leansOn = (x: MapProp, y: MapProp): boolean => (x.kind === 'prop' && x.on === y.id) || (x.kind === 'ladder' && x.to === y.id)
  return leansOn(a, b) || leansOn(b, a)
}

/**
 * The use-points a placed prop adds, or null when one is nearer than the stage's station gap (`STATION_GAP`, shrunk
 * with a capped unit) to an end of its surface or to another station's use-point (the distance between the two points,
 * so a deck station may stand above a floor one).
 */
function stationPoints(stage: Stage, placed: Placed): Array<{ x: number; surface: WalkSurface }> | null {
  const { item, box, surface } = placed
  if (item.kind !== 'prop' || !item.stations?.length || !surface) return []
  const points = item.stations.map((entry) => ({ x: box.x + entry.at * box.width, surface }))
  const taken = [...stage.stations]
  for (const point of points) {
    if (point.x - surface.x < stage.gap || surface.x + surface.width - point.x < stage.gap) return null
    if (taken.some((other) => Math.hypot(other.x - point.x, other.surface.y - surface.y) < stage.gap)) return null
    taken.push(point)
  }
  return points
}

function place(stage: Stage, item: MapProp): void {
  const placed = item.kind === 'platform' ? placePlatform(stage, item)
    : item.kind === 'ladder' ? placeLadder(stage, item) : placeProp(stage, item)
  if (!placed || !insideStage(stage, placed.box)) return
  for (const other of stage.placed.values()) {
    if (!related(item, other.item) && overlaps(placed.box, other.box)) return
  }
  const points = stationPoints(stage, placed)
  if (!points) return
  stage.stations.push(...points)
  stage.placed.set(item.id, placed)
}

/** The engine scene of the placed props. */
function sceneOf(stage: Stage, herd: SurfacePoint): AnticsScene {
  const placed = [...stage.placed.values()]
  const floor = floorSurface(stage)
  const ladders: Ladder[] = placed.flatMap(({ item, box }) => item.kind === 'ladder'
    ? [{ id: item.id, x: box.x + box.width / 2, top: stage.placed.get(item.to)!.surface!.y, bottom: floor.y }] : [])
  return {
    width: stage.width,
    height: stage.height,
    surfaces: [floor, ...placed.flatMap(({ item, surface }) => (item.kind === 'platform' ? [surface!] : []))],
    ladders,
    jumps: [],
    stations: placed.flatMap(({ item, box, surface }) => item.kind === 'prop' && surface
      ? (item.stations ?? []).map((entry) => ({ id: entry.id, surfaceId: surface.id, x: box.x + entry.at * box.width,
        facing: entry.facing, allows: [...entry.allows] }))
      : []),
    herdSpot: herd,
    doors: placed.flatMap(({ item, box }) => item.kind === 'prop' && item.door
      ? [{ id: item.door.id, surfaceId: 'floor', x: box.x + box.width / 2, facing: item.door.facing }] : [])
  }
}

/** Drops each platform no door reaches, with whatever stands on it or climbs to it; true when anything was dropped. */
function dropUnreachable(stage: Stage, scene: AnticsScene): boolean {
  const graph = buildGraph(scene)
  const door = scene.doors[0]!
  const unreachable = scene.surfaces.filter((surface) => surface.kind === 'platform' &&
    !findRoute(graph, door, { surfaceId: surface.id, x: surface.x + surface.width / 2 }, 'walk'))
  for (const surface of unreachable) {
    const platform = stage.placed.get(surface.id)!.item
    for (const [key, { item }] of stage.placed) {
      if (item === platform || related(item, platform)) stage.placed.delete(key)
    }
  }
  return unreachable.length > 0
}

/** The scene's height above the floor, in units: the top of its highest platform's art. */
function headroom(map: SceneMap): number {
  return Math.max(0, ...map.props.flatMap((item) => {
    if (item.kind !== 'platform') return []
    const { trim, aspect } = map.art[item.image]!
    const height = item.width / aspect * (trim[3] - trim[1]) / (trim[2] - trim[0])
    return [item.elevation + item.deck.y * height]
  }))
}

/**
 * The height of a `width`-wide stage whose backdrop floor line (CSS `cover`, bottom-aligned, as `layoutScene` lays it)
 * lies `floorY` px down from its top: the floor plus the backdrop's depth below it.
 */
export function stageHeightFor(map: SceneMap, width: number, floorY: number): number {
  const coverHeight = width / map.backdrop.aspect
  // A stage no taller than the width-bound backdrop shows its bottom part; a taller one scales it to its own height.
  const widthBound = floorY + (1 - map.backdrop.floor) * coverHeight
  return widthBound <= coverHeight ? widthBound : floorY / map.backdrop.floor
}

/**
 * The tallest stage the scene grows with, in CSS px: the display size the committed art is cut for (DM-1174's
 * downscale recipe, a 1920x1080 stage) and that the Antics contrast proof judges it at. A taller stage keeps the scene
 * at this size (one unit is at most `MAX_STAGE_HEIGHT / designHeight` px, 1.2), so no layer is ever drawn above its
 * committed size or larger, and so less blurred, than the proof covers.
 */
export const MAX_STAGE_HEIGHT = 1080

/**
 * The smallest scene unit (px per unit) a stage's floor band shrinks the scene to (`maxUnit`, `AnticsStage.tsx`), so
 * its transcript pane clears the standing floor props: at 0.3 a dooder stands about 29 px tall and the door 72 px. A
 * stage that would need a smaller unit keeps the scene's own and opens the dooder band instead. Every essential prop
 * still fits at it, and the Antics contrast proof covers it (a smaller drawing is only ever more blurred).
 */
export const MIN_SCENE_UNIT = 0.3

/**
 * Pixels per scene unit on a `width` x `height` stage whose scene spans `span` px of it: the stage height (at most
 * `MAX_STAGE_HEIGHT`) over `designHeight`, capped by the span over `minWidth` and, on a wide short stage whose backdrop
 * raises the floor line, by the room above it for the platforms.
 */
function sceneUnit(map: SceneMap, { width, height }: { width: number; height: number }, span = width): number {
  const floorY = height - (1 - map.backdrop.floor) * Math.max(width / map.backdrop.aspect, height)
  return Math.min(Math.min(height, MAX_STAGE_HEIGHT) / map.designHeight, span / map.minWidth, floorY / headroom(map))
}

/**
 * Lays the map out on a `width` x `height` stage (CSS px): the props to draw and the engine scene. The backdrop covers
 * the whole stage and sets the floor line; the scene itself spans `region` (the whole stage by default), and its
 * coordinates start at the region's left edge (`SceneLayout.x` on the stage). `maxUnit` (a short chat's floor band,
 * `AnticsStage.tsx`) caps the scene's own unit (`sceneUnit`), never raising it: the scene shrinks as a whole, its props,
 * dooders and `STATION_GAP` by the same factor, while the backdrop, its floor line and the floor spread stay as they
 * are, so every station the scene's own unit keeps still fits.
 */
export function layoutScene(map: SceneMap, viewport: { width: number; height: number; maxUnit?: number },
  region: { x: number; width: number } = { x: 0, width: viewport.width }): SceneLayout {
  const { height } = viewport
  const width = region.width
  const backdropHeight = Math.max(viewport.width / map.backdrop.aspect, height)
  const floorY = height - (1 - map.backdrop.floor) * backdropHeight
  const own = sceneUnit(map, viewport, width)
  const unit = Math.min(own, viewport.maxUnit ?? own)
  const spread = Math.max(own, Math.min(1, width / map.minWidth))
  const stage: Stage = { map, width, height, unit, spread, gap: STATION_GAP * unit / own, floorY, placed: new Map(), stations: [] }
  for (const item of map.props) place(stage, item)
  // The herd spot's ground is read after each drop, so a herd on a dropped platform falls back to the floor.
  const herdOf = (): SurfacePoint => {
    const ground = groundOf(stage, map.herd.on) ?? groundOf(stage, 'floor')!
    return { surfaceId: ground.surface!.id, x: anchoredX(map.herd.x, ground.from, ground.to, ground.scale) }
  }
  let scene = sceneOf(stage, herdOf())
  if (scene.doors.length === 0) throw new Error(`No door of the scene map fits a ${width}x${height} stage`)
  while (dropUnreachable(stage, scene)) scene = sceneOf(stage, herdOf())
  const props = [...stage.placed.values()]
    .map(({ item, box, imageRect }) => ({ id: item.id, image: item.image, layer: item.layer, box, imageRect }))
    .sort((a, b) => LAYERS[a.layer] - LAYERS[b.layer])
  return { x: region.x, width, height, unit, floorY, props, dropped: map.props.map((item) => item.id).filter((key) => !stage.placed.has(key)),
    scene }
}

/** Float slack when two layouts are compared for a pure vertical shift. */
const SHIFT_SLACK = 1e-6

/**
 * The vertical offset (px) that takes layout `from` to layout `to` when `to` is `from` moved straight up or down: the
 * same scene column and unit, the same props at the same x and size, every one moved by the floor line's own move.
 * Null for any other change (a new unit, width or column, or a prop dropped or kept), which lays the scene out anew.
 */
export function layoutShift(from: SceneLayout, to: SceneLayout): number | null {
  const dy = to.floorY - from.floorY
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= SHIFT_SLACK
  if (!near(from.unit, to.unit) || !near(from.width, to.width) || !near(from.x, to.x) || from.props.length !== to.props.length) return null
  const same = from.props.every((prop, index) => {
    const other = to.props[index]!
    return prop.id === other.id && near(prop.box.x, other.box.x) && near(prop.box.width, other.box.width)
      && near(prop.box.y + dy, other.box.y) && (prop.id.startsWith('ladder') || near(prop.box.height, other.box.height))
  })
  return same ? dy : null
}
