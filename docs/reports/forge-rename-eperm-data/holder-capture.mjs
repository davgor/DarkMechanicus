// DM-1065: stress the forge-world.json write pattern and name whoever holds the file at each refused rename.
//
//   node holder-capture.mjs --holders <holders.exe> --base <scratch dir> --scenario <name> [--cycles 200] [--updates 5]
//                           [--interval 0]
//
// Each cycle makes a fresh world folder under --base, creates forge-world.json the scenario's way, then replaces it
// --updates times the way updateForge does (lock, read, write a UUID temp with 'wx', renameSync over the manifest),
// waiting --interval ms before each update (0: back to back; a few hundred ms gives a delayed scanner or indexer time
// to open the last manifest before the next rename).
// A busy refusal (EPERM/EACCES/EBUSY) is captured at once through holders.exe on a named pipe (NTFS process ids
// using the file, and Restart Manager), then retried on production's RENAME_PAUSES_MS, capturing at each refusal.
// One JSON line per refused rename goes to stdout, then a summary line.
//
// Scenarios:
//   current   createForge as on main: temp written whole, renamed into place.
//   fixture   src/test/forgeFixture.ts: manifest written in place with writeFileSync 'wx'.
//   hardlink  createForge before Sprint 4: temp hard-linked to the manifest name, then the temp name unlinked.
//   reader    current, while a second node process opens and reads the manifest in a loop (positive control).
//   git       current inside a git repo, while a second process runs `git status` in a loop (positive control).
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    holders: { type: 'string' },
    base: { type: 'string' },
    scenario: { type: 'string' },
    cycles: { type: 'string', default: '200' },
    updates: { type: 'string', default: '5' },
    interval: { type: 'string', default: '0' }
  }
})
const scenarios = ['current', 'fixture', 'hardlink', 'reader', 'git']
if (!values.holders || !values.base || !scenarios.includes(values.scenario)) {
  console.error('usage: node holder-capture.mjs --holders <holders.exe> --base <dir> --scenario <' + scenarios.join('|') + '> [--cycles N] [--updates N] [--interval ms]')
  process.exit(2)
}
const cycles = Number(values.cycles), updates = Number(values.updates), interval = Number(values.interval), scenario = values.scenario
const PAUSES = [50, 100, 200, 400, 800, 1_000]
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

const pipeName = 'dm1065-' + process.pid
const helper = spawn(values.holders, ['--serve', pipeName], { stdio: 'ignore' })
let pipe
for (let tries = 0; pipe === undefined; tries++) {
  try { pipe = openSync('\\\\.\\pipe\\' + pipeName, 'r+') } catch (error) {
    if (tries > 200) throw error
    sleep(25)
  }
}

/** Asks the helper who holds `file` now; answers within the helper's query time. */
function capture(file) {
  const started = performance.now()
  writeSync(pipe, file + '\n')
  let text = ''
  const chunk = Buffer.alloc(65_536)
  while (!text.endsWith('\n')) text += chunk.toString('utf8', 0, readSync(pipe, chunk))
  return { ...JSON.parse(text), roundTripMs: Math.round((performance.now() - started) * 10) / 10 }
}

const stats = { scenario, cycles, updates, interval, renames: 0, refusedRenames: 0, refusals: 0, failedRenames: 0, maxHeldMs: 0, holders: {} }

function tally(snapshot) {
  const names = new Set()
  for (const holder of snapshot.fileUsers?.holders ?? []) names.add(holder.name + '#' + (holder.pid === 4 ? 4 : 'pid'))
  for (const holder of snapshot.restartManager?.holders ?? []) names.add('rm:' + holder.app + (holder.service ? '/' + holder.service : ''))
  if (names.size === 0) names.add(snapshot.fileUsers?.openError !== undefined ? 'open-error-' + snapshot.fileUsers.openError : 'none-by-capture')
  for (const name of names) stats.holders[name] = (stats.holders[name] ?? 0) + 1
}

