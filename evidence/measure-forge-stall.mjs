/**
 * Measures whether slow Forge tests line up with slow disk flushes, slow git calls, or neither.
 *
 *   node measure-forge-stall.mjs [--runs 10] [--out raw.json]      (from the root of a checkout, after `npm ci`)
 *
 * Each run starts Vitest afresh with two workers on the two test files that were running when CI run 53306877301
 * stalled, with V8 coverage on, as that shard had. Nothing in the checkout is changed: a setup file, written under
 * node_modules/.cache and removed at the end, times calls into node:sqlite, fs.fsyncSync and node:child_process and
 * passes them on unchanged. Printed text has the computer, user and home folder names removed.
 *
 * Exit code: 0 when every run was measured (a failed or timed-out test is a result, not an error), 1 when one was not.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, homedir, hostname, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const FORCE = 'src/core/workspace.forgeForce.test.ts'
const SYNC = 'src/main/desktop/forgeSyncProblems.test.ts'
/** How long the sync file starts after the force file: 2.1 to 6.5 s in the five CI runs, 6.5 s in the stalled one. */
const LEAD_MS = 6_500
/** A slow test took at least this many times its baseline, and at least this much longer. */
const SLOW_FACTOR = 2
const SLOW_EXTRA_MS = 1_000
/** A cause lines up with a slow test when its own extra time covers at least this share of the test's extra time. */
const SHARE = 0.5

const { values: options } = parseArgs({ options: {
  runs: { type: 'string', default: '10' },
  out: { type: 'string', default: join(process.env.RUNNER_TEMP ?? tmpdir(), 'measure-forge-stall.json') }
} })
const RUNS = Number(options.runs)
const root = process.cwd()
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs')
if (!Number.isInteger(RUNS) || RUNS < 1) throw new Error('--runs takes a whole number from 1')
for (const needed of [vitest, join(root, FORCE), join(root, SYNC)]) {
  if (!existsSync(needed)) throw new Error('Run this from the root of a checkout, after `npm ci`.')
}
const work = join(root, 'node_modules', '.cache', 'measure-forge-stall')

const clock = () => performance.timeOrigin + performance.now()
const sum = list => list.reduce((total, value) => total + value, 0)
const longest = list => list.reduce((best, item) => (best === undefined || item.ms > best.ms ? item : best), undefined)
const median = list => {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b)
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)]
}
const highest = list => list.filter(Number.isFinite).reduce((best, value) => (best === null || value > best ? value : best), null)
const show = (value, digits = 0, unit = '') => (value === null || value === undefined ? 'n/a' : value.toFixed(digits) + unit)

const privateNames = [homedir(), hostname(), hostname().split('.')[0], userInfo().username, process.env.COMPUTERNAME]
  .filter(name => typeof name === 'string' && name.length > 1).sort((a, b) => b.length - a.length)
function scrub(text) {
  return privateNames.reduce((current, name) =>
    [name, name.replaceAll('\\', '/')].reduce((kept, form) => kept.replace(new RegExp(RegExp.escape(form), 'gi'), '<removed>'), current), text)
}

// ---- The setup file each test worker loads ------------------------------------------------------------------------

