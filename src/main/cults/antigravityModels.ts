/**
 * The models an Antigravity cult may run on: Antigravity's own chat catalog (`agentChat/antigravityModels.ts`, from a
 * zero-turn catalog session) with a tier for each, cheapest first, as `ompModels.ts` offers OMP's.
 *
 * Antigravity publishes no prices, so a model's tier comes from this pinned table by the family named in its id, the
 * one place to change it (case-insensitive substring of the id, first match wins):
 * - `flash`: `low`, the cheap fast line, so `cheapest` is a Flash model whenever the catalog lists one;
 * - `orchestrator` or `opus`: `high`;
 * - anything else, an unknown family included (Neon, Carbon, Sonnet ...): `normal`.
 * No model is ever `unpriced`: the table, not a price, decides.
 */
import type { ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import { TIER_RANK, type CultModelOption } from './ompModels'

type Tier = CultModelOption['tier']

/** Id fragments by tier, checked in this order. */
const TIER_TABLE: readonly (readonly [fragment: string, tier: Tier])[] = [
  ['flash', 'low'],
  ['orchestrator', 'high'],
  ['opus', 'high']
]

/** The tier of an Antigravity model id by the pinned family table; a family the table does not name is `normal`. */
export function antigravityTierOf(modelId: string): Tier {
  const id = modelId.toLowerCase()
  const family = TIER_TABLE.find(([fragment]) => id.includes(fragment))
  return family === undefined ? 'normal' : family[1]
}

/** The catalog's models, each with its tier, cheapest tier first, then by label and id. */
export function antigravityCultOptions(models: readonly ChatModelOption[]): CultModelOption[] {
  return models
    .map((model) => ({ id: model.id, provider: model.provider, label: model.name, tier: antigravityTierOf(model.id) }))
    .sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
}

interface CultModelList {
  options: readonly CultModelOption[]
  reason: string | null
}

export interface AntigravityCultModelCatalogOptions {
  /** The connected Antigravity agent, or null when none is. */
  agent: () => AgentView | null
  /** Antigravity's chat catalog (`AntigravityModels.catalogModels`); the chat catalog caches it, `refresh` asks again. */
  catalogModels: (agent: AgentId, options: { refresh?: boolean }) => Promise<ChatModelOption[]>
}

export interface AntigravityCultModelCatalog {
  list(): Promise<CultModelList>
  refresh(): Promise<CultModelList>
}

const NOT_CONNECTED = 'Antigravity is not connected, so no model can be offered.'

export function createAntigravityCultModelCatalog(options: AntigravityCultModelCatalogOptions): AntigravityCultModelCatalog {
  async function load(refresh: boolean): Promise<CultModelList> {
    const agent = options.agent()
    if (agent === null) return { options: [], reason: NOT_CONNECTED }
    try {
      const listed = antigravityCultOptions(await options.catalogModels(agent.id, { refresh }))
      return listed.length > 0 ? { options: listed, reason: null } : { options: [], reason: 'Antigravity lists no model.' }
    } catch (error) {
      return { options: [], reason: error instanceof Error ? error.message : 'Antigravity could not list its models.' }
    }
  }
  return { list: () => load(false), refresh: () => load(true) }
}
