import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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
