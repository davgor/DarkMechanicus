import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateArtisConcepts, importArtisTurnaround } from '../../../resources/skitarii/extension/artisImages'

const asset = 'servo-skull'
const views = ['front', 'three-quarter', 'side', 'back'] as const
const prompts = ['Round brass base', 'Hexagonal brass base', 'Square brass base']
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4ioAAAAASUVORK5CYII=', 'base64')
const fixture = (n: number) => {
  const data = Buffer.from(png)
  data[42] = n
  return data
}
const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
let root: string
let staging: string
let supplied: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'artis staging '))
  staging = join(root, 'ArtStaging', asset)
  supplied = join(staging, 'supplied')
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function drafts(cwds = new Set<string>()) {
  return generateArtisConcepts(root, asset, prompts, {
    generator: {
      prepare: async () => async ({ cwd, output, index }) => {
        cwds.add(cwd)
        await writeFile(output, fixture(index + 1))
        return { engine: 'fixture', seed: 42 + index }
      }
    }
  })
}

async function reviewBundle() {
  const selected = (await drafts()).outputs[1]!
  await mkdir(supplied)
  const review = {
    selected: { runId: selected.runId, file: selected.file, sha256: selected.sha256 },
    reviewer: { role: 'magos', name: 'Independent reviewer', evidence: 'Board choice and visual review' },
    source: { author: 'Artist', evidence: 'Original hand-built Blender study' },
    views: views.map((view, i) => ({ view, sha256: hash(fixture(10 + i)), angleCorrect: true, sameConcept: true, uncropped: true }))
  }
  for (const [i, view] of views.entries()) await writeFile(join(supplied, `${view}.png`), fixture(10 + i))
  return review
}

const recordReview = (review: unknown) => writeFile(join(supplied, 'review.json'), JSON.stringify(review))

describe('Artis concept and reviewed turnaround handoff', () => {
  it('isolates native invocations, preserves past runs, and appends a separate supplied record linked to the reviewed bytes', async () => {
    const review = await reviewBundle()
    const cwds = new Set<string>()
    const second = await drafts(cwds)
    expect(cwds.size).toBe(3)
    for (const cwd of cwds) await expect(readdir(cwd)).rejects.toMatchObject({ code: 'ENOENT' })
    await recordReview(review)
    const result = await importArtisTurnaround(root, asset, 'magos')
    const provenance = JSON.parse(await readFile(join(staging, 'provenance.json'), 'utf8'))
    expect(provenance.runs.map((run: { origin: string }) => run.origin)).toEqual(['generated', 'generated', 'supplied'])
    expect(provenance.runs[1].outputs.map((o: { prompt: string }) => o.prompt)).toEqual(prompts)
    expect(provenance.runs[1].outputs.map((o: { promptSha256: string }) => o.promptSha256)).toEqual(prompts.map(hash))
    expect(provenance.runs[2].selected).toEqual(review.selected)
    expect(result.reviewSha256).toBe(hash(await readFile(join(supplied, 'review.json'))))
    expect(second.outputs[1]!.file).not.toBe(review.selected.file)
    expect(result.outputs.map(o => o.view)).toEqual(views)
    for (const [i, output] of result.outputs.entries()) {
      const bytes = await readFile(join(staging, output.file))
      expect(bytes).toEqual(fixture(10 + i))
      expect(output.sha256).toBe(hash(bytes))
      expect(output.referenceSha256).toBe(review.selected.sha256)
    }
  })
})

describe('Artis handoff refusal', () => {

  it('rejects missing and duplicate views, and a changed or failed visual review, without publishing turnaround files', async () => {
    const review = await reviewBundle()
    await recordReview({ ...review, views: review.views.filter(view => view.view !== 'side') })
    await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/exactly four/i)
    await recordReview(review)
    await rm(join(supplied, 'side.png'))
    await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/Missing or unsafe file.*side\.png/i)
    await copyFile(join(supplied, 'front.png'), join(supplied, 'side.png'))
    const side = review.views[2]!
    await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/reviewed hash/i)
    side.sha256 = review.views[0]!.sha256
    await recordReview(review)
    await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/duplicate/i)
    for (const check of ['angleCorrect', 'sameConcept', 'uncropped']) {
      await recordReview({ ...review, views: review.views.map(v => ({ ...v, [check]: v.view !== 'side' })) })
      await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/visual review/i)
    }
    await recordReview({ ...review, reviewer: { ...review.reviewer, role: 'person' } })
    await expect(importArtisTurnaround(root, asset, 'magos')).rejects.toThrow(/requires a magos review/i)
    await expect(readdir(join(staging, 'turnaround'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(JSON.parse(await readFile(join(staging, 'provenance.json'), 'utf8')).runs).toHaveLength(1)
  })

  it('refuses path traversal and a redirected staging tree', async () => {
    await expect(generateArtisConcepts(root, '../escaped', prompts, { generator: { prepare: async () => { throw Error('must not launch') } } })).rejects.toThrow(/asset name/i)
    await symlink(root, join(root, 'ArtStaging'), 'junction')
    await expect(drafts()).rejects.toThrow(/not a real directory/i)
  })
})
