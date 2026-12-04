/**
 * DM-1187 screenshots: `node docs/verification/DM-1187/capture.mjs`. Builds `preview/epic-cleanup` (the real App over
 * the renderer fakes, invented fixtures), serves it, and captures each state (1280x800; the sidebar pair at 1280x1080) in the repo's Electron through
 * the existing offscreen capture entry (`scripts/capture-cult-page.electron.cjs`), writing PNGs beside this file.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, preview } from 'vite'
import { electronEnv } from '../../../scripts/capture-cult-page.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..', '..')
const PREVIEW = join(REPO, 'preview', 'epic-cleanup')
const STATES = ['prompt', 'confirm-delete', 'delete-error', 'sidebar-before', 'sidebar-after-archive']
// The sidebar pair is taller so both show the Folders header and every chat without scrolling, like for like.
const viewportOf = state => (state.startsWith('sidebar') ? { width: 1280, height: 1080 } : { width: 1280, height: 800 })

const outDir = mkdtempSync(join(tmpdir(), 'dm1187-build-'))
const userData = mkdtempSync(join(tmpdir(), 'dm1187-electron-'))
const config = { configFile: join(PREVIEW, 'vite.config.ts'), root: PREVIEW, logLevel: 'error', build: { outDir, emptyOutDir: true, rollupOptions: { input: join(PREVIEW, 'page.html') } } }
await build(config)
const server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
const base = `${server.resolvedUrls.local[0]}page.html`
const plan = STATES.map(state => ({ state, viewport: viewportOf(state), file: `DM-1187-${state}.png` }))
const payload = Buffer.from(JSON.stringify({ base, out: HERE, plan, deadlineMs: 20_000, selectors: { dialog: '.dialog' } })).toString('base64')
const electron = createRequire(import.meta.url)('electron')
const child = spawn(electron, [join(REPO, 'scripts', 'capture-cult-page.electron.cjs'), `--user-data-dir=${userData}`, `--capture-config=${payload}`],
  { cwd: REPO, env: electronEnv(process.env), stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
const failures = []
child.on('message', message => {
  if (message?.type !== 'capture') return
  const { file, ready, errors = [], error } = message.record
  console.log(`${file}: ${ready ? 'ready' : `NOT ready (${error})`}${errors.length ? ` errors: ${errors.join('; ')}` : ''}`)
  if (!ready || errors.length > 0) failures.push(file)
})
const code = await new Promise(done => child.once('exit', done))
await server.close()
rmSync(outDir, { recursive: true, force: true })
rmSync(userData, { recursive: true, force: true })
if (code !== 0 || failures.length > 0) {
  console.error(`capture failed: exit ${code}, ${failures.join(', ')}`)
  process.exit(1)
}
