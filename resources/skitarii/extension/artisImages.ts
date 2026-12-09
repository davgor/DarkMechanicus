import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runArtisBlender, type ArtisBlenderBackend } from './artisBlender'

const VIEWS = ['front', 'three-quarter', 'side', 'back'] as const
const SHA = /^[a-f0-9]{64}$/
const RUN_ID = /^[a-f0-9-]{36}$/
const CONCEPT_FILE = /^concepts\/[a-f0-9-]{36}\/concept-[123]\.png$/
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')
const IEND = Buffer.from('0000000049454e44ae426082', 'hex')
const MAX_INPUT = 10 * 1024 * 1024

type ReviewingParty = 'person' | 'magos'
export interface ArtisDraftGenerator {
  prepare(signal?: AbortSignal): Promise<(input: {
    cwd: string; promptFile: string; output: string; index: number
  }) => Promise<Record<string, unknown>>>
}

function digest(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

async function fileStatus(file: string) {
  try { return await lstat(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

async function localDirectory(dir: string, create = false) {
  if (create) {
    try { await mkdir(dir) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  if (!(await fileStatus(dir))?.isDirectory()) throw new Error(`${dir} is not a real directory`)
  return dir
}

async function localFile(file: string) {
  const stat = await fileStatus(file)
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size > MAX_INPUT) {
    throw new Error(`Missing or unsafe file (expected a regular file up to 10 MiB): ${file}`)
  }
  return readFile(file)
}

function pngDimensions(bytes: Buffer) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(PNG) || bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' || !bytes.subarray(-12).equals(IEND)) {
    throw new Error('Expected a complete PNG image')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (Math.min(width, height) < 1 || Math.max(width, height) > 8000) throw new Error('Invalid PNG dimensions')
  return { width, height }
}

function pngInfo(bytes: Buffer) {
  const dimensions = pngDimensions(bytes)
  let hasImageData = false
  let c2pa = false
  for (let offset = 8; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw new Error('Truncated PNG chunk')
    const end = offset + 12 + bytes.readUInt32BE(offset)
    if (end > bytes.length) throw new Error('Truncated PNG chunk')
    const type = bytes.toString('ascii', offset + 4, offset + 8)
    if (type === 'IDAT') hasImageData = true
    if (type === 'caBX') c2pa = true
    if (type === 'IEND' && end !== bytes.length) throw new Error('Unexpected data after PNG end')
    offset = end
  }
  if (!hasImageData) throw new Error('PNG has no image data')
  return { ...dimensions, bytes: bytes.length, c2pa, sha256: digest(bytes) }
}

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object in the Artis handoff')
  return value as Record<string, unknown>
}

function requiredText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) throw new Error('Expected a non-empty Artis handoff field')
  return value
}

function readReview(bytes: Buffer, party: ReviewingParty) {
  const review = object(JSON.parse(bytes.toString('utf8')))
  const choice = object(review.selected)
  const selected = { runId: requiredText(choice.runId), file: requiredText(choice.file), sha256: requiredText(choice.sha256) }
  if (!RUN_ID.test(selected.runId) || !CONCEPT_FILE.test(selected.file) || !SHA.test(selected.sha256) ||
    !selected.file.startsWith(`concepts/${selected.runId}/`)) throw new Error('Invalid selected concept reference')
  const receipt = object(review.reviewer)
  if (receipt.role !== party) throw new Error(`This Artis session requires a ${party} review`)
  const reviewer = { role: party, name: requiredText(receipt.name), evidence: requiredText(receipt.evidence) }
  const origin = object(review.source)
  const source = { author: requiredText(origin.author), evidence: requiredText(origin.evidence) }
  if (source.author.trim().toLowerCase() === reviewer.name.trim().toLowerCase()) throw new Error('Review must be independent of the supplied artist')
  if (!Array.isArray(review.views) || review.views.length !== 4) throw new Error('Supply exactly four reviewed views')
  const entries = review.views.map(object)
  const views = VIEWS.map((view) => {
    const matches = entries.filter(entry => entry.view === view)
    const entry = matches[0]
    if (!entry || matches.length !== 1) throw new Error(`Supply exactly one ${view} view`)
    if (entry.angleCorrect !== true || entry.sameConcept !== true || entry.uncropped !== true) {
      throw new Error(`The ${view} view did not pass visual review (angle, concept identity and framing)`)
    }
    const sha256 = requiredText(entry.sha256)
    if (!SHA.test(sha256)) throw new Error(`Invalid reviewed hash for ${view}`)
    return { view, sha256 }
  })
  return { selected, reviewer, source, views }
}

async function withAsset<T>(cwd: string, asset: string, create: boolean, action: (dir: string) => Promise<T>): Promise<T> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(asset) || asset.length > 64 || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(asset)) {
    throw new Error('Invalid Artis asset name; use lowercase letters, digits and hyphens')
  }
  const staging = await localDirectory(join(await realpath(cwd), 'ArtStaging'), create)
  const dir = await localDirectory(join(staging, asset), create)
  const lock = join(dir, '.artis-images-lock')
  await mkdir(lock)
  try {
    return await action(dir)
  } finally {
    await rmdir(lock)
  }
}

