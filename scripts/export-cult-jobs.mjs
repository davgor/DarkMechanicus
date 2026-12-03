/**
 * Proves a Job hunt export end to end on this machine (DM-1141): `node scripts/export-cult-jobs.mjs [--keep]`.
 *
 * Under the repo's Electron, with a private temporary profile, Dark Mechanicus home and project folder, it:
 * 1. tracks the folder and initializes it in database mode through the desktop's real project utility process
 *    (`workspacePool` over `openUtilityWorkspace`, the bundled `workspaceOwner.js` and its sync lane);
 * 2. seeds a Job hunt run on a real app database with two ready jobs, each targeted resume kept as main's immutable copy;
 * 3. calls the `cults:exportJobs` handler (its strict schema, then `createJobExporter` printing each resume with the
 *    real `renderResumePdf`), then the same export again, which must be refused `already_exported`, then `cults:exports`.
 * Then, outside Electron, the real `dm` CLI reads the saved epic back (`list_tickets`, `get_ticket`), and the run
 * fails unless each work ticket lists one PDF and one Markdown attachment and its posting's `url` reference.
 * The temporary folder is removed unless `--keep` is given; nothing outside it is written.
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = join(REPO, 'src', 'main', 'cults', '__fixtures__', 'resume.md')
const RUN_LIMIT_MS = 120_000
/** Inherited variables that would change how Electron or `dm` start, or which home and session they use. */
const STRIPPED_ENV = /^(?:ELECTRON_.*|NODE_OPTIONS|DM_SESSION_TOKEN|DM_DESKTOP_PIPE|DM_BROWSER_PIPE|DARKMECHANICUS_.*)$/i

/** The Electron main script, bundled from the app's own sources. Each step logs one line; the outcome is the last. */
const ENTRY = `
import { app } from 'electron'
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openAppDatabase } from './src/main/desktop/appDatabase'
import { createFolderRegistry } from './src/main/desktop/folderRegistry'
import { createWorkspacePool } from './src/main/desktop/workspacePool'
import { openUtilityWorkspace } from './src/main/desktop/utilityWorkspace'
import { gamedevPackRoot } from './src/main/gamedev/gamedevPack'
import { createCultDocuments } from './src/main/cults/cultDocuments'
import { createCultStore } from './src/main/cults/cultStore'
import { createCultHandlers } from './src/main/cults/cultHandlers'
import { createJobExporter } from './src/main/cults/cultJobExport'
import { renderResumePdf } from './src/main/cults/resumePdf'

const [root, fixture] = JSON.parse(Buffer.from(process.argv.find((arg) => arg.startsWith('--export-io=')).slice(12), 'base64').toString('utf8'))
const paths = { project: join(root, 'project'), dmHome: join(root, 'dm-home'), userData: join(root, 'userData'), work: join(root, 'work') }

function readyJob(store, runId, company, resume) {
  const { jobId } = store.recordJob(runId, 'hunter', {
    company, title: 'Staff Engineer', url: 'https://' + company.toLowerCase() + '.example/jobs/42', location: 'Remote (US)', remote: 'remote',
    salaryText: '$190k-$230k', salaryMin: 190000, salaryMax: 230000, currency: 'USD', source: company + ' careers page',
    matchRationale: company + ' runs a TypeScript payments platform.', evidence: 'The posting names TypeScript and payments.'
  })
  store.recordVerdict(runId, 'recruiter', { jobId, verdict: 'keep', reason: 'The band clears the floor.' })
  const { sha256 } = store.recordResume(runId, 'outsourcer', { jobId, bytes: Buffer.from(resume + '\\nTargeted for ' + company + '.\\n'), changeSummary: 'Led with the payments migration.' })
  store.recordFactCheck(runId, 'checker', { jobId, resumeSha256: sha256, verdict: 'verified', findings: 'Every claim is in the founding resume.' })
  return jobId
}

async function seed(store, documents) {
  const resume = readFileSync(fixture, 'utf8')
  writeFileSync(join(paths.work, 'resume.md'), resume)
  const [staged] = await documents.stage([join(paths.work, 'resume.md')])
  const cult = store.createCult({ name: 'Order of the Offer', charter: 'Find a Staff role.', scope: 'sanctum', folderPath: null, archetype: 'job_hunt',
    magosName: 'Magos Vettius', magosModelId: null, defaultTimeLimitMs: 3600000, documents: [staged.stagedId] })
  const run = store.startRun(cult.id, { workDir: paths.work })
  store.transitionRun(run.id, { type: 'started' })
  for (const chatId of ['hunter', 'recruiter', 'outsourcer', 'checker']) store.addMember(run.id, { chatId, role: 'acolyte', displayName: chatId })
  return { runId: run.id, jobIds: ['Acme', 'Globex'].map((company) => readyJob(store, run.id, company, resume)) }
}

async function main() {
  const registry = createFolderRegistry({ file: join(paths.userData, 'folders.json'), homeDir: root, dmHome: paths.dmHome })
  const folder = registry.track(paths.project).folder.path
  const owner = { version: '0.0.0-export-proof', packaged: false, gamedevPackRoot: gamedevPackRoot({ packaged: false, appPath: process.cwd() }) }
  const pool = createWorkspacePool({ open: (generation) => openUtilityWorkspace(generation, paths.dmHome, owner), canonical: (path) => realpathSync.native(path) })
  const workspaceFor = (path) => pool.get(registry.resolve(path) ?? (() => { throw new Error('untracked ' + path) })())
  console.log('initialized ' + JSON.stringify(await pool.get(folder).initializeRepository({ name: 'Job applications', mode: 'db' }), ['mode', 'name']))
  const db = openAppDatabase(paths.userData)
  const documents = createCultDocuments({ userData: paths.userData })
  const store = createCultStore({ db, documents })
  const { runId, jobIds } = await seed(store, documents)
  console.log('seeded ' + JSON.stringify({ runId, states: store.listJobs(runId).map((entry) => entry.state), resumes: store.listJobs(runId).map((entry) => entry.resumes[0].path) }))
  const jobExports = createJobExporter({ db, cults: store, folders: registry, workspaceFor, renderPdf: (markdown) => renderResumePdf(markdown) })
  const handlers = createCultHandlers({ jobExports, onUnexpectedError: (error) => console.error(error) })
  const first = await handlers.exportJobs({ runId, folderPath: paths.project, jobIds })
  const second = await handlers.exportJobs({ runId, folderPath: paths.project, jobIds })
  const exports = await handlers.exports(runId)
  await pool.closeAll()
  db.close()
  console.log('OUTCOME ' + JSON.stringify({ first, second, exports }))
}

app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
app.whenReady().then(main).then(() => app.exit(0), (error) => { console.error('export failed: ' + (error?.stack ?? error)); app.exit(1) })
`

