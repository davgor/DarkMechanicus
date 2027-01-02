/**
 * Antigravity `agy acp`: the Agent Client Protocol v1 (docs/reports/antigravity-acp.md), newline-delimited JSON-RPC 2.0
 * both ways. A pure translator: no I/O, clocks or raw lines in events. Only `events` are safe for storage and IPC;
 * `lines` are stdin lines main writes at once; `blobs` are tool-result image bytes that travel beside the events.
 * This module approves nothing: a request from agy it does not handle is refused with -32601, one that cannot be shown
 * too, and every approval and question is held until an answer is encoded (or Stop cancels it). The person answers; only
 * while a chat controls the desktop does main answer for them, for the computer tools (`DesktopControl.allowsTool`).
 * The shapes are those of the live agy 1.6.7 recordings (`__fixtures__/antigravity`); only `auth_required` is synthetic.
 */
import { pendingPromptSchema, type AgentChatAnswer, type AgentTodoPhase, type ChatEvent, type PendingPrompt } from '../../shared/agents/agentChat'
import { thinkingLevelSchema, type ChatItem, type ThinkingLevel } from '../../shared/agents/chat'
import { antigravityModelId, antigravityModelOptions, type ChatModelOption } from '../../shared/agents/models'
import type { AgentId } from '../../shared/desktop/api'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'
import { approvalRequest, fieldLines, type ApprovalRequest } from './approvalRequest'
import { liftToolImages, type ToolResultBlob, type TurnImage } from './toolResultImages'
import { offloadedFileName, offloadSafeEnd, withoutOffload } from './offloadedImages'
import { threadClaim, type ThreadClaimEvent } from './translatorEvents'

type Payload<T> = T extends unknown ? Omit<T, 'folder' | 'chatId'> : never
export type AcpProtocolEvent = Payload<ChatEvent>
type JsonObject = Record<string, unknown>
type RequestId = string | number
type Tool = Extract<ChatItem, { kind: 'tool_call' }>
type Stream = { kind: 'text' | 'thinking'; text: string; emitted: number }
type Thread = Extract<ChatItem, { kind: 'thread' }>
type ApprovalCategory = Extract<ChatItem, { kind: 'approval_request' }>['category']
type Decision = 'allow_once' | 'allow_chat' | 'deny'

/** One field of an elicitation form: `values` are the wire values behind the prompt's `option_<n>` ids. */
interface QuestionField {
  key: string
  title: string
  type: 'string' | 'number' | 'boolean' | 'array'
  values: string[]
  labels: string[]
  text: 'none' | 'other' | 'only'
  required: boolean
}
/** A prompt waiting for the person. An approval keeps the option id agy offered for each decision it can take. */
interface HeldPrompt {
  requestId: RequestId
  prompt: PendingPrompt
  choices: Partial<Record<Decision, string>>
  fields: QuestionField[]
  /** The call a permission is asked for, as agy sent it: never shown, stored or logged. */
  rawInput?: unknown
}

/**
 * The launch spec's `acpSession`: what `session/new` or `session/resume` carries. A stored `sessionId` resumes.
 * `mcpServers` are ACP `McpServer` entries, passed as given.
 */
export interface AcpSessionSpec {
  cwd: string
  sessionId: string | null
  mcpServers: JsonObject[]
  /** `_meta.antigravity.systemPrompt.append`; null leaves the system prompt alone. */
  systemPromptAppend: string | null
  /** The name of a desktop-control launch's computer server, whose calls are shown under the bare tool name; never sent on its own. */
  computerServer?: string
}

/** Main-private state. */
export interface AcpProtocolState {
  namespace: string
  nextId: number
  /** Requests awaiting a response, by id. */
  sent: Map<number, { method: string; apply?: { model?: string; thinking?: ThinkingLevel | null; mode?: string } }>
  session: AcpSessionSpec | null
  agent: AgentId | null
  /** Ready only once `session/new` or `session/resume` was answered. */
  ready: boolean
  sessionId: string | null
  turnActive: boolean
  /** Prompts waiting for the session to be ready or the running turn to end. */
  queue: JsonObject[][]
  streams: Map<string, Stream>
  /** The open text and thinking stream ids. */
  open: { text: string | null; thinking: string | null }
  /** The merged, masked tool call as agy described it, by tool call id. */
  tools: Map<string, JsonObject>
  toolItems: Map<string, Tool>
  imagesLifted: Set<string>
  /** Held permission and elicitation requests, by prompt id, in arrival order. */
  pending: Map<string, HeldPrompt>
  /** The spawned native subagents, by thread item id, and those whose prompt already named a claim. */
  threads: Map<string, Thread>
  claimed: Set<string>
  /** `models.availableModels` ids of the last session result: the catalog rule reads them. */
  availableModels: string[]
  catalog: ChatModelOption[]
  /** The `model` config option's value (without an effort), the thinking level and the mode id, as agy last said. */
  model: string | null
  thinking: ThinkingLevel | null
  mode: string | null
  modes: string[]
  sequence: number
  skipped: number
}

/** What a chat launch gives the init lines: DM's version, the agent id (for `auth_required`) and the session spec. */
interface AcpStart { clientVersion: string; agent: AgentId; session: AcpSessionSpec }

export type AcpCommand =
  /** `images` are chat images already through DM intake. */
  | { type: 'send'; id: string; text: string; images?: TurnImage[] }
  | { type: 'interrupt' }
  /** A held approval or question; the id is the pending prompt's. */
  | ({ type: 'answer' } & AgentChatAnswer)
  /** `modelId` is a catalog id (the `model` config value); `effort` one of its efforts. The wire id is rebuilt from both. */
  | { type: 'set_model'; modelId: string; effort?: string }
  | { type: 'set_mode'; modeId: string }

export type AcpTranslation = {
  state: AcpProtocolState
  events: AcpProtocolEvent[]
  lines: string[]
  /** Main-memory only: a spawned native subagent whose prompt holds exactly one claim token. */
  internalEvents: ThreadClaimEvent[]
  blobs: ToolResultBlob[]
}
type Reduction = AcpTranslation & { at: string }

