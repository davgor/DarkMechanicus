/**
 * The behavior behind `agents:mcp`: the state of an Antigravity agent's native-tools entry in agy's MCP configuration
 * (`antigravityMcp.ts`), and its Register and Remove actions. The only inputs are the agent id and one of three action
 * words, both checked before anything runs; the executable is the registry entry's, never the renderer's.
 */
import { z } from 'zod'
import { DomainError } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import type { AgentMcpView } from '../../shared/desktop/api'
import { connectedAgent } from './agentHandlers'
import type { AgentRegistry } from './agentRegistry'
import type { AntigravityMcp } from './antigravityMcp'

const actionSchema = z.enum(['status', 'register', 'remove'])

export interface AgentMcpHooks {
  /** Antigravity's native-tools entry; absent where the app wires none. */
  antigravityMcp?: AntigravityMcp
}

/** Arguments are `unknown` because they come straight from IPC. */
export interface AgentMcpHandlers {
  agentMcp(id: unknown, action: unknown): Promise<AgentMcpView>
}

export function createAgentMcpHandlers(agents: Pick<AgentRegistry, 'get'>, hooks: AgentMcpHooks): AgentMcpHandlers {
  return {
    agentMcp: async (id, action) => {
      const agent = connectedAgent(agents, id)
      const parsed = parseInput(actionSchema, action, 'agent MCP action')
      const mcp = hooks.antigravityMcp
      if (agent.kind !== 'antigravity' || mcp === undefined) {
        throw new DomainError('unsupported_capability', `${agent.displayName} has no native-tools entry to manage.`)
      }
      try {
        const view = await (parsed === 'status' ? mcp.status() : parsed === 'register' ? mcp.register() : mcp.unregister())
        return { ...view, message: null }
      } catch (error) {
        return { state: 'unavailable', declined: false, message: error instanceof Error ? error.message : String(error) }
      }
    }
  }
}
