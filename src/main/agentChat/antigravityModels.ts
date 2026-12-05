/**
 * Which models an Antigravity chat can use, as agy itself lists them in the result of `session/new`, normalized by
 * `antigravityModelOptions`:
 * - a live chat: its own session's catalog (`AgentChatSessions.antigravityModelList`), which no process is spent on;
 * - a chat that is not running, or before a chat exists (New chat, Start run): a catalog session that spends no turn,
 *   `initialize`, `session/new` in an empty temporary folder, `session/close`, then stdin closed so agy exits. It runs
 *   the registered executable as the GUI launch does (`stdioAgentProgram`: argv only, no shell, no grant, no
 *   `session/prompt`), stops after `CATALOG_TIMEOUT_MS`, removes the folder, and is cached for `CATALOG_CACHE_MS` per
 *   agent, executable path and version unless the caller asks for a refresh.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DomainError } from '../../core/errors'
import { antigravityModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { ChatRef } from '../agents/chatStore'
import { stdioAgentProgram } from '../terminals/terminalLaunchSpec'
import type { AgentChatSessions } from './agentChatSessions'
import { startAgentProcess, type AgentProcess } from './agentProcess'
import type { OmpModels } from './ompModels'

export const ANTIGRAVITY_CATALOG_TIMEOUT_MS = 30_000
export const ANTIGRAVITY_CATALOG_CACHE_MS = 10 * 60_000

export interface AntigravityModelsDeps {
  sessions: Pick<AgentChatSessions, 'antigravityModelList'>
  agentFor(id: AgentId): AgentView | null
  /** A stored chat's agent; null when the chat is gone. */
  chatAgent(ref: ChatRef): AgentId | null
  platform: NodeJS.Platform
  env: Readonly<Record<string, string | undefined>>
  /** Starts the catalog process; the real one by default. */
  start?: (spec: { file: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => AgentProcess
  /** Where the catalog session's empty folder is made; the system temp folder by default. */
  tempRoot?: string
  /** Epoch milliseconds, for the cache. */
  now?: () => number
  timeoutMs?: number
}

export type AntigravityModels = Pick<OmpModels, 'catalogModels' | 'chatModels'>

const INITIALIZE = 1, NEW_SESSION = 2, CLOSE_SESSION = 3
type Frame = { id?: unknown; result?: unknown; error?: { message?: unknown } }

function antigravityAgent(agent: AgentView | null): AgentView {
  if (agent === null) throw new DomainError('not_found', 'That agent is not connected.')
  if (agent.kind !== 'antigravity') throw new DomainError('unsupported', 'Only Antigravity agents list their models this way.')
  return agent
}

const request = (id: number, method: string, params: object): string => JSON.stringify({ jsonrpc: '2.0', id, method, params })

/** The one conversation of a catalog session, a line at a time: what to write next, or the catalog once `session/new` answered. */
function conversation(cwd: string): { next(frame: Frame): { write: string[]; options?: ChatModelOption[] }; first: string } {
  let sessionId: string | null = null
  return {
    first: request(INITIALIZE, 'initialize', {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'dark_mechanicus_catalog', title: 'Dark Mechanicus model catalog', version: '0.0.0' }
    }),
    next(frame) {
      if (frame.error !== undefined) throw new DomainError('operation_unavailable', `Antigravity could not list its models: ${String(frame.error.message ?? 'it refused the request.')}`)
      if (frame.id === INITIALIZE) return { write: [request(NEW_SESSION, 'session/new', { cwd, mcpServers: [] })] }
      if (frame.id !== NEW_SESSION) return { write: [] }
      const result = (frame.result ?? {}) as { sessionId?: unknown }
      sessionId = typeof result.sessionId === 'string' ? result.sessionId : null
      const options = antigravityModelOptions(result)
      return { write: sessionId === null ? [] : [request(CLOSE_SESSION, 'session/close', { sessionId })], options }
    }
  }
}

/** Runs the catalog conversation on `agy` until `session/new` is answered; rejects on a timeout, an exit or a refusal. */
function listFrom(agy: AgentProcess, cwd: string, timeoutMs: number): Promise<ChatModelOption[]> {
  return new Promise((resolve, reject) => {
    const talk = conversation(cwd)
    let settled = false
    const finish = (settle: () => void): void => { if (!settled) { settled = true; clearTimeout(timer); settle() } }
    const timer = setTimeout(() => finish(() => reject(new DomainError('timeout', `Antigravity did not list its models within ${timeoutMs / 1000} seconds.`))), timeoutMs)
    timer.unref()
    agy.onLine((raw) => {
      let frame: Frame
      try { frame = JSON.parse(raw) as Frame } catch { return }
      if (frame === null || typeof frame !== 'object' || frame.id === undefined) return
      try {
        const step = talk.next(frame)
        for (const line of step.write) agy.write(line)
        if (step.options !== undefined) finish(() => resolve(step.options!))
      } catch (error) { finish(() => reject(error)) }
    })
    agy.onExit((exit) => finish(() => reject(new DomainError('operation_unavailable', `Antigravity ended before listing its models (exit code ${exit.code ?? 'none'}).`))))
    if (!agy.write(talk.first)) finish(() => reject(new DomainError('operation_unavailable', 'Antigravity did not start to list its models.')))
  })
}

export function createAntigravityModels(deps: AntigravityModelsDeps): AntigravityModels {
  const now = deps.now ?? Date.now
  const start = deps.start ?? ((spec) => startAgentProcess(spec))
  const cache = new Map<string, { at: number; options: ChatModelOption[] }>()
  const inFlight = new Map<string, Promise<ChatModelOption[]>>()

  async function probe(agent: AgentView): Promise<ChatModelOption[]> {
    const program = stdioAgentProgram(agent, deps.env, deps.platform)
    const cwd = await mkdtemp(join(deps.tempRoot ?? tmpdir(), 'dm-agy-models-'))
    let agy: AgentProcess | undefined
    try {
      agy = start({ file: program.file, args: [...program.leading, 'acp'], cwd, env: { ...deps.env } })
      return await listFrom(agy, cwd, deps.timeoutMs ?? ANTIGRAVITY_CATALOG_TIMEOUT_MS)
    } finally {
      // agy exits when its stdin closes; the folder is removed only once it has, as it is the process's working folder.
      await agy?.stop().catch(() => undefined)
      await rm(cwd, { recursive: true, force: true })
    }
  }

  async function catalogModels(agentId: AgentId, options: { refresh?: boolean } = {}): Promise<ChatModelOption[]> {
    const agent = antigravityAgent(deps.agentFor(agentId))
    const key = `${agent.id}\u0000${agent.executablePath}\u0000${agent.version ?? ''}`
    const cached = cache.get(key)
    if (!options.refresh && cached !== undefined && now() - cached.at < ANTIGRAVITY_CATALOG_CACHE_MS) return cached.options
    const running = inFlight.get(key) ?? probe(agent).then((listed) => { cache.set(key, { at: now(), options: listed }); return listed })
      .finally(() => { inFlight.delete(key) })
    inFlight.set(key, running)
    return running
  }

  return {
    catalogModels,
    chatModels: async (ref, options) => {
      const agent = deps.chatAgent(ref)
      if (agent === null) throw new DomainError('not_found', 'The chat no longer exists.')
      antigravityAgent(deps.agentFor(agent))
      return deps.sessions.antigravityModelList(ref) ?? catalogModels(agent, options)
    }
  }
}