/** renameSync over `file` with production's busy schedule, capturing the holders at every refusal. */
function replace(temp, file, where) {
  stats.renames++
  const started = performance.now(), refusals = []
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temp, file)
      break
    } catch (error) {
      if (!BUSY.has(error.code)) throw error
      const at = Math.round(performance.now() - started)
      refusals.push({ attempt, code: error.code, atMs: at, ...capture(file) })
      tally(refusals.at(-1))
      stats.refusals++
      if (attempt >= PAUSES.length) {
        stats.failedRenames++
        unlinkSync(temp)
        break
      }
      sleep(PAUSES[attempt])
    }
  }
  if (refusals.length === 0) return
  const heldMs = Math.round(performance.now() - started)
  stats.refusedRenames++
  stats.maxHeldMs = Math.max(stats.maxHeldMs, heldMs)
  console.log(JSON.stringify({ scenario, where, heldMs, recovered: existsSync(temp) === false && refusals.length <= PAUSES.length, refusals }))
}

/** The n-th manifest; in the git scenario every one has the same size, so `git status` must open it to compare. */
const manifest = (owner, n) => scenario === 'git'
  ? JSON.stringify({ version: 1, owner, projects: [], syncMinutes: 100 + (n % 900) }, null, 2) + '\n'
  : JSON.stringify({ version: 1, owner, projects: Array.from({ length: n }, (_, i) => ({ folder: 'p' + i, repository: 'https://github.com/o/p' + i + '.git' })), syncMinutes: 5 }, null, 2) + '\n'

function create(root, file) {
  const text = manifest('owner', 0)
  if (scenario === 'fixture') return writeFileSync(file, text, { flag: 'wx' })
  if (scenario === 'hardlink') {
    const temp = join(root, randomUUID() + '.tmp')
    writeFileSync(temp, text, { flag: 'wx' })
    try { linkSync(temp, file) } finally { unlinkSync(temp) }
    return
  }
  const temp = file + '.' + randomUUID()
  writeFileSync(file + '.lock', '', { flag: 'wx' })
  try {
    writeFileSync(temp, text, { flag: 'wx' })
    replace(temp, file, 'create')
  } finally { unlinkSync(file + '.lock') }
}

function update(file, n) {
  writeFileSync(file + '.lock', '', { flag: 'wx' })
  const temp = file + '.' + randomUUID()
  try {
    JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(temp, manifest('owner', n), { flag: 'wx' })
    replace(temp, file, 'update ' + n)
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
    unlinkSync(file + '.lock')
  }
}

const run = join(values.base, scenario + '-' + process.pid)
mkdirSync(run, { recursive: true })
const shared = join(run, 'world')
let other
if (scenario === 'reader' || scenario === 'git') {
  mkdirSync(shared)
  create(shared, join(shared, 'forge-world.json'))
}
if (scenario === 'reader') {
  other = spawn(process.execPath, ['-e', `const fs=require('fs');for(;;){try{const fd=fs.openSync(${JSON.stringify(join(shared, 'forge-world.json'))},'r');fs.readSync(fd,Buffer.alloc(4096));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,3);fs.closeSync(fd)}catch{}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,7)}`], { stdio: 'ignore' })
}
if (scenario === 'git') {
  const git = (...args) => spawnSync('git', ['-c', 'user.name=dm', '-c', 'user.email=dm@example.invalid', ...args], { cwd: shared })
  git('init', '-q')
  git('add', 'forge-world.json')
  git('commit', '-qm', 'manifest')
  other = spawn(process.execPath, ['-e', `const {spawnSync}=require('child_process');for(;;)spawnSync('git',['status','--porcelain'],{cwd:${JSON.stringify(shared)}})`], { stdio: 'ignore' })
}

const started = Date.now()
try {
  for (let cycle = 0; cycle < cycles; cycle++) {
    const root = other ? shared : join(run, 'w' + cycle)
    const file = join(root, 'forge-world.json')
    if (!other) {
      mkdirSync(root)
      create(root, file)
    }
    for (let n = 1; n <= updates; n++) {
      if (interval > 0) sleep(interval)
      update(file, n)
    }
    if (!other) rmSync(root, { recursive: true, force: true })
  }
} finally {
  other?.kill()
  writeSync(pipe, '\n')
  closeSync(pipe)
  helper.kill()
  rmSync(run, { recursive: true, force: true, maxRetries: 5 })
}
console.log(JSON.stringify({ summary: true, ...stats, elapsedMs: Date.now() - started, base: values.base }))
