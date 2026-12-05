/** `agents:mcp`: the agent id and the action word are checked before agy's own commands run. */
import { describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../../shared/desktop/api'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { createAgentMcpHandlers } from './agentMcpHandlers'
import type { AntigravityMcp } from './antigravityMcp'

const AGENTS: Record<string, AgentView> = { antigravity: builtInAgent('antigravity'), claude: builtInAgent('claude') }

function rig() {
  const mcp = {
    status: vi.fn(async () => ({ state: 'absent' as const, declined: true })),
    register: vi.fn(async () => ({ state: 'registered' as const, declined: false })),
    unregister: vi.fn(async () => ({ state: 'absent' as const, declined: false })),
    registered: vi.fn(), ensureForTerminal: vi.fn()
  } satisfies AntigravityMcp
  const handlers = createAgentMcpHandlers({ get: id => AGENTS[id] ?? null }, { antigravityMcp: mcp })
  return { mcp, handlers }
}

describe('agents:mcp', () => {
  it.each([['status', 'status'], ['register', 'register'], ['remove', 'unregister']] as const)('runs %s on the Antigravity entry and answers its view', async (action, method) => {
    const { mcp, handlers } = rig()
    const view = await handlers.agentMcp('antigravity', action)
    expect(mcp[method]).toHaveBeenCalledOnce()
    expect(view).toEqual({ ...(await mcp[method]()), message: null })
  })

  it('answers unavailable with a readable message when agy\'s own command fails', async () => {
    const { mcp, handlers } = rig()
    mcp.status.mockRejectedValueOnce(new Error('agy mcp list failed (exit code 1): boom'))
    expect(await handlers.agentMcp('antigravity', 'status')).toEqual({ state: 'unavailable', declined: false, message: 'agy mcp list failed (exit code 1): boom' })
  })

  it('words a rejection that is not an Error as text', async () => {
    const { mcp, handlers } = rig()
    mcp.register.mockRejectedValueOnce('plain refusal')
    expect(await handlers.agentMcp('antigravity', 'register')).toEqual({ state: 'unavailable', declined: false, message: 'plain refusal' })
  })

  it.each([
    ['a malformed id', 'cu_../etc', 'status', 'invalid_input'],
    ['an agent that is not connected', 'omp', 'status', 'not_found'],
    ['an unknown action', 'antigravity', 'rm -rf', 'invalid_input'],
    ['an object for the action', 'antigravity', { action: 'register' }, 'invalid_input'],
    ['another agent', 'claude', 'register', 'unsupported_capability']
  ])('refuses %s before anything runs', async (_name, id, action, code) => {
    const { mcp, handlers } = rig()
    await expect(handlers.agentMcp(id, action)).rejects.toMatchObject({ code })
    expect([mcp.status, mcp.register, mcp.unregister].map(fn => fn.mock.calls.length)).toEqual([0, 0, 0])
  })

  it('refuses where the app wires no entry', async () => {
    const handlers = createAgentMcpHandlers({ get: id => AGENTS[id] ?? null }, {})
    await expect(handlers.agentMcp('antigravity', 'status')).rejects.toMatchObject({ code: 'unsupported_capability' })
  })
})
