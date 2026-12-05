/** The recorded Antigravity catalog (agy 1.5.25) as worker-catalog entries. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { antigravityModelOptions } from '../../shared/agents/models'
import type { HostModel } from '../../shared/domain/views'
import { hostCatalog } from '../schemas'
import { ompHostCatalog } from './omp'
import { antigravityHostCatalog, antigravityHostModels } from './antigravity'

const LINES = readFileSync(fileURLToPath(new URL('../../main/agentChat/__fixtures__/antigravity/models.out.jsonl', import.meta.url)), 'utf8').split('\n')
const OPTIONS = antigravityModelOptions((JSON.parse(LINES[1]!) as { result: unknown }).result)

describe('antigravityHostModels', () => {
  it('maps every recorded model to a schema-valid entry with an agy/ id', () => {
    const models = antigravityHostModels(OPTIONS)
    expect(models).toHaveLength(OPTIONS.length)
    expect(models.map((model) => model.id)).toEqual(OPTIONS.map((option) => `agy/${option.id}`))
    const catalog = ompHostCatalog([], null, models)
    expect(hostCatalog.parse(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog)
  })

  it('offers only low, medium and high of a model that also has xhigh, and leaves cost and latency null', () => {
    const neon = antigravityHostModels(OPTIONS).find((model) => model.id === 'agy/gemini-4-neon')
    expect(OPTIONS.find((option) => option.id === 'gemini-4-neon')?.efforts).toContain('xhigh')
    expect(neon).toEqual({
      id: 'agy/gemini-4-neon', label: 'Gemini 4 Neon', reasoningLevels: ['routine', 'multi_step', 'deep'], efforts: ['low', 'medium', 'high'],
      modalities: ['text', 'images'], contextWindowTokens: null, skills: [], costTier: null, latencyTier: null
    })
    for (const model of antigravityHostModels(OPTIONS)) expect(model.efforts ?? []).not.toContain('xhigh')
  })

  it('declares no efforts and routine reasoning for a model with no thinking levels', () => {
    const [model] = antigravityHostModels([{ ...OPTIONS[0]!, efforts: [], reasoning: false, contextWindow: 1000 }])
    expect(model).not.toHaveProperty('efforts')
    expect(model).toMatchObject({ reasoningLevels: ['routine'], contextWindowTokens: 1000 })
  })
})

describe('antigravityHostCatalog', () => {
  const OMP_MODEL = { id: 'anthropic/claude-haiku-5-5', label: 'Claude Haiku 5.5', reasoningLevels: ['routine'], modalities: ['text'], contextWindowTokens: 200000, skills: [], costTier: 'low', latencyTier: null } satisfies HostModel

  it('is a schema-valid antigravity host that can select the worker model, listing agy/ models then the others', () => {
    const catalog = antigravityHostCatalog(OPTIONS, [OMP_MODEL])
    expect(hostCatalog.parse(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog)
    expect(catalog).toMatchObject({ hostId: 'antigravity', hostType: 'antigravity', canSelectWorkerModel: true })
    expect(catalog.tools).toEqual(['repo_read', 'repo_write', 'shell', 'browser', 'test_execution', 'network'])
    expect(catalog.models.map((model) => model.id)).toEqual([...OPTIONS.map((option) => `agy/${option.id}`), OMP_MODEL.id])
  })

  it('changes its catalogRevision exactly when the listed models do', () => {
    expect(antigravityHostCatalog(OPTIONS).catalogRevision).toBe(antigravityHostCatalog(OPTIONS).catalogRevision)
    expect(antigravityHostCatalog(OPTIONS).catalogRevision).not.toBe(antigravityHostCatalog(OPTIONS, [OMP_MODEL]).catalogRevision)
    expect(antigravityHostCatalog(OPTIONS).catalogRevision).toMatch(/^antigravity-[0-9a-f]{8}$/)
  })
})
