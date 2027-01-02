/**
 * Entry point of the chat bridge (`out/main/chatBridge.js`): the stdio MCP server an Antigravity GUI chat's agy starts
 * from the one `mcpServers` entry of its `session/new` (`agentChatLaunch.ts`), so the chat has a native `dm_call`.
 *
 * It is not the shipped `mcp.js` server, which takes its role from flags and holds no chat grant. Each tool runs the
 * same `dm` command the Skitarii extension runs, through the same client (`resources/skitarii/extension/dmClient.ts`):
 * the CLI named in the launch's descriptor (`DM_SKITARII_CLIENT_DESCRIPTOR`), shell-free, under the chat's grant
 * (`DM_SESSION_TOKEN`). Both arrive by inheritance from agy's own environment, never from the entry, whose `env` agy
 * stores in plaintext (`docs/reports/antigravity-integration.md`, P1). Every permission check stays server-side.
 *
 * A cult member's launch (its descriptor carries `cultRole`) also gets the cult tools of its role, the extension's own
 * (`resources/skitarii/extension/cultTools.ts`): each runs the `dm` cult command of its name, which relays its cult
 * operation over the desktop control pipe (`src/core/commands/cults.ts`), where main resolves the caller from the grant.
 *
 * With `COMPUTER_SERVER_ARG` it is a server of its own instead, which a launch with desktop control adds under a name made
 * for that launch: only the computer tools (`computerTools.ts`), and only while the descriptor carries `computer`. Without
 * the argument it never lists them: agy's global entry of the bridge reads the same descriptor.
 *
 * Without a descriptor or a grant it lists no tools, and says why on a tool call. stdout carries JSON-RPC only; the one
 * diagnostic line goes to stderr and never holds the grant.
 */
import { readFileSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { DM_CALL_TOOL_NAME } from '../../resources/skitarii/extension/contextDelivery'
import { cultTools, type CultRole } from '../../resources/skitarii/extension/cultTools'
import { createDmClient, DM_CLIENT_DESCRIPTOR_ENV, nodeDmClientDeps, parseDmClientDescriptor, type DmClient, type DmClientDeps } from '../../resources/skitarii/extension/dmClient'
import { MAIL_TOOL_NAMES, mailTools, type ToolResult, type TypeBuilder } from '../../resources/skitarii/extension/messaging'
import { readPackageVersion } from '../core/packageInfo'
import { MCP_SERVER_NAME } from '../core/version'
import { NAMING_CONTROL, responseBound } from '../shared/agents/chatNaming'
import { COMPUTER_SERVER_ARG } from '../shared/desktop/desktopActions'
import { callControl } from '../../resources/skitarii/extension/recoveryClient'
import { summonTools } from '../../resources/skitarii/extension/agentSummon'
import { computerTools } from './computerTools'
import { humanWaitTools } from './humanWaitTools'
import { BoundedStdioServerTransport } from './transport'

const ENTRY_SCRIPT = /(?:^|[\\/])chatBridge\.js$/

/** What a tool answers: the extension's text results, or an MCP image. */
export interface BridgeResult {
  content: CallToolResult['content']
  isError?: boolean
}

/** One tool the bridge serves. A later tool (mail, recovery, human wait, summon, cults) is one more registry entry. */
export interface BridgeTool {
  name: string
  description: string
  /** Plain JSON Schema, as MCP lists it. */
  inputSchema: Record<string, unknown>
  call: (args: unknown, signal: AbortSignal) => Promise<BridgeResult>
}

const RECOVERY_TOOL_NAME = 'recover_tooling'
const OPTIONAL = new WeakSet<object>()

/** The extension's schema builders as plain JSON Schema, so a tool keeps the extension's exact parameters. */
export const JSON_SCHEMA_TYPES: TypeBuilder = {
  Object: (properties, options = {}) => {
    const required = Object.entries(properties).filter(([, schema]) => !OPTIONAL.has(schema as object)).map(([name]) => name)
    return { type: 'object', properties, ...(required.length === 0 ? {} : { required }), ...options }
  },
  String: (options = {}) => ({ type: 'string', ...options }),
  Integer: (options = {}) => ({ type: 'integer', ...options }),
  Boolean: (options = {}) => ({ type: 'boolean', ...options }),
  Array: (items, options = {}) => ({ type: 'array', items, ...options }),
  Optional: (schema) => {
    const optional = { ...(schema as object) }
    OPTIONAL.add(optional)
    return optional
  },
  Null: () => ({ type: 'null' }),
  Union: (schemas) => ({ anyOf: schemas })
}

/** An extension tool (a mail or cult tool) as the bridge serves it: its name, description and parameters, run with the request's signal. */
function fromExtension(tool: { name: string; description: string; parameters: unknown; execute: (toolCallId: string, params: unknown, signal?: AbortSignal) => Promise<ToolResult> }): BridgeTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as Record<string, unknown>,
    call: (args, signal) => tool.execute(tool.name, args, signal)
  }
}

