/** Pathing over a scene's walk surfaces, ladders and jump links: a small graph searched with Dijkstra. */
import { MIN_SIDE_JUMP_REACH, TOP_JUMP_REACH } from '../../mascot/motion'
import type { AnticsScene, JumpLink, Ladder, Pace, RouteLeg, SurfacePoint, WalkSurface } from './types'

/** Ground speeds in px/s, and the climb speed `mascot/motion.ts` uses. */
export const WALK_SPEED = 90
export const RUN_SPEED = 180
export const CLIMB_SPEED = 95
/** A jump link's flight time, as the mascot's side jump. */
export const JUMP_MS = 520

type EdgeKind = 'walk' | 'climb' | 'jump'

interface GraphNode { surfaceId: string; x: number; y: number }
/** `size` is pixels walked for a walk edge, milliseconds for a climb or a jump. */
interface GraphEdge { to: number; kind: EdgeKind; size: number }

export interface PathGraph {
  surfaces: Map<string, WalkSurface>
  nodes: GraphNode[]
  edges: GraphEdge[][]
  nodesBySurface: Map<string, number[]>
  /** Ladders and jump links that join nothing or no direction of which is within reach. */
  rejected: string[]
}

const onSurface = (surface: WalkSurface, x: number): boolean => x >= surface.x && x <= surface.x + surface.width

/** Up jumps rise at most the mascot's top-jump reach; every jump spans at most its side-jump reach across. */
export function jumpWithinReach(fromY: number, toY: number, dx: number): boolean {
  return fromY - toY <= TOP_JUMP_REACH && Math.abs(dx) <= MIN_SIDE_JUMP_REACH
}

function addNode(graph: PathGraph, surface: WalkSurface, x: number): number {
  const list = graph.nodesBySurface.get(surface.id)!
  const found = list.find((index) => graph.nodes[index]!.x === x)
  if (found !== undefined) return found
  graph.nodes.push({ surfaceId: surface.id, x, y: surface.y })
  graph.edges.push([])
  list.push(graph.nodes.length - 1)
  return graph.nodes.length - 1
}

function surfaceAt(scene: AnticsScene, x: number, y: number): WalkSurface | undefined {
  return scene.surfaces.find((surface) => Math.abs(surface.y - y) < 1 && onSurface(surface, x))
}

function addLadder(graph: PathGraph, scene: AnticsScene, ladder: Ladder): void {
  const bottom = surfaceAt(scene, ladder.x, ladder.bottom)
  const top = surfaceAt(scene, ladder.x, ladder.top)
  if (!bottom || !top || top.y >= bottom.y) { graph.rejected.push(ladder.id); return }
  const low = addNode(graph, bottom, ladder.x)
  const high = addNode(graph, top, ladder.x)
  const size = (bottom.y - top.y) / CLIMB_SPEED * 1000
  graph.edges[low]!.push({ to: high, kind: 'climb', size })
  graph.edges[high]!.push({ to: low, kind: 'climb', size })
}

function pointSurface(graph: PathGraph, point: SurfacePoint): WalkSurface | undefined {
  const surface = graph.surfaces.get(point.surfaceId)
  return surface && onSurface(surface, point.x) ? surface : undefined
}

function addJump(graph: PathGraph, jump: JumpLink): void {
  const a = pointSurface(graph, jump.a)
  const b = pointSurface(graph, jump.b)
  if (!a || !b) { graph.rejected.push(jump.id); return }
  const dx = jump.b.x - jump.a.x
  const forward = jumpWithinReach(a.y, b.y, dx)
  const backward = jumpWithinReach(b.y, a.y, dx)
  if (!forward && !backward) { graph.rejected.push(jump.id); return }
  const from = addNode(graph, a, jump.a.x)
  const to = addNode(graph, b, jump.b.x)
  if (forward) graph.edges[from]!.push({ to, kind: 'jump', size: JUMP_MS })
  if (backward) graph.edges[to]!.push({ to: from, kind: 'jump', size: JUMP_MS })
}

function linkWalks(graph: PathGraph): void {
  for (const list of graph.nodesBySurface.values()) {
    list.sort((left, right) => graph.nodes[left]!.x - graph.nodes[right]!.x)
    for (let i = 1; i < list.length; i++) {
      const left = list[i - 1]!, right = list[i]!
      const size = graph.nodes[right]!.x - graph.nodes[left]!.x
      graph.edges[left]!.push({ to: right, kind: 'walk', size })
      graph.edges[right]!.push({ to: left, kind: 'walk', size })
    }
  }
}