/** `session/resume` of an unknown session (observation 6): only this prefix of -32603 starts a new session. */
const MISSING_SESSION = 'Failed to read session'
const AUTH_REQUIRED = -32000
const METHOD_NOT_FOUND = -32601
export const ACP_UNSUPPORTED_REQUEST = 'This request is not supported by Dark Mechanicus GUI chats.'
export const ACP_SESSION_LOST_MESSAGE = 'Previous Antigravity session not found; started a new one.'
const TOOL_STATUS: Record<string, Tool['status']> = { pending: 'running', in_progress: 'running', completed: 'completed', failed: 'failed' }
const STOP_REASON_ERRORS: Record<string, string> = {
  max_tokens: 'Antigravity stopped: the reply reached its token limit.',
  max_turn_requests: 'Antigravity stopped: the turn reached its request limit.',
  refusal: 'Antigravity declined to continue.'
}
const OUTPUT_LIMIT = 4000
/** Stored running output: the shown head plus room for a token straddling the limit, so masking still sees it whole. */
const OUTPUT_KEEP = OUTPUT_LIMIT + 512

export function createAcpState(idNamespace = ''): AcpProtocolState {
  return { namespace: idNamespace, nextId: 1, sent: new Map(), session: null, agent: null, ready: false, sessionId: null, turnActive: false,
    queue: [], streams: new Map(), open: { text: null, thinking: null }, tools: new Map(), toolItems: new Map(), imagesLifted: new Set(),
    pending: new Map(), threads: new Map(), claimed: new Set(), availableModels: [], catalog: [], model: null, thinking: null, mode: null, modes: [],
    sequence: 0, skipped: 0 }
}

function object(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : null
}
function objects(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object).filter(entry => entry !== null) : []
}
function string(value: unknown): string { return typeof value === 'string' ? value : '' }
/** Masked, without the computer server's name, and only then at most `limit` long; a cut ends in `…`. */
function clip(state: AcpProtocolState, value: string, limit: number): string {
  const text = withoutComputerServer(state, mask(value))
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}
function item(events: AcpProtocolEvent[], value: ChatItem): void { events.push({ type: 'item', item: mask(value) }) }
function nextItemId({ state }: Reduction, kind: string): string { return `${state.namespace}${kind}:${++state.sequence}` }
function errorItem(context: Reduction, message: string): void {
  item(context.events, { kind: 'error', id: nextItemId(context, 'error'), at: context.at, message })
}
function request(state: AcpProtocolState, method: string, params: JsonObject): string {
  const id = state.nextId++
  state.sent.set(id, { method })
  return JSON.stringify({ jsonrpc: '2.0', id, method, params })
}
function notification(method: string, params: JsonObject): string { return JSON.stringify({ jsonrpc: '2.0', method, params }) }
/** Text that may end in the start of a token is held back until the token is whole, so a split credential never leaks. */
function safeEnd(text: string): number {
  return /(?:at_\S*|ka_\S*|dmg_\S*|at?|ka?|dm?g?)$/i.exec(text)?.index ?? text.length
}
/** What stands for the live computer server's name in everything shown or stored. */
const COMPUTER_SERVER_SHOWN = 'dm_computer'
/** `value` without the name of this launch's computer server, which only main and agy may know; agy's model can repeat it anywhere. */
export function withoutComputerServer<T>({ session }: AcpProtocolState, value: T): T {
  const name = session?.computerServer
  if (name === undefined) return value
  const text = JSON.stringify(value)
  return text.includes(name) ? JSON.parse(text.replaceAll(name, COMPUTER_SERVER_SHOWN)) as T : value
}
function summaryValue(state: AcpProtocolState, key: string, value: unknown): JsonObject[string] {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return clip(state, text, key === 'path' || key === 'cwd' ? 4096 : 1000)
}
function summaryInput(state: AcpProtocolState, input: JsonObject): Tool['input'] {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, summaryValue(state, key, value)])) as Tool['input']
}

// ---- Streams -------------------------------------------------------------------------------------------------

function flush({ events }: Reduction, id: string, stream: Stream, final: boolean): void {
  const held = stream.text.slice(stream.emitted)
  // `offloadSafeEnd` holds back the last word, so the computer server's name split over two chunks is whole when it is removed.
  const end = final ? held.length : offloadSafeEnd(held.slice(0, safeEnd(held)))
  stream.emitted += end
  const text = withoutOffload(held.slice(0, end))
  if (text) events.push({ type: 'delta', itemId: id, kind: stream.kind, text: mask(text) })
}
/** Closes a stream: a reply is stored whole, thinking just ends. */
function closeStream(context: Reduction, id: string): void {
  const stream = context.state.streams.get(id)!
  context.state.streams.delete(id)
  flush(context, id, stream, true)
  if (stream.kind === 'thinking') { context.events.push({ type: 'stream_end', itemId: id }); return }
  const text = withoutOffload(stream.text)
  if (text) item(context.events, { kind: 'assistant_text', id, at: context.at, text })
}
function closeStreams(context: Reduction): void {
  for (const id of Array.from(context.state.streams.keys())) closeStream(context, id)
  context.state.open = { text: null, thinking: null }
}
/** A chunk of the reply or of its thinking; switching kind closes the other stream so items keep their order. */
function chunk(context: Reduction, kind: Stream['kind'], text: string): void {
  const { state } = context
  if (!text) { state.skipped++; return }
  const other = kind === 'text' ? 'thinking' : 'text'
  const otherId = state.open[other]
  if (otherId) { closeStream(context, otherId); state.open[other] = null }
  const id = state.open[kind] ?? nextItemId(context, kind === 'text' ? 'assistant' : 'thinking')
  state.open[kind] = id
  const stream = state.streams.get(id) ?? { kind, text: '', emitted: 0 }
  stream.text += text
  state.streams.set(id, stream)
  flush(context, id, stream, false)
}