const PROBE = `
import { afterAll, afterEach, beforeEach, expect } from 'vitest'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'

const clock = () => performance.timeOrigin + performance.now()
const file = expect.getState().testPath.replaceAll('\\\\', '/').endsWith(${JSON.stringify(SYNC)}) ? 'sync' : 'force'
if (file === 'sync') await new Promise(resolve => setTimeout(resolve, ${LEAD_MS}))

const tests = []
const disk = []
const git = []

// --- SQLite: one record per call that ends a write transaction, or that flushes outside one.
const connections = new WeakMap()
const statements = new WeakMap()
const real = {
  exec: DatabaseSync.prototype.exec, prepare: DatabaseSync.prototype.prepare, close: DatabaseSync.prototype.close,
  run: StatementSync.prototype.run, get: StatementSync.prototype.get, all: StatementSync.prototype.all
}
/** Which code opened this connection: the two databases in question by name, anything else as 'other'. */
function opener() {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 40
  const stack = String(new Error().stack)
  Error.stackTraceLimit = limit
  if (stack.includes('rebuildCheckpoint')) return 'rebuilt'
  return stack.includes('currentReceipt') ? 'receipt' : 'other'
}
function timed(db, kind, call) {
  const at = clock()
  try { return call() } finally {
    // SQLite's own default is FULL, which holds until the code sets it: the switch to WAL comes before that.
    const { role = 'other', sync = 'FULL' } = connections.get(db) ?? {}
    disk.push({ kind, role, sync, at, ms: clock() - at })
  }
}
DatabaseSync.prototype.exec = function (sql) {
  const setting = /^PRAGMA synchronous = (OFF|FULL)$/.exec(sql)
  if (setting !== null) connections.set(this, { ...connections.get(this), sync: setting[1] })
  if (sql === 'PRAGMA foreign_keys = ON' && !connections.has(this)) connections.set(this, { role: opener() })
  const kind = sql === 'COMMIT' ? 'commit' : /^PRAGMA (journal_mode|wal_checkpoint)/.test(sql) ? 'checkpoint' : undefined
  return kind === undefined ? real.exec.call(this, sql) : timed(this, kind, () => real.exec.call(this, sql))
}
DatabaseSync.prototype.close = function () {
  return timed(this, 'checkpoint', () => real.close.call(this))
}
DatabaseSync.prototype.prepare = function (sql, ...rest) {
  const statement = real.prepare.call(this, sql, ...rest)
  if (/^\\s*(INSERT|UPDATE|DELETE|REPLACE)\\b/i.test(sql)) statements.set(statement, this)
  return statement
}
for (const name of ['run', 'get', 'all']) {
  StatementSync.prototype[name] = function (...params) {
    const db = statements.get(this)
    // A write outside a transaction commits by itself.
    if (db === undefined || db.isTransaction) return real[name].apply(this, params)
    return timed(db, 'commit', () => real[name].apply(this, params))
  }
}

// --- Files the code flushes itself.
const fsyncSync = fs.fsyncSync
fs.fsyncSync = function (...args) {
  const at = clock()
  try { return fsyncSync.apply(this, args) } finally { disk.push({ kind: 'fsync', role: 'file', sync: 'FULL', at, ms: clock() - at }) }
}

// --- Git: from the call to the end of the process, as this worker sees it.
const isGit = program => /(^|[\\\\/])git(\\.exe)?$/i.test(String(program))
function label(args) {
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '-c' || args[index] === '-C') index++
    else if (!String(args[index]).startsWith('-')) return String(args[index])
  }
  return 'git'
}
function wrap(name, sync) {
  const original = childProcess[name]
  const wrapped = function (program, args, ...rest) {
    if (!isGit(program)) return original.call(this, program, args, ...rest)
    const record = { label: label(Array.isArray(args) ? args : []), at: clock(), ms: null, startMs: null }
    git.push(record)
    const end = () => { record.ms ??= clock() - record.at }
    if (sync) { try { return original.call(this, program, args, ...rest) } finally { end() } }
    const child = original.call(this, program, args, ...rest)
    record.startMs = clock() - record.at
    child.once('close', end)
    return child
  }
  // Keeps util.promisify(execFile) working as before.
  childProcess[name] = Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(original))
}
wrap('spawn', false)
wrap('execFile', false)
wrap('spawnSync', true)
wrap('execFileSync', true)
syncBuiltinESMExports()

// Written once, after the last test, so that recording adds no file writes while tests run.
beforeEach(({ task }) => { tests.push({ name: task.name, at: clock(), ms: null, state: 'unfinished' }) })
afterEach(({ task }) => {
  const test = tests.at(-1)
  test.ms = clock() - test.at
  test.state = task.result?.state === 'fail' ? 'FAILED' : 'passed'
})
afterAll(() => {
  const now = clock()
  for (const record of [...git, ...tests]) if (record.ms === null) Object.assign(record, { ms: now - record.at, unfinished: true })
  fs.writeFileSync(join(process.env.MEASURE_FORGE_DIR, file + '.json'), JSON.stringify({ file, tests, disk, git }))
})
`

/** The checkout's own `unit` settings, narrowed to the two files in one group, without the unrelated agent warm-up. */
const CONFIG = `
import base from ${JSON.stringify(pathToFileURL(join(root, 'vitest.config.ts')).href)}
import { configDefaults } from 'vitest/config'
const unit = base.test.projects.find(project => project.test.name === 'unit')
export default {
  root: ${JSON.stringify(root)},
  define: unit.define,
  test: {
    ...unit.test,
    include: ${JSON.stringify([FORCE, SYNC])},
    exclude: configDefaults.exclude,
    globalSetup: unit.test.globalSetup.filter(file => !file.includes('warmAgentJob')),
    setupFiles: [...unit.test.setupFiles, ${JSON.stringify(join(work, 'probe.mjs'))}],
    maxWorkers: 2,
    coverage: {
      enabled: true, provider: 'v8', include: ['src/core/repo/migrationCheckpoint.ts'],
      reporter: ['json-summary'], reportsDirectory: ${JSON.stringify(join(work, 'coverage'))}
    }
  }
}
`