export function buildGraph(scene: AnticsScene): PathGraph {
  const graph: PathGraph = {
    surfaces: new Map(scene.surfaces.map((surface) => [surface.id, surface])),
    nodes: [], edges: [], nodesBySurface: new Map(scene.surfaces.map((surface) => [surface.id, []])), rejected: []
  }
  for (const ladder of scene.ladders) addLadder(graph, scene, ladder)
  for (const jump of scene.jumps) addJump(graph, jump)
  linkWalks(graph)
  return graph
}

interface Search { start: SurfacePoint; speed: number; dist: Float64Array; prev: Int32Array; kind: EdgeKind[] }

function nearestOpen(dist: Float64Array, done: Uint8Array): number {
  let best = -1
  for (let i = 0; i < dist.length; i++) {
    if (!done[i] && dist[i]! < Infinity && (best < 0 || dist[i]! < dist[best]!)) best = i
  }
  return best
}

function relax(graph: PathGraph, search: Search, node: number, speed: number): void {
  for (const edge of graph.edges[node]!) {
    const cost = search.dist[node]! + (edge.kind === 'walk' ? edge.size / speed * 1000 : edge.size)
    if (cost >= search.dist[edge.to]!) continue
    search.dist[edge.to] = cost
    search.prev[edge.to] = node
    search.kind[edge.to] = edge.kind
  }
}

function searchFrom(graph: PathGraph, start: SurfacePoint, speed: number): Search {
  const count = graph.nodes.length
  const search: Search = { start, speed, dist: new Float64Array(count).fill(Infinity),
    prev: new Int32Array(count).fill(-1), kind: Array.from({ length: count }, (): EdgeKind => 'walk') }
  for (const index of graph.nodesBySurface.get(start.surfaceId) ?? []) {
    search.dist[index] = Math.abs(graph.nodes[index]!.x - start.x) / speed * 1000
  }
  const done = new Uint8Array(count)
  for (let node = nearestOpen(search.dist, done); node >= 0; node = nearestOpen(search.dist, done)) {
    done[node] = 1
    relax(graph, search, node, speed)
  }
  return search
}

/** The graph node the best route enters the goal's surface through, or -1 when walking straight there is best. */
function bestEntry(graph: PathGraph, search: Search, goal: SurfacePoint): number | null {
  const { start, speed } = search
  let best = start.surfaceId === goal.surfaceId ? Math.abs(goal.x - start.x) / speed * 1000 : Infinity
  let entry = best < Infinity ? -1 : null
  for (const index of graph.nodesBySurface.get(goal.surfaceId) ?? []) {
    const cost = search.dist[index]! + Math.abs(goal.x - graph.nodes[index]!.x) / speed * 1000
    if (cost < best) { best = cost; entry = index }
  }
  return entry
}

function pushLeg(legs: RouteLeg[], from: GraphNode, to: GraphNode, leg: { kind: EdgeKind; pace: Pace; speed: number }): void {
  const dx = to.x - from.x, dy = to.y - from.y
  if (leg.kind === 'walk' && dx === 0) return
  const durationMs = leg.kind === 'walk' ? Math.abs(dx) / leg.speed * 1000
    : leg.kind === 'climb' ? Math.abs(dy) / CLIMB_SPEED * 1000 : JUMP_MS
  legs.push({ kind: leg.kind === 'walk' ? leg.pace : leg.kind, fromX: from.x, fromY: from.y, toX: to.x, toY: to.y,
    surfaceId: to.surfaceId, durationMs })
}

/** The legs of the fastest route between two surface points, or null when the goal cannot be reached. */
export function findRoute(graph: PathGraph, start: SurfacePoint, goal: SurfacePoint, pace: Pace): RouteLeg[] | null {
  const startSurface = pointSurface(graph, start), goalSurface = pointSurface(graph, goal)
  if (!startSurface || !goalSurface) return null
  const speed = pace === 'run' ? RUN_SPEED : WALK_SPEED
  const search = searchFrom(graph, start, speed)
  const entry = bestEntry(graph, search, goal)
  if (entry === null) return null
  const chain: number[] = []
  for (let node = entry; node >= 0; node = search.prev[node]!) chain.unshift(node)
  const points: GraphNode[] = [{ surfaceId: start.surfaceId, x: start.x, y: startSurface.y },
    ...chain.map((index) => graph.nodes[index]!), { surfaceId: goal.surfaceId, x: goal.x, y: goalSurface.y }]
  const kinds: EdgeKind[] = ['walk', ...chain.slice(1).map((index) => search.kind[index]!), 'walk']
  const legs: RouteLeg[] = []
  for (let i = 1; i < points.length; i++) pushLeg(legs, points[i - 1]!, points[i]!, { kind: kinds[i - 1]!, pace, speed })
  return legs
}
