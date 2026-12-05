import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ompHostCatalog } from '../../core/hostCatalogs/omp'
import { hostCatalog } from '../../core/schemas'
import { antigravityModelOptions, chatModelOptions } from '../../shared/agents/models'
import { builtInAgent, connectedAgents } from './__mocks__/chatFixtures'
import { createWorkerCatalog, workerCatalogLine, type AntigravityWorkers } from './workerCatalog'

const fixture = (name: string): string => readFileSync(new URL(`../agentChat/__fixtures__/${name}`, import.meta.url), 'utf8')
const OMP = chatModelOptions(JSON.parse(fixture('omp/models.json')))
const AGY = antigravityModelOptions((JSON.parse(fixture('antigravity/models.out.jsonl').split('\n')[1]!) as { result: unknown }).result)
const CHAT = { id: 'ch_01hxxxxxxxxxxxxxxxxxxxxxxx', agent: builtInAgent('omp').id, model: 'anthropic/claude-opus-5-5' }
const agentFor = connectedAgents([builtInAgent('claude'), builtInAgent('omp'), builtInAgent('antigravity')])
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function rig(antigravity?: Partial<AntigravityWorkers>) {
  const userData = mkdtempSync(join(tmpdir(), 'dm-worker-catalog-'))
  dirs.push(userData)
  const written: string[] = []
  const create = createWorkerCatalog({
    userData, agentFor, models: { catalogModels: async () => OMP }, write: async (_path, text) => { written.push(text) },
    ...(antigravity === undefined ? {} : { antigravity: { agent: () => builtInAgent('antigravity'), signedIn: async () => true, models: { catalogModels: async () => AGY }, ...antigravity } })
  })
  return { create, written }
}

const OMP_ONLY = `${JSON.stringify(ompHostCatalog(OMP, CHAT.model), null, 2)}\n`

describe('createWorkerCatalog: Antigravity models', () => {
  it('appends every Antigravity model as agy/<id> after OMP\'s, as a valid register_host input', async () => {
    const { create, written } = rig({})
    const result = await create(CHAT)

    const catalog = hostCatalog.parse(JSON.parse(written[0]!))
    const ids = catalog.models.map((model) => model.id)
    expect(result?.note).toBeNull()
    expect(ids).toEqual([...ompHostCatalog(OMP, CHAT.model).models.map((model) => model.id), ...AGY.map((option) => `agy/${option.id}`)])
    expect(catalog.models.find((model) => model.id === 'agy/gemini-4-neon')?.efforts).toEqual(['low', 'medium', 'high'])
    expect(catalog.catalogRevision).not.toBe(ompHostCatalog(OMP, CHAT.model).catalogRevision)
  })

  it.each([
    ['not connected', { agent: () => null }],
    ['signed out', { signedIn: async () => false }],
    ['not offered', undefined]
  ])('writes exactly the OMP-only catalog when Antigravity is %s', async (_name, antigravity) => {
    const { create, written } = rig(antigravity as Partial<AntigravityWorkers> | undefined)

    expect(await create(CHAT)).toMatchObject({ note: null })
    expect(written).toEqual([OMP_ONLY])
  })

  it('writes the OMP-only catalog and reports a note when its catalog cannot be read, and the kickoff line carries it', async () => {
    const { create, written } = rig({ models: { catalogModels: async () => { throw new Error('Antigravity did not list its models within 30 seconds.') } } })
    const result = await create(CHAT)

    expect(written).toEqual([OMP_ONLY])
    expect(result?.note).toBe('Antigravity did not list its models within 30 seconds.')
    expect(workerCatalogLine('p', result!.note)).toMatch(/\(Antigravity did not list its models within 30 seconds\.\), so start every worker with your task tool\.$/)
    expect(workerCatalogLine('p')).not.toContain('Antigravity')
  })

  it('reports a thrown non-Error as its text, and writes nothing for a chat whose agent is not OMP', async () => {
    const { create, written } = rig({ models: { catalogModels: async () => { throw 'gone' } } })
    expect((await create(CHAT))?.note).toBe('gone')
    expect(await create({ ...CHAT, agent: builtInAgent('claude').id })).toBeNull()
    expect(written).toHaveLength(1)
  })
})
