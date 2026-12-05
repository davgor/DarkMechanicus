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
 * Without a descriptor or a grant it lists no tools, and says why on a tool call. stdout carries JSON-RPC only; the one
 * diagnostic line goes to stderr and never holds the grant.
 */
import { readFileSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { DM_CALL_TOOL_NAME } from '../../resources/skitarii/extension/contextDelivery'
import { createDmClient, DM_CLIENT_DESCRIPTOR_ENV, nodeDmClientDeps, parseDmClientDescriptor, type DmClient, type DmClientDeps } from '../../resources/skitarii/extension/dmClient'
import { MAIL_TOOL_NAMES, mailTools, type MailToolDefinition, type ToolResult, type TypeBuilder } from '../../resources/skitarii/extension/messaging'
import { readPackageVersion } from '../core/packageInfo'
import { MCP_SERVER_NAME } from '../core/version'
import { callControl } from '../../resources/skitarii/extension/recoveryClient'
import { summonTools } from '../../resources/skitarii/extension/agentSummon'
import { humanWaitTools } from './humanWaitTools'
import { BoundedStdioServerTransport } from './transport'

const ENTRY_SCRIPT = /(?:^|[\\/])chatBridge\.js$/

/** One tool the bridge serves. A later tool (mail, recovery, human wait, summon, cults) is one more registry entry. */
export interface BridgeTool {
  name: string
  description: string
  /** Plain JSON Schema, as MCP lists it. */
  inputSchema: Record<string, unknown>
  call: (args: unknown, signal: AbortSignal) => Promise<ToolResult>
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

/** An extension tool as the bridge serves it: its name, description and parameters, run with the request's signal. */
function fromExtension(tool: MailToolDefinition): BridgeTool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as Record<string, unknown>,
    call: (args, signal) => tool.execute(tool.name, args, signal)
  }
}

/** The registry: `dm_call` over `client`, for a mailbox holder the five mail tools, `recover_tooling` over the control pipe, and the human-wait tools, all with the extension's names, limits and results. */
export function bridgeTools(client: DmClient, deps: DmClientDeps, mailbox = false, summon = false): BridgeTool[] {
  const extension = mailTools(client, JSON_SCHEMA_TYPES)
  const control = (args: Record<string, string>, signal: AbortSignal) => callControl(deps, () => ({ op: 'human_wait', args }), signal)
  return [
    ...extension.filter((tool) => tool.name === DM_CALL_TOOL_NAME || tool.name === RECOVERY_TOOL_NAME || (mailbox && (MAIL_TOOL_NAMES as readonly string[]).includes(tool.name))).map(fromExtension),
    ...humanWaitTools({ client, control, env: deps.env, types: JSON_SCHEMA_TYPES }),
    ...(summon ? summonTools(deps, JSON_SCHEMA_TYPES).map((tool) => fromExtension(tool as unknown as MailToolDefinition)) : [])
  ]
}

/** What the launch's descriptor grants the chat; an unreadable or invalid one grants nothing. */
async function descriptorRights(deps: DmClientDeps): Promise<{ mailbox: boolean; summon: boolean }> {
  const path = envValue(deps.env, deps.platform, DM_CLIENT_DESCRIPTOR_ENV) ?? ''
  const descriptor = parseDmClientDescriptor(path, await deps.readFile(path).catch(() => ''))
  if (!descriptor.ok) return { mailbox: false, summon: false }
  return { mailbox: descriptor.value.mailbox === true, summon: descriptor.value.summon === true && descriptor.value.cultRole === undefined }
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
}

interface ChatBridge {
  server: McpServer
  /** Null when the bridge serves no tools. */
  client: DmClient | null
  /** Why it serves none; null when it serves its tools. */
  unavailable: string | null
}

/** The bridge's MCP server: `tools/list` and `tools/call` answered from the registry. */
export function createChatBridge(options: ChatBridgeOptions): ChatBridge {
  const unavailable = bridgeUnavailable(options.deps.env, options.deps.platform)
  const client = unavailable === null ? createDmClient(options.deps) : null
  let registry: Promise<Map<string, BridgeTool>> | undefined
  const tools = (): Promise<Map<string, BridgeTool>> => {
    registry ??= (async () => {
      if (client === null) return new Map<string, BridgeTool>()
      const rights = await descriptorRights(options.deps)
      return new Map(bridgeTools(client, options.deps, rights.mailbox, rights.summon).map((tool) => [tool.name, tool]))
    })()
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
