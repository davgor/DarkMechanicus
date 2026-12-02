/**
 * Builds the renderer's Antics art loader (`src/renderer/src/antics/anticsArt.ts`) with the repository's Vite, as the
 * packaged app's renderer build bundles it, and reports where every role's atlas image went:
 * `node scripts/antics/art-build.mjs` prints `{ roles: { <role>: { <action>: { url, emitted, sha256 } } }, assets }`.
 *
 * `url` is the URL the built loader hands the stage for that clip, `emitted` whether the build wrote an asset at that
 * URL, and `sha256` that asset's bytes, so a check can tell which source sheet it is (the Magos's `../../magos/*.png`
 * clips must be the Cults sheets). Nothing is written to disk but the built loader, in a temporary folder removed after.
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const LOADER = join(REPO, 'src', 'renderer', 'src', 'antics', 'anticsArt.ts')

export async function buildAnticsArt() {
  const result = await build({
    configFile: false, logLevel: 'silent', root: join(REPO, 'src', 'renderer'), base: '/',
    build: {
      write: false, assetsInlineLimit: 0, minify: false, modulePreload: false,
      rollupOptions: { input: LOADER, preserveEntrySignatures: 'strict', output: { format: 'es' } }
    }
  })
  // One input gives one output (an array only for several build configs).
  const files = (Array.isArray(result) ? result[0] : result).output
  const entry = files.find((file) => file.type === 'chunk' && file.isEntry)
  const assets = new Map(files.filter((file) => file.type === 'asset').map((file) => [`/${file.fileName}`, file.source]))
  const dir = mkdtempSync(join(tmpdir(), 'antics-art-'))
  try {
    const path = join(dir, 'antics-art.mjs')
    writeFileSync(path, entry.code)
    const { ROLE_SHEETS } = await import(pathToFileURL(path).href)
    const roles = Object.fromEntries(Object.entries(ROLE_SHEETS).map(([role, sheet]) => [role, Object.fromEntries(
      Object.entries(sheet.images).map(([action, url]) => {
        const source = assets.get(url)
        return [action, { url, emitted: source !== undefined, sha256: source === undefined ? null : createHash('sha256').update(source).digest('hex') }]
      }))]))
    return { roles, assets: [...assets.keys()] }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(`${JSON.stringify(await buildAnticsArt())}\n`)
}
