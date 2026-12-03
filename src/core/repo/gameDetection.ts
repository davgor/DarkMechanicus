import { basename, dirname, join } from 'node:path'
import type { GameDetection } from '../../shared/domain/views'
import type { FsAdapter } from './types'

const SKIPPED: Partial<Record<string, true>> = {
  node_modules: true, library: true, temp: true, obj: true, logs: true, intermediate: true, saved: true,
  deriveddatacache: true, binaries: true, content: true, assets: true, reference_corpus: true, 'qa-evidence': true
}
const MAX_FILE_BYTES = 64 * 1024
const MAX_CONTENT_READS = 16

interface Candidate {
  path: string
  prefix: string
  names: string[]
}

/** Do not traverse symlinks or junctions, even ones that resolve inside the project. */
function directPath(fs: FsAdapter, parent: string, name: string): string | null {
  if (name === '.' || name === '..' || /[/\\]/.test(name)) return null
  const path = join(parent, name)
  try {
    if (fs.isSymlink(path) || fs.realpath(path) !== path) return null
    return path
  } catch {
    return null
  }
}

function filesIn(fs: FsAdapter, path: string): string[] {
  try {
    return fs.readdir(path).sort()
  } catch {
    // A checkout can vanish or become unreadable between listing it and opening a marker.
    return []
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function json(text: string | null): Record<string, unknown> | undefined {
  if (text === null) return undefined
  try {
    return record(JSON.parse(text.replace(/^\uFEFF/, '')))
  } catch {
    return undefined
  }
}

const EBITENGINE_REQUIRE = /^[\t ]*require[\t ]+"?github\.com\/hajimehoshi\/ebiten\/v2"?[\t ]+v\d/m
const EBITENGINE_BLOCK_ENTRY = /^[\t ]*"?github\.com\/hajimehoshi\/ebiten\/v2"?[\t ]+v\d/m

function ebitengine(text: string): boolean {
  const clean = text.replace(/\/\/[^\r\n]*/g, '')
  if (EBITENGINE_REQUIRE.test(clean)) return true
  for (const block of clean.matchAll(/^[\t ]*require[\t ]*\(([^)]*)\)/gm)) {
    if (EBITENGINE_BLOCK_ENTRY.test(block[1]!)) return true
  }
  return false
}

function bevy(text: string): boolean {
  const section = /^(?:target\..+\.)?(?:workspace\.)?(?:dev-|build-)?dependencies$/
  let inDependencies = false
  for (const line of text.split('\n')) {
    const header = /^\s*\[([^\]]+)\]/.exec(line)?.[1]?.trim()
    if (header !== undefined) {
      const table = /^(.*)\.[\t ]*["']?bevy["']?$/.exec(header)?.[1]
      if (table !== undefined && section.test(table)) return true
      inDependencies = section.test(header)
    } else if (inDependencies && /^\s*(?:bevy|"bevy"|'bevy')\s*=/.test(line)) {
      return true
    }
  }
  return false
}

const WEB_PACKAGES = [
  ['phaser', 'phaser'], ['pixijs', 'pixi.js'], ['threejs', 'three'], ['babylonjs', '@babylonjs/core'],
  ['babylonjs', 'babylonjs'], ['playcanvas', 'playcanvas']
] as const

class Scan {
  readonly rootDir: Candidate
  readonly candidates: Candidate[]
  private budget = MAX_CONTENT_READS

  constructor(readonly fs: FsAdapter, readonly root: string) {
    this.rootDir = { path: root, prefix: '', names: filesIn(fs, root) }
    this.candidates = [this.rootDir]
    for (const name of this.rootDir.names) {
      if (name.startsWith('.') || SKIPPED[name.toLowerCase()] === true) continue
      const path = directPath(fs, root, name)
      if (path !== null && fs.isDirectory(path)) this.candidates.push({ path, prefix: `${name}/`, names: filesIn(fs, path) })
    }
  }

  get exhausted(): boolean {
    return this.budget === 0
  }

  read(path: string): string | null {
    if (this.exhausted) return null
    try {
      const size = this.fs.fileSize(path)
      if (size < 0 || size > MAX_FILE_BYTES) return null
      this.budget--
      return this.fs.readFile(path)
    } catch {
      return null
    }
  }

  file(parent: string, name: string): string | null {
    const path = directPath(this.fs, parent, name)
    return path !== null && this.fs.fileStamp(path) !== null ? path : null
  }

  marker(dir: Candidate, match: string | RegExp): string | null {
    for (const name of dir.names) {
      if (typeof match === 'string' ? name !== match : !match.test(name)) continue
      const path = this.file(dir.path, name)
      if (path !== null) return path
    }
    return null
  }

  first(match: string | RegExp): string | null {
    for (const dir of this.candidates) {
      const path = this.marker(dir, match)
      if (path !== null) return path
    }
    return null
  }

  signal(path: string): string {
    const parent = dirname(path)
    return parent === this.root ? basename(path) : `${basename(parent)}/${basename(path)}`
  }
}

function godot(scan: Scan): GameDetection | null {
  const path = scan.first('project.godot')
  if (path === null) return null
  const features = /^\s*config\/features\s*=\s*PackedStringArray\(([^)]*)\)/m.exec(scan.read(path) ?? '')?.[1]
  const version = /"(\d+(?:\.\d+)+)"/.exec(features ?? '')?.[1] ?? null
  return { engine: 'godot', version, signal: scan.signal(path), confidence: 'high' }
}

