import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const toolsets = vi.hoisted(() => ({ makeNsis: vi.fn(), builderToolset: vi.fn() }))
vi.mock('app-builder-lib/out/toolsets/windows.js', () => ({ getMakeNsisPath: toolsets.makeNsis }))
vi.mock('app-builder-lib/out/util/electronGet.js', () => ({
  downloadBuilderToolset: toolsets.builderToolset,
  getBinariesMirrorUrl: (repo) => `https://github.com/${repo}/releases/download/`,
  getCacheDirectory: () => process.env.ELECTRON_BUILDER_CACHE
}))

const ARCHIVE = Buffer.from('pinned nsis archive')
const PIN = { repo: 'electron-userland/electron-builder-binaries', release: 'nsis-3.0.4.1', file: 'nsis-3.0.4.1.7z',
  sha256: createHash('sha256').update(ARCHIVE).digest('hex') }
const EXPIRED = new Error('Response code 618 (jwt:expired) for https://release-assets.githubusercontent.com/…')
const FRESH = 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z'

/** A stubbed fetch: the release's asset listing from the GitHub API, then the archive's bytes from its fresh link. */
function stubFetch(bytes = ARCHIVE) {
  return vi.fn(async (url) => url.startsWith('https://api.github.com/')
    ? { ok: true, status: 200, json: async () => ({ assets: [{ name: PIN.file, browser_download_url: FRESH }] }) }
    : { ok: true, status: 200, arrayBuffer: async () => bytes })
}

let cache
beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'nsis-cache-'))
  vi.stubEnv('ELECTRON_BUILDER_CACHE', cache)
  toolsets.makeNsis.mockReset()
  toolsets.builderToolset.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(cache, { recursive: true, force: true })
})

describe('prepareInstallerToolchain', () => {
  it('fails clearly when the pinned NSIS toolchain is genuinely unavailable, with no refresh', async () => {
    toolsets.makeNsis.mockRejectedValue(new Error('download refused'))
    const fetchImpl = stubFetch()
    const { prepareInstallerToolchain } = await import('./prepareInstallerTests.mjs')
    await expect(prepareInstallerToolchain({ pin: PIN, fetchImpl, metadata: join(cache, "toolchain.json") })).rejects.toThrow(/Pinned NSIS toolchain unavailable: .*download refused/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('answers an expired signed link (618) with one freshly signed download, checksum-verified, then extracts it', async () => {
    toolsets.makeNsis.mockRejectedValue(new Error('download failed', { cause: EXPIRED }))
    toolsets.builderToolset.mockResolvedValue(join(cache, 'nsis-3.0.4.1', 'nsis-3.0.4.1'))
    const fetchImpl = stubFetch()
    const { prepareInstallerToolchain } = await import('./prepareInstallerTests.mjs')
    const compiler = await prepareInstallerToolchain({ pin: PIN, fetchImpl, metadata: join(cache, "toolchain.json") })
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`https://api.github.com/repos/${PIN.repo}/releases/tags/${PIN.release}`, FRESH])
    // The verified bytes land in electron-builder's archive cache, which re-verifies them against the same pin.
    expect(readFileSync(join(cache, PIN.release, PIN.file))).toEqual(ARCHIVE)
    expect(toolsets.builderToolset).toHaveBeenCalledWith(expect.objectContaining({ releaseName: PIN.release, filenameWithExt: PIN.file,
      checksums: { [PIN.file]: PIN.sha256 } }))
    expect(compiler.path).toMatch(/makensis/)
  })

  it('refuses a fresh download whose checksum does not match the pin, and caches nothing', async () => {
    toolsets.makeNsis.mockRejectedValue(new Error('Response code 403 (Forbidden)'))
    const fetchImpl = stubFetch(Buffer.from('tampered archive'))
    const { prepareInstallerToolchain } = await import('./prepareInstallerTests.mjs')
    await expect(prepareInstallerToolchain({ pin: PIN, fetchImpl, metadata: join(cache, "toolchain.json") })).rejects.toThrow(/expired and a fresh one failed too: .*failed its pinned checksum/)
    expect(toolsets.builderToolset).not.toHaveBeenCalled()
  })
})
