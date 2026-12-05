import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { antigravityModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { AgentView } from '../../shared/desktop/api'
import { antigravityCultOptions, antigravityTierOf, createAntigravityCultModelCatalog } from './antigravityModels'
import { cheapest } from './ompModels'

/** The recorded `session/new` of agy 1.5.25 (`agentChat/__fixtures__/antigravity/init.out.jsonl`). */
const RECORDED = antigravityModelOptions(JSON.parse(readFileSync(new URL('../agentChat/__fixtures__/antigravity/init.out.jsonl', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean)[1]).result)
const FLASH: ChatModelOption = { ...RECORDED[0], id: 'gemini-4-flash', name: 'Gemini 4 Flash' }
const tiers = (models: readonly ChatModelOption[]): Record<string, string> =>
  Object.fromEntries(antigravityCultOptions(models).map((option) => [option.id, option.tier]))

describe('the pinned tier table', () => {
  it('puts every recorded model in a tier: orchestrators and Opus high, Neon and the rest normal', () => {
    expect(RECORDED.length).toBeGreaterThan(0)
    expect(tiers(RECORDED)).toEqual({
      'gemini-4-neon': 'normal', 'gemini-4-carbon': 'normal', 'gemini-4-hydrogen': 'normal',
      'gemini-pro-orchestrator-neon': 'high', 'gemini-pro-orchestrator': 'high', 'gemini-pro-orchestrator-argon': 'high',
      'claude-opus-5-5': 'high', 'claude-sonnet-5-5': 'normal'
    })
  })

  it('makes Flash models low whatever their case, and a family the table does not name normal', () => {
    expect([antigravityTierOf('gemini-4-flash'), antigravityTierOf('Gemini-Flash-Lite')]).toEqual(['low', 'low'])
    expect([antigravityTierOf('gemini-9-quark'), antigravityTierOf('')]).toEqual(['normal', 'normal'])
  })

  it('orders models of one tier by label, then by id', () => {
    const twin = (id: string): ChatModelOption => ({ ...RECORDED[0], id, name: 'Twin' })
    expect(antigravityCultOptions([twin('gemini-4-b'), twin('gemini-4-a')]).map((option) => option.id)).toEqual(['gemini-4-a', 'gemini-4-b'])
  })

  it('lists cheapest tier first with a Flash model as the cheapest, and none unpriced', () => {
    const options = antigravityCultOptions([...RECORDED, FLASH])
    expect(options.map((option) => option.tier)).toEqual(options.map((option) => option.tier).sort((a, b) => ['low', 'normal', 'high'].indexOf(a) - ['low', 'normal', 'high'].indexOf(b)))
    expect(options.some((option) => option.tier === 'unpriced')).toBe(false)
    expect(cheapest(options)).toMatchObject({ id: 'gemini-4-flash', tier: 'low', label: 'Gemini 4 Flash' })
  })
})

describe('the Antigravity cult catalog', () => {
  const agent = { id: 'antigravity', kind: 'antigravity' } as AgentView

  it('lists the chat catalog tiered, and asks it afresh on refresh', async () => {
    const asked: (boolean | undefined)[] = []
    const catalog = createAntigravityCultModelCatalog({ agent: () => agent, catalogModels: async (_id, options) => { asked.push(options.refresh); return [...RECORDED, FLASH] } })
    expect((await catalog.list()).options[0]).toMatchObject({ id: 'gemini-4-flash', tier: 'low' })
    await catalog.refresh()
    expect(asked).toEqual([false, true])
  })

  it('offers no model, with the reason, when Antigravity is not connected, lists nothing or fails', async () => {
    expect(await createAntigravityCultModelCatalog({ agent: () => null, catalogModels: async () => [] }).list()).toEqual({ options: [], reason: 'Antigravity is not connected, so no model can be offered.' })
    expect(await createAntigravityCultModelCatalog({ agent: () => agent, catalogModels: async () => [] }).list()).toEqual({ options: [], reason: 'Antigravity lists no model.' })
    expect(await createAntigravityCultModelCatalog({ agent: () => agent, catalogModels: async () => { throw new Error('agy timed out') } }).list()).toEqual({ options: [], reason: 'agy timed out' })
    expect(await createAntigravityCultModelCatalog({ agent: () => agent, catalogModels: () => Promise.reject('gone') }).list()).toEqual({ options: [], reason: 'Antigravity could not list its models.' })
  })
})
