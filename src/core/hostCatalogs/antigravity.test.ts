/** The recorded Antigravity catalog (agy 1.5.25) as worker-catalog entries. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { antigravityModelOptions } from '../../shared/agents/models'
import { hostCatalog } from '../schemas'
import { ompHostCatalog } from './omp'
import { antigravityHostModels } from './antigravity'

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
