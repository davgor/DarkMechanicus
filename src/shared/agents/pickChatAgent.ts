import type { AgentAuthStatus, AgentId, AgentView } from '../desktop/api'
import { GUI_PROTOCOL_KINDS } from './agentChat'
import type { ChatRecord } from './chat'

/**
 * The GUI kinds a new chat prefers, best first. Explicit rather than `GUI_PROTOCOL_KINDS` order, so a newly added GUI
 * kind never changes whom a person with several signed-in agents gets by default.
 */
const DEFAULT_GUI_ORDER = ['omp', 'claude', 'codex', 'antigravity'] as const satisfies ReadonlyArray<typeof GUI_PROTOCOL_KINDS[number]>

/** Installed agents only; an explicit choice is never replaced by this default. */
export function pickChatAgent(
  agents: readonly AgentView[],
  auth: Readonly<Partial<Record<AgentId, AgentAuthStatus>>>
): { agentId: AgentId; surface: NonNullable<ChatRecord['surface']> } | null {
  const signedIn = (agent: AgentView): boolean => auth[agent.id]?.state === 'signed_in'
  for (const kind of DEFAULT_GUI_ORDER) {
    const gui = agents.find(agent => agent.kind === kind && signedIn(agent))
    if (gui !== undefined) return { agentId: gui.id, surface: 'gui' }
  }
  const terminal = agents.find(signedIn)
  return terminal === undefined ? null : { agentId: terminal.id, surface: 'terminal' }
}
