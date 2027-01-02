/**
 * Captures private-details mode in the built app, on macOS and Windows, with a disposable profile and made-up people.
 * Run after `npm run build`: node --import tsx scripts/native/privateDetailsEvidence.mjs [output directory]
 *
 * Each image is taken only after the window side (privateDetailsWindow.cjs) checked that bars are there, or are not. A run
 * that fails leaves the images taken so far, `manifest.json` and the reason, `error.txt`, in the output directory.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openWorkspace } from '../../src/core/workspace.ts'
import { createChatStore } from '../../src/main/agents/chatStore.ts'
import { createAgentRegistry } from '../../src/main/desktop/agentRegistry.ts'
import { openAppDatabase } from '../../src/main/desktop/appDatabase.ts'
import { createFolderRegistry } from '../../src/main/desktop/folderRegistry.ts'

const AGENT = 'cu_01m7excm4q4w8k80je8vrvffej'
const KEY = `ghp_${'madeup0'.repeat(5)}`
/** The messages of the chats the cost is measured on: an ordinary one and a very long one. */
const LOGS = [200, 2_000]
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const output = resolve(process.argv[2] ?? 'out/private-details')
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-private-')))
const userData = join(root, 'desktop')
const homeDir = join(root, 'tickets')

const COMMITS = [
  ['Ada Marsh', 'ada@ironworks.example', 'Cast the first gear', 'The mold is in /Users/sam/molds/gear.stl.'],
  ['Sam Vimes', 'sam@ironworks.example', 'Cool the gear in oil', 'Asked ada@ironworks.example for the oil.'],
  ['Sam Vimes', 'sam@ironworks.example', 'Ship the gear',
    `Built in /Users/sam/forge/gear and sent to orders@rivers.example.\n\nThe old key ${KEY} no longer works.\nThe printer is at 192.168.4.20.`]
]

/** The commits' dates, a day apart and long past, so the History shows a date and not an age that changes meanwhile. */
const commitDate = (index) => new Date(Date.UTC(2026, 0, 5 + index, 12)).toISOString()

function commitAll(folder) {
  // An empty file: git for Windows cannot open the null device as its configuration.
  const noConfig = join(root, 'empty.gitconfig')
  writeFileSync(noConfig, '')
  const git = (args, person = {}) => execFileSync('git', ['-C', folder, ...args], {
    env: { ...process.env, GIT_CONFIG_GLOBAL: noConfig, GIT_CONFIG_NOSYSTEM: '1', ...person }, windowsHide: true
  })
  git(['init', '--quiet', '--initial-branch=main'])
  for (const [index, [name, email, summary, body]] of COMMITS.entries()) {
    const date = commitDate(index)
    writeFileSync(join(folder, 'gear.txt'), `${summary}\n`)
    git(['add', 'gear.txt'])
    git(['commit', '--quiet', '-m', summary, '-m', body],
      { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date })
  }
}

const item = (index, kind, rest) => ({ id: `item_${index}`, at: new Date(Date.UTC(2027, 0, 1, 9, 0, index)).toISOString(), kind, ...rest })

const TALK = [
  item(1, 'user_message', { text: 'Who do we write to about the gear, and where is the mold?' }),
  item(2, 'tool_call', { name: 'Bash', input: { command: 'ls /Users/sam/molds' }, status: 'completed', resultSummary: '/Users/sam/molds/gear.stl' }),
  item(3, 'assistant_text', {
    text: 'Write to **orders@rivers.example** and copy `ada@ironworks.example`.\n\n- The mold is in `/Users/sam/molds/gear.stl`.\n'
      + `- The link is https://forge.example/open?file=%2FUsers%2Fsam%2Fmolds.\n- The key is \`${KEY}\`.\n\nSam signed the order.`
  })
]

function log(length) {
  return Array.from({ length }, (_, index) => item(index, 'assistant_text', {
    text: `Step ${index}: wrote /Users/sam/forge/part-${index}.txt and told ada@ironworks.example.\n\nThe gear turns, and nothing else here is private.`
  }))
}

async function seed() {
  const mars = join(root, 'Mars')
  mkdirSync(mars)
  commitAll(mars)
  const workspace = openWorkspace({ repoRoot: mars, homeDir, role: 'desktop', transport: 'desktop', label: 'Screenshot fixture' })
  try {
    await workspace.initializeRepository({ name: 'Mars', mode: 'db' })
    await workspace.createEpic({ title: 'Answer orders@rivers.example', successCriteria: ['Made up for a screenshot'] })
    await workspace.createEpic({ title: 'Move /Users/sam/molds to the shared disk', successCriteria: ['Made up for a screenshot'] })
  } finally { workspace.close() }
  createFolderRegistry({ file: join(userData, 'folders.json'), homeDir: root, dmHome: homeDir }).track(mars)
  const db = openAppDatabase(userData)
  try {
    createAgentRegistry({ db }).addCustom({ id: AGENT, displayName: 'Fixture agent', executablePath: process.execPath, args: ['-e', 'process.stdin.resume()'] })
  } finally { db.close() }
  const chats = createChatStore({ root: join(userData, 'agents', 'chats') })
  for (const [title, items] of [...LOGS.map((length) => [`${length} castings`, log(length)]), ['Ask about the gear', TALK]]) {
    const chat = chats.createChat({ folder: mars, agent: AGENT, model: null, role: 'worker', allowSave: false, surface: 'gui', title })
    chats.appendItems(chat, items)
  }
}

function appEnv() {
  const env = { ...process.env, DARKMECHANICUS_HOME: homeDir }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'DM_SESSION_TOKEN', 'DM_DESKTOP_PIPE', 'DM_BROWSER_PIPE']) delete env[key]
  return env
}

/** Stops the app this script started, and on Windows the helpers under it, which there outlive their parent. */
async function stop(child) {
  // One that never started has no process to stop, and no exit to wait for.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
  await exited
}

/** Keeps why the run failed beside the images taken so far. */
function saveError(error) {
  writeFileSync(join(output, 'error.txt'), `${error.stack ?? error}\n`)
}

/** Deletes the disposable profile. A file Windows still holds is reported, and never hides how the run went. */
function removeRoot() {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  } catch (error) {
    console.warn(`The disposable profile ${root} could not be deleted: ${error.message}`)
  }
}

/** Runs the app until it reports its captures; rejects when it fails, exits first or takes over three minutes. */
async function captureWindow() {
  const entry = fileURLToPath(new URL('privateDetailsWindow.cjs', import.meta.url))
  const child = spawn(createRequire(import.meta.url)('electron'), [entry, root, output, repo],
    { env: appEnv(), stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true })
  const exited = once(child, 'exit').then(([code, signal]) => ({ ok: false, error: `The app exited early (${code ?? signal})` }))
  try {
    const [report] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(180_000) }), exited.then((result) => [result])])
    assert(report.ok, report.error)
  } catch (error) {
    // Before the app is stopped, so a stop that hangs cannot lose the reason.
    saveError(error)
    throw error
  } finally {
    await stop(child)
  }
}

try {
  mkdirSync(output, { recursive: true })
  for (const stale of ['error.txt', 'manifest.json', `failure-${process.platform}.png`]) rmSync(join(output, stale), { force: true })
  await seed()
  await captureWindow()
  const { captures, cost } = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'))
  console.log(`Captured ${captures.map(({ file }) => file).join(', ')} into ${output}`)
  console.log('Cost on a chat, by its messages:', cost)
} catch (error) {
  saveError(error)
  throw error
} finally {
  removeRoot()
}