// ---- Tools ---------------------------------------------------------------------------------------------------

/** Text blocks of a tool call's content; image blocks become blobs and diffs go to the item input. */
function contentBlocks(call: JsonObject): JsonObject[] {
  return objects(call.content).map(entry => entry.type === 'content' ? object(entry.content) ?? {} : entry)
}
function outputText(call: JsonObject): string {
  return contentBlocks(call).filter(block => block.type === 'text').map(block => withoutOffload(string(block.text))).filter(Boolean).join('\n')
}
function imageBlocks(call: JsonObject): { mime: unknown; data: unknown }[] {
  return contentBlocks(call).filter(block => block.type === 'image').map(block => ({ mime: block.mimeType, data: block.data }))
}
function diffs(call: JsonObject): { path: string; old_string: string; new_string: string }[] {
  return objects(call.content).filter(entry => entry.type === 'diff')
    .map(entry => ({ path: string(entry.path), old_string: string(entry.oldText), new_string: string(entry.newText) }))
}
const BRIDGE_SERVER = 'darkmechanicus'
/**
 * An MCP call as agy sends it: an `execute` call titled `MCP Tool <tool>` whose input is `{ServerName, ToolName, Arguments}`.
 * `whole` is those three alone, so neither an argument nor a further field reads as a command.
 */
function mcpCall(raw: JsonObject): { server: string; tool: string; input: JsonObject; whole: JsonObject } | null {
  const server = string(raw.ServerName), tool = string(raw.ToolName) || 'unnamed tool'
  return server ? { server, tool, input: object(raw.Arguments) ?? {}, whole: { ServerName: server, ToolName: tool, Arguments: raw.Arguments ?? {} } } : null
}
function diffShape(changed: ReturnType<typeof diffs>): { name: string; input: JsonObject } {
  const [first, ...rest] = changed
  return { name: first.old_string === '' ? 'write' : 'edit', input: { ...first, ...(rest.length ? { files: changed.map(entry => entry.path) } : {}) } }
}
function plainShape(call: JsonObject, raw: JsonObject): { name: string; input: JsonObject } {
  const kind = string(call.kind), title = string(call.title)
  const name = kind && kind !== 'other' ? kind : string(call.name) || title || 'tool'
  const fallback = title ? { title } : {}
  return { name, input: Object.keys(raw).length ? raw : fallback }
}
/**
 * The tool card of a read names an offloaded image by its file alone. Only the card: an approval shows the call as agy
 * sent it.
 */
function shownCall(call: JsonObject): JsonObject {
  const raw = object(call.rawInput) ?? {}
  if (call.kind !== 'read' || Object.keys(raw).some(key => /^command/i.test(key))) return call
  const short = (value: unknown) => typeof value === 'string' ? offloadedFileName(value) : value
  return { ...call, title: short(call.title), rawInput: Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, short(value)])) }
}
/**
 * The card's name and input: a call to the bridge or to this launch's own computer server is its bare tool, a command is
 * `shell`, a diff is an `edit` (or a `write` for a new file) the Changes card reads. Another server's call is
 * `<server>.<tool>` and shown whole, so none of its arguments reads as a command.
 */
function toolShape(call: JsonObject, { session }: AcpProtocolState): { name: string; input: JsonObject } {
  const raw = object(call.rawInput) ?? {}, changed = diffs(call)
  if (changed.length) return diffShape(changed)
  if (call.name === SUBAGENT_TOOL) return { name: SUBAGENT_TOOL, input: raw }
  const mcp = mcpCall(raw)
  if (mcp) return mcp.server === BRIDGE_SERVER || mcp.server === session?.computerServer ? { name: mcp.tool, input: mcp.input } : { name: `${mcp.server}.${mcp.tool}`, input: mcp.whole }
  if (string(call.kind) !== 'execute') return plainShape(call, raw)
  return shellShape(call, raw)
}
function shellShape(call: JsonObject, raw: JsonObject): { name: string; input: JsonObject } {
  const cwd = raw.cwd ?? raw.Cwd, command = string(raw.CommandLine) || string(raw.command) || string(call.title)
  return { name: 'shell', input: { command, ...(cwd ? { cwd } : {}), ...(raw.BypassSandbox ? { BypassSandbox: raw.BypassSandbox } : {}) } }
}
interface ApprovalShape { kind: ApprovalRequest['kind']; name: string; input: JsonObject; text: string; outsideSandbox: boolean }
/**
 * An MCP call names its server, the bridge's too, since a configured server can hold that name; only this launch's own
 * computer server goes unnamed. The arguments stay below `Arguments`, so none of them reads as the command.
 */
