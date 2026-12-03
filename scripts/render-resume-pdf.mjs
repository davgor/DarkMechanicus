/**
 * Renders a Markdown resume to PDF with the app's own `renderResumePdf`, under the repo's Electron:
 * `node scripts/render-resume-pdf.mjs [--raw-html] <resume.md> <out.pdf>`. Agents use it to verify the output.
 *
 * It bundles `src/main/cults/resumePdf.ts` with the repo's esbuild (Electron left external) into a temporary folder,
 * runs it in Electron with a temporary profile, and prints the print partition's request log: one line per request,
 * `request allowed <url>` or `request cancelled <url>`. The Markdown path never emits an element that loads anything,
 * so a remote image in the Markdown leaves no request in the log at all. `--raw-html` instead prints the file's
 * contents as unescaped HTML (no builder, no CSP) through the same print window, so a remote `<img>` reaches the
 * partition and shows up as cancelled: that proves the partition holds even if HTML ever slipped past the builder.
 * The run fails with its reason when Electron cannot start, rendering fails or the output is not a PDF. The temporary
 * folder and the Electron process never outlive the run.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(REPO, 'src', 'main', 'cults', 'resumePdf.ts')
/** The whole run's limit: Electron's start plus `renderResumePdf`'s own 20 s timeout, with room to spare. */
const RUN_LIMIT_MS = 60_000
/** Inherited variables that would change how Electron starts: `ELECTRON_RUN_AS_NODE=1` alone runs it as plain Node. */
const STRIPPED_ENV = /^(?:ELECTRON_.*|NODE_OPTIONS|DM_SESSION_TOKEN|DM_DESKTOP_PIPE|DM_BROWSER_PIPE)$/i
const RAW_HTML = '--raw-html'

/** The Electron main script: renders the file, logs each request the partition saw, writes the PDF, then quits. */
const ENTRY = `const { app } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { printHtmlToPdf, renderResumePdf } = require('./resumePdf.cjs')
const [input, output, rawHtml] = JSON.parse(Buffer.from(process.argv.find((arg) => arg.startsWith('--resume-io=')).slice(12), 'base64').toString('utf8'))
const onRequest = ({ url, cancelled }) => console.log(\`request \${cancelled ? 'cancelled' : 'allowed'} \${url.startsWith('data:') ? 'data:…' : url}\`)
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
app.whenReady()
  .then(() => (rawHtml ? printHtmlToPdf : renderResumePdf)(readFileSync(input, 'utf8'), { onRequest }))
  .then((pdf) => { writeFileSync(output, pdf); console.log(\`wrote \${pdf.length} bytes\`); app.exit(0) })
  .catch((error) => { console.error(\`render failed: \${error?.stack ?? error}\`); app.exit(1) })
`

function usage(message) {
  console.error(`${message}\nusage: node scripts/render-resume-pdf.mjs [${RAW_HTML}] <resume.md> <out.pdf>`)
  process.exit(2)
}

function bundle(dir) {
  buildSync({
    entryPoints: [SOURCE], bundle: true, platform: 'node', format: 'cjs', target: 'node22',
    external: ['electron'], outfile: join(dir, 'resumePdf.cjs'), logLevel: 'error'
  })
  writeFileSync(join(dir, 'entry.cjs'), ENTRY)
}

function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true })
  else child.kill('SIGKILL')
}

/** Runs the entry in the repo's Electron, streaming its log; resolves on exit 0, rejects with the reason otherwise. */
function runElectron(dir, { input, output, rawHtml }) {
  const { promise, resolve: done, reject } = Promise.withResolvers()
  const io = Buffer.from(JSON.stringify([input, output, rawHtml])).toString('base64')
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !STRIPPED_ENV.test(key)))
  const electron = createRequire(import.meta.url)('electron')
  const child = spawn(electron, [join(dir, 'entry.cjs'), `--user-data-dir=${join(dir, 'profile')}`, `--resume-io=${io}`],
    { cwd: REPO, env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true })
  const timer = setTimeout(() => {
    killTree(child)
    reject(new Error(`Electron did not finish within ${RUN_LIMIT_MS} ms`))
  }, RUN_LIMIT_MS)
  child.once('error', (error) => reject(new Error(`Electron failed to start: ${error.message}`)))
  child.once('exit', (code, signal) => {
    clearTimeout(timer)
    if (code === 0) done()
    else reject(new Error(`Electron exited with ${code ?? signal}`))
  })
  return promise
}

async function main() {
  const args = process.argv.slice(2)
  const rawHtml = args.includes(RAW_HTML)
  const [inputArg, outputArg] = args.filter((arg) => arg !== RAW_HTML)
  if (!inputArg || !outputArg) usage('Missing arguments.')
  const input = resolve(inputArg)
  const output = resolve(outputArg)
  if (!existsSync(input)) usage(`No such Markdown file: ${input}`)
  if (rawHtml) console.log(`mode: ${RAW_HTML} (unescaped HTML, no builder, no CSP): only the partition stands between the page and the network`)
  const dir = mkdtempSync(join(tmpdir(), 'dm-resume-pdf-'))
  try {
    bundle(dir)
    await runElectron(dir, { input, output, rawHtml })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  const header = readFileSync(output).subarray(0, 5).toString('latin1')
  if (header !== '%PDF-') throw new Error(`${output} does not start with %PDF- (got ${JSON.stringify(header)})`)
  console.log(`${output} starts with %PDF-`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