/** Vite's `?raw` imports (the CLI's bundled skills) as their file's text, as electron-vite builds them. */
const RAW_TEXT = {
  name: 'raw-text',
  setup(builder) {
    builder.onResolve({ filter: /\?raw$/ }, (args) => ({ path: resolve(args.resolveDir, args.path.slice(0, -4)), namespace: 'raw-text' }))
    builder.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({ contents: readFileSync(args.path, 'utf8'), loader: 'text' }))
  }
}

/** The Electron entry, the project utility and its sync lane (beside it, as `__dirname` finds them), and the `dm` CLI. */
async function bundle(dir) {
  const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'error', plugins: [RAW_TEXT] }
  await Promise.all([
    build({ ...common, stdin: { contents: ENTRY, resolveDir: REPO, loader: 'ts', sourcefile: 'export-entry.ts' }, outfile: join(dir, 'entry.cjs') }),
    build({ ...common, entryPoints: [join(REPO, 'src/main/desktop/workspaceOwner.ts')], outfile: join(dir, 'workspaceOwner.js') }),
    build({ ...common, entryPoints: [join(REPO, 'src/main/desktop/syncLaneWorker.ts')], outfile: join(dir, 'syncLaneWorker.js') }),
    build({ ...common, entryPoints: [join(REPO, 'src/cli/main.ts')], outfile: join(dir, 'cli.js') })
  ])
}

function cleanEnv(dmHome) {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !STRIPPED_ENV.test(key))), DARKMECHANICUS_HOME: dmHome }
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

