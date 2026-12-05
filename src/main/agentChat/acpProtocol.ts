/**
 * Antigravity `agy acp`: the Agent Client Protocol v1 (docs/reports/antigravity-acp.md), newline-delimited JSON-RPC 2.0
 * both ways. A pure translator: no I/O, clocks or raw lines in events. Only `events` are safe for storage and IPC;
 * `lines` are stdin lines main writes at once; `blobs` are tool-result image bytes that travel beside the events.
 * Nothing is ever auto-approved: a request from agy this module does not handle is refused with -32601.
 * Approvals, questions, plans, models, modes and native subagents are not handled here (the next ticket's module work).
 */
import type { AgentChatEvent } from '../../shared/agents/agentChat'
import type { ChatItem } from '../../shared/agents/chat'
import type { AgentId } from '../../shared/desktop/api'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'
import { liftToolImages, type ToolResultBlob, type TurnImage } from './toolResultImages'
import type { ThreadClaimEvent } from './translatorEvents'

type Payload<T> = T extends unknown ? Omit<T, 'folder' | 'chatId'> : never
export type AcpProtocolEvent = Payload<AgentChatEvent>
type JsonObject = Record<string, unknown>
type RequestId = string | number
type Tool = Extract<ChatItem, { kind: 'tool_call' }>
type Stream = { kind: 'text' | 'thinking'; text: string; emitted: number }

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
}

/** Main-private state. */
export interface AcpProtocolState {
  namespace: string
  nextId: number
  /** Requests awaiting a response, by id. */
  sent: Map<number, { method: string }>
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
  sequence: number
  skipped: number
}

/** What a chat launch gives the init lines: DM's version, the agent id (for `auth_required`) and the session spec. */
export interface AcpStart { clientVersion: string; agent: AgentId; session: AcpSessionSpec }

export type AcpCommand =
  /** `images` are chat images already through DM intake. */
  | { type: 'send'; id: string; text: string; images?: TurnImage[] }
  | { type: 'interrupt' }

export type AcpTranslation = {
  state: AcpProtocolState
  events: AcpProtocolEvent[]
  lines: string[]
  /** Main-memory only; this module raises none yet. */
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
    sequence: 0, skipped: 0 }
}

function object(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : null
}
function objects(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object).filter(entry => entry !== null) : []
}
function string(value: unknown): string { return typeof value === 'string' ? value : '' }
function clip(value: string, limit: number): string { return mask(value).slice(0, limit) }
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
function summaryValue(key: string, value: unknown): JsonObject[string] {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return clip(text, key === 'path' || key === 'cwd' ? 4096 : 1000)
}
function summaryInput(input: JsonObject): Tool['input'] {
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, summaryValue(key, value)])) as Tool['input']
}

// ---- Streams -------------------------------------------------------------------------------------------------

function flush({ events }: Reduction, id: string, stream: Stream, final: boolean): void {
  const end = final ? stream.text.length : safeEnd(stream.text)
  if (end <= stream.emitted) return
  events.push({ type: 'delta', itemId: id, kind: stream.kind, text: mask(stream.text.slice(stream.emitted, end)) })
  stream.emitted = end
}
/** Closes a stream: a reply is stored whole, thinking just ends. */
function closeStream(context: Reduction, id: string): void {
  const stream = context.state.streams.get(id)!
  context.state.streams.delete(id)
  flush(context, id, stream, true)
  if (stream.kind === 'thinking') { context.events.push({ type: 'stream_end', itemId: id }); return }
  if (stream.text) item(context.events, { kind: 'assistant_text', id, at: context.at, text: stream.text })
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
  return contentBlocks(call).filter(block => block.type === 'text').map(block => string(block.text)).filter(Boolean).join('\n')
}
function imageBlocks(call: JsonObject): { mime: unknown; data: unknown }[] {
  return contentBlocks(call).filter(block => block.type === 'image').map(block => ({ mime: block.mimeType, data: block.data }))
}
function diffs(call: JsonObject): { path: string; old_string: string; new_string: string }[] {
  return objects(call.content).filter(entry => entry.type === 'diff')
    .map(entry => ({ path: string(entry.path), old_string: string(entry.oldText), new_string: string(entry.newText) }))
}
/** The card's name and input: a command is `shell`, a diff is an `edit` (or a `write` for a new file) the Changes card reads. */
function toolShape(call: JsonObject): { name: string; input: JsonObject } {
  const raw = object(call.rawInput) ?? {}, kind = string(call.kind), title = string(call.title)
  const changed = diffs(call)
  if (changed.length) {
    const [first, ...rest] = changed
    return { name: first.old_string === '' ? 'write' : 'edit', input: { ...first, ...(rest.length ? { files: changed.map(entry => entry.path) } : {}) } }
  }
  if (kind === 'execute') return { name: 'shell', input: { command: string(raw.command) || title, ...(raw.cwd ? { cwd: raw.cwd } : {}) } }
  const name = kind && kind !== 'other' ? kind : title || 'tool'
  return { name, input: Object.keys(raw).length ? raw : title ? { title } : {} }
}
function toolCall(context: Reduction, update: JsonObject, created: boolean): void {
  const { state } = context, id = string(update.toolCallId)
  if (!id) { state.skipped++; return }
  if (created) closeStreams(context)
  const merged = mask({ ...(state.tools.get(id) ?? {}), ...Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined && value !== null)) })
  state.tools.set(id, merged)
  const status = TOOL_STATUS[string(merged.status)] ?? 'running'
  const output = outputText(merged), { name, input } = toolShape(merged)
  const images = status === 'running' ? { blobs: [], notes: [] } : liftToolImages(`${state.namespace}tool:${id}`, imageBlocks(merged))
  if (!state.imagesLifted.has(id) && status !== 'running') { state.imagesLifted.add(id); context.blobs.push(...images.blobs) }
  const summary = [output.slice(0, OUTPUT_KEEP), ...images.notes].filter(Boolean).join('\n')
  const previous = state.toolItems.get(id)
  const next: Tool = { kind: 'tool_call', id: `${state.namespace}tool:${id}`, at: previous?.at ?? context.at, name, status,
    input: summaryInput(input), resultSummary: summary ? clip(summary, OUTPUT_LIMIT) : null }
  state.toolItems.set(id, mask(next))
  item(context.events, next)
}
/** A turn that ended without finishing leaves no tool call running. */
function cancelRunningTools(context: Reduction): void {
  for (const [id, tool] of context.state.toolItems) {
    if (tool.status !== 'running') continue
    const next: Tool = { ...tool, status: 'cancelled' }
    context.state.toolItems.set(id, next)
    item(context.events, next)
  }
}