// ---- Once a second, over the whole run ----------------------------------------------------------------------------

/** Prints one JSON line a second: average seconds per disk write, disk queue, and Defender's CPU (100 = one full CPU). */
const COUNTERS = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$wanted = [ordered]@{
  writeSec = @('PhysicalDisk', 'Avg. Disk sec/Write', '_Total')
  queue = @('PhysicalDisk', 'Current Disk Queue Length', '_Total')
  defenderCpu = @('Process', '% Processor Time', 'MsMpEng')
}
$counters = @{}
foreach ($key in $wanted.Keys) {
  try {
    $w = $wanted[$key]
    $counter = New-Object System.Diagnostics.PerformanceCounter -ArgumentList $w[0], $w[1], $w[2], $true
    [void]$counter.NextValue()
    $counters[$key] = $counter
  } catch { [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ missing = $key })) }
}
while ($true) {
  Start-Sleep -Milliseconds 1000
  $line = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
  foreach ($key in $wanted.Keys) {
    $line[$key] = $null
    if ($counters.ContainsKey($key)) { try { $line[$key] = [double]$counters[$key].NextValue() } catch { } }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress $line))
}
`

function startSampling() {
  const samples = { cpu: [], disk: [], missing: [], problem: '' }
  const totals = () => cpus().reduce(({ busy, all }, { times }) => {
    const total = times.user + times.nice + times.sys + times.irq + times.idle
    return { busy: busy + total - times.idle, all: all + total }
  }, { busy: 0, all: 0 })
  let before = totals()
  let due = clock() + 1_000
  const timer = setInterval(() => {
    const now = totals()
    const at = clock()
    // lateMs: how long after its second this idle process was woken, a sign of a machine that stood still.
    samples.cpu.push({ at, cpu: now.all > before.all ? 100 * (now.busy - before.busy) / (now.all - before.all) : null, lateMs: Math.max(0, at - due) })
    before = now
    due = at + 1_000
  }, 1_000)
  let counters
  if (process.platform === 'win32') {
    counters = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(COUNTERS, 'utf16le').toString('base64')],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let rest = ''
    counters.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (rest + chunk).split(/\r?\n/)
      rest = lines.pop()
      for (const line of lines) {
        let sample
        try { sample = JSON.parse(line) } catch { continue }
        if (sample.missing === undefined) samples.disk.push(sample)
        else samples.missing.push(sample.missing)
      }
    })
    counters.stderr.setEncoding('utf8').on('data', text => { samples.problem = (samples.problem + text).slice(-500) })
    counters.on('error', error => { samples.problem = error.message })
  }
  const stop = () => { clearInterval(timer); counters?.kill() }
  process.once('exit', stop)
  return { samples, stop }
}

const within = (list, from, to) => list.filter(({ at }) => at >= from && at <= to + 1_000)
function machine(samples, from, to) {
  const disk = within(samples.disk, from, to)
  const cpu = within(samples.cpu, from, to)
  return {
    writeMs: highest(disk.map(sample => (sample.writeSec === null ? null : sample.writeSec * 1_000))),
    queue: highest(disk.map(sample => sample.queue)), defenderCpu: highest(disk.map(sample => sample.defenderCpu)),
    cpu: median(cpu.map(sample => sample.cpu)), lateMs: highest(cpu.map(sample => sample.lateMs))
  }
}
const machineText = m => `disk ${show(m.writeMs, 1, ' ms')} per write, queue ${show(m.queue, 1)}, ` +
  `MsMpEng ${show(m.defenderCpu, 0, '%')} (highest); CPU ${show(m.cpu, 0, '%')} (median); sampler late ${show(m.lateMs, 0, ' ms')}`

// ---- One run ------------------------------------------------------------------------------------------------------

async function vitestOnce(results) {
  const child = spawn(process.execPath, [vitest, 'run', '--config', join(work, 'vitest.config.mjs')],
    { cwd: root, env: { ...process.env, MEASURE_FORGE_DIR: results }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => { output = (output + text).slice(-20_000) })
  const code = await new Promise((resolve, reject) => child.once('error', reject).once('close', resolve))
  return { code, output }
}

/** Milliseconds of [from, to] covered by at least one of `calls`: git calls that overlap are not counted twice. */
function covered(calls, from, to) {
  let total = 0
  let reached = from
  for (const { at, ms } of calls.toSorted((a, b) => a.at - b.at)) {
    const start = Math.max(at, reached)
    const end = Math.min(at + ms, to)
    if (end > start) { total += end - start; reached = end }
  }
  return total
}

const during = (calls, from, to) => calls.filter(({ at, ms }) => at < to && at + ms > from)

function measureTest(test, { disk, git }, other, samples) {
  const to = test.at + test.ms
  const mine = during(disk, test.at, to)
  const flushes = mine.filter(call => call.sync === 'FULL')
  const commits = flushes.filter(call => call.kind === 'commit' && call.role !== 'other')
  const calls = during(git, test.at, to)
  const unflushed = mine.filter(call => call.sync === 'OFF')
  return {
    ...test, commits: commits.length, commitMs: sum(commits.map(call => call.ms)), longestCommit: longest(commits),
    flushes: flushes.length, flushMs: covered(flushes, test.at, to), unflushedMs: covered(unflushed, test.at, to),
    gitCalls: calls.length, gitMs: covered(calls, test.at, to), longestGit: longest(calls),
    otherFlush: longest(during(other?.disk ?? [], test.at, to).filter(call => call.sync === 'FULL')),
    otherGit: longest(during(other?.git ?? [], test.at, to)), machine: machine(samples, test.at, to)
  }
}

function printRun(number, run, samples) {
  const from = Math.min(...run.tests.map(test => test.at))
  const to = Math.max(...run.tests.map(test => test.at + test.ms))
  const commits = run.files.flatMap(file => file.disk).filter(call => call.kind === 'commit' && call.sync === 'FULL' && call.role !== 'other')
  const git = run.files.flatMap(file => file.git)
  const commit = longest(commits)
  const call = longest(git)
  console.log(`\n== Run ${number} of ${RUNS}: ${((to - from) / 1_000).toFixed(1)} s, Vitest exit ${run.code}`)
  console.log(`   commits in the two databases: ${commits.length}, sum ${show(sum(commits.map(item => item.ms)))} ms, longest ${show(commit?.ms, 1)} ms`)
  console.log(`   git calls: ${git.length}, longest ${show(call?.ms)} ms (${call?.label ?? '-'})`)
  console.log(`   ${machineText(machine(samples, from, to))}`)
  console.log('   test ms | commits: n, sum, longest ms | git: n, longest ms | test')
  for (const test of run.tests) {
    const git = test.longestGit === undefined ? '-' : `${show(test.longestGit.ms)} ${test.longestGit.label}${test.longestGit.unfinished ? ' (unfinished)' : ''}`
    console.log(`   ${show(test.ms).padStart(7)} | ${String(test.commits).padStart(4)} ${show(test.commitMs).padStart(6)} ${show(test.longestCommit?.ms, 1).padStart(7)}` +
      ` | ${String(test.gitCalls).padStart(4)} ${git.padEnd(18)} | ${test.state === 'passed' ? '' : test.state + ' '}${test.file}: ${test.name}`)
  }
}

// ---- What lines up ------------------------------------------------------------------------------------------------

/** Each test against its own three fastest runs (or fewer): which cause grew along with the test? */
function slowTests(runs) {
  const byTest = Map.groupBy(runs.flatMap(run => run.tests), test => test.file + ': ' + test.name)
  return [...byTest.values()].flatMap(tests => {
    const fastest = tests.toSorted((a, b) => a.ms - b.ms).slice(0, 3)
    const base = key => sum(fastest.map(test => test[key])) / fastest.length
    return tests.filter(test => test.ms >= SLOW_FACTOR * base('ms') && test.ms >= base('ms') + SLOW_EXTRA_MS).map(test => {
      const extra = test.ms - base('ms')
      const grew = { flushes: test.flushMs - base('flushMs'), 'git calls': test.gitMs - base('gitMs') }
      const causes = Object.keys(grew).filter(cause => grew[cause] >= SHARE * extra)
      return { test, base: base('ms'), extra, grew, unflushed: test.unflushedMs - base('unflushedMs'), causes }
    })
  }).sort((a, b) => a.test.at - b.test.at)
}

function printVerdict(runs, samples) {
  const slow = slowTests(runs)
  const flushes = runs.flatMap(run => run.files.flatMap(file => file.disk)).filter(call => call.sync === 'FULL')
  const controls = runs.flatMap(run => run.files.flatMap(file => file.disk)).filter(call => call.sync === 'OFF')
  const stalled = runs.flatMap(run => run.tests).filter(test => test.name.startsWith('regenerates a missing canonical card definition'))
  console.log('\n== All runs')
  console.log(`   flushing calls: ${flushes.length}, median ${show(median(flushes.map(call => call.ms)), 2)} ms, longest ${show(longest(flushes)?.ms, 1)} ms`)
  console.log(`   the same calls with synchronous off, which do not flush: ${controls.length}, median ${show(median(controls.map(call => call.ms)), 2)} ms, longest ${show(longest(controls)?.ms, 1)} ms`)
  const count = median(stalled.map(test => test.flushes))
  if (count > 0) console.log(`   the test that stalled in CI makes ${count} flushing calls: an extra 12 s would take about ${show(12_000 / count)} ms more for each`)
  console.log(`   samples: ${samples.cpu.length} of CPU, ${samples.disk.length} of disk${samples.missing.length > 0 ? '; counters missing: ' + samples.missing.join(', ') : ''}`)
  if (samples.disk.length === 0) console.log(`   No disk or MsMpEng samples${process.platform === 'win32' ? ': ' + scrub(samples.problem || 'PowerShell printed nothing') : ' (Windows only)'}`)

  console.log(`\n== Slow tests: at least ${SLOW_FACTOR} times, and ${SLOW_EXTRA_MS} ms over, the average of the test's three fastest runs`)
  for (const { test, base, extra, grew, unflushed, causes } of slow) {
    console.log(`   run ${test.run}, ${test.file}: ${test.name}${test.state === 'passed' ? '' : ' (' + test.state + ')'}`)
    console.log(`      ${show(test.ms)} ms, usually ${show(base)}: ${show(extra)} ms extra; flushes ${show(grew.flushes)} ms extra, git ${show(grew['git calls'])} ms extra, calls that do not flush ${show(unflushed)} ms extra`)
    console.log(`      lines up with: ${causes.join(' and ') || 'neither'}`)
    console.log(`      other worker meanwhile: longest flush ${show(test.otherFlush?.ms, 1)} ms, longest git ${show(test.otherGit?.ms)} ms`)
    console.log(`      ${machineText(test.machine)}`)
  }
  const tally = { flushes: 0, 'git calls': 0, both: 0, neither: 0 }
  for (const { causes } of slow) tally[causes.length === 2 ? 'both' : (causes[0] ?? 'neither')]++
  console.log('\n== Result')
  if (slow.length === 0) console.log('   No test was slow, so the stall did not happen here: this excludes no cause.')
  else console.log(`   ${slow.length} slow test results: ${tally.flushes} line up with slow flushes, ${tally['git calls']} with slow git calls, ${tally.both} with both, ${tally.neither} with neither.`)
  return { slow: slow.length, ...tally }
}