/** What the launch's descriptor grants beyond `dm_call`: the mail tools, the summon tools, a cult member's role tools and, on their own server, the computer tools. */
interface BridgeLaunch {
  mailbox?: boolean
  summon?: boolean
  computer?: boolean
  cultRole?: CultRole
}

/**
 * The registry: `dm_call` over `client`, for a mailbox holder the five mail tools, `recover_tooling` over the control
 * pipe, the human-wait tools, for a summoner the summon tools, and for a cult member the cult tools of its role, all with
 * the extension's names, limits and results.
 */
function bridgeTools(client: DmClient, deps: DmClientDeps, launch: BridgeLaunch = {}): BridgeTool[] {
  const extension = mailTools(client, JSON_SCHEMA_TYPES)
  const control = (args: Record<string, string>, signal: AbortSignal) => callControl(deps, () => ({ op: 'human_wait', args }), signal)
  const mail = (name: string): boolean => launch.mailbox === true && (MAIL_TOOL_NAMES as readonly string[]).includes(name)
  return [
    ...extension.filter((tool) => tool.name === DM_CALL_TOOL_NAME || tool.name === RECOVERY_TOOL_NAME || mail(tool.name)).map(fromExtension),
    ...humanWaitTools({ client, control, env: deps.env, types: JSON_SCHEMA_TYPES }),
    ...(launch.summon === true ? summonTools(deps, JSON_SCHEMA_TYPES).map(fromExtension) : []),
    ...cultTools(client, JSON_SCHEMA_TYPES, launch.cultRole).map(fromExtension)
  ]
}

/** The registry of the computer server: the computer tools of a launch with desktop control, and nothing else. */
function computerServerTools(deps: DmClientDeps, launch: BridgeLaunch): BridgeTool[] {
  return launch.computer !== true ? [] : computerTools((operation, signal) =>
    callControl(deps, () => operation, signal, { timeoutMs: NAMING_CONTROL.clientMs, responseBytes: responseBound(operation.op) }))
}

/** What the launch's descriptor grants the chat (a cult member never summons or controls the desktop); an unreadable or invalid one grants nothing. */
async function readLaunch(deps: DmClientDeps): Promise<BridgeLaunch> {
  const path = envValue(deps.env, deps.platform, DM_CLIENT_DESCRIPTOR_ENV) ?? ''
  const descriptor = parseDmClientDescriptor(path, await deps.readFile(path).catch(() => ''))
  if (!descriptor.ok) return {}
  const { mailbox, summon, computer, cultRole } = descriptor.value
  const plain = cultRole === undefined
  return { mailbox: mailbox === true, summon: summon === true && plain, computer: computer === true && plain, cultRole }
}

/** `name`'s value in `env`: exact on macOS and Linux, any letter case on Windows. */
function envValue(env: DmClientDeps['env'], platform: NodeJS.Platform, name: string): string | undefined {
  if (platform !== 'win32') return env[name]
  return Object.entries(env).find(([key, value]) => key.toUpperCase() === name && value !== undefined)?.[1]
}

/** Why the bridge serves no tools, or null when the launch gave it a descriptor and a grant. Never names the grant. */
export function bridgeUnavailable(env: DmClientDeps['env'], platform: NodeJS.Platform): string | null {
  if ((envValue(env, platform, DM_CLIENT_DESCRIPTOR_ENV) ?? '') === '') {
    return 'This chat was started without a DM client descriptor, so the Dark Mechanicus bridge has no tools: run the dm CLI instead.'
  }
  if ((envValue(env, platform, 'DM_SESSION_TOKEN') ?? '').trim() === '') {
    return 'This chat holds no Dark Mechanicus grant, so the Dark Mechanicus bridge has no tools.'
  }
  return null
}

