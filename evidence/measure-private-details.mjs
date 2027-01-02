// Prints, for the speed test's reference and its 15 cases, each sample's thread processor time in ms, through Vitest.
// Run from a checkout of the branch with node_modules installed: node measure-private-details.mjs [runs, default 5]
// Each run is a fresh Vitest, first with the test file alone and then with a second worker kept busy.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join } from 'node:path'

const PROBE = "/**\n * The finder is linear: 1 MB built to make a pattern start, or read a run again, at every character takes under 100 ms on\n * a CI runner of usual speed. The fastest of three samples counts, in the processor time of the thread that searches, as\n * that is what blocks a window: waiting for a processor and the work of other threads are no part of it.\n *\n * A slower processor does stretch that time, and a runner can be several times slower than usual. So each case also times\n * a fixed reference on the same thread, and the limit grows by as much as the reference is slower than usual. It is never\n * under 100 ms, so a faster machine is held to no less. The reference uses nothing of the finder, so a finder that slows\n * down does not stretch its own limit.\n */\nimport { appendFileSync, writeFileSync } from 'node:fs'\nimport { afterAll, it } from 'vitest'\nimport { findPrivateDetails } from './privateDetails'\n\nconst CONTEXT = { homeDir: '/Users/sam', userName: 'sam', fullName: 'Sam Vimes' }\nconst MEGABYTE = 1024 * 1024\nconst filled = (piece: string) => piece.repeat(Math.ceil(MEGABYTE / piece.length)).slice(0, MEGABYTE)\n/** A character that may be encoded again, which has the text around it read a second time. */\nconst AGAIN = '%25C3%25A9'\n\nconst WORDS = filled('one two, ')\nconst WORD = /(?<![\\p{L}\\p{N}_])(?:one|two)(?![\\p{L}\\p{N}_])/giu\n/** PROVISIONAL, from a Mac: the reference's milliseconds on a usual CI runner. Replace before committing. */\nconst USUAL_REFERENCE = 11\n\n/** Work like the finder's, in a pattern of its own: a Unicode word looked for in 1 MB, and its many matches kept. */\nfunction reference(): number {\n  const found: { start: number; end: number }[] = []\n  WORD.lastIndex = 0\n  for (let match = WORD.exec(WORDS); match !== null; match = WORD.exec(WORDS)) {\n    found.push({ start: match.index, end: WORD.lastIndex })\n  }\n  return found.length\n}\n\n/** The fewest milliseconds of this thread's processor time that one of three searches of `text` takes, and its limit. */\nfunction timed(text: string): { searches: number[]; references: number[] } {\n  const searches: number[] = []\n  const references: number[] = []\n  for (let sample = 0; sample < 3; sample++) {\n    const started = processorTime()\n    reference()\n    const between = processorTime()\n    findPrivateDetails(text, CONTEXT)\n    searches.push(processorTime() - between)\n    references.push(between - started)\n  }\n  return { searches, references }\n}\n\nfunction processorTime(): number {\n  const { user, system } = process.threadCpuUsage()\n  return (user + system) / 1000\n}\n\nit.each([\n  ['a:/', filled('a:/')],\n  ['a base64 word', filled('QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODkrLw')],\n  ['a hex word', filled('0123456789abcdef')],\n  ['hex groups', filled('ab12:')],\n  ['JWT starts', filled('eyJhbGci-')],\n  ['dotted labels after an @', `a@${filled('a1.')}`],\n  ['backslashes', filled('\\\\')],\n  ['encoded slashes', filled('%2F')],\n  ['encoded slashes after a character encoded again', `${AGAIN} ${filled('%2F')}`],\n  ['encoded paths after a character encoded again', `${AGAIN} ${filled('~%2Fab longer ')}`],\n  ['one percent sign encoded again and again', `%${filled('25')}`],\n  ['color starts', filled('\\u001b[1;')],\n  ['one long path', `/Users/sam/${filled('a/')}`],\n  ['names', filled('sam ')],\n  ['one claim token start', `at_0123456789abcdefghjkmnpqrs.${filled('a')}`]\n])('measures %s', (name, text) => {\n  appendFileSync(process.env.PERF_OUT!, `${JSON.stringify({ name, ...timed(text) })}\\n`)\n})\nafterAll(() => writeFileSync(`${process.env.PERF_OUT!}.done`, ''))\n"
const BUSY = `import { existsSync } from 'node:fs'
import { it } from 'vitest'
it('keeps a worker busy', () => {
  const end = Date.now() + 120000
  let kept: unknown[] = []
  while (Date.now() < end && !existsSync(process.env.PERF_OUT + '.done')) {
    for (let i = 0; i < 200000; i++) kept.push({ i })
    kept = []
  }
}, 600000)
`
const runs = Number(process.argv[2] ?? 5)
const probe = 'src/shared/privacy/zzMeasure.test.ts', busy = 'src/shared/privacy/zzMeasureBusy.test.ts'
const folder = mkdtempSync(join(tmpdir(), 'perf-'))
const f = (n) => n.toFixed(1).padStart(6), low = (a) => Math.min(...a), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, mid = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
console.log(`${process.platform} ${process.arch}, Node ${process.version}, ${cpus().length} x ${cpus()[0]?.model}`)
try {
  writeFileSync(probe, PROBE); writeFileSync(busy, BUSY)
  for (const mode of ['alone', 'busy']) {
    const all = new Map(), references = []
    for (let run = 1; run <= runs; run++) {
      const out = join(folder, `${mode}-${run}.jsonl`)
      const files = mode === 'busy' ? [probe, busy] : [probe]
      const done = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', '--testTimeout=600000', ...files], { encoding: 'utf8', env: { ...process.env, VITEST_MAX_WORKERS: '2', PERF_OUT: out } })
      if (done.status !== 0 || !existsSync(out)) { console.log(done.stdout, done.stderr); process.exitCode = 1; continue }
      console.log(`\n== ${mode}, run ${run}: reference | search`)
      for (const line of readFileSync(out, 'utf8').trim().split('\n')) {
        const r = JSON.parse(line)
        console.log(r.name.padEnd(48), r.references.map(f).join(' '), ' |', r.searches.map(f).join(' '))
        if (!all.has(r.name)) all.set(r.name, [])
        all.get(r.name).push(r); references.push(low(r.references))
      }
    }
    if (references.length === 0) continue
    console.log(`\n== ${mode}: fastest of three, over all cases and runs: reference lowest ${f(low(references))}, median ${f(mid(references))}, highest ${f(Math.max(...references))}`)
    const every = [...all.values()].flatMap((rs) => rs.flatMap((x) => x.references))
    console.log(`== ${mode}: mean of all ${every.length} reference samples ${f(mean(every))} (the one to read on Windows, whose clock steps by 15.6 ms)`)
    console.log('median over runs of the fastest, then means:'.padEnd(48), 'reference search search/reference | mean reference, mean search')
    for (const [name, rs] of all) { const r = mid(rs.map((x) => low(x.references))), s = mid(rs.map((x) => low(x.searches))); console.log(name.padEnd(48), f(r), '  ', f(s), '  ', (s / r).toFixed(2), ' |', f(mean(rs.flatMap((x) => x.references))), f(mean(rs.flatMap((x) => x.searches)))) }
  }
} finally {
  rmSync(probe, { force: true }); rmSync(busy, { force: true }); rmSync(folder, { recursive: true, force: true })
}
