import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { antigravityModelOptions, chatModelOptions, codexModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { AgentView } from '../../shared/desktop/api'
import { checkModelChoice } from './modelChoice'

const fixtures = join(import.meta.dirname, '..', 'agentChat', '__fixtures__')
const ompCatalog = chatModelOptions(JSON.parse(readFileSync(join(fixtures, 'omp', 'models.json'), 'utf8')))
/** The `models` golden's `model/list` result (codex-cli 0.171.0-alpha.13.2): every model advertises low … max, most ultra too. */
const codexList = (readFileSync(join(fixtures, 'codex', 'models.out.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
  .map(line => JSON.parse(line) as { id?: number; result?: { data: unknown[] } }).find(frame => frame.id === 2)?.result?.data ?? [])
/** A model advertising only `medium`, an effort outside the enum and `minimal` (which Codex cannot be sent). */
const NARROW = { model: 'gpt-narrow', displayName: 'Narrow', hidden: false, isDefault: false, defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'turbo' }, { reasoningEffort: 'minimal' }] }

const agent = (kind: AgentView['kind']): AgentView => ({ id: kind, kind, executablePath: `/bin/${kind}`, args: [] } as unknown as AgentView)

function deps(catalogs: Partial<Record<string, ChatModelOption[]>>) {
  const catalogModels = vi.fn(async (agentId: string) => catalogs[agentId] ?? [])
  return { agents: { get: (id: string) => agent(id as AgentView['kind']) }, models: { catalogModels } }
}

describe('checkModelChoice: Skitarii (unchanged)', () => {
  it('takes a catalog provider/id model with one of its efforts and refuses an effort it lacks or one without a model', async () => {
    const d = deps({ omp: ompCatalog })
    await expect(checkModelChoice(d, 'omp', { model: 'openai-codex/gpt-6-sol', thinking: 'medium' })).resolves.toBeUndefined()
    await expect(checkModelChoice(d, 'omp', { model: 'openai-codex/gpt-6-sol', thinking: 'minimal' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'omp', { model: null, thinking: 'high' })).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('checkModelChoice: Antigravity base models and efforts', () => {
  const antigravityCatalog = antigravityModelOptions(JSON.parse(readFileSync(join(fixtures, 'antigravity', 'init.out.jsonl'), 'utf8').split(/\r?\n/)[1]).result)

  it('takes a base model of the session catalog, with or without one of its efforts', async () => {
    const d = deps({ antigravity: antigravityCatalog })
    await expect(checkModelChoice(d, 'antigravity', { model: 'gemini-4-neon', thinking: 'high' })).resolves.toBeUndefined()
    await expect(checkModelChoice(d, 'antigravity', { model: 'gemini-4-neon' })).resolves.toBeUndefined()
    await expect(checkModelChoice(d, 'antigravity', { model: null })).resolves.toBeUndefined()
    expect(d.models.catalogModels).toHaveBeenCalledWith('antigravity')
  })

  it('refuses a wire id, an unknown model, an effort the model lacks and an effort without a model', async () => {
    const d = deps({ antigravity: antigravityCatalog })
    await expect(checkModelChoice(d, 'antigravity', { model: 'gemini-4-neon-high' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'antigravity', { model: 'gemini-9' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'antigravity', { model: 'gemini-4-carbon', thinking: 'xhigh' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'antigravity', { model: null, thinking: 'high' })).rejects.toMatchObject({ code: 'invalid_input' })
  })
})

describe('checkModelChoice: Codex efforts against supportedReasoningEfforts ∩ the thinking levels', () => {
  const log = vi.fn<(line: string) => void>()
  const codexCatalog = codexModelOptions([...codexList, NARROW], log)

  it('takes a bare Codex id with an advertised effort the thinking levels name (low through max)', async () => {
    const d = deps({ codex: codexCatalog })
    for (const thinking of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      await expect(checkModelChoice(d, 'codex', { model: 'gpt-6.2-astra', thinking })).resolves.toBeUndefined()
    }
    expect(d.models.catalogModels).toHaveBeenCalledWith('codex')
  })

  it('refuses an effort the model does not advertise, and one it advertises that no thinking level carries to Codex', async () => {
    const d = deps({ codex: codexCatalog })
    await expect(checkModelChoice(d, 'codex', { model: 'gpt-narrow', thinking: 'medium' })).resolves.toBeUndefined()
    await expect(checkModelChoice(d, 'codex', { model: 'gpt-narrow', thinking: 'high' })).rejects.toMatchObject({ code: 'invalid_input' })
    // Advertised, but `minimal` is no Codex effort a chat sends (`CODEX_EFFORTS`); `turbo` is outside the enum and logged.
    await expect(checkModelChoice(d, 'codex', { model: 'gpt-narrow', thinking: 'minimal' })).rejects.toMatchObject({ code: 'invalid_input' })
    expect(log).toHaveBeenCalledWith('Codex model gpt-narrow: efforts not offered in the chat (no thinking level carries them): turbo, minimal')
    expect(log).toHaveBeenCalledWith('Codex model gpt-6.2-sol: efforts not offered in the chat (no thinking level carries them): ultra')
  })

  it('refuses a provider-prefixed id, an unknown model or a thinking level without a model, and a thinking level with no list kept yet', async () => {
    const d = deps({ codex: codexCatalog })
    await expect(checkModelChoice(d, 'codex', { model: 'codex/gpt-6.2-astra', thinking: 'low' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'codex', { model: 'gpt-9', thinking: 'low' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(d, 'codex', { model: null, thinking: 'low' })).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(checkModelChoice(deps({}), 'codex', { model: 'gpt-6.2-astra', thinking: 'low' })).rejects.toMatchObject({ code: 'invalid_input' })
  })

  it('leaves a Codex model without a thinking level to the command line, as before, reading no catalog', async () => {
    const d = deps({})
    await expect(checkModelChoice(d, 'codex', { model: 'gpt-anything', thinking: null })).resolves.toBeUndefined()
    expect(d.models.catalogModels).not.toHaveBeenCalled()
  })

  it('still refuses a thinking level for every other agent', async () => {
    await expect(checkModelChoice(deps({}), 'claude', { model: 'opus', thinking: 'high' })).rejects.toMatchObject({ code: 'unsupported_agent' })
  })
})