interface ChatBridgeOptions {
  /** The client's environment, platform, file reader and spawn: `nodeDmClientDeps()` in the bridge process. */
  deps: DmClientDeps
  version: string
  /** Serve the computer tools alone (`COMPUTER_SERVER_ARG`). */
  computer: boolean
}

interface ChatBridge {
  server: McpServer
  /** Null when the bridge serves no tools. */
  client: DmClient | null
  /** Why it serves none; null when it serves its tools. */
  unavailable: string | null
}

/** The bridge's MCP server: `tools/list` and `tools/call` answered from the registry. */
function createChatBridge(options: ChatBridgeOptions): ChatBridge {
  const unavailable = bridgeUnavailable(options.deps.env, options.deps.platform)
  const client = unavailable === null ? createDmClient(options.deps) : null
  const registered = async (): Promise<BridgeTool[]> => {
    if (client === null) return []
    const launch = await readLaunch(options.deps)
    return options.computer ? computerServerTools(options.deps, launch) : bridgeTools(client, options.deps, launch)
  }
  let registry: Promise<Map<string, BridgeTool>> | undefined
  const tools = (): Promise<Map<string, BridgeTool>> => {
    registry ??= registered().then((list) => new Map(list.map((tool) => [tool.name, tool])))
    return registry
  }
  const server = new McpServer({ name: MCP_SERVER_NAME, version: options.version }, { capabilities: { tools: {} } })
  server.server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...(await tools()).values()].map(({ name, description, inputSchema }) => ({ name, description, inputSchema: inputSchema as { type: 'object' } }))
  }))
  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
    const tool = (await tools()).get(request.params.name)
    if (tool === undefined) {
      return { content: [{ type: 'text', text: unavailable ?? `There is no tool ${JSON.stringify(request.params.name)} on this server.` }], isError: true }
    }
    return { ...await tool.call(request.params.arguments ?? {}, extra.signal) }
  })
  return { server, client, unavailable }
}

interface StartChatBridgeOptions extends ChatBridgeOptions {
  transport: Transport
  /** One diagnostic line per call; never stdout. */
  log: (line: string) => void
}

/** Serves the bridge on `transport`; `close` stops every running `dm` child, then the server. */
export async function startChatBridge(options: StartChatBridgeOptions): Promise<{ close: () => Promise<void> }> {
  const { server, client, unavailable } = createChatBridge(options)
  if (unavailable !== null) options.log(`Dark Mechanicus chat bridge: ${unavailable}`)
  await server.connect(options.transport)
  return {
    close: async () => {
      await client?.cancelAll()
      await server.close()
    }
  }
}

/** What the entry runs on: this process, or a test's stand-in for it. */
export interface BridgeProcess {
  argv: readonly string[]
  env: DmClientDeps['env']
  platform: NodeJS.Platform
  stdin: Readable
  stdout: Writable
  stderr: Writable
  once: (event: 'SIGINT' | 'SIGTERM', listener: () => void) => unknown
  exit: (code: number) => void
}

/**
 * Serves the bridge on `proc`'s stdio when node was started with `.../chatBridge.js`, until stdin ends (agy's session
 * process exits) or a signal stops it; every running `dm` child is stopped first.
 */
export function runChatBridgeIfEntry(entry: string | undefined, proc: BridgeProcess = process): boolean {
  if (entry === undefined || !ENTRY_SCRIPT.test(entry)) return false
  const log = (line: string): void => void proc.stderr.write(`${line}\n`)
  void startChatBridge({
    deps: { ...nodeDmClientDeps(), env: proc.env, platform: proc.platform },
    version: readPackageVersion(entry, (path) => readFileSync(path, 'utf8')),
    computer: proc.argv.includes(COMPUTER_SERVER_ARG),
    transport: new BoundedStdioServerTransport(proc.stdin, proc.stdout),
    log
  }).then((handle) => {
    const end = (): void => void handle.close().finally(() => proc.exit(0))
    proc.once('SIGINT', end)
    proc.once('SIGTERM', end)
    proc.stdin.once('end', end)
  }, () => {
    log('Dark Mechanicus chat bridge: the server could not start.')
    proc.exit(1)
  })
  return true
}

runChatBridgeIfEntry(process.argv[1])
