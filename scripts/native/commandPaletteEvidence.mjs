/**
 * Captures the command palette in the built app, on macOS and Windows, with a disposable profile and made-up projects.
 * Run after `npm run build`: node --import tsx scripts/native/commandPaletteEvidence.mjs [output directory]
 *
 * The app reports when its captures are written, and its process tree is then stopped from here: on macOS the built app
 * was seen to emit `quit` and stay alive, and nothing in the disposable profile needs an orderly close.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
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
const PROJECTS = { Mars: ['Window UX', 'Inbox'], Ryza: ['Foundry settings'] }
const repo = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const output = resolve(process.argv[2] ?? 'out/command-palette')
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-palette-')))
const userData = join(root, 'desktop')
const homeDir = join(root, 'tickets')

async function seed() {
  const registry = createFolderRegistry({ file: join(userData, 'folders.json'), homeDir: root, dmHome: homeDir })
  for (const [name, epics] of Object.entries(PROJECTS)) {
    const repoRoot = join(root, name)
    mkdirSync(repoRoot)
    const workspace = openWorkspace({ repoRoot, homeDir, role: 'desktop', transport: 'desktop', label: 'Screenshot fixture' })
    try {
      await workspace.initializeRepository({ name, mode: 'db' })
      for (const title of epics) await workspace.createEpic({ title, successCriteria: ['Made up for a screenshot'] })
    } finally { workspace.close() }
    registry.track(repoRoot)
  }
  const db = openAppDatabase(userData)
  try {
    createAgentRegistry({ db }).addCustom({ id: AGENT, displayName: 'Fixture agent', executablePath: process.execPath, args: ['-e', 'process.stdin.resume()'] })
  } finally { db.close() }
  createChatStore({ root: join(userData, 'agents', 'chats') })
    .createChat({ folder: join(root, 'Mars'), agent: AGENT, model: null, role: 'worker', allowSave: false, title: 'Reset the build cache' })
}

function appEnv() {
  const env = { ...process.env, DARKMECHANICUS_HOME: homeDir }
  for (const key of ['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'DM_SESSION_TOKEN', 'DM_DESKTOP_PIPE', 'DM_BROWSER_PIPE']) delete env[key]
  return env
}

/** Stops the app this script started, and on Windows the helpers under it, which there outlive their parent. */
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
  await exited
}

/** Runs the app until it reports its captures; rejects when it fails, exits first or takes over 90 s. */
async function capturePalette() {
  const entry = fileURLToPath(new URL('commandPaletteWindow.cjs', import.meta.url))
  const child = spawn(createRequire(import.meta.url)('electron'), [entry, root, output, repo],
    { env: appEnv(), stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true })
  const exited = once(child, 'exit').then(([code, signal]) => ({ ok: false, error: `The app exited early (${code ?? signal})` }))
  try {
    const [report] = await Promise.race([once(child, 'message', { signal: AbortSignal.timeout(90_000) }), exited.then((result) => [result])])
    assert(report.ok, report.error)
  } finally {
    await stop(child)
  }
}

try {
  mkdirSync(output, { recursive: true })
  await seed()
  await capturePalette()
  const { captures } = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'))
  console.log(`Captured ${captures.map(({ file }) => file).join(', ')} into ${output}`)
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
