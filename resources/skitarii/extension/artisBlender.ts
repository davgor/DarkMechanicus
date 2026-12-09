import { execFile } from 'node:child_process'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const launch = promisify(execFile)
const script = fileURLToPath(new URL('./artisBlender.py', import.meta.url))
const BASELINE_MS = 30 * 60_000

export type ArtisBlenderBackend = (input: {
  source: string
  glbPath: string
  renderDir: string
  signal?: AbortSignal
}) => Promise<
  | { status: 'unavailable'; reason: string }
  | { status: 'completed'; blender: string; buildHash: string; buildSeconds: number; inspectSeconds: number; mesh: object; settings: object }
>

async function installedBlender() {
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const file = '/Applications/Blender.app/Contents/MacOS/Blender'
    return await lstat(file).then(stat => stat.isFile() ? file : undefined, () => undefined)
  }
  if (process.platform !== 'win32' || process.arch !== 'x64' || !process.env.ProgramFiles) return
  const vendor = join(process.env.ProgramFiles, 'Blender Foundation')
  const entries = await readdir(vendor, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const versions = entries.filter(entry => entry.isDirectory() && /^Blender \d+\.\d+$/.test(entry.name))
  versions.sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))
  for (const entry of versions) {
    const file = join(vendor, entry.name, 'blender.exe')
    if (await lstat(file).then(stat => stat.isFile(), () => false)) return file
  }
}

export const runArtisBlender: ArtisBlenderBackend = async ({ source, glbPath, renderDir, signal }) => {
  const executable = await installedBlender()
  if (!executable) return { status: 'unavailable', reason: 'No installed Blender found in the supported Windows x64 or macOS arm64 application location.' }
  const cwd = dirname(source)
  const { SystemRoot, WINDIR } = process.env
  const user = join(cwd, 'blender-user')
  const env = {
    SystemRoot, WINDIR, HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
    BLENDER_USER_RESOURCES: user,
    BLENDER_USER_CONFIG: join(user, 'config'), BLENDER_USER_SCRIPTS: join(user, 'scripts'),
    BLENDER_USER_EXTENSIONS: join(user, 'extensions'), BLENDER_USER_DATAFILES: join(user, 'datafiles'),
    CUDA_VISIBLE_DEVICES: '-1', OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '4'
  }
  const deadline = performance.now() + BASELINE_MS
  const args = ['--background', '--factory-startup', '--offline-mode', '--disable-autoexec', '--threads', '4',
    '--python-exit-code', '1', '--python', script, '--']
  const run = async (phase: 'build' | 'inspect') => {
    const started = performance.now()
    if (started >= deadline) throw new Error('Blender modelling exceeded its 30-minute process budget')
    try {
      await launch(executable, [...args, phase, source, glbPath, renderDir], {
        cwd, env, signal, windowsHide: true, timeout: Math.ceil(deadline - started), maxBuffer: 1024 * 1024
      })
    } catch (error) {
      signal?.throwIfAborted()
      const failure = error as Error & { stderr?: string; killed?: boolean }
      if (failure.killed) throw new Error(`Blender ${phase} did not finish within the process budget`)
      // Do not echo argv, inherited paths or an unbounded child log into the chat.
      const reason = failure.stderr?.split('\n').find(line => line.startsWith('Artis: '))?.trim().slice(0, 300)
      throw new Error(reason ?? `Blender ${phase} failed; no model was published`)
    }
    return (performance.now() - started) / 1000
  }
  const buildSeconds = await run('build')
  const inspectSeconds = await run('inspect')
  const { blender, buildHash, mesh, settings } = JSON.parse(await readFile(join(renderDir, 'inspection.json'), 'utf8'))
  return { status: 'completed', blender, buildHash, buildSeconds, inspectSeconds, mesh, settings }
}