/** Runs the entry in Electron, echoing its log; resolves with the OUTCOME line's JSON. */
function runElectron(dir, root) {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const io = Buffer.from(JSON.stringify([root, FIXTURE])).toString('base64')
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(electron, [join(dir, 'entry.cjs'), `--user-data-dir=${join(root, 'electron-profile')}`, `--export-io=${io}`],
    { cwd: REPO, env: cleanEnv(join(root, 'dm-home')), stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk; process.stdout.write(chunk) })
  const timer = setTimeout(() => { killTree(child); reject(new Error(`Electron did not finish within ${RUN_LIMIT_MS} ms`)) }, RUN_LIMIT_MS)
  child.once('error', (error) => reject(new Error(`Electron failed to start: ${error.message}`)))
  child.once('exit', (code, signal) => {
    clearTimeout(timer)
    const line = out.split('\n').find((text) => text.startsWith('OUTCOME '))
    if (code === 0 && line) done(JSON.parse(line.slice(8)))
    else reject(new Error(`Electron exited with ${code ?? signal}`))
  })
  return promise
}

/** One `dm call` against the temporary project, as a reader; its `data`, or a thrown refusal. */
function dm(dir, root, command, args) {
  const result = spawnSync(process.execPath, [join(dir, 'cli.js'), '--repo', join(root, 'project'), 'call', command, JSON.stringify(args)],
    { env: cleanEnv(join(root, 'dm-home')), encoding: 'utf8' })
  const reply = JSON.parse(result.stdout)
  if (!reply.ok) throw new Error(`dm ${command} refused: ${JSON.stringify(reply.error)}`)
  return reply.data
}

function check(condition, message) {
  if (!condition) throw new Error(`check failed: ${message}`)
  console.log(`ok: ${message}`)
}

/** Reads every work ticket of the saved epic with `dm get_ticket` and checks its attachments and posting reference. */
function verifyTickets(dir, root, epicId) {
  const tickets = dm(dir, root, 'list_tickets', { epicId, view: 'saved' }).filter((ticket) => ticket.kind !== 'acceptance')
  check(tickets.length === 2, `the saved epic ${epicId} lists 2 work tickets`)
  for (const summary of tickets) {
    const { ticket } = dm(dir, root, 'get_ticket', { epicId, ticketId: summary.id, view: 'saved' })
    const attachments = (ticket.attachments ?? []).map(({ id, mime, bytes, label, purpose }) => ({ id, mime, bytes, label, purpose }))
    console.log(`get_ticket ${ticket.key} ${JSON.stringify({ title: ticket.title, tags: ticket.tags, size: ticket.size, references: ticket.references, attachments })}`)
    check(attachments.map((ref) => ref.mime).sort().join() === 'application/pdf,text/markdown', `${ticket.key} lists one PDF and one Markdown attachment`)
    check(ticket.references.some((ref) => ref.kind === 'url' && /^https:\/\/\w+\.example\/jobs\/42$/.test(ref.location)), `${ticket.key} references its posting URL`)
  }
  const node = dm(dir, root, 'list_tickets', { epicId, view: 'saved' }).find((ticket) => ticket.kind === 'acceptance')
  const detail = dm(dir, root, 'get_ticket', { epicId, ticketId: node.id, view: 'saved' }).ticket
  check(new Set(detail.acceptanceCriteria.map((criterion) => criterion.covers)).size === 2, `${detail.key} covers both tickets`)
}

function verifyOutcome(outcome) {
  console.log(`first export: ${JSON.stringify(outcome.first)}`)
  console.log(`second export: ${JSON.stringify(outcome.second)}`)
  check(outcome.first.ok && outcome.first.data.savedAt !== null, 'the first export saved its epic')
  check(!outcome.second.ok && outcome.second.error.code === 'already_exported', 'the second export is refused already_exported')
  check(outcome.second.error.details?.epicId === outcome.first.data.epicId, 'the refusal names the earlier epic')
  check(outcome.exports.ok && outcome.exports.data.length === 1, 'cults:exports lists the one export')
}

async function main() {
  const keep = process.argv.includes('--keep')
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-export-jobs-')))
  for (const name of ['project', 'dm-home', 'userData', 'work', 'bundle']) mkdirSync(join(root, name))
  const dir = join(root, 'bundle')
  try {
    console.log(`platform: ${process.platform} ${process.arch}; temporary folder: ${root}`)
    await bundle(dir)
    copyFileSync(join(REPO, 'package.json'), join(root, 'package.json'))
    const outcome = await runElectron(dir, root)
    verifyOutcome(outcome)
    verifyTickets(dir, root, outcome.first.data.epicId)
    console.log('export proof passed')
  } finally {
    if (keep) console.log(`kept ${root}`)
    else rmSync(root, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
