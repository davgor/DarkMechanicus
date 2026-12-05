/**
 * The model and thinking level a new chat starts on (New chat, Start run, Play, a transfer, the Lexmechanic card), as
 * main checks them before the chat is created. A Skitarii (OMP) chat's model must be in its agent's catalog, named
 * `provider/id`, and a thinking level must be one that model takes, as `agentChat:setModel` checks a live switch
 * (`agentChatSessions.ts`). A Codex chat's thinking level is checked the same way against the last `model/list` kept
 * for its agent (`codexModels.ts`), whose efforts are the advertised ones a thinking level can carry; its model is a
 * bare Codex id. Only those two take a thinking level, and only with a model. Any other model (a Codex one without a
 * thinking level included) is checked where it reaches a command line (`terminalLaunchSpec.ts`), as before.
 */
import { DomainError } from '../../core/errors'
import type { ThinkingLevel } from '../../shared/agents/chat'
import type { ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { ChatModels } from '../agentChat/codexModels'

export interface ModelChoice {
  model?: string | null
  thinking?: ThinkingLevel | null
}

interface ModelChoiceDeps {
  agents: { get(id: AgentId): AgentView | null }
  /** The Skitarii and Codex catalogs; without them neither chat can be given a thinking level, nor a Skitarii one a model. */
  models?: Pick<ChatModels, 'catalogModels'>
}

/** A catalog model (Skitarii `provider/id`, Codex bare id) must be in the agent's catalog, and a thinking level one the model takes. */
async function checkCatalogModel(deps: ModelChoiceDeps, agentId: AgentId, keyOf: (option: ChatModelOption) => string,
  { model, thinking }: { model: string; thinking: ThinkingLevel | null }): Promise<void> {
  if (deps.models === undefined) throw new DomainError('operation_unavailable', 'The model catalog is not available.')
  const option = (await deps.models.catalogModels(agentId)).find((candidate) => keyOf(candidate) === model)
  if (option === undefined) throw new DomainError('invalid_input', `${model} is not in this agent's model catalog.`)
  if (thinking !== null && !option.efforts.includes(thinking)) {
    throw new DomainError('invalid_input', `${model} does not take the ${thinking} thinking level.`)
  }
}

/**
 * How each catalog agent's chat names a model: Skitarii `provider/id`, Codex and Antigravity the bare id (Antigravity's is
 * the base value of its `model` option). A Codex model is checked only with a thinking level: without one it goes to the
 * command line, as before; a Skitarii or Antigravity model is always checked, as no command line carries it.
 */
const CATALOG_KEYS: Partial<Record<AgentView['kind'], (option: ChatModelOption) => string>> = {
  omp: (option) => `${option.provider}/${option.id}`,
  codex: (option) => option.id,
  antigravity: (option) => option.id
}

/** Throws `invalid_input` (or `unsupported_agent`) when `agentId` cannot start on `choice`; resolves when it can. */
export async function checkModelChoice(deps: ModelChoiceDeps, agentId: AgentId, choice: ModelChoice): Promise<void> {
  const model = choice.model ?? null
  const thinking = choice.thinking ?? null
  const kind = deps.agents.get(agentId)?.kind ?? 'custom'
  const keyOf = CATALOG_KEYS[kind]
  refuseThinking(keyOf !== undefined, model, thinking)
  if (keyOf !== undefined && model !== null && (kind === 'omp' || kind === 'antigravity' || thinking !== null)) await checkCatalogModel(deps, agentId, keyOf, { model, thinking })
}

/** A thinking level needs an agent with a catalog (`unsupported_agent`) and a model (`invalid_input`). */
function refuseThinking(catalog: boolean, model: string | null, thinking: ThinkingLevel | null): void {
  if (thinking === null) return
  if (!catalog) throw new DomainError('unsupported_agent', 'Only a Skitarii or Codex chat takes a thinking level.')
  if (model === null) throw new DomainError('invalid_input', 'Choose a model for the thinking level.')
}