async function history(dir: string) {
  const file = join(dir, 'provenance.json')
  if (!await fileStatus(file)) return []
  const saved = object(JSON.parse((await localFile(file)).toString('utf8')))
  if (saved.version !== 1 || !Array.isArray(saved.runs)) throw new Error('Unrecognized Artis provenance format')
  return saved.runs.map(object)
}

async function publish<T extends { runId: string; origin: 'generated' | 'supplied' }>(dir: string, pending: Map<string, Buffer>, runs: unknown[], run: T): Promise<T> {
  const target = await localDirectory(join(dir, run.origin === 'generated' ? 'concepts' : 'turnaround'), true)
  const pendingDir = await mkdtemp(join(target, '.pending-'))
  const dest = join(target, run.runId)
  const journal = join(dir, `.provenance-${run.runId}.json`)
  try {
    for (const [name, bytes] of pending) await writeFile(join(pendingDir, name), bytes, { flag: 'wx' })
    await writeFile(journal, JSON.stringify({ version: 1, runs: [...runs, run] }, null, 2) + '\n', { flag: 'wx' })
    await rename(pendingDir, dest)
    try { await rename(journal, join(dir, 'provenance.json')) } catch (error) {
      await rm(dest, { recursive: true, force: true })
      throw error
    }
  } finally {
    await rm(pendingDir, { recursive: true, force: true })
    await rm(journal, { force: true })
  }
  return run
}