// ---- Notifications -------------------------------------------------------------------------------------------

function sessionUpdate(context: Reduction, params: JsonObject): void {
  const { state } = context, update = object(params.update)
  if (!update || (state.sessionId && string(params.sessionId) && string(params.sessionId) !== state.sessionId)) { state.skipped++; return }
  const content = object(update.content)
  switch (string(update.sessionUpdate)) {
    case 'agent_message_chunk': chunk(context, 'text', content?.type === 'text' ? string(content.text) : ''); break
    case 'agent_thought_chunk': chunk(context, 'thinking', content?.type === 'text' ? string(content.text) : ''); break
    case 'tool_call': toolCall(context, update, true); break
    case 'tool_call_update': toolCall(context, update, false); break
    default: state.skipped++
  }
}

// ---- Server requests -----------------------------------------------------------------------------------------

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
  if (state.agent) item(context.events, { kind: 'auth_required', id: nextItemId(context, 'auth'), at: context.at, agent: state.agent, message: clip(message, 2048), cutShort })
  context.events.push({ type: 'status', status: 'signed_out', detail: clip(message, 2048) })
}
function failStart(context: Reduction, message: string): void {
  errorItem(context, message)
  context.events.push({ type: 'status', status: 'failed', detail: clip(message, 2048) })
}
function sessionReady(context: Reduction, result: JsonObject): void {
  const { state } = context
  state.sessionId = string(result.sessionId) || state.sessionId || state.session?.sessionId || null
  if (!state.sessionId) { failStart(context, 'Antigravity did not return a session id.'); return }
  state.ready = true
  nextTurn(context)
}
function promptDone(context: Reduction, result: JsonObject): void {
  const { state } = context, reason = string(result.stopReason)
  state.turnActive = false
  closeStreams(context)
  if (reason === 'cancelled') {
    cancelRunningTools(context)
    item(context.events, { kind: 'turn_stopped', id: nextItemId(context, 'stopped'), at: context.at })
  } else if (STOP_REASON_ERRORS[reason]) errorItem(context, STOP_REASON_ERRORS[reason])
  nextTurn(context)
}
function requestFailed(context: Reduction, method: string, error: JsonObject): void {
  const { state } = context, message = clip(string(error.message) || 'Antigravity reported an error.', 2048)
  if (error.code === AUTH_REQUIRED) { signedOut(context, message); return }
  if (method === 'session/resume' && error.code === -32603 && message.startsWith(MISSING_SESSION)) {
    item(context.events, { kind: 'context_reset', id: nextItemId(context, 'context_reset'), at: context.at, reason: 'session_lost', message: ACP_SESSION_LOST_MESSAGE })
    state.session = { ...state.session!, sessionId: null }
    context.lines.push(sessionRequest(state, false))
  } else if (method !== 'session/prompt') failStart(context, message)
  else {
    errorItem(context, message)
    state.turnActive = false
    closeStreams(context)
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
  else promptDone(context, result)
}
function dispatch(context: Reduction, frame: JsonObject): void {
  const method = string(frame.method), isId = typeof frame.id === 'number' || typeof frame.id === 'string'
  if (method && isId) unsupported(context, frame.id as RequestId, method)
  else if (method === 'session/update') sessionUpdate(context, object(frame.params) ?? {})
  else if (isId && !method) response(context, frame)
  else context.state.skipped++
}

/** Translate one stdout line. An unknown notification or malformed line is skipped without throwing. */
export function translateAcpLine(line: string, previous: AcpProtocolState, at: string): AcpTranslation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], internalEvents: [], blobs: [], at }
  let frame: JsonObject | null
  try { frame = object(JSON.parse(line)) } catch { frame = null }
  if (frame) dispatch(context, frame)
  else context.state.skipped++
  return { ...context, events: mask(context.events) }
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
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } })
  return { state, events: [{ type: 'status', status: 'starting' }], lines: [line], internalEvents: [], blobs: [] }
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
  } else if (state.turnActive && state.sessionId) context.lines.push(notification('session/cancel', { sessionId: state.sessionId }))
  return { ...context, events: mask(context.events) }
}
