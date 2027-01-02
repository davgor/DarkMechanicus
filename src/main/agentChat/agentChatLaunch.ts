import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DomainError } from '../../core/errors'
import { MCP_SERVER_NAME } from '../../core/version'
import type { ChatPermissionMode, ChatRecord, DarkMechanicusCli } from '../../shared/agents/chat'
import { CODEX_EFFORTS, isSafeModelId } from '../../shared/agents/models'
import type { AgentView } from '../../shared/desktop/api'
import { COMPUTER_SERVER_ARG } from '../../shared/desktop/desktopActions'
import { pinnedCliScript } from '../terminals/dmLauncher'
import { terminalEnv } from '../terminals/terminalEnv'
import type { TerminalFiles } from '../terminals/terminalFiles'
import { stdioAgentProgram, type TerminalLaunchInput } from '../terminals/terminalLaunchSpec'
import type { AcpSessionSpec } from './acpProtocol'
import { CODEX_CONTAINMENT_ARGS, CODEX_DISABLED_PLUGIN_IDS } from './codexContainment'

export interface AgentChatLaunchInput {
  /** Main prepares these facts: Claude uses claudeSessionExists; OMP uses ompSessionId(paths.omp.sessionDir). */
  chat: ChatRecord & { sessionStarted: boolean; kickoffSent: boolean }
  agent: AgentView
  /** Canonical tracked folder, or main's project-less scratch folder. */
  folder: string
  grant: DarkMechanicusCli
  /** From writeTerminalFiles, writeClaudeSettings and writeOmpFiles, identical to a terminal start. */
  paths: TerminalFiles
  platform: NodeJS.Platform
  env: TerminalLaunchInput['env']
  newSessionId: () => string
  kickoff: string | null
  reach?: TerminalLaunchInput['reach']
  repairCheckout?: string
  shimFs?: TerminalLaunchInput['shimFs']
  /**
   * Antigravity's global `darkmechanicus` entry is registered and current (`antigravityMcp.ts`): agy starts it with this
   * process's environment, and it keeps its name from a session's server (P8), so the launch leaves its own bridge out.
   */
  globalBridge?: true
  /**
   * Only a desktop-control launch: the chat's `computer` folder, which `writeOmpFiles` made with the computer-use
   * overlay. The launch's `TEMP` and `TMP` name it, so OMP saves its screenshots there and nowhere in the person's
   * `%TEMP%` (`docs/reports/desktop-control-live-facts.md`, fact 1).
   */
  computer?: { tempDir: string }
  /** Only an Antigravity desktop-control launch: the name of its computer server, made for this launch alone. */
  computerServer?: string
}

export interface AgentChatLaunchSpec {
  file: string
  args: string[]
  cwd: string
  env: Record<string, string>
  sessionId: string | null
  resumed: boolean
  protocol: 'omp' | 'claude' | 'codex' | 'antigravity'
  firstMessage: string | null
  /** A Codex launch's thread and turn params (`codexThreadFor`); absent for every other kind. */
  codexThread?: CodexThreadSpec
  /** An Antigravity launch's `session/new` or `session/resume` spec; absent for every other kind. */
  acpSession?: AcpSession
}

/** The ACP session spec plus the chat's stored permission mode (`auto` when it has none). */
type AcpSession = AcpSessionSpec & { mode: ChatPermissionMode }

/**
 * What main sends Codex over the protocol: `thread/start` or `thread/resume`, and the containment fields of every
 * `turn/start`. Consumers read it as `NonNullable<AgentChatLaunchSpec['codexThread']>`.
 */
