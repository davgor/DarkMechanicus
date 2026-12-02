/** Acquire electron-builder's checksum-pinned compiler before Windows native installer tests. */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { getMakeNsisPath } from 'app-builder-lib/out/toolsets/windows.js'
import { downloadBuilderToolset, getBinariesMirrorUrl, getCacheDirectory } from 'app-builder-lib/out/util/electronGet.js'

/** Where the native installer tests read the provisioned compiler from. */
export const TOOLCHAIN_METADATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'out', 'installer-test-toolchain.json')

/**
 * The makensis electron-builder pins when no NSIS version is configured (`getLegacyNsisBin` in
 * app-builder-lib/out/toolsets/windows.js, which it does not export): its release, archive and sha256.
 */
export const NSIS_PIN = Object.freeze({
  repo: 'electron-userland/electron-builder-binaries',
  release: 'nsis-3.0.4.1',
  file: 'nsis-3.0.4.1.7z',
  sha256: '9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa'
})

/**
 * Whether electron-builder's download failed on the release asset's signed link: GitHub redirects a release download
 * to a short-lived signed URL, and a link that expired before the transfer is refused with 618 (jwt:expired) or 403.
 */
function expiredLink(error) {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/Response code (618|403)\b/.test(cause.message)) return true
  }
  return false
}

/**
 * Downloads `pin`'s archive afresh: its asset resolved through the GitHub API and requested anew, so the redirect signs
 * a new link; the bytes must match the pinned sha256 before they reach electron-builder's archive cache, where
 * `downloadBuilderToolset` verifies them again and extracts them.
 */
async function fetchPinnedArchive(pin, fetchImpl) {
  const token = process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN
  const api = await fetchImpl(`https://api.github.com/repos/${pin.repo}/releases/tags/${pin.release}`, {
    headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  })
  if (!api.ok) throw new Error(`the GitHub API refused release ${pin.release} (${api.status})`)
  const asset = (await api.json()).assets?.find((item) => item.name === pin.file)
  if (asset === undefined) throw new Error(`release ${pin.release} has no asset ${pin.file}`)
  const download = await fetchImpl(asset.browser_download_url)
  if (!download.ok) throw new Error(`the fresh download of ${pin.file} failed (${download.status})`)
  const bytes = Buffer.from(await download.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== pin.sha256) throw new Error(`${pin.file} failed its pinned checksum: sha256 ${sha256}, expected ${pin.sha256}`)
  const archive = join(getCacheDirectory({ allowEnvVarOverride: true }), pin.release, pin.file)
  mkdirSync(dirname(archive), { recursive: true })
  writeFileSync(archive, bytes)
  // The same toolset (and extract directory) `getMakeNsisPath` asks for; it reads the archive just cached.
  const bundle = await downloadBuilderToolset({ releaseName: pin.release, filenameWithExt: pin.file, checksums: { [pin.file]: pin.sha256 },
    overrideUrl: `${getBinariesMirrorUrl(pin.repo)}${pin.release}` })
  const bin = process.platform === 'win32' ? ['Bin', 'makensis.exe'] : [process.platform === 'darwin' ? 'mac' : 'linux', 'makensis']
  return { path: resolve(bundle, ...bin), env: { NSISDIR: bundle } }
}

const unavailable = (error) => new Error(`Pinned NSIS toolchain unavailable: electron-builder could not provide its checksum-pinned makensis (${error instanceof Error ? error.message : String(error)}). Check network access to the electron-builder binaries mirror or its cache, then rerun.`, { cause: error })

/**
 * Download (or reuse electron-builder's cached) pinned NSIS and record it in `out/installer-test-toolchain.json`. When
 * the release asset's signed link has expired (618/403), the archive is fetched once more through a freshly signed link
 * (`fetchPinnedArchive`); that one refresh answers the expiry, not a flaky network, and any other failure stands. The
 * compiler is recorded at `metadata` (a test passes its own, so the real record is never overwritten).
 */
export async function prepareInstallerToolchain({ pin = NSIS_PIN, fetchImpl = globalThis.fetch, metadata = TOOLCHAIN_METADATA } = {}) {
  let compiler
  try {
    compiler = await getMakeNsisPath()
  } catch (error) {
    if (!expiredLink(error)) throw unavailable(error)
    try {
      compiler = await fetchPinnedArchive(pin, fetchImpl)
    } catch (refresh) {
      throw unavailable(new Error(`the signed link expired and a fresh one failed too: ${refresh instanceof Error ? refresh.message : String(refresh)}`, { cause: error }))
    }
  }
  mkdirSync(dirname(metadata), { recursive: true })
  writeFileSync(metadata, JSON.stringify(compiler))
  return compiler
}

if (process.platform === 'win32' && typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const compiler = await prepareInstallerToolchain()
  console.info('Prepared checksum-pinned NSIS compiler:', compiler.path)
}
