import { createHash } from 'node:crypto'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { artisImageTo3d } from '../../../resources/skitarii/extension/artisImages'

const runId = '2a859892-94e7-49b8-b1c4-4f61bf087055'
const views = ['front', 'three-quarter', 'side', 'back']
const sourceBytes = Buffer.from('{"version":1,"meshes":[]}')
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

let root: string
let dir: string
let previous: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'artis-model-test-'))
  dir = join(root, 'ArtStaging', 'lantern')
  await mkdir(join(dir, 'turnaround', runId), { recursive: true })
  const selected = { sha256: hash('picked concept') }
  const outputs = await Promise.all(views.map(async view => {
    const file = `turnaround/${runId}/${view}.png`
    await writeFile(join(dir, file), `reference ${view}`)
    return { view, file, sha256: hash(`reference ${view}`), referenceSha256: selected.sha256 }
  }))
  previous = JSON.stringify({ version: 1, runs: [{ runId, origin: 'supplied', selected, outputs }] })
  await writeFile(join(dir, 'provenance.json'), previous)
  await writeFile(join(dir, 'model.json'), sourceBytes)
})

afterEach(async () => rm(root, { recursive: true, force: true }))

describe('artis-image-to-3d', () => {
  it('binds the pinned reference bytes to the authored source and publishes the GLB and its provenance together', async () => {
    const glb = Buffer.from('676c54460200000014000000000000004a534f4e', 'hex')
    const result = await artisImageTo3d(root, 'lantern', runId, { backend: async ({ source, glbPath, renderDir }) => {
      await expect(readFile(source)).resolves.toEqual(sourceBytes)
      await writeFile(glbPath, glb)
      for (const view of views.slice(0, 3)) await writeFile(join(renderDir, `${view}.png`), `render ${view}`)
      return { status: 'completed', blender: '5.2.1', buildHash: 'build', buildSeconds: 1, inspectSeconds: 2, mesh: { triangles: 80 }, settings: {} }
    } })
    const journal = JSON.parse(await readFile(join(dir, 'provenance.json'), 'utf8'))
    expect(journal.runs[0]).toEqual(JSON.parse(previous).runs[0])
    const run = journal.runs[1]
    expect(result.status).toBe('completed')
    expect(run).toMatchObject({
      route: 'blender-authored', origin: 'modelled', turnaroundRunId: runId,
      generator: { name: 'Blender', version: '5.2.1', model: null, weightsLicence: null },
      source: { file: 'model.json', sha256: hash(sourceBytes) },
      output: { file: 'raw/lantern.glb', sha256: hash(glb) }
    })
    expect(run.views).toEqual(JSON.parse(previous).runs[0].outputs)
    await expect(readFile(join(dir, run.output.file))).resolves.toEqual(glb)
    await expect(readFile(join(dir, run.renders[1].file), 'utf8')).resolves.toBe('render three-quarter')
  })

  it('discloses the Blender-only route for an unapproved backend and does not call it a success', async () => {
    const result = await artisImageTo3d(root, 'lantern', runId, { requested: 'trellis', backend: async () => {
      throw new Error('An unsupported generator must not launch any backend')
    } })
    expect(result).toMatchObject({ status: 'unavailable', requested: 'trellis', fallback: 'blender', reason: expect.stringContaining('not approved') })
    await expect(access(join(dir, 'raw'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(dir, 'provenance.json'), 'utf8')).resolves.toBe(previous)
  })

  it('reports unavailable Blender without publishing a GLB, and rejects a tampered turnaround', async () => {
    const unavailable = async () => ({ status: 'unavailable' as const, reason: 'No installed Blender' })
    await expect(artisImageTo3d(root, 'lantern', runId, { backend: unavailable })).resolves.toMatchObject({
      status: 'unavailable', requested: 'blender', fallback: 'blender', reason: 'No installed Blender'
    })
    await expect(access(join(dir, 'raw'))).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(join(dir, 'turnaround', runId, 'back.png'), 'changed')
    await expect(artisImageTo3d(root, 'lantern', runId, { backend: unavailable })).rejects.toThrow(/back.*changed/i)
    await expect(readFile(join(dir, 'provenance.json'), 'utf8')).resolves.toBe(previous)
  })
})
