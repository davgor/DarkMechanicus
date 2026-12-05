import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ompHostCatalog } from '../../core/hostCatalogs/omp'
import { hostCatalog } from '../../core/schemas'
import { antigravityModelOptions, chatModelOptions } from '../../shared/agents/models'
import { builtInAgent, connectedAgents } from './__mocks__/chatFixtures'
import { createWorkerCatalog, workerCatalogLine, type HostWorkers } from './workerCatalog'

const fixture = (name: string): string => readFileSync(new URL(`../agentChat/__fixtures__/${name}`, import.meta.url), 'utf8')
const OMP = chatModelOptions(JSON.parse(fixture('omp/models.json')))
const AGY = antigravityModelOptions((JSON.parse(fixture('antigravity/models.out.jsonl').split('\n')[1]!) as { result: unknown }).result)
const CHAT = { id: 'ch_01hxxxxxxxxxxxxxxxxxxxxxxx', agent: builtInAgent('omp').id, model: 'anthropic/claude-opus-5-5' }
const agentFor = connectedAgents([builtInAgent('claude'), builtInAgent('omp'), builtInAgent('antigravity')])
const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function rig(antigravity?: Partial<HostWorkers>) {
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
    const { create, written } = rig(antigravity as Partial<HostWorkers> | undefined)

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

const MAGOS = { id: 'ch_01hyyyyyyyyyyyyyyyyyyyyyyy', agent: builtInAgent('antigravity').id, model: 'gemini-4-neon' }
const skitarii = (overrides: Partial<HostWorkers> = {}): HostWorkers => ({ agent: () => builtInAgent('omp'), signedIn: async () => true, models: { catalogModels: async () => OMP }, ...overrides })

function agyRig(others?: HostWorkers) {
  const userData = mkdtempSync(join(tmpdir(), 'dm-worker-catalog-'))
  dirs.push(userData)
  const written: Array<[string, string]> = []
  const create = createWorkerCatalog({
    userData, agentFor, models: { catalogModels: async () => { throw new Error('OMP\'s own catalog is not this chat\'s') } },
    antigravity: { agent: () => builtInAgent('antigravity'), signedIn: async () => true, models: { catalogModels: async (agent) => (agent === MAGOS.agent ? AGY : []) } },
    ...(others === undefined ? {} : { skitarii: others }), write: async (path, text) => { written.push([path, text]) }
  })
  return { create, written, userData }
}

describe('createWorkerCatalog: an Antigravity Magos', () => {
  it("writes Antigravity's models then OMP's, as a valid register_host input, under the chat's own Antigravity folder", async () => {
    const { create, written, userData } = agyRig(skitarii())
    const result = await create(MAGOS)

    expect(result).toEqual({ host: 'antigravity', path: join(userData, 'agents', 'antigravity', MAGOS.id, 'host-catalog.json'), note: null })
    const catalog = hostCatalog.parse(JSON.parse(written[0]![1]))
    expect(catalog).toMatchObject({ hostId: 'antigravity', hostType: 'antigravity', canSelectWorkerModel: true })
    const ids = catalog.models.map((model) => model.id)
    expect(ids.slice(0, AGY.length)).toEqual(AGY.map((option) => `agy/${option.id}`))
    expect(ids.slice(AGY.length)).toEqual(ompHostCatalog(OMP).models.map((model) => model.id))
  })

  it.each([
    ['not connected', { agent: () => null }],
    ['signed out', { signedIn: async () => false }]
  ])('lists only agy/ models when Skitarii is %s', async (_name, overrides) => {
    const { create, written } = agyRig(skitarii(overrides))
    expect((await create(MAGOS))?.note).toBeNull()
    expect(hostCatalog.parse(JSON.parse(written[0]![1])).models.map((model) => model.id)).toEqual(AGY.map((option) => `agy/${option.id}`))
  })

  it('lists only agy/ models when no Skitarii is offered, and reports a note, with a kickoff line carrying it, when its catalog cannot be read', async () => {
    const { create, written } = agyRig()
    expect((await create(MAGOS))?.note).toBeNull()
    expect(hostCatalog.parse(JSON.parse(written[0]![1])).models.every((model) => model.id.startsWith('agy/'))).toBe(true)

    const failing = agyRig(skitarii({ models: { catalogModels: async () => { throw new Error('spawn failed') } } }))
    const result = await failing.create(MAGOS)
    expect(result?.note).toBe('spawn failed')
    expect(workerCatalogLine('p', result!.note, 'antigravity')).toMatch(/\(spawn failed\), so every claimed model is an agy\/ one\.$/)
  })

  it('writes nothing and rejects when Antigravity cannot list its own models, so Start run leaves the line out', async () => {
    const written: string[] = []
    const create = createWorkerCatalog({
      userData: 'u', agentFor, models: { catalogModels: async () => OMP }, write: async (_path, text) => { written.push(text) },
      antigravity: { agent: () => builtInAgent('antigravity'), signedIn: async () => true, models: { catalogModels: async () => { throw new Error('agy is gone') } } }
    })
    await expect(create(MAGOS)).rejects.toThrow('agy is gone')
    expect(written).toEqual([])
  })

  it("reads its own models from the main catalog when no Antigravity sign-in check is wired", async () => {
    const written: string[] = []
    const create = createWorkerCatalog({ userData: 'u', agentFor, models: { catalogModels: async () => AGY }, write: async (_path, text) => { written.push(text) } })
    expect((await create(MAGOS))?.host).toBe('antigravity')
    expect(hostCatalog.parse(JSON.parse(written[0]!)).models.map((model) => model.id)).toEqual(AGY.map((option) => `agy/${option.id}`))
  })

  it('words the kickoff line for summon_agent, never for the task tool', () => {
    const line = workerCatalogLine('C:/x/host-catalog.json', null, 'antigravity')
    expect(line).toContain('"C:/x/host-catalog.json"')
    expect(line).toContain('summon_agent on the claimed model\'s host (agy/ ids on antigravity, the others on omp)')
    expect(line).not.toContain('task tool')
  })
})