function mcpApproval(raw: JsonObject, mcp: NonNullable<ReturnType<typeof mcpCall>>, own: boolean): ApprovalShape {
  const { ServerName: _call, ...input } = mcp.whole, { ServerName: _raw, ...fields } = raw
  const shown = own ? { name: mcp.tool, input, text: fieldLines(fields) } : { name: `${mcp.server}.${mcp.tool}`, input: mcp.whole, text: fieldLines(raw) }
  return { kind: 'mcp', outsideSandbox: false, ...shown }
}
/** The input of a call to approve. One that is no object names no field, but the person still reads it. */
function askedInput({ rawInput }: JsonObject): JsonObject {
  return object(rawInput) ?? (rawInput === undefined || rawInput === null ? {} : { rawInput })
}
/** Whether the input itself says what the call does; one that names no command, or that is missing or no object, leaves that to the title. */
function inputTells(call: JsonObject, name: string): boolean {
  const raw = object(call.rawInput) ?? {}
  return name === 'shell' ? Boolean(string(raw.CommandLine) || string(raw.command)) : Object.keys(raw).length > 0
}
/** What an approval shows: the tool, its input, and as `text` every field agy sent. */
function approvalShape(call: JsonObject, state: AcpProtocolState): ApprovalShape {
  const raw = askedInput(call), mcp = mcpCall(raw)
  if (mcp) return mcpApproval(raw, mcp, mcp.server === state.session?.computerServer)
  const { name, input } = toolShape(call, state), asked = category(call, name)
  const fields = inputTells(call, name) ? [raw] : [{ title: string(call.title) || name }, raw]
  return { kind: asked === 'other' ? 'tool' : asked, name, input: { ...raw, ...input }, text: [...fields, ...diffs(call)].map(fieldLines).filter(Boolean).join('\n'),
    outsideSandbox: name === 'shell' && Boolean(raw.BypassSandbox) }
}
function liftImages(context: Reduction, id: string, status: Tool['status'], merged: JsonObject): ReturnType<typeof liftToolImages> {
  const { state } = context
  if (status === 'running') return { blobs: [], notes: [] }
  const images = liftToolImages(`${state.namespace}tool:${id}`, imageBlocks(merged))
  if (!state.imagesLifted.has(id)) { state.imagesLifted.add(id); context.blobs.push(...images.blobs) }
  return images
}
function toolCall(context: Reduction, update: JsonObject, created: boolean): void {
  const { state } = context, id = string(update.toolCallId)
  if (!id) { state.skipped++; return }
  if (created) closeStreams(context)
  const merged = mask({ ...state.tools.get(id), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) })
  state.tools.set(id, merged)
  const status = TOOL_STATUS[string(merged.status)] ?? 'running'
  // Before any cut, so none leaves part of the computer server's name.
  const { output, name, input } = withoutComputerServer(state, { output: outputText(merged), ...toolShape(shownCall(merged), state) })
  const images = liftImages(context, id, status, merged)
  const summary = [output.slice(0, OUTPUT_KEEP), ...images.notes].filter(Boolean).join('\n')
  const previous = state.toolItems.get(id)
  const next: Tool = { kind: 'tool_call', id: `${state.namespace}tool:${id}`, at: previous?.at ?? context.at, name, status,
    input: summaryInput(state, input), resultSummary: summary ? clip(state, summary, OUTPUT_LIMIT) : null }
  state.toolItems.set(id, mask(next))
  item(context.events, next)
  if (name === SUBAGENT_TOOL) subagent(context, { toolId: id, parentItemId: next.id, input: object(merged.rawInput) ?? {}, raw: object(update.rawInput), status })
}
/** A turn that ended without finishing leaves no tool call and no subagent running. */
function cancelRunningTools(context: Reduction): void {
  for (const [id, tool] of context.state.toolItems) {
    if (tool.status !== 'running') continue
    const next: Tool = { ...tool, status: 'cancelled' }
    context.state.toolItems.set(id, next)
    item(context.events, next)
  }
  endThreads(context, 'failed')
}

// ---- Native subagents (D2) -----------------------------------------------------------------------------------

const SUBAGENT_TOOL = 'invoke_subagent'
function subagentLabel(state: AcpProtocolState, input: JsonObject): string {
  const candidates = [input.Role, input.Prompt].map(value =>
    [...withoutComputerServer(state, mask(withoutOffload(string(value))))].filter(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127).join('').trim())
  return (candidates.find(value => value.length > 0) ?? 'Subagent').slice(0, 120)
}
/** `raw` is the update's unmasked input: a claim is read from it, since the stored copy has its tokens masked. */
interface Spawn { toolId: string; parentItemId: string; input: JsonObject; raw: JsonObject | null; status: Tool['status'] }
/**
 * The thread of a spawned agent. Its call completes as soon as the agent has started, and no recorded frame says when the
 * agent ends: that it works until the turn ends (`endThreads`) is an inference. A prompt with zero or two tokens claims nothing.
 */
function subagent(context: Reduction, { toolId, parentItemId, input, raw, status }: Spawn): void {
  const { state } = context, id = `${state.namespace}thread:${toolId}`, label = subagentLabel(state, input)
  const previous = state.threads.get(id) ?? { at: context.at, label: null, state: 'running' as const }
  const next: Thread = { kind: 'thread', id, at: previous.at, parentItemId, label, state: status === 'running' || status === 'completed' ? previous.state : 'failed' }
  if (previous.state !== next.state || previous.label !== label) {
    state.threads.set(id, next)
    item(context.events, next)
  }
  const claim = state.claimed.has(id) ? null : threadClaim(id, string(raw?.Prompt))
  if (claim) {
    state.claimed.add(id)
    context.internalEvents.push(claim)
  }
}
/** Every end of a turn ends its subagents' threads. */
function endThreads(context: Reduction, ended: 'done' | 'failed'): void {
  for (const [id, thread] of context.state.threads) {
    if (thread.state !== 'running') continue
    const next: Thread = { ...thread, state: ended }
    context.state.threads.set(id, next)
    item(context.events, next)
  }
}

// ---- Plans, models and modes ---------------------------------------------------------------------------------

const PLAN_STATUS: Record<string, AgentTodoPhase['tasks'][number]['status']> = { pending: 'pending', in_progress: 'in_progress', completed: 'completed' }
function plan(context: Reduction, update: JsonObject): void {
  const tasks = objects(update.entries).filter(entry => string(entry.content).trim()).slice(0, 100)
    .map(entry => ({ id: null, content: clip(context.state, withoutOffload(string(entry.content)), 500), status: PLAN_STATUS[string(entry.status)] ?? 'pending' }))
  context.events.push({ type: 'todos', threadId: null, phases: [{ name: '', tasks }] })
}
/** The `configOptions` of a session result or `config_option_update`: each one present replaces what the state knew. */
function applyConfig(state: AcpProtocolState, configOptions: unknown): void {
  const options = objects(configOptions)
  const find = (id: string) => options.find(option => option.id === id)
  const model = find('model'), level = find('thought_level'), mode = find('mode')
  if (model) {
    state.model = string(model.currentValue) || state.model
    state.catalog = antigravityModelOptions({ models: { availableModels: state.availableModels.map(modelId => ({ modelId })) }, configOptions: options })
  }
  if (level) {
    const parsed = thinkingLevelSchema.safeParse(level.currentValue)
    state.thinking = parsed.success ? parsed.data : null
  }
  if (mode && string(mode.currentValue)) state.mode = string(mode.currentValue)
  const entry = state.catalog.find(option => option.id === state.model)
  if (entry && state.thinking && !entry.efforts.includes(state.thinking)) state.thinking = null
}