function unreal(scan: Scan): GameDetection | null {
  const path = scan.first(/\.uproject$/i)
  if (path === null) return null
  const association = json(scan.read(path))?.EngineAssociation
  const version = typeof association === 'string' && /^\d+(?:\.\d+)+$/.test(association) ? association : null
  return { engine: 'unreal', version, signal: scan.signal(path), confidence: 'high' }
}

function unity(scan: Scan): GameDetection | null {
  for (const dir of scan.candidates) {
    if (!dir.names.includes('Assets') || !dir.names.includes('ProjectSettings')) continue
    const path = unityVersionFile(scan, dir.path)
    if (path === null) continue
    const version = /^\s*m_EditorVersion:[\t ]*(\d[\w.]*)(?:[\t ]*\r?$)/m.exec(scan.read(path) ?? '')?.[1] ?? null
    return { engine: 'unity', version, signal: `${dir.prefix}Assets/ + ProjectSettings/ProjectVersion.txt`, confidence: 'high' }
  }
  return null
}

function unityVersionFile(scan: Scan, root: string): string | null {
  const assets = directPath(scan.fs, root, 'Assets')
  if (assets === null || !scan.fs.isDirectory(assets)) return null
  const settings = directPath(scan.fs, root, 'ProjectSettings')
  return settings === null ? null : scan.file(settings, 'ProjectVersion.txt')
}

type Detector = (scan: Scan) => GameDetection | null

function manifestDependency(name: string, engine: GameDetection['engine'], matches: (text: string) => boolean): Detector {
  return (scan) => {
    for (const dir of scan.candidates) {
      const path = scan.marker(dir, name)
      const text = path === null ? null : scan.read(path)
      if (text !== null && matches(text)) return { engine, version: null, signal: `${dir.prefix}${name}`, confidence: 'medium' }
    }
    return null
  }
}

function projectFile(engine: GameDetection['engine'], match: string | RegExp, confidence: GameDetection['confidence'], rootOnly = false): Detector {
  return (scan) => {
    const path = rootOnly ? scan.marker(scan.rootDir, match) : scan.first(match)
    return path === null ? null : { engine, version: null, signal: scan.signal(path), confidence }
  }
}

interface WebMatch {
  rank: number
  detection: GameDetection
}

function webProject(scan: Scan, dir: Candidate, beforeRank: number): WebMatch | null {
  const path = scan.marker(dir, 'package.json')
  if (path === null) return null
  const manifest = json(scan.read(path))
  if (manifest === undefined) return null
  const packages = [record(manifest.dependencies), record(manifest.devDependencies), record(manifest.optionalDependencies), record(manifest.peerDependencies)]
  for (const [rank, [engine, name]] of WEB_PACKAGES.entries()) {
    if (rank >= beforeRank) break
    const version = packages.find((deps) => typeof deps?.[name] === 'string')?.[name]
    if (typeof version === 'string') {
      return { rank, detection: { engine, version: version.trim() || null, signal: `${dir.prefix}package.json (${name})`, confidence: 'low' } }
    }
  }
  return null
}

function web(scan: Scan): GameDetection | null {
  let best: WebMatch | null = null
  for (const dir of scan.candidates) {
    const match = webProject(scan, dir, best?.rank ?? WEB_PACKAGES.length)
    if (match !== null) best = match
    if (best?.rank === 0 || scan.exhausted) break
  }
  return best?.detection ?? null
}

function love(scan: Scan): GameDetection | null {
  for (const dir of scan.candidates) {
    const conf = scan.marker(dir, 'conf.lua')
    if (conf !== null) return { engine: 'love', version: null, signal: scan.signal(conf), confidence: 'medium' }
    const main = scan.marker(dir, 'main.lua')
    if (main === null) continue
    const text = scan.read(main)
    if (text === null) continue
    const code = text.replace(/--\[\[[\s\S]*?\]\]|--[^\r\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '')
    if (/\blove\.\w+(?:\.\w+)*\s*\(/.test(code)) return { engine: 'love', version: null, signal: scan.signal(main), confidence: 'medium' }
  }
  return null
}

function pygame(scan: Scan): GameDetection | null {
  for (const dir of scan.candidates) {
    for (const name of dir.names) {
      if (scan.exhausted) return null
      if (!name.endsWith('.py')) continue
      const path = scan.file(dir.path, name)
      if (path === null) continue
      const text = scan.read(path)
      if (text !== null && /^\s*import\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*pygame(?=[\s,;#]|$)/m.test(text)) {
        return { engine: 'pygame', version: null, signal: scan.signal(path), confidence: 'medium' }
      }
    }
  }
  return null
}

// Pinned pack v2.0.0, router/references/engine-detection.md. Each engine searches the whole bounded scan, root
// first, then alphabetical children. The router, not this fingerprint, decides task-specific ambiguities.
const DETECTORS: readonly Detector[] = [
  godot, unreal, unity, manifestDependency('go.mod', 'ebitengine', ebitengine), manifestDependency('Cargo.toml', 'bevy', bevy),
  // An explicit vendor project file beats a web package that could just be used for tooling.
  projectFile('gamemaker', /\.yyp$/i, 'medium', true), web, projectFile('defold', 'game.project', 'high'),
  love, pygame, projectFile('roblox', /(?:\.rbxlx?|\.project\.json)$/i, 'medium')
]

/** Fingerprints the root and immediate subfolders. Does not inspect game content or execute the project. */
export function detectGameEngine(fs: FsAdapter, root: string): GameDetection | null {
  try {
    root = fs.realpath(root)
  } catch {
    return null
  }
  const scan = new Scan(fs, root)
  for (const detect of DETECTORS) {
    const match = detect(scan)
    if (match !== null) return match
  }
  return null
}