// ---- Main ---------------------------------------------------------------------------------------------------------

rmSync(work, { recursive: true, force: true })
mkdirSync(work, { recursive: true })
writeFileSync(join(work, 'probe.mjs'), PROBE)
writeFileSync(join(work, 'vitest.config.mjs'), CONFIG)
console.log(`${process.platform}, Node ${process.version}, ${cpus().length} CPUs, ${RUNS} runs`)
const { samples, stop } = startSampling()
const runs = []
try {
  for (let number = 1; number <= RUNS; number++) {
    const results = join(work, 'run-' + number)
    mkdirSync(results)
    const { code, output } = await vitestOnce(results)
    const files = readdirSync(results).map(name => JSON.parse(readFileSync(join(results, name), 'utf8')))
    if (files.length !== 2 || files.some(file => file.tests.length === 0)) {
      console.log(`\n== Run ${number} of ${RUNS}: not measured, Vitest exit ${code}. The end of its output:\n${scrub(output.slice(-3_000))}`)
      process.exitCode = 1
      continue
    }
    const tests = files.flatMap(file => file.tests.map(test =>
      ({ run: number, file: file.file, ...measureTest(test, file, files.find(other => other !== file), samples) })))
    const run = { code, files, tests }
    runs.push(run)
    printRun(number, run, samples)
  }
  const result = runs.length === 0 ? null : printVerdict(runs, samples)
  writeFileSync(options.out, JSON.stringify({ platform: process.platform, result, samples: { cpu: samples.cpu, disk: samples.disk, missing: samples.missing }, runs }))
  console.log('   Every recorded call and sample is in the --out file (by default measure-forge-stall.json in RUNNER_TEMP or the temporary folder).')
} finally {
  stop()
  // Windows can hold a file for a moment after its process ended.
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
}