export async function generateArtisConcepts(
  cwd: string, asset: string, prompts: string[], { generator, signal }: { generator: ArtisDraftGenerator; signal?: AbortSignal }
) {
  if (prompts.length !== 3 || prompts.some(prompt => !prompt.trim() || prompt.length > 4000 || prompt.includes('\0'))) {
    throw new Error('Provide three concept prompts of 1–4000 characters each')
  }
  return withAsset(cwd, asset, true, async (dir) => {
    const runId = randomUUID()
    const runs = await history(dir)
    const generate = await generator.prepare(signal)
    const scratch = await mkdtemp(join(tmpdir(), 'artis-images-'))
    try {
      const pending = new Map<string, Buffer>()
      const outputs = []
      const hashes = new Set<string>()
      for (const [index, prompt] of prompts.entries()) {
        signal?.throwIfAborted()
        const invocation = await mkdtemp(join(scratch, 'draft-'))
        const name = `concept-${index + 1}.png`
        const output = join(invocation, name)
        const promptFile = join(invocation, 'prompt.txt')
        await writeFile(promptFile, prompt, { flag: 'wx' })
        const generatorInfo = await generate({ cwd: invocation, promptFile, output, index })
        const bytes = await localFile(output)
        const info = pngInfo(bytes)
        if (hashes.has(info.sha256)) throw new Error('The concept generator returned duplicate images')
        hashes.add(info.sha256)
        pending.set(name, bytes)
        outputs.push({ runId, file: `concepts/${runId}/${name}`, ...info, prompt, promptSha256: digest(prompt), generator: generatorInfo })
      }
      return await publish(dir, pending, runs, { runId, origin: 'generated' as const, time: new Date().toISOString(), outputs })
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
}

export async function importArtisTurnaround(cwd: string, asset: string, party: ReviewingParty) {
  return withAsset(cwd, asset, false, async (dir) => {
    const runId = randomUUID()
    const intake = await localDirectory(join(dir, 'supplied'))
    const reviewBytes = await localFile(join(intake, 'review.json'))
    const { selected, reviewer, source, views } = readReview(reviewBytes, party)
    const runs = await history(dir)
    const record = runs.find(run => run.runId === selected.runId && run.origin === 'generated')
    const concepts = Array.isArray(record?.outputs) ? record.outputs.map(object) : []
    if (!concepts.some(concept => concept.file === selected.file && concept.sha256 === selected.sha256)) {
      throw new Error('Choice must refer to a recorded generated concept')
    }
    await localDirectory(join(dir, 'concepts'))
    await localDirectory(join(dir, 'concepts', selected.runId))
    if (digest(await localFile(join(dir, selected.file))) !== selected.sha256) throw new Error('Selected concept changed after review')
    const hashes = new Set(runs.flatMap(run => run.origin === 'generated' && Array.isArray(run.outputs)
      ? run.outputs.map(output => object(output).sha256)
      : []))
    const pending = new Map<string, Buffer>()
    const outputs = []
    for (const { view, sha256 } of views) {
      const name = `${view}.png`
      const bytes = await localFile(join(intake, name))
      const info = pngInfo(bytes)
      if (info.sha256 !== sha256) throw new Error(`The ${view} view does not match its reviewed hash`)
      if (hashes.has(info.sha256)) throw new Error(`Duplicate or repurposed concept bytes in the ${view} view`)
      hashes.add(info.sha256)
      pending.set(name, bytes)
      outputs.push({ view, file: `turnaround/${runId}/${name}`, sourceFile: `supplied/${name}`, ...info, referenceSha256: selected.sha256 })
    }
    return publish(dir, pending, runs, {
      runId, origin: 'supplied' as const, time: new Date().toISOString(),
      selected, reviewer, source, reviewSha256: digest(reviewBytes), views, outputs
    })
  })
}

async function verifyModelViewFiles(dir: string, runId: string, views: Record<string, unknown>[], concept: string) {
  const hashes = new Set<string>()
  for (const view of VIEWS) {
    const record = views.find(record => record.view === view)
    const file = `${view}.png`
    const hash = record?.sha256
    if (!record || record.file !== `turnaround/${runId}/${file}` || typeof hash !== 'string' ||
        !SHA.test(hash) || hashes.has(hash) || record.referenceSha256 !== concept) {
      throw new Error(`Invalid reviewed turnaround provenance for ${view}`)
    }
    if (digest(await localFile(join(dir, file))) !== hash) throw new Error(`The reviewed ${view} image changed on disk`)
    hashes.add(hash)
  }
}

async function reviewedModelViews(dir: string, runs: Record<string, unknown>[], runId: string) {
  const reference = runs.find(run => run.runId === runId && run.origin === 'supplied')
  const views = Array.isArray(reference?.outputs) ? reference.outputs.map(object) : []
  if (views.length !== VIEWS.length) throw new Error('Choose a recorded, reviewed four-view turnaround')
  const selected = object(reference?.selected)
  if (typeof selected.sha256 !== 'string' || !SHA.test(selected.sha256)) throw new Error('Turnaround is missing its reviewed concept hash')
  const turnaround = await localDirectory(join(await localDirectory(join(dir, 'turnaround')), runId))
  await verifyModelViewFiles(turnaround, runId, views, selected.sha256)
  return { selected, views }
}

async function glbSha256(glbPath: string) {
  const glb = await open(glbPath, 'r')
  try {
    const header = Buffer.alloc(12)
    const { bytesRead } = await glb.read(header)
    if (bytesRead !== header.length || header.toString('ascii', 0, 4) !== 'glTF' ||
        header.readUInt32LE(4) !== 2 || header.readUInt32LE(8) !== (await glb.stat()).size) {
      throw new Error('Blender did not produce a GLB 2.0 file')
    }
  } finally {
    await glb.close()
  }
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(glbPath)) hash.update(bytes)
  return hash.digest('hex')
}

async function publishModel(dir: string, pending: string, runs: unknown[], run: { runId: string }) {
  const journal = join(dir, `.provenance-${run.runId}.json`)
  const output = join(dir, 'raw')
  try {
    await writeFile(journal, JSON.stringify({ version: 1, runs: [...runs, run] }, null, 2) + '\n', { flag: 'wx' })
    await rename(pending, output)
    try { await rename(journal, join(dir, 'provenance.json')) } catch (error) {
      await rm(output, { recursive: true, force: true })
      throw error
    }
  } finally {
    await rm(journal, { force: true })
  }
}

export async function artisImageTo3d(cwd: string, asset: string, turnaroundRunId: string, {
  requested = 'blender', backend = runArtisBlender, signal
}: { requested?: string; backend?: ArtisBlenderBackend; signal?: AbortSignal } = {}) {
  if (requested !== 'blender') {
    return {
      status: 'unavailable' as const, requested, fallback: 'blender' as const,
      reason: 'This generator is not approved. Use the Blender-only modelling route with an authored model.json; no generator was run.'
    }
  }
  if (!RUN_ID.test(turnaroundRunId)) throw new Error('A reviewed Artis turnaround run ID is required')
  return withAsset(cwd, asset, false, async (dir) => {
    const runs = await history(dir)
    const reference = await reviewedModelViews(dir, runs, turnaroundRunId)
    if (await fileStatus(join(dir, 'raw'))) throw new Error('Artis raw output already exists; move it before generating a new model')
    const name = 'model.json'
    const sourceBytes = await localFile(join(dir, name))
    const scratch = await mkdtemp(join(tmpdir(), 'artis-model-'))
    let pending: string | undefined
    try {
      const source = join(scratch, name)
      await writeFile(source, sourceBytes, { flag: 'wx' })
      // Place pending outputs on the destination filesystem for rename-based publishing.
      pending = await mkdtemp(join(dir, '.artis-model-'))
      const glbPath = join(pending, `${asset}.glb`)
      const result = await backend({ source, glbPath, renderDir: pending, signal })
      if (result.status === 'unavailable') return { ...result, requested, fallback: 'blender' as const }
      const sha256 = await glbSha256(glbPath)
      const renders = []
      for (const view of VIEWS.slice(0, 3)) {
        renders.push({ view, file: `raw/${view}.png`, sha256: digest(await localFile(join(pending, `${view}.png`))) })
      }
      const run = {
        runId: randomUUID(), origin: 'modelled' as const, time: new Date().toISOString(), route: 'blender-authored' as const,
        turnaroundRunId, ...reference,
        source: { file: name, sha256: digest(sourceBytes) },
        generator: { name: 'Blender', version: result.blender, buildHash: result.buildHash, model: null, weightsLicence: null },
        wallSeconds: { build: result.buildSeconds, inspect: result.inspectSeconds },
        mesh: result.mesh, settings: result.settings,
        output: { file: `raw/${asset}.glb`, sha256 }, renders
      }
      signal?.throwIfAborted()
      await publishModel(dir, pending, runs, run)
      return { status: 'completed' as const, ...run }
    } finally {
      if (pending) await rm(pending, { recursive: true, force: true })
      await rm(scratch, { recursive: true, force: true })
    }
  })
}