// ---- Notifications -------------------------------------------------------------------------------------------

const textChunk = (kind: Stream['kind']) => (context: Reduction, update: JsonObject): void => {
  const content = object(update.content)
  chunk(context, kind, content?.type === 'text' ? string(content.text) : '')
}
const UPDATES: Record<string, (context: Reduction, update: JsonObject) => void> = {
  agent_message_chunk: textChunk('text'),
  agent_thought_chunk: textChunk('thinking'),
  tool_call: (context, update) => toolCall(context, update, true),
  tool_call_update: (context, update) => toolCall(context, update, false),
  plan,
  config_option_update: ({ state }, update) => applyConfig(state, update.configOptions),
  current_mode_update: ({ state }, update) => { state.mode = string(update.currentModeId) || state.mode }
}
function sessionUpdate(context: Reduction, params: JsonObject): void {
  const { state } = context, update = object(params.update), foreign = string(params.sessionId) && string(params.sessionId) !== state.sessionId
  const handler = update ? UPDATES[string(update.sessionUpdate)] : undefined
  if (!update || !handler || (state.sessionId && foreign)) { state.skipped++; return }
  handler(context, update)
}

// ---- Server requests -----------------------------------------------------------------------------------------

function reply(id: RequestId, result: JsonObject): string { return JSON.stringify({ jsonrpc: '2.0', id, result }) }
function pendingEvent({ state, events }: Reduction): void {
  events.push({ type: 'pending', prompt: mask([...state.pending.values()].at(-1)?.prompt ?? null) })
}
/** A turn that ended, or a chat that signed out, leaves nothing for agy to hear: the held requests are dropped. */
function dropPending(context: Reduction): void {
  if (!context.state.pending.size) return
  context.state.pending.clear()
  pendingEvent(context)
}
interface Shown { category: ApprovalCategory; tool: string; input?: JsonObject }
function hold(context: Reduction, held: HeldPrompt, { category, tool, input }: Shown): void {
  const { prompt } = held
  if (context.state.pending.has(prompt.id)) return
  // The person reads what was said so far, held-back text too, before answering.
  closeStreams(context)
  context.state.pending.set(prompt.id, { ...held, prompt: mask(prompt) })
  item(context.events, { kind: 'approval_request', id: `approval:${prompt.id}`, at: context.at, requestId: prompt.id, category, tool, summary: prompt.title,
    ...(input ? { input: input as Tool['input'] } : {}), ...(prompt.kind === 'question' ? { question: true } : {}) })
  pendingEvent(context)
}
/**
 * The call id of a subagent's own call: `<uuid>:call_<n>`. No recorded frame ties that uuid to a spawned thread, so such a
 * request names nobody: not the thread, and not the chat itself.
 */
const SUBAGENT_CALL = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}:/i
function promptBase(context: Reduction, id: RequestId, toolCallId: string) {
  return { id: `${context.state.namespace}request:${String(id)}`, detail: '', threadId: null, callsign: null,
    attributed: context.state.tools.has(toolCallId) && !SUBAGENT_CALL.test(toolCallId), arbitration: { state: 'off' as const, reason: null } }
}
function category(call: JsonObject, name: string): ApprovalCategory {
  if (mcpCall(object(call.rawInput) ?? {})) return 'other'
  if (name === 'shell') return 'command'
  return name === 'edit' || name === 'write' || ['edit', 'delete', 'move'].includes(string(call.kind)) ? 'file_edit' : 'other'
}
/** `session/request_permission` (D6): held until answered. Without an allow-once option nothing could be allowed: refused. */
function permissionRequest(context: Reduction, id: RequestId, params: JsonObject): void {
  const call = object(params.toolCall) ?? {}, offered = objects(params.options)
  const pick = (...kinds: string[]) => offered.filter(option => kinds.includes(string(option.kind))).map(option => string(option.optionId)).find(Boolean)
  const choices: HeldPrompt['choices'] = { allow_once: pick('allow_once'), allow_chat: pick('allow_always'), deny: pick('reject_once', 'reject_always') }
  if (!choices.allow_once) { unsupported(context, id, 'session/request_permission'); return }
  const { kind, name, input, text, outsideSandbox } = withoutComputerServer(context.state, approvalShape(call, context.state)), shown = summaryInput(context.state, input)
  const options: Extract<PendingPrompt, { kind: 'approval' }>['options'] = [{ id: 'allow_once', label: 'Allow' },
    ...(choices.allow_chat ? [{ id: 'allow_chat' as const, label: 'Allow for this chat' }] : []), { id: 'deny', label: 'Deny' }]
  const prompt: PendingPrompt = { ...promptBase(context, id, string(call.toolCallId)), kind: 'approval', title: clip(context.state, string(call.title) || name, 200),
    request: approvalRequest(kind, text, outsideSandbox), tool: { name, input: shown }, options }
  hold(context, { requestId: id, prompt, choices, fields: [], rawInput: call.rawInput }, { category: category(call, name), tool: name, input: shown })
}

// ---- Questions (D1) ------------------------------------------------------------------------------------------

