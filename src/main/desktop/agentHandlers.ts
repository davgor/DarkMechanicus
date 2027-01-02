/**
 * The behavior behind the `agents:*` IPC channels, as a pure factory over injected dependencies (no
 * Electron imports). The renderer only ever names a built-in agent kind (find, download), an agent
 * id, or a custom CLI's name and arguments (`customAgent.ts`): the executable to run comes
 * from the native file dialog in this process or the registry, never from an IPC payload, so a
 * compromised renderer cannot make main run a program of its choosing.
 */
import { z } from 'zod'
import { DomainError } from '../../core/errors'
import { parseInput } from '../../core/schemas'
import { AGENT_DEFINITIONS, AGENT_KINDS, agentIdSchema } from '../../shared/desktop/agentKinds'
import type { AgentDetection, AgentDownloadResult, AgentFindResult, AgentView, BuiltInAgentKind } from '../../shared/desktop/api'
import { DOWNLOADABLE_AGENT_KINDS, type DownloadableAgentKind } from './agentInstallRecipes'
import type { AgentProbeResult } from './agentProbe'
import type { AgentLocation } from './agentLocator'
import type { AgentRegistry } from './agentRegistry'
import type { CustomAgents } from './customAgent'

/** What `agents:find` takes: one of the built-in kinds, no paths, no options. */
export const agentKindSchema = z.enum(AGENT_KINDS)

/** What `agents:download` takes: a kind the app has an installer for (not Autonomous), no paths, no options. */
const downloadableAgentKindSchema = z.enum(DOWNLOADABLE_AGENT_KINDS)

/**
 * The connected agent an IPC payload names. A malformed id is refused with `invalid_input` and an id
 * that is not connected with `not_found`, so nothing runs for either.
 */
export function connectedAgent(agents: Pick<AgentRegistry, 'get'>, input: unknown): AgentView {
  const id = parseInput(agentIdSchema, input, 'agent id')
  const agent = agents.get(id)
  if (agent === null) {
    throw new DomainError('not_found', `No connected agent has the id ${id}. Connect it under Agents first.`)
  }
  return agent
}

export interface AgentHandlerDeps {
  agents: Pick<AgentRegistry, 'list' | 'get' | 'upsert' | 'remove'>
  /** Adds and edits custom CLIs, each through the file dialog, the checks, the confirmation and the handshake (`createCustomAgents`). */
  customAgents: CustomAgents
  /** Ends the live chat processes of an agent that was removed (`SessionManager.endAgentSessions`). */
  endAgentSessions: (id: AgentView['id']) => Promise<void>
  /** Native file dialog for the kind's executable; null when the person cancels. The only source of a path to run besides `locateCodex`. */
  pickExecutable: (kind: BuiltInAgentKind) => Promise<string | null>
  /** Codex on PATH, in the Desktop app or where its installer puts it (`locateCodex`, wired in main); never a renderer path. */
  locateCodex: () => Promise<AgentLocation | null>
  /** Where a built-in kind's CLI is (`locateAgent`, wired in main with the Codex Desktop lookup for Codex); never a renderer path. */
  locateAgent: (kind: BuiltInAgentKind) => Promise<AgentLocation | null>
  /** Runs the executable's version flag and says whether it is that kind's CLI (`probeAgent`, wired in main). */
  probeAgent: (kind: BuiltInAgentKind, executablePath: string) => Promise<AgentProbeResult>
  /** Confirms, downloads, installs, probes and stores a kind's CLI (`createAgentInstaller`, wired in main). Owns the source URL, command and location. */
  installAgent: (kind: DownloadableAgentKind) => Promise<AgentDownloadResult>
}

/** Arguments are `unknown` because they come straight from IPC. */
export interface AgentHandlers {
  listAgents(): Promise<AgentView[]>
  findAgent(kind: unknown): Promise<AgentFindResult>
  /** Removes the row (a custom agent's folder defaults go with it through the cascade), then stops its chats' processes. */
  removeAgent(id: unknown): Promise<AgentView[]>
  addCustomAgent(request: unknown): Promise<AgentFindResult>
  updateCustomAgent(request: unknown): Promise<AgentFindResult>
  downloadAgent(kind: unknown): Promise<AgentDownloadResult>
  /** The built-in CLIs found on this machine and not yet connected, with their versions; never a path. */
  detectAgents(): Promise<AgentDetection[]>
  /** Connects a kind found by `detectAgents`, after locating and probing it again in main; refused when it is gone or already connected. */
  connectDetectedAgent(kind: unknown): Promise<AgentView>
}