interface CodexThreadSpec {
  /** The stored thread id: `thread/resume` with `excludeTurns: true` (DM keeps its own transcript); null: `thread/start`. */
  threadId: string | null
  excludeTurns: boolean
  cwd: string
  sandbox: 'workspace-write'
  approvalPolicy: 'on-request'
  approvalsReviewer: 'user'
  developerInstructions: string
  /** Sent on every `turn/start` (`thread/start` ignores it; `docs/reports/codex-app-server.md`, correction 2). */
  disabledPluginIds: string[]
  /** The stored bare Codex model id, or null for Codex's default. */
  model: string | null
  effort: string | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The names a desktop-control launch sets, matched without letter case as Windows reads them. */
const TEMP_NAME = /^(?:TEMP|TMP)$/i

/** The launch's base environment: a desktop-control launch drops the person's `TEMP` and `TMP`, which it sets itself. */
function baseEnv({ env, computer }: AgentChatLaunchInput): TerminalLaunchInput['env'] {
  return computer === undefined ? env : Object.fromEntries(Object.entries(env).filter(([key]) => !TEMP_NAME.test(key)))
}

function environmentFor(input: AgentChatLaunchInput): Record<string, string> {
  const { paths, platform, computer } = input
  const dmClient = paths.omp?.dmClient ?? paths.antigravity?.dmClient
  const env = terminalEnv({
    base: baseEnv(input), platform, kind: input.agent.kind, cli: input.grant,
    launcherDir: platform === 'win32' ? null : paths.launcherDir,
    headless: true,
    ...(dmClient === undefined ? {} : { dmClient }),
    ...(paths.hostSessions === undefined ? {} : { hostSessions: paths.hostSessions }),
    ...(input.reach?.length === 0 ? { grantless: true as const } : {})
  })
  // Windows-only redirect (POSIX reads TMPDIR): desktop control, the only launch with `computer`, runs on Windows only.
  return computer === undefined ? env : { ...env, TEMP: computer.tempDir, TMP: computer.tempDir }
}

/** Antigravity's session ids are agy's own and travel only inside JSON-RPC, never argv, so they need not be UUIDs. */
function storedSessionId(input: AgentChatLaunchInput): string | null {
  const { sessionId } = input.chat
  if (sessionId === null) return null
  const usable = input.agent.kind === 'antigravity' ? sessionId !== '' : UUID.test(sessionId)
  return usable ? sessionId : null
}

/** Claude gets a session id up front; OMP and Codex resume a stored one (Codex's thread id: a stored id means `thread/resume`). */
function sessionFor(input: AgentChatLaunchInput): Pick<AgentChatLaunchSpec, 'sessionId' | 'resumed'> {
  const { chat } = input
  const storedId = storedSessionId(input)
  const resumed = storedId !== null && (chat.sessionStarted || input.agent.kind === 'codex')
  const sessionId = input.agent.kind === 'claude' ? storedId ?? input.newSessionId() : resumed ? storedId : null
  if (sessionId !== null && input.agent.kind !== 'antigravity' && !UUID.test(sessionId)) throw new DomainError('invalid_input', 'The launch session id must be a UUID.')
  return { sessionId, resumed }
}

/** The stored model as it may reach the agent: null when there is none, it is `default`, or it fails the check. */
function usableModel(model: string | null): string | null {
  return model !== null && model !== 'default' && isSafeModelId(model) ? model : null
}

function modelArgs(model: string | null): string[] {
  const usable = usableModel(model)
  return usable === null ? [] : ['--model', usable]
}

function claudeArgs(paths: TerminalFiles, model: string | null, sessionId: string, resumed: boolean): string[] {
  return [
    '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--forward-subagent-text', '--permission-prompt-tool', 'stdio',
    '--append-system-prompt-file', paths.instructions,
    ...(paths.claudeSettings === undefined ? [] : ['--settings', paths.claudeSettings]),
    ...modelArgs(model), resumed ? '--resume' : '--session-id', sessionId
  ]
}

/** `thinking` is the record's schema-checked level, so it reaches the command line as one of OMP's own words. */
function ompArgs(paths: TerminalFiles, cwd: string, chat: Pick<ChatRecord, 'model' | 'thinking'>, sessionId: string | null): string[] {
  return [
    '--mode', 'rpc-ui', '--cwd', cwd, '--append-system-prompt', paths.instructions,
    ...(paths.omp === undefined ? [] : [
      '--config', paths.omp.config, '-e', paths.omp.extension, '--session-dir', paths.omp.sessionDir
    ]),
    ...modelArgs(chat.model), ...(chat.thinking ? ['--thinking', chat.thinking] : []),
    ...(sessionId === null ? [] : ['--resume', sessionId])
  ]
}

function firstMessageFor(input: AgentChatLaunchInput, resumed: boolean): string | null {
  const { chat } = input
  if (resumed || chat.kickoffSent || chat.firstPromptDelivery === 'submitted' || chat.firstPromptDelivery === 'uncertain') return null
  return chat.firstPrompt ?? input.kickoff
}

/**
 * The params of Codex's `thread/start` (or `thread/resume` with `excludeTurns`) and every `turn/start`. Approvals
 * always go to the person in the dock (`approvalsReviewer: 'user'`, never `auto_review`); the instructions travel
 * in the protocol, never in argv.
 */
function codexThreadFor(paths: TerminalFiles, cwd: string, chat: Pick<ChatRecord, 'model' | 'thinking'>, threadId: string | null): CodexThreadSpec {
  const model = usableModel(chat.model)
  return {
    threadId, excludeTurns: threadId !== null, cwd, sandbox: 'workspace-write', approvalPolicy: 'on-request', approvalsReviewer: 'user',
    developerInstructions: readFileSync(paths.instructions, 'utf8'), disabledPluginIds: [...CODEX_DISABLED_PLUGIN_IDS], model,
    effort: chat.thinking && CODEX_EFFORTS[chat.thinking] ? chat.thinking : null
  }
}

/**
 * `agy acp` and nothing else, plus `--dangerously-skip-permissions` only when the chat's stored mode is `unattended`.
 * No flag comes from the renderer, and no API key is added here: sign-in is agy's own.
 */
function antigravityArgs(mode: ChatPermissionMode): string[] {
  return mode === 'unattended' ? ['acp', '--dangerously-skip-permissions'] : ['acp']
}

/**
 * An ACP `McpServer` entry that runs the chat bridge script (`src/mcp/chatBridge.ts`, built beside the pinned `cli.js`)
 * with the `dm` CLI's own runtime. Its `env` holds only the runtime switch: agy stores that field in plaintext, so the
 * grant and the descriptor path reach the bridge only by inheritance from agy's environment (`environmentFor`).
 */
function bridgeServer(name: string, command: string, cliScript: string, args: readonly string[] = []): Record<string, unknown> {
  return { name, command, args: [join(dirname(cliScript), 'chatBridge.js'), ...args], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] }
}