/** The enum of a field (or of an array field's items): wire values and the labels shown. */
function enumChoices(property: JsonObject): { values: string[]; labels: string[] } {
  const source = property.type === 'array' ? object(property.items) ?? {} : property
  const named = [...objects(source.oneOf), ...objects(source.anyOf)].filter(entry => typeof entry.const === 'string')
  if (named.length) return { values: named.map(entry => string(entry.const)), labels: named.map(entry => string(entry.title) || string(entry.const)) }
  const values = (Array.isArray(source.enum) ? source.enum : []).filter((value): value is string => typeof value === 'string')
  const names: unknown[] = Array.isArray(source.enumNames) ? source.enumNames : []
  return { values, labels: values.map((value, index) => string(names[index]) || value) }
}
const SCALARS: Record<string, QuestionField['type']> = { string: 'string', number: 'number', integer: 'number' }
function questionField(key: string, raw: unknown, required: boolean): QuestionField | null {
  const property = object(raw) ?? {}, type = string(property.type), title = string(property.title) || key
  if (type === 'boolean') return { key, title, type, values: ['true', 'false'], labels: ['Yes', 'No'], text: 'none', required }
  const { values, labels } = enumChoices(property)
  if (type === 'array') return values.length ? { key, title, type, values, labels, text: 'none', required } : null
  const scalar = SCALARS[type]
  return scalar ? { key, title, type: scalar, values, labels, text: values.length ? 'none' : 'only', required } : null
}
function formOptions(state: AcpProtocolState, field: QuestionField): { id: string; label: string }[] {
  return field.values.map((_, index) => ({ id: `option_${index}`, label: clip(state, field.labels[index], 500) }))
}
function elicitationPrompt(context: Reduction, id: RequestId, params: JsonObject, fields: QuestionField[]): PendingPrompt | null {
  const { state } = context, message = clip(state, string(params.message), 200)
  const base = { ...promptBase(context, id, string(params.toolCallId)), kind: 'question' as const }
  const [only] = fields
  const prompt = fields.length === 1
    ? { ...base, title: message || clip(state, only.title, 200), options: [...formOptions(state, only), ...(only.text === 'none' ? [] : [{ id: 'text', label: only.values.length ? 'Other' : 'Answer' }])],
      ...(only.type === 'array' ? { multi: true } : {}) }
    : { ...base, title: message || `Answer ${fields.length} questions`, options: [], form: { fields: fields.map((field, index) => ({
      id: `field_${index}`, title: clip(state, field.title, 2000), multi: field.type === 'array', options: formOptions(state, field), text: field.text, required: field.required })) } }
  const parsed = pendingPromptSchema.safeParse(prompt)
  return parsed.success ? parsed.data : null
}
/** `elicitation/create` in form mode (only declared in `initialize`): one question or a form, answered `{action: 'accept', content}`. */
function elicitationRequest(context: Reduction, id: RequestId, params: JsonObject): void {
  const schema = object(params.requestedSchema) ?? {}, properties = Object.entries(object(schema.properties) ?? {})
  const required = Array.isArray(schema.required) ? schema.required : []
  const fields = properties.map(([key, property]) => questionField(key, property, required.includes(key)))
  const known = fields.filter(field => field !== null)
  const prompt = params.mode === 'form' && known.length && known.length === fields.length ? elicitationPrompt(context, id, params, known) : null
  if (!prompt) { unsupported(context, id, 'elicitation/create'); return }
  hold(context, { requestId: id, prompt, choices: {}, fields: known }, { category: 'other', tool: 'ask_question' })
}
/** The wire values behind option ids; null when one is not an option of the field. */
function chosenValues(field: QuestionField, optionIds: string[]): string[] | null {
  const chosen = optionIds.filter(option => option !== 'text').map(id => /^option_\d+$/.test(id) ? field.values[Number(id.slice('option_'.length))] : undefined)
  return chosen.every(value => value !== undefined) ? chosen : null
}
function convertValue(field: QuestionField, chosen: string[], custom: string | undefined): string | number | boolean | string[] | null {
  if (field.type === 'array') return chosen
  if (field.type === 'boolean') return chosen[0] === 'true'
  if (field.type === 'number') return custom !== undefined && Number.isFinite(Number(custom)) ? Number(custom) : null
  return custom ?? chosen[0]
}
/** Free text the field cannot take, or the text option chosen with nothing typed. */
function badFreeText(field: QuestionField, optionIds: string[], custom: string | undefined): boolean {
  return custom === undefined ? optionIds.includes('text') : field.text === 'none'
}
/** One field's value from the chosen options and free text; undefined leaves an optional field out, null is an answer the field cannot take. */
function fieldValue(field: QuestionField, optionIds: string[], text: string | undefined): string | number | boolean | string[] | null | undefined {
  const chosen = chosenValues(field, optionIds), custom = text?.trim() ? text : undefined
  if (!chosen || badFreeText(field, optionIds, custom) || (field.type !== 'array' && chosen.length > 1)) return null
  if (!chosen.length && custom === undefined) return field.required ? null : undefined
  return convertValue(field, chosen, custom)
}
function answerContent(held: HeldPrompt, command: Extract<AcpCommand, { type: 'answer' }>): JsonObject | null {
  const form = held.prompt.kind === 'question' && held.prompt.form
  let values: (ReturnType<typeof fieldValue>)[]
  if (!form) {
    if ('fields' in command) return null
    const ids = 'optionId' in command ? [command.optionId] : command.optionIds
    if (!ids.every(id => held.prompt.options.some(option => option.id === id))) return null
    values = [fieldValue(held.fields[0], ids, command.text)]
  } else {
    if (!('fields' in command) || command.fields.some(entry => !held.fields.some((_, index) => entry.fieldId === `field_${index}`))) return null
    values = held.fields.map((field, index) => {
      const entry = command.fields.find(candidate => candidate.fieldId === `field_${index}`)
      return fieldValue(field, entry?.optionIds ?? [], entry?.text)
    })
  }
  if (values.includes(null)) return null
  return Object.fromEntries(held.fields.flatMap((field, index) => values[index] === undefined ? [] : [[field.key, values[index]]]))
}
/** The answer as the person chose it: an option by its label, whatever value agy gave it. */
function answerText(fields: QuestionField[], content: JsonObject): string {
  return fields.filter(field => field.key in content).map(({ key, type, values, labels }) => {
    const label = (value: unknown) => type === 'boolean' ? String(value) : labels[values.indexOf(String(value))] ?? String(value)
    const value = content[key]
    return Array.isArray(value) ? value.map(label).join(', ') : label(value)
  }).join('\n')
}

