import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ChatModelOption } from '../../shared/agents/models'
import type { AgentView } from '../../shared/desktop/api'
import type { ChatRef } from '../agents/chatStore'
import { createCodexModels, routeChatModels, type ChatModels } from './codexModels'

/** The `models` golden's `model/list` result (codex-cli 0.171.0-alpha.13.2). */
const LIST = (readFileSync(join(import.meta.dirname, '__fixtures__', 'codex', 'models.out.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean)
  .map(line => JSON.parse(line) as { id?: number; result?: { data: Record<string, unknown>[] } }).find(frame => frame.id === 2)?.result?.data ?? [])
const CHAT: ChatRef = { folder: 'C:\\repo', id: 'ch_codex' }
const codexAgent = { id: 'codex', kind: 'codex', executablePath: 'C:\\Tools\\codex.exe', args: [], version: '0.171.0' } as unknown as AgentView

function rig(listing: () => Promise<unknown[]> | null) {
  const log = vi.fn<(line: string) => void>()
  const codexModelList = vi.fn(listing)
  const agents: Record<string, AgentView> = { codex: codexAgent, omp: { ...codexAgent, id: 'omp', kind: 'omp' } as AgentView }
  const models = createCodexModels({ sessions: { codexModelList }, agentFor: id => agents[id] ?? null, chatAgent: () => 'codex', log })
  return { models, log, codexModelList, agents }
}
const ids = (options: ChatModelOption[]) => options.map(option => option.id)

describe('codexModels: the live model/list', () => {
  it('normalizes the live list in model/list order: bare ids, provider codex, the default flagged, hidden models out, ultra logged', async () => {
    const hidden = { ...LIST[0], model: 'gpt-hidden', id: 'gpt-hidden', hidden: true }
    const { models, log } = rig(async () => [...LIST, hidden])
    const options = await models.chatModels(CHAT)
    expect(ids(options)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'])
    expect(options[0]).toMatchObject({ provider: 'codex', id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', isDefault: true, defaultEffort: 'low',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'] })
    expect(options.filter(option => option.isDefault)).toHaveLength(1)
    expect(log).toHaveBeenCalledWith('Codex model gpt-6.2-sol: efforts not offered in the chat (no thinking level carries them): ultra')
    // GPT-6-Luna advertises no ultra: nothing is logged for it.
    expect(log.mock.calls.some(([line]) => line.includes('gpt-6-luna'))).toBe(false)
  })
})

describe('codexModels: the kept list for an idle or not-yet-started chip', () => {
  it('shows only the CLI default (nothing listed) before any live list, then the last live list once the chat stops', async () => {
    let live: Promise<unknown[]> | null = null
    const { models } = rig(() => live)
    expect(await models.chatModels(CHAT)).toEqual([])
    expect(await models.catalogModels('codex')).toEqual([])
    live = Promise.resolve(LIST)
    const listed = await models.chatModels(CHAT)
    live = null
    expect(await models.chatModels(CHAT)).toEqual(listed)
    expect(await models.catalogModels('codex')).toEqual(listed)
  })

  it('falls back to the kept list when a live listing fails, and fails only when there is none', async () => {
    let live: () => Promise<unknown[]> = async () => LIST
    const { models } = rig(() => live())
    live = async () => { throw new Error('Codex could not list its models: boom') }
    await expect(models.chatModels(CHAT)).rejects.toThrow('boom')
    live = async () => LIST
    const listed = await models.chatModels(CHAT)
    live = async () => { throw new Error('Codex could not list its models: boom') }
    expect(await models.chatModels(CHAT)).toEqual(listed)
  })

  it('starts over for an updated Codex: the list is kept per agent and program version', async () => {
    let live: Promise<unknown[]> | null = Promise.resolve(LIST)
    const { models, agents } = rig(() => live)
    await models.chatModels(CHAT)
    live = null
    agents.codex = { ...codexAgent, version: '0.172.0' } as AgentView
    expect(await models.chatModels(CHAT)).toEqual([])
  })

  it('refuses a non-Codex agent', async () => {
    const { models } = rig(() => null)
    await expect(models.catalogModels('omp')).rejects.toMatchObject({ code: 'unsupported' })
  })
})

describe('routeChatModels', () => {
  it('serves a Codex or Antigravity chat or agent from its own catalogs and every other from the Skitarii ones', async () => {
    const tagged = (tag: string): ChatModels => ({ chatModels: async () => [{ id: tag } as ChatModelOption], catalogModels: async () => [{ id: tag } as ChatModelOption] })
    const kinds: Record<string, AgentView['kind']> = { codex: 'codex', omp: 'omp', claude: 'claude', antigravity: 'antigravity' }
    let chatAgent = 'codex'
    const route = routeChatModels({ codex: tagged('codex'), omp: tagged('omp'), antigravity: tagged('antigravity') }, { agentFor: id => ({ kind: kinds[id] }) as AgentView, chatAgent: () => chatAgent })
    expect(ids(await route.chatModels(CHAT))).toEqual(['codex'])
    expect(ids(await route.catalogModels('codex'))).toEqual(['codex'])
    chatAgent = 'omp'
    expect(ids(await route.chatModels(CHAT))).toEqual(['omp'])
    expect(ids(await route.catalogModels('claude'))).toEqual(['omp'])
    chatAgent = null as never
    expect(ids(await route.chatModels(CHAT))).toEqual(['omp'])
    chatAgent = 'antigravity'
    expect(ids(await route.chatModels(CHAT))).toEqual(['antigravity'])
    expect(ids(await route.catalogModels('antigravity'))).toEqual(['antigravity'])
  })
})