/**
 * The launch's servers, passed on every start and resume (agy starts none on a resume without them), and only when it has
 * a descriptor for them to read: a project-less chat gets none. The chat bridge, unless agy's global entry runs it; and
 * for a desktop-control launch its computer server, which no global entry replaces.
 */
function mcpServersFor({ paths, globalBridge, grant, computerServer }: AgentChatLaunchInput, cliScript: string): Record<string, unknown>[] {
  if (paths.antigravity === undefined) return []
  return [
    ...(globalBridge === true ? [] : [bridgeServer(MCP_SERVER_NAME, grant.command, cliScript)]),
    ...(computerServer === undefined ? [] : [bridgeServer(computerServer, grant.command, cliScript, [COMPUTER_SERVER_ARG])])
  ]
}

function acpSessionFor(input: AgentChatLaunchInput, session: { cwd: string; mode: ChatPermissionMode; sessionId: string | null; cliScript: string }): AcpSession {
  const { cwd, mode, sessionId, cliScript } = session, { computerServer } = input
  return { cwd, sessionId, mcpServers: mcpServersFor(input, cliScript), systemPromptAppend: readFileSync(input.paths.instructions, 'utf8'), mode,
    ...(computerServer === undefined ? {} : { computerServer }) }
}

function protocolOf(kind: AgentView['kind']): AgentChatLaunchSpec['protocol'] {
  if (kind !== 'claude' && kind !== 'omp' && kind !== 'codex' && kind !== 'antigravity') throw new DomainError('invalid_input', 'This agent has no GUI protocol.')
  return kind
}

interface ArgsContext { input: AgentChatLaunchInput; cwd: string; sessionId: string | null; resumed: boolean; mode: ChatPermissionMode }

function argsFor(protocol: AgentChatLaunchSpec['protocol'], context: ArgsContext): string[] {
  const { input, cwd, sessionId, resumed, mode } = context
  if (protocol === 'claude') return claudeArgs(input.paths, input.chat.model, sessionId!, resumed)
  if (protocol === 'omp') return ompArgs(input.paths, cwd, input.chat, sessionId)
  return protocol === 'antigravity' ? antigravityArgs(mode) : ['app-server', ...CODEX_CONTAINMENT_ARGS]
}

/**
 * Main-only, shell-free launch builder. No files are written and no process is started here; a Codex launch reads the
 * instructions file `writeTerminalFiles` wrote, for its `developerInstructions`.
 */
export function agentChatLaunch(input: AgentChatLaunchInput): AgentChatLaunchSpec {
  const { chat, agent, paths, platform } = input
  if (chat.agent !== agent.id) throw new DomainError('invalid_input', 'The chat and launch agent do not match.')
  const protocol = protocolOf(agent.kind)
  const cliScript = pinnedCliScript(input.grant, input.reach === undefined ? input.folder : null)
  const cwd = input.repairCheckout ?? input.folder
  const env = environmentFor(input)
  const program = stdioAgentProgram(agent, env, platform, input.shimFs)
  const { sessionId, resumed } = sessionFor(input)
  const mode = chat.permissionMode ?? 'auto'
  const args = argsFor(protocol, { input, cwd, sessionId, resumed, mode })
  return {
    file: program.file, args: [...program.leading, ...args], cwd, env, sessionId, resumed, protocol,
    firstMessage: firstMessageFor(input, resumed),
    ...(protocol === 'codex' ? { codexThread: codexThreadFor(paths, cwd, chat, sessionId) } : {}),
    ...(protocol === 'antigravity' ? { acpSession: acpSessionFor(input, { cwd, mode, sessionId, cliScript }) } : {})
  }
}
