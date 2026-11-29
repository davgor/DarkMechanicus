/**
 * Antics engine step cost: 12 actors on the fixture scene running errands between stations, with pokes and flings,
 * timed per fixed step. Prints one JSON line. A baseline for the CPU budget (mean step under 0.5 ms); timing is never
 * asserted, so the exit code is 0 unless the run itself fails.
 *
 *   node scripts/antics/bench.mjs [steps=30000]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WARMUP_STEPS = 2000
const BUDGET_MS = 0.5
const steps = Number(process.argv[2] ?? 30_000)
if (!Number.isInteger(steps) || steps < 1) throw new Error('Pass a positive whole number of steps.')

const ENTRY = `export * from './src/renderer/src/antics/engine/world'
export { FIXTURE_SCENE } from './src/renderer/src/antics/engine/fixtureScene'`

async function loadEngine() {
  const built = buildSync({ stdin: { contents: ENTRY, resolveDir: repo, loader: 'ts' }, bundle: true, write: false,
    platform: 'node', format: 'esm', target: 'node24', logLevel: 'warning' })
  const dir = mkdtempSync(join(tmpdir(), 'antics-bench-'))
  const file = join(dir, 'engine.mjs')
  writeFileSync(file, built.outputFiles[0].text)
  try {
    return await import(pathToFileURL(file).href)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const ROLES = ['magos', 'acolyte', 'acolyte', 'acolyte', 'inquisitor', 'servitor', 'techmarine', 'acolyte', 'servitor',
  'acolyte', 'inquisitor', 'acolyte']
const ERRANDS = [{ kind: 'station', id: 'cogitator-1' }, { kind: 'herd' }, { kind: 'station', id: 'cogitator-repair' },
  { kind: 'station', id: 'drill-rig' }, { kind: 'door', id: 'door-right' }, { kind: 'door', id: 'door-left' }]

/**
 * Inputs for the next step: spawns first, then a new errand for every arrival, pokes and flings. An actor flung where
 * no route leads (the ledge) leaves and comes back in through a door, as a stranded dooder would.
 */
function inputsFor(engine, world, index, events) {
  if (index === 0) {
    return ROLES.map((role, i) => ({ kind: 'spawn', id: `d${i}`, role, doorId: i % 2 ? 'door-right' : 'door-left' }))
  }
  const inputs = []
  for (const event of events) {
    if (event.kind !== 'arrived' && event.kind !== 'unreachable') continue
    if (event.kind === 'unreachable') {
      inputs.push({ kind: 'despawn', id: event.id }, { kind: 'spawn', id: event.id, role: 'acolyte', doorId: 'door-left' })
    }
    const errand = ERRANDS[Math.floor(engine.random(world) * ERRANDS.length)]
    inputs.push({ kind: 'route', id: event.id, target: errand, pace: engine.random(world) < 0.3 ? 'run' : 'walk' })
  }
  if (index === 1) world.actors.forEach((actor, i) => inputs.push({ kind: 'route', id: actor.id, target: ERRANDS[i % 4] }))
  if (index % 97 === 0) inputs.push({ kind: 'poke', id: `d${index % ROLES.length}` })
  if (index % 151 === 0) inputs.push({ kind: 'fling', id: `d${(index * 7) % ROLES.length}`, vx: 380, vy: -360 })
  return inputs
}

function percentile(sorted, share) {
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]
}

async function main() {
  const engine = await loadEngine()
  const world = engine.createWorld(engine.FIXTURE_SCENE, 0x5eed)
  const timings = new Float64Array(steps)
  let events = []
  /** Proof the timed steps did real work: events by kind over the timed steps. */
  const counts = {}
  for (let index = 0; index < WARMUP_STEPS + steps; index++) {
    const inputs = inputsFor(engine, world, index, events)
    const start = performance.now()
    engine.step(world, inputs)
    const cost = performance.now() - start
    if (index >= WARMUP_STEPS) timings[index - WARMUP_STEPS] = cost
    events = engine.drainEvents(world)
    if (index >= WARMUP_STEPS) for (const event of events) counts[event.kind] = (counts[event.kind] ?? 0) + 1
  }
  const sorted = Float64Array.from(timings).sort()
  const meanMs = timings.reduce((sum, value) => sum + value, 0) / steps
  console.log(JSON.stringify({
    bench: 'antics-engine-step', actors: world.actors.length, steps, warmupSteps: WARMUP_STEPS,
    meanMs: Number(meanMs.toFixed(5)), p95Ms: Number(percentile(sorted, 0.95).toFixed(5)),
    maxMs: Number(sorted[sorted.length - 1].toFixed(5)), budgetMs: BUDGET_MS, underBudget: meanMs < BUDGET_MS,
    node: process.version, platform: `${process.platform}-${process.arch}`, cpu: cpus()[0]?.model.trim() ?? 'unknown',
    events: counts
  }))
}

await main()
