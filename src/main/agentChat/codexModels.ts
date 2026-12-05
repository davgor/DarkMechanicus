/**
 * Which models a Codex chat can use, as its own live session lists them (`model/list` over the app-server stdin the
 * chat already owns, `AgentChatSessions.codexModelList`), normalized as `ChatModelOption`:
 * - hidden models are left out, and the one Codex flags `isDefault` is flagged;
 * - Codex's `Model` names no provider: every option carries `CODEX_PROVIDER`, which keys the chip only, and its `id` is
 *   the bare Codex `model` id the chat stores and sends (`-m`, `turn/start`), never `codex/<id>`;
 * - Codex efforts are open strings: only those a chat's thinking level can carry to Codex (`CODEX_EFFORTS`: low through
 *   max) are offered, and every other one advertised (`ultra`, or a new one) goes to the debug log, never silently.
 * The last live list of each agent is kept in memory, so the chip of an idle or not-yet-started chat still lists them
 * (a list that fails falls back to it); with none kept yet it lists nothing and the chip shows the CLI default. A
 * sessionless list before a chat exists (New chat) is not offered: Codex has no list command without a session.
 */
import { DomainError } from '../../core/errors'
import { codexModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { ChatRef } from '../agents/chatStore'
import type { AgentChatSessions } from './agentChatSessions'
import type { OmpModels } from './ompModels'

interface CodexModelsDeps {
  sessions: Pick<AgentChatSessions, 'codexModelList'>
  agentFor(id: AgentId): AgentView | null
  /** A stored chat's agent; null when the chat is gone. */
  chatAgent(ref: ChatRef): AgentId | null
  /** The debug log: each advertised effort the chip does not offer. */
  log(line: string): void
}

/** A chat's model catalog and an agent's, for whichever agent keeps one: the shape `agentChat:models` serves. */
export type ChatModels = Pick<OmpModels, 'chatModels' | 'catalogModels'>

export function createCodexModels(deps: CodexModelsDeps): ChatModels {
  const kept = new Map<string, ChatModelOption[]>()
  /** One list per agent and the program it runs, so a reconnected or updated Codex starts over. */
  function cacheKey(agentId: AgentId): string {
    const agent = deps.agentFor(agentId)
    if (agent === null) throw new DomainError('not_found', 'That agent is not connected.')
    if (agent.kind !== 'codex') throw new DomainError('unsupported', 'Only Codex agents list their models this way.')
    return `${agent.id}\u0000${agent.executablePath}\u0000${agent.version ?? ''}`
  }
  const catalogModels = async (agentId: AgentId): Promise<ChatModelOption[]> => kept.get(cacheKey(agentId)) ?? []
  return {
    catalogModels,
    chatModels: async (ref) => {
      const agentId = deps.chatAgent(ref)
      if (agentId === null) throw new DomainError('not_found', 'The chat no longer exists.')
      const key = cacheKey(agentId), listing = deps.sessions.codexModelList(ref)
      if (listing === null) return kept.get(key) ?? []
      try {
        const options = codexModelOptions(await listing, deps.log)
        kept.set(key, options)
        return options
      } catch (error) {
        const last = kept.get(key)
        if (last === undefined) throw error
        return last
      }
    }
  }
}

/**
 * `agentChat:models` and `setModel` catalogs: a Codex chat's from `codex`, an Antigravity chat's from `antigravity`, any
 * other agent's from `omp` (which refuses it).
 */
export function routeChatModels(catalogs: { codex: ChatModels; antigravity: ChatModels; omp: ChatModels }, deps: Pick<CodexModelsDeps, 'agentFor' | 'chatAgent'>): ChatModels {
  const catalogOf = (agentId: AgentId | null): ChatModels => {
    const kind = agentId === null ? undefined : deps.agentFor(agentId)?.kind
    return kind === 'codex' ? catalogs.codex : kind === 'antigravity' ? catalogs.antigravity : catalogs.omp
  }
  return {
    chatModels: (ref, options) => catalogOf(deps.chatAgent(ref)).chatModels(ref, options),
    catalogModels: (agentId, options) => catalogOf(agentId).catalogModels(agentId, options)
  }
}