/** The whole detection, bounded: a kind that has not answered by then counts as not found. */
export const DETECT_TIMEOUT_MS = 10_000

/** Locates and probes one kind; null when it is not found, or what is found does not answer as that kind's CLI. */
async function locateVerified(deps: AgentHandlerDeps, kind: BuiltInAgentKind): Promise<(AgentLocation & { version: string | null }) | null> {
  const found = await deps.locateAgent(kind)
  if (found === null) return null
  const probe = await deps.probeAgent(kind, found.path)
  return probe.ok ? { ...found, version: probe.version } : null
}

/**
 * Every built-in kind not connected that is found on this machine and probes as its CLI. All kinds share one time
 * bound, and each is raced against it on its own, so a slow kind is left out without losing those that answered.
 */
async function detectAgents(deps: AgentHandlerDeps): Promise<AgentDetection[]> {
  const connected = new Set(deps.agents.list().map((agent) => agent.kind))
  const unconnected = AGENT_KINDS.filter((kind) => !connected.has(kind))
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DETECT_TIMEOUT_MS)
  })
  try {
    const results = await Promise.all(unconnected.map(async (kind): Promise<AgentDetection | null> => {
      const found = await Promise.race([locateVerified(deps, kind), bound])
      return found === null ? null : { kind, version: found.version, source: found.source }
    }))
    return results.filter((entry) => entry !== null)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Connects a kind found by detection: re-located and re-probed here, so a file removed since is refused and stores
 * nothing. It never replaces a row, including one connected while this was probing.
 */
async function connectDetectedAgent(deps: AgentHandlerDeps, input: unknown): Promise<AgentView> {
  const kind = parseInput(agentKindSchema, input, 'agent kind')
  const found = await locateVerified(deps, kind)
  if (found === null) {
    throw new DomainError('not_found', `${AGENT_DEFINITIONS[kind].displayName} is no longer found on this computer. Find it under Agents or reinstall it.`)
  }
  if (deps.agents.get(kind) !== null) {
    throw new DomainError('conflict', `${AGENT_DEFINITIONS[kind].displayName} is already connected. To use another copy, choose Find under Agents.`)
  }
  return deps.agents.upsert({ kind, executablePath: found.path, version: found.version, connectedVia: 'found' })
}

/**
 * Codex found without a dialog, verified: only while no Codex is connected (detection never replaces a row), and
 * null when nothing is found or what was found is not Codex, so the dialog opens as before.
 */
async function detectCodex(deps: AgentHandlerDeps): Promise<AgentFindResult | null> {
  if (deps.agents.get('codex') !== null) return null
  const found = await deps.locateCodex()
  if (found === null) return null
  const probe = await deps.probeAgent('codex', found.path)
  if (!probe.ok) return null
  return { outcome: 'connected', agent: deps.agents.upsert({ kind: 'codex', executablePath: found.path, version: probe.version, connectedVia: 'found' }) }
}

/** Picks, verifies, and only then stores: a cancelled or refused pick leaves the registry as it was. */
async function findAgent(deps: AgentHandlerDeps, input: unknown): Promise<AgentFindResult> {
  const kind = parseInput(agentKindSchema, input, 'agent kind')
  const detected = kind === 'codex' ? await detectCodex(deps) : null
  if (detected !== null) {
    return detected
  }
  const executablePath = await deps.pickExecutable(kind)
  if (executablePath === null) {
    return { outcome: 'cancelled' }
  }
  const probe = await deps.probeAgent(kind, executablePath)
  if (!probe.ok) {
    return { outcome: 'refused', code: probe.code, reason: probe.reason }
  }
  const agent = deps.agents.upsert({ kind, executablePath, version: probe.version, connectedVia: 'found' })
  return { outcome: 'connected', agent }
}

export function createAgentHandlers(deps: AgentHandlerDeps): AgentHandlers {
  return {
    listAgents: async () => deps.agents.list(),
    findAgent: (kind) => findAgent(deps, kind),
    addCustomAgent: (request) => deps.customAgents.add(request),
    updateCustomAgent: (request) => deps.customAgents.update(request),
    removeAgent: async (input) => {
      const { id } = connectedAgent(deps.agents, input)
      // The row goes first, so no chat can start the agent again while its processes are being ended.
      deps.agents.remove(id)
      await deps.endAgentSessions(id)
      return deps.agents.list()
    },
    downloadAgent: async (kind) => deps.installAgent(parseInput(downloadableAgentKindSchema, kind, 'downloadable agent kind')),
    detectAgents: () => detectAgents(deps),
    connectDetectedAgent: (kind) => connectDetectedAgent(deps, kind)
  }
}