/** Anything the translator does not handle is refused so no turn hangs and nothing is approved by default. */
function unsupported(context: Reduction, id: RequestId, method: string): void {
  context.lines.push(JSON.stringify({ jsonrpc: '2.0', id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${mask(method)}` } }))
  errorItem(context, ACP_UNSUPPORTED_REQUEST)
}

// ---- Responses -----------------------------------------------------------------------------------------------

function sessionParams(state: AcpProtocolState, resume: boolean): JsonObject {
  const session = state.session!
  return { ...(resume ? { sessionId: session.sessionId } : {}), cwd: session.cwd, mcpServers: session.mcpServers,
    ...(session.systemPromptAppend === null ? {} : { _meta: { antigravity: { systemPrompt: { append: session.systemPromptAppend } } } }) }
}
function sessionRequest(state: AcpProtocolState, resume: boolean): string {
  return request(state, resume ? 'session/resume' : 'session/new', sessionParams(state, resume))
}
function promptBlocks(text: string, images: TurnImage[] = []): JsonObject[] {
  return [...(text ? [{ type: 'text', text }] : []), ...images.map(image => ({ type: 'image', mimeType: image.mime, data: image.base64 }))]
}
function startTurn(context: Reduction, input: JsonObject[]): void {
  const { state } = context
  state.turnActive = true
  context.events.push({ type: 'status', status: 'busy' })
  context.lines.push(request(state, 'session/prompt', { sessionId: state.sessionId, prompt: input }))
}
/** After a turn ends (or cannot start), the next queued prompt starts, or the chat goes idle. */
function nextTurn(context: Reduction): void {
  const { state } = context
  const input = state.queue.shift()
  if (input) { startTurn(context, input); context.events.push({ type: 'queued', count: state.queue.length }); return }
  context.events.push({ type: 'status', status: 'idle' })
}
function signedOut(context: Reduction, message: string): void {
  const { state } = context
  const cutShort = state.turnActive
  Object.assign(state, { turnActive: false })
  closeStreams(context)
  cancelRunningTools(context)
  dropPending(context)
  if (state.agent) item(context.events, { kind: 'auth_required', id: nextItemId(context, 'auth'), at: context.at, agent: state.agent, message: clip(state, message, 2048), cutShort })
  context.events.push({ type: 'status', status: 'signed_out', detail: clip(state, message, 2048) })
}
function failStart(context: Reduction, message: string): void {
  errorItem(context, message)
  context.events.push({ type: 'status', status: 'failed', detail: clip(context.state, message, 2048) })
}
function sessionReady(context: Reduction, result: JsonObject): void {
  const { state } = context
  state.sessionId = string(result.sessionId) || state.sessionId || state.session?.sessionId || null
  if (!state.sessionId) { failStart(context, 'Antigravity did not return a session id.'); return }
  const models = object(result.models), modes = object(result.modes)
  state.availableModels = objects(models?.availableModels).map(model => string(model.modelId)).filter(Boolean)
  state.modes = objects(modes?.availableModes).map(mode => string(mode.id)).filter(Boolean)
  state.mode = string(modes?.currentModeId) || state.mode
  applyConfig(state, result.configOptions)
  state.ready = true
  nextTurn(context)
}
function promptDone(context: Reduction, result: JsonObject): void {
  const { state } = context, reason = string(result.stopReason)
  state.turnActive = false
  closeStreams(context)
  dropPending(context)
  if (reason === 'cancelled') {
    cancelRunningTools(context)
    item(context.events, { kind: 'turn_stopped', id: nextItemId(context, 'stopped'), at: context.at })
  } else {
    endThreads(context, reason === 'end_turn' ? 'done' : 'failed')
    if (STOP_REASON_ERRORS[reason]) errorItem(context, STOP_REASON_ERRORS[reason])
  }
  nextTurn(context)
}
function requestFailed(context: Reduction, method: string, error: JsonObject): void {
  const { state } = context, message = clip(state, withoutOffload(string(error.message)) || 'Antigravity reported an error.', 2048)
  if (error.code === AUTH_REQUIRED) { signedOut(context, message); return }
  if (method === 'session/resume' && error.code === -32603 && message.startsWith(MISSING_SESSION)) {
    item(context.events, { kind: 'context_reset', id: nextItemId(context, 'context_reset'), at: context.at, reason: 'session_lost', message: ACP_SESSION_LOST_MESSAGE })
    state.session = { ...state.session!, sessionId: null }
    context.lines.push(sessionRequest(state, false))
  } else if (method === 'session/set_model' || method === 'session/set_mode') errorItem(context, message)
  else if (method !== 'session/prompt') failStart(context, message)
  else {
    errorItem(context, message)
    state.turnActive = false
    closeStreams(context)
    cancelRunningTools(context)
    dropPending(context)
    nextTurn(context)
  }
}
function response(context: Reduction, frame: JsonObject): void {
  const { state } = context, id = frame.id as RequestId
  const sent = typeof id === 'number' ? state.sent.get(id) : undefined
  if (!sent) { state.skipped++; return }
  state.sent.delete(id as number)
  const error = object(frame.error), result = object(frame.result) ?? {}
  if (error) requestFailed(context, sent.method, error)
  else if (sent.method === 'initialize') context.lines.push(sessionRequest(state, state.session?.sessionId != null))
  else if (sent.method === 'session/new' || sent.method === 'session/resume') sessionReady(context, result)
  else if (sent.method === 'session/prompt') promptDone(context, result)
  else Object.assign(state, sent.apply)
}
function serverRequest(context: Reduction, id: RequestId, method: string, params: JsonObject): void {
  if (method === 'session/request_permission') permissionRequest(context, id, params)
  else if (method === 'elicitation/create') elicitationRequest(context, id, params)
  else unsupported(context, id, method)
}
function dispatch(context: Reduction, frame: JsonObject): void {
  const method = string(frame.method), isId = typeof frame.id === 'number' || typeof frame.id === 'string'
  if (method && isId) serverRequest(context, frame.id as RequestId, method, object(frame.params) ?? {})
  else if (method === 'session/update') sessionUpdate(context, object(frame.params) ?? {})
  else if (isId && !method) response(context, frame)
  else context.state.skipped++
}

/** What the caller gets: the events masked, without the live computer server's name. */
function translated(context: Reduction): AcpTranslation {
  return { ...context, events: withoutComputerServer(context.state, mask(context.events)) }
}

/** Translate one stdout line. An unknown notification or malformed line is skipped without throwing. */
export function translateAcpLine(line: string, previous: AcpProtocolState, at: string): AcpTranslation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], internalEvents: [], blobs: [], at }
  let frame: JsonObject | null
  try { frame = object(JSON.parse(line)) } catch { frame = null }
  if (frame) dispatch(context, frame)
  else context.state.skipped++
  return translated(context)
}

/** The process ended: nothing it was running goes on, so its open tool calls and subagent threads end. */
export function acpProcessEnded(previous: AcpProtocolState, at: string): AcpTranslation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], internalEvents: [], blobs: [], at }
  cancelRunningTools(context)
  return translated(context)
}

/**
 * Call once per process. Writes `initialize`; its response writes `session/new`, or `session/resume` for a stored
 * session id. The chat is ready only after that response.
 */
export function acpInitLines(previous: AcpProtocolState, start: AcpStart): AcpTranslation {
  const state = structuredClone(previous)
  if (state.sent.size || state.ready) return { state, events: [], lines: [], internalEvents: [], blobs: [] }
  state.session = { ...start.session }
  state.agent = start.agent
  const line = request(state, 'initialize', { protocolVersion: 1,
    clientInfo: { name: 'Dark Mechanicus', version: start.clientVersion },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } } })
  return { state, events: [{ type: 'status', status: 'starting' }], lines: [line], internalEvents: [], blobs: [] }
}

function encodeAnswer(context: Reduction, command: Extract<AcpCommand, { type: 'answer' }>): void {
  const { state, events, at } = context, held = state.pending.get(command.promptId)
  if (!held) return
  let result: JsonObject, decision: Decision = 'allow_once'
  if (held.prompt.kind === 'approval') {
    if (!('optionId' in command) || !held.prompt.options.some(option => option.id === command.optionId)) return
    decision = command.optionId as Decision
    const optionId = held.choices[decision]
    // A deny agy offered no reject option for can only be a cancellation.
    result = { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } }
  } else {
    const content = answerContent(held, command)
    if (!content) return
    item(events, { kind: 'user_message', id: `answer:${command.promptId}`, at, text: answerText(held.fields, content) })
    result = { action: 'accept', content }
  }
  state.pending.delete(command.promptId)
  item(events, { kind: 'approval_decision', id: `decision:${command.promptId}`, at, requestId: command.promptId, decision, decidedBy: 'person' })
  pendingEvent(context)
  context.lines.push(reply(held.requestId, result))
}
/** Stop answers every held request as cancelled. */
function cancelHeld(context: Reduction): void {
  const { state, at } = context
  if (!state.pending.size) return
  for (const [promptId, held] of state.pending) {
    context.lines.push(reply(held.requestId, held.prompt.kind === 'approval' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' }))
    item(context.events, { kind: 'approval_decision', id: `decision:${promptId}`, at, requestId: promptId, decision: 'cancelled', decidedBy: 'person' })
  }
  state.pending.clear()
  pendingEvent(context)
}
/** The effort to send: the asked one if the model has it, else the current level, else medium, else its first; null for an effort it lacks. */
function effortFor(entry: ChatModelOption, asked: string | undefined, current: ThinkingLevel | null): string | undefined | null {
  if (asked !== undefined) return entry.efforts.includes(asked) ? asked : null
  if (!entry.efforts.length) return undefined
  return current && entry.efforts.includes(current) ? current : entry.efforts.includes('medium') ? 'medium' : entry.efforts[0]
}
/** The wire id is rebuilt from the catalog model and its effort; a model or effort the catalog does not list sends nothing. */
function setModel(context: Reduction, command: Extract<AcpCommand, { type: 'set_model' }>): void {
  const { state } = context, entry = state.catalog.find(option => option.id === command.modelId)
  if (!state.sessionId || (state.catalog.length && !entry)) return
  const effort = entry ? effortFor(entry, command.effort, state.thinking) : command.effort
  if (effort === null) return
  const level = thinkingLevelSchema.safeParse(effort)
  const apply = { model: command.modelId, thinking: level.success ? level.data : null }
  const id = context.state.nextId
  context.lines.push(request(state, 'session/set_model', { sessionId: state.sessionId, modelId: antigravityModelId(command.modelId, effort) }))
  state.sent.set(id, { method: 'session/set_model', apply })
}
function setMode(context: Reduction, modeId: string): void {
  const { state } = context
  if (!state.sessionId || (state.modes.length && !state.modes.includes(modeId))) return
  const id = state.nextId
  context.lines.push(request(state, 'session/set_mode', { sessionId: state.sessionId, modeId }))
  state.sent.set(id, { method: 'session/set_mode', apply: { mode: modeId } })
}

/** Main-to-agy wire lines only. With no running turn, Stop sends nothing. */
export function encodeAcpCommand(command: AcpCommand, previous: AcpProtocolState, at: string): AcpTranslation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], internalEvents: [], blobs: [], at }
  const { state } = context
  if (command.type === 'send') {
    const input = promptBlocks(command.text, command.images)
    if (!input.length) return { ...context, events: [] }
    if (state.ready && !state.turnActive) startTurn(context, input)
    else {
      state.queue.push(input)
      context.events.push({ type: 'queued', count: state.queue.length })
    }
  } else if (command.type === 'answer') encodeAnswer(context, command)
  else if (command.type === 'set_model') setModel(context, command)
  else if (command.type === 'set_mode') setMode(context, command.modeId)
  else {
    cancelHeld(context)
    if (state.turnActive && state.sessionId) context.lines.push(notification('session/cancel', { sessionId: state.sessionId }))
  }
  return translated(context)
}
