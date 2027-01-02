/**
 * Codex `app-server` JSON-RPC (docs/reports/codex-app-server.md): newline-delimited JSON both ways, so
 * `agentProcess.ts`'s JSONL framing carries it unchanged; no `jsonrpc` member; the server numbers its own requests
 * from 0. A pure translator: no I/O, clocks or raw lines in events. Only `events` are safe for storage and IPC;
 * `lines` are stdin lines main writes at once (the replies and requests the protocol owes). Main never auto-approves:
 * every approval waits for an answer, and only requests a GUI chat cannot show are refused.
 */
import { pendingPromptSchema, type AgentChatAnswer, type AgentTodoPhase, type ChatEvent, type PendingPrompt } from '../../shared/agents/agentChat'
import type { ChatItem } from '../../shared/agents/chat'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'
import type { AgentChatLaunchSpec } from './agentChatLaunch'
import { approvalRequest, fieldLines } from './approvalRequest'
import { codexAllowance, type CodexSlots } from '../usage/allowanceSources'
import type { AllowanceReading } from '../../shared/usage/allowance'
import { breakdownOf } from '../../core/space/hostUsage'
import type { CodexUsageEvent } from './translatorEvents'

type Payload<T> = T extends unknown ? Omit<T, 'folder' | 'chatId'> : never
export type CodexProtocolEvent = Payload<ChatEvent>
type JsonObject = Record<string, unknown>
type RequestId = string | number
type Tool = Extract<ChatItem, { kind: 'tool_call' }>
type Category = Extract<ChatItem, { kind: 'approval_request' }>['category']
type Stream = { kind: 'text' | 'thinking'; text: string; emitted: number }
/** A client request awaiting its response; a turn keeps its input so a refused steer can be sent again. */
type Sent = { method: string; input?: JsonObject[] }
type HeldKind = 'decision' | 'permissions' | 'question'
/** `params` is the raw request (main-private): the requested permission profile and the question ids and labels. */
type HeldPrompt = { requestId: RequestId; kind: HeldKind; prompt: PendingPrompt; params: JsonObject; secretIds: string[] }

/** Main-private state; held request params never reach the renderer. */
export type CodexProtocolState = {
  namespace: string
  nextId: number
  sent: Map<number, Sent>
  /** The launch spec's `codexThread`: thread params, plus the `disabledPluginIds`, model and effort every turn carries. */
  thread: JsonObject
  /** Ready only once a `thread/start` or `thread/resume` response gave the thread id. */
  ready: boolean
  threadId: string | null
  turnId: string | null
  turnActive: boolean
  turnFailed: boolean
  /** Stop pressed before the turn id was known: sent once `turn/started` or the `turn/start` response gives it. */
  stopPending: boolean
  overrides: { model?: string; effort?: string }
  /**
   * `model/list` (`list_models`): `done` counts finished listings; `data` is the last one's models across its pages,
   * `error` its refusal; `pages` gathers a listing still following `nextCursor`, null when none runs.
   */
  models: { done: number; data: JsonObject[]; error: string | null; pages: JsonObject[] | null }
  /** Turn inputs waiting for the running turn to end (a refused steer, or one sent before the turn id was known). */
  queue: JsonObject[][]
  streams: Map<string, Stream>
  tools: Map<string, Tool>
  outputs: Map<string, string>
  /** The whole changes of a running `fileChange` item, by its id: its approval names only the item. */
  changes: Map<string, JsonObject[]>
  pending: Map<string, HeldPrompt>
  sequence: number
  skipped: number
  /** The last named window of each Codex limit slot; a sparse later update takes its name from here. */
  allowanceSlots: CodexSlots
  /** The model the latest turn runs on (before one, the model the thread opened with); null until Codex names it. */
  model: string | null
  /** True once a turn of the thread has started in this process: a token total before that is a resumed thread's history. */
  turnStarted: boolean
}
/** What a chat launch gives the init lines: DM's version and the launch spec's `codexThread` (its stored thread id: resume). */
type CodexStart = { clientVersion: string; thread: NonNullable<AgentChatLaunchSpec['codexThread']> }
export type CodexCommand =
  /** `images` are chat images by the path main resolved for them, never a renderer path. */
  | { type: 'send'; id: string; text: string; images?: { path: string }[] }
  | { type: 'interrupt' }
  | ({ type: 'answer' } & AgentChatAnswer)
  /** Stored for the next `turn/start`; nothing is written. */
  | { type: 'set_model'; model: string; effort?: string }
  /** `model/list` (hidden models left out), unless a listing already runs; the result lands in `state.models`. */
  | { type: 'list_models' }
/** `internalEvents` are main-memory only (the usage ledger): never stored in the chat or sent over IPC. */
type Translation = { state: CodexProtocolState; events: CodexProtocolEvent[]; lines: string[]; allowances: AllowanceReading[]; internalEvents: CodexUsageEvent[] }
type Reduction = Translation & { at: string }

/** The unknown-thread resume error (observation 15): every resume error is -32600, so only this prefix starts a new thread. */
const MISSING_THREAD = 'no rollout found for thread id'
export const CODEX_SECRET_INPUT_MESSAGE = 'Codex asked for secret input, which GUI chats do not support. It was sent an empty answer; use the terminal for this request.'
export const CODEX_ELICITATION_MESSAGE = 'MCP elicitation is not supported in GUI chats: Codex was told no. Use the terminal for this request.'
export const CODEX_UNSUPPORTED_REQUEST = 'This request is not supported by Dark Mechanicus GUI chats.'
const THREAD_KEYS = ['cwd', 'sandbox', 'approvalPolicy', 'developerInstructions', 'baseInstructions', 'model', 'modelProvider', 'config', 'personality', 'serviceTier']
const TOOL_STATUS: Record<string, Tool['status']> = { inProgress: 'running', completed: 'completed', failed: 'failed', declined: 'denied' }
const TODO_STATUS = { pending: 'pending', inProgress: 'in_progress', completed: 'completed' } as const
const OUTPUT_LIMIT = 4000
/** Stored running output: the shown head plus room for a token straddling the limit, so masking still sees it whole. */
const OUTPUT_KEEP = OUTPUT_LIMIT + 512

export function createCodexProtocolState(idNamespace = ''): CodexProtocolState {
  return { namespace: idNamespace, nextId: 1, sent: new Map(), thread: {}, ready: false, threadId: null, turnId: null,
    turnActive: false, turnFailed: false, stopPending: false, overrides: {}, models: { done: 0, data: [], error: null, pages: null },
    queue: [], streams: new Map(), tools: new Map(),
    outputs: new Map(), changes: new Map(), pending: new Map(), sequence: 0, skipped: 0, allowanceSlots: new Map(), model: null, turnStarted: false }
}

function object(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonObject : null
}
function objects(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.map(object).filter(entry => entry !== null) : []
}
function string(value: unknown): string { return typeof value === 'string' ? value : '' }
function clip(value: string, limit: number): string { return mask(value).slice(0, limit) }
function item(events: CodexProtocolEvent[], value: ChatItem): void { events.push({ type: 'item', item: mask(value) }) }
function errorItem({ state, events, at }: Reduction, message: string): void {
  item(events, { kind: 'error', id: `${state.namespace}error:${++state.sequence}`, at, message })
}
function request(state: CodexProtocolState, method: string, params: JsonObject, input?: JsonObject[]): string {
  const id = state.nextId++
  state.sent.set(id, { method, ...(input ? { input } : {}) })
  return JSON.stringify({ id, method, params })
}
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
function delta(context: Reduction, id: string, kind: Stream['kind'], text: string): void {
  if (!id || !text) { context.state.skipped++; return }
  const stream = context.state.streams.get(id) ?? { kind, text: '', emitted: 0 }
  stream.text += text
  context.state.streams.set(id, stream)
  flush(context, id, stream, false)
}
/** Closes a stream: a reply is stored whole (its final text when Codex gave one), thinking just ends. */
function closeStream(context: Reduction, id: string, finalText?: string): void {
  const stream = context.state.streams.get(id)
  context.state.streams.delete(id)
  if (stream) flush(context, id, stream, true)
  if (stream?.kind === 'thinking') { context.events.push({ type: 'stream_end', itemId: id }); return }
  const text = finalText || stream?.text || ''
  if (text) item(context.events, { kind: 'assistant_text', id, at: context.at, text })
}
/** An interrupted or steered reply never gets `item/completed` (observations 8 and 9): close it here. */
function closeStreams(context: Reduction, keep?: string): void {
  for (const id of Array.from(context.state.streams.keys())) if (id !== keep) closeStream(context, id)
}

// ---- Tools ---------------------------------------------------------------------------------------------------

function upsert(context: Reduction, tool: Omit<Tool, 'kind' | 'at'>): void {
  const previous = context.state.tools.get(tool.id)
  const next: Tool = { kind: 'tool_call', at: previous?.at ?? context.at, ...tool }
  context.state.tools.set(tool.id, mask(next))
  item(context.events, next)
}
function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  const content = objects(object(value)?.content).map(part => string(part.text)).filter(Boolean)
  return content.length ? content.join('\n') : value === null || value === undefined ? '' : JSON.stringify(value) ?? ''
}
function commandTool(context: Reduction, source: JsonObject, status: Tool['status']): void {
  const id = string(source.id), output = string(source.aggregatedOutput) || (context.state.outputs.get(id) ?? '')
  if (status !== 'running') context.state.outputs.delete(id)
  upsert(context, { id, name: 'shell', status, input: summaryInput({ command: string(source.command), cwd: string(source.cwd) }),
    resultSummary: output ? clip(status === 'running' ? output.slice(0, safeEnd(output)) : output, OUTPUT_LIMIT) : null })
}
/** One tool card per changed file, named as the Changes card reads them (`write` adds a file, `edit` changes one). */
function fileTools(context: Reduction, source: JsonObject, status: Tool['status']): void {
  const changes = objects(source.changes)
  if (status === 'running') context.state.changes.set(string(source.id), changes)
  else context.state.changes.delete(string(source.id))
  changes.forEach((change, index) => {
    const kind = string(object(change.kind)?.type), movePath = string(object(change.kind)?.move_path)
    upsert(context, { id: index ? `${string(source.id)}:${index}` : string(source.id), name: kind === 'add' ? 'write' : 'edit', status,
      input: summaryInput({ path: string(change.path), kind, ...(movePath ? { movePath } : {}), diff: string(change.diff) }), resultSummary: null })
  })
}
function mcpTool(context: Reduction, source: JsonObject, status: Tool['status']): void {
  const error = string(object(source.error)?.message)
  upsert(context, { id: string(source.id), name: `mcp__${string(source.server)}__${string(source.tool)}`, status,
    input: summaryInput(object(source.arguments) ?? {}), resultSummary: error || resultText(source.result) ? clip(error || resultText(source.result), OUTPUT_LIMIT) : null })
}
const TOOLS: Record<string, (context: Reduction, source: JsonObject, status: Tool['status']) => void> = {
  commandExecution: commandTool, fileChange: fileTools, mcpToolCall: mcpTool
}
function toolItem(context: Reduction, source: JsonObject, completed: boolean): boolean {
  const build = TOOLS[string(source.type)]
  if (!build || !string(source.id)) return false
  build(context, source, completed ? TOOL_STATUS[string(source.status)] ?? 'completed' : 'running')
  return true
}
function outputDelta(context: Reduction, params: JsonObject): void {
  const id = string(params.itemId), tool = context.state.tools.get(id)
  if (!tool || tool.name !== 'shell') { context.state.skipped++; return }
  const previous = context.state.outputs.get(id) ?? ''
  if (previous.length >= OUTPUT_KEEP) return
  context.state.outputs.set(id, (previous + string(params.delta)).slice(0, OUTPUT_KEEP))
  commandTool(context, { id, command: tool.input.command, cwd: tool.input.cwd }, 'running')
}
function mcpProgress(context: Reduction, params: JsonObject): void {
  const tool = context.state.tools.get(string(params.itemId))
  if (!tool || tool.status !== 'running') { context.state.skipped++; return }
  upsert(context, { ...tool, resultSummary: clip(string(params.message), OUTPUT_LIMIT) })
}

// ---- Items ---------------------------------------------------------------------------------------------------

function itemStarted(context: Reduction, params: JsonObject): void {
  const source = object(params.item) ?? {}, id = string(source.id)
  if (source.type === 'agentMessage' || source.type === 'userMessage') closeStreams(context, id)
  if (source.type === 'agentMessage' && id && !context.state.streams.has(id)) context.state.streams.set(id, { kind: 'text', text: '', emitted: 0 })
  else if (source.type !== 'userMessage' && source.type !== 'reasoning' && !toolItem(context, source, false)) context.state.skipped++
}
function itemCompleted(context: Reduction, params: JsonObject): void {
  const source = object(params.item) ?? {}, id = string(source.id)
  if (source.type === 'agentMessage' && id) closeStream(context, id, string(source.text))
  else if (source.type === 'reasoning') for (const part of ['summary', 'reasoning']) closeStream(context, `${id}:${part}`)
  else if (source.type !== 'userMessage' && !toolItem(context, source, true)) context.state.skipped++
}

// ---- Turns ---------------------------------------------------------------------------------------------------

function turnInput(text: string, images: { path: string }[] = []): JsonObject[] {
  return [...(text ? [{ type: 'text', text }] : []), ...images.map(image => ({ type: 'localImage', path: image.path }))]
}
function turnParams(state: CodexProtocolState, input: JsonObject[]): JsonObject {
  const model = state.overrides.model ?? string(state.thread.model), effort = state.overrides.effort ?? string(state.thread.effort)
  const disabled = Array.isArray(state.thread.disabledPluginIds) ? state.thread.disabledPluginIds : []
  return { threadId: state.threadId, input, disabledPluginIds: disabled, approvalsReviewer: 'user',
    ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
}
function startTurn(context: Reduction, input: JsonObject[]): void {
  const { state } = context
  state.turnActive = true
  state.model = state.overrides.model ?? (string(state.thread.model) || state.model)
  state.turnFailed = false
  context.lines.push(request(state, 'turn/start', turnParams(state, input), input))
  context.events.push({ type: 'status', status: 'busy' })
}
function interrupt(context: Reduction): void {
  const { state } = context
  state.stopPending = false
  context.lines.push(request(state, 'turn/interrupt', { threadId: state.threadId, turnId: state.turnId }))
}
function turnKnown(context: Reduction, turnId: string): void {
  const { state } = context
  if (!turnId || !state.turnActive) return
  state.turnId = turnId
  if (state.stopPending) interrupt(context)
}
function cancelTurnWork(context: Reduction): void {
  const { state } = context
  for (const tool of state.tools.values()) if (tool.status === 'running') upsert(context, { ...tool, status: 'cancelled' })
  state.outputs.clear()
  state.changes.clear()
  if (!state.pending.size) return
  state.pending.clear()
  context.events.push({ type: 'pending', prompt: null })
}
function turnCompleted(context: Reduction, params: JsonObject): void {
  const { state, events, at } = context, turn = object(params.turn) ?? {}
  closeStreams(context)
  cancelTurnWork(context)
  if (turn.status === 'interrupted') item(events, { kind: 'turn_stopped', id: `${state.namespace}stopped:${string(turn.id) || ++state.sequence}`, at })
  else if (turn.status === 'failed' && !state.turnFailed) errorItem(context, string(object(turn.error)?.message) || 'The Codex turn failed.')
  Object.assign(state, { turnId: null, turnActive: false, turnFailed: false, stopPending: false })
  nextTurn(context)
}
/** After a turn ends (or fails to start), the next queued input starts, or the chat goes idle. */
function nextTurn(context: Reduction): void {
  const next = context.state.queue.shift()
  if (next) {
    context.events.push({ type: 'queued', count: context.state.queue.length })
    startTurn(context, next)
  } else context.events.push({ type: 'status', status: 'idle' })
}
function todoPhases(params: JsonObject): AgentTodoPhase[] {
  const tasks = objects(params.plan).filter(step => string(step.step).trim()).slice(0, 100).map(step => ({
    id: null, content: clip(string(step.step), 500), status: TODO_STATUS[string(step.status) as keyof typeof TODO_STATUS] ?? 'pending'
  }))
  return [{ name: clip(string(params.explanation), 200), tasks }]
}
function errorNotification(context: Reduction, params: JsonObject): void {
  if (params.willRetry === true) return
  const error = object(params.error) ?? {}
  context.state.turnFailed = true
  errorItem(context, [string(error.message) || 'Codex reported an error.', string(error.additionalDetails)].filter(Boolean).join('\n'))
}
function resolved(context: Reduction, params: JsonObject): void {
  const id = `${context.state.namespace}request:${String(params.requestId)}`
  if (!context.state.pending.delete(id)) return
  context.events.push({ type: 'pending', prompt: [...context.state.pending.values()].at(-1)?.prompt ?? null })
}
function turnStarted(context: Reduction, params: JsonObject): void {
  if (params.threadId === context.state.threadId) context.state.turnStarted = true
  turnKnown(context, string(object(params.turn)?.id))
}
/** The chat's own thread only; an update that states no readable total is left out. */
function tokenUsage({ state, internalEvents }: Reduction, params: JsonObject): void {
  if (state.threadId === null || params.threadId !== state.threadId) return
  const total = breakdownOf('codex_app_server', object(params.tokenUsage)?.total)
  if (total.total !== null) internalEvents.push({ type: 'usage', threadId: state.threadId, turnId: string(params.turnId), total })
}

const NOTIFICATIONS: Record<string, (context: Reduction, params: JsonObject) => void> = {
  'account/rateLimits/updated': (context, params) => {
    const reading = codexAllowance(params.rateLimits, Date.parse(context.at), context.state.allowanceSlots)
    if (reading) context.allowances.push(reading)
  },
  'turn/started': turnStarted,
  'thread/tokenUsage/updated': tokenUsage,
  'turn/completed': turnCompleted,
  'item/started': itemStarted,
  'item/completed': itemCompleted,
  'item/agentMessage/delta': (context, params) => delta(context, string(params.itemId), 'text', string(params.delta)),
  'item/reasoning/summaryTextDelta': (context, params) => delta(context, `${string(params.itemId)}:summary`, 'thinking', string(params.delta)),
  'item/reasoning/textDelta': (context, params) => delta(context, `${string(params.itemId)}:reasoning`, 'thinking', string(params.delta)),
  'item/commandExecution/outputDelta': outputDelta,
  'item/mcpToolCall/progress': mcpProgress,
  'turn/plan/updated': (context, params) => context.events.push({ type: 'todos', threadId: null, phases: todoPhases(params) }),
  'error': errorNotification,
  'serverRequest/resolved': resolved
  // The rest are ignored: the chat has no field for them.
}

// ---- Server requests -----------------------------------------------------------------------------------------

function reply(id: RequestId, result: JsonObject): string { return JSON.stringify({ id, result }) }
function promptBase(context: Reduction, id: RequestId, params: JsonObject): Omit<PendingPrompt, 'kind' | 'options' | 'title' | 'detail'> {
  const linked = context.state.tools.has(string(params.itemId)) && string(params.threadId) === context.state.threadId
  return { id: `${context.state.namespace}request:${String(id)}`, threadId: null, callsign: null, attributed: linked,
    arbitration: { state: 'off', reason: null } }
}
function hold(context: Reduction, held: HeldPrompt, category: Category): void {
  const { prompt } = held
  if (context.state.pending.has(prompt.id)) return
  context.state.pending.set(prompt.id, { ...held, prompt: mask(prompt) })
  item(context.events, { kind: 'approval_request', id: `approval:${prompt.id}`, at: context.at, requestId: prompt.id, category,
    tool: prompt.tool?.name ?? 'codex', summary: prompt.title, ...(prompt.tool ? { input: prompt.tool.input } : {}),
    ...(prompt.kind === 'question' ? { question: true } : {}) })
  context.events.push({ type: 'pending', prompt: mask(prompt) })
}
function approvalOptions(allowChat: boolean): Extract<PendingPrompt, { kind: 'approval' }>['options'] {
  return [{ id: 'allow_once', label: 'Allow' }, ...(allowChat ? [{ id: 'allow_chat' as const, label: 'Allow for this chat' }] : []), { id: 'deny', label: 'Deny' }]
}
/** What a request carries besides what it asks for: ids, times, its reason (shown as the detail) and what other answers would do. */
const NOT_ASKED = new Set(['threadId', 'turnId', 'itemId', 'approvalId', 'startedAtMs', 'kind', 'reason', 'commandActions', 'availableDecisions',
  'proposedExecpolicyAmendment', 'proposedNetworkPolicyAmendments'])
/** Every other field of the request, so one Codex adds later is shown too. */
function askedFields(params: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(params).filter(([key, value]) => value !== null && value !== '' && !NOT_ASKED.has(key)))
}
/** `humanCommand` takes only accept, decline and cancel: no Allow for this chat. */
function commandApproval(context: Reduction, id: RequestId, params: JsonObject): void {
  const command = string(params.command) || objects(params.commandActions).map(action => string(action.command)).join('\n')
  const input = summaryInput({ command, cwd: string(params.cwd) })
  hold(context, { requestId: id, kind: 'decision', params, secretIds: [], prompt: { ...promptBase(context, id, params), kind: 'approval',
    title: 'Run a command', detail: string(params.reason), request: approvalRequest('command', fieldLines({ ...(command ? { command } : {}), ...askedFields(params) })),
    tool: { name: 'shell', input }, options: approvalOptions(params.kind !== 'humanCommand') } }, 'command')
}
/** The request carries no paths (observation 5): they come from the `fileChange` item it names. */
function fileApproval(context: Reduction, id: RequestId, params: JsonObject): void {
  const itemId = string(params.itemId)
  const changes = context.state.changes.get(itemId) ?? []
  const text = [askedFields(params), ...changes.map(change => ({ path: change.path, ...object(change.kind), diff: change.diff }))].map(fieldLines).filter(Boolean).join('\n\n')
  const paths = [...context.state.tools.values()].filter(tool => tool.id === itemId || tool.id.startsWith(`${itemId}:`)).map(tool => string(tool.input.path))
  hold(context, { requestId: id, kind: 'decision', params, secretIds: [], prompt: { ...promptBase(context, id, params), kind: 'approval',
    title: 'Change files', detail: string(params.reason), request: approvalRequest('file_edit', changes.length ? text : [text, 'Codex did not say which files.'].filter(Boolean).join('\n')),
    tool: { name: 'apply_patch', input: { paths } }, options: approvalOptions(true) } }, 'file_edit')
}
/** Its reply is a permission grant, not a decision (`PermissionsRequestApprovalResponse`). */
function permissionsApproval(context: Reduction, id: RequestId, params: JsonObject): void {
  const permissions = object(params.permissions) ?? {}
  hold(context, { requestId: id, kind: 'permissions', params, secretIds: [], prompt: { ...promptBase(context, id, params), kind: 'approval',
    title: 'Grant more permissions', detail: string(params.reason), request: approvalRequest('permissions', fieldLines(askedFields(params))), tool: { name: 'request_permissions', input: summaryInput(permissions) },
    options: approvalOptions(true) } }, 'other')
}
function questionOptions(question: JsonObject): { id: string; label: string; description?: string }[] {
  return objects(question.options).flatMap((option, index) => {
    const label = string(option.label), description = string(option.description)
    return label ? [{ id: `option_${index}`, label, ...(description ? { description } : {}) }] : []
  })
}
function questionPrompt(base: Omit<PendingPrompt, 'kind' | 'options' | 'title' | 'detail'>, questions: JsonObject[]): PendingPrompt | null {
  if (questions.length > 1) {
    const form = pendingPromptSchema.safeParse({ ...base, kind: 'question', title: `Answer ${questions.length} questions`, detail: '', options: [], form: {
      fields: questions.map((question, index) => {
        const options = questionOptions(question)
        return { id: `field_${index}`, title: string(question.question).slice(0, 2_000), multi: false, options,
          text: question.isOther === true ? 'other' : options.length ? 'none' : 'only', required: true }
      })
    } })
    return form.success ? form.data : null
  }
  const [question] = questions, options = questionOptions(question)
  if (question.isOther === true || !options.length) options.push({ id: 'text', label: options.length ? 'Other' : 'Answer' })
  return { ...base, kind: 'question', title: string(question.question) || string(question.header) || 'Codex asks', detail: string(question.header), options, multi: false }
}
function emptyAnswers(ids: string[]): JsonObject {
  return Object.fromEntries(ids.map(id => [id, { answers: [] }]))
}
/** A secret question is never shown: it gets an empty answer and an error item, so no secret reaches the transcript. */
function userInput(context: Reduction, id: RequestId, params: JsonObject): void {
  const questions = objects(params.questions), secretIds = questions.filter(question => question.isSecret === true).map(question => string(question.id))
  const shown = questions.filter(question => question.isSecret !== true)
  if (secretIds.length) errorItem(context, CODEX_SECRET_INPUT_MESSAGE)
  const prompt = shown.length ? questionPrompt(promptBase(context, id, params), shown) : null
  if (prompt) hold(context, { requestId: id, kind: 'question', params: { questions: shown }, secretIds, prompt }, 'other')
  else {
    if (shown.length) errorItem(context, 'Codex asked more questions than a GUI chat can show; they were left unanswered.')
    context.lines.push(reply(id, { answers: emptyAnswers(questions.map(question => string(question.id))) }))
  }
}
function elicitation(context: Reduction, id: RequestId): void {
  errorItem(context, CODEX_ELICITATION_MESSAGE)
  context.lines.push(reply(id, { action: 'decline' }))
}
/** Anything else (`item/tool/call`, the legacy approvals, auth refresh, attestation, unknown) is refused so no turn hangs. */
function unsupported(context: Reduction, id: RequestId, method: string): void {
  errorItem(context, `Codex sent a request GUI chats do not support (${clip(method, 200)}); it was refused.`)
  context.lines.push(JSON.stringify({ id, error: { code: -32601, message: CODEX_UNSUPPORTED_REQUEST } }))
}
const REQUESTS: Record<string, (context: Reduction, id: RequestId, params: JsonObject) => void> = {
  'item/commandExecution/requestApproval': commandApproval,
  'item/fileChange/requestApproval': fileApproval,
  'item/permissions/requestApproval': permissionsApproval,
  'item/tool/requestUserInput': userInput,
  'mcpServer/elicitation/request': elicitation
}
function serverRequest(context: Reduction, frame: JsonObject): void {
  const id = frame.id as RequestId, method = string(frame.method), handle = REQUESTS[method]
  if (handle) handle(context, id, object(frame.params) ?? {})
  else unsupported(context, id, method)
}

// ---- Responses -----------------------------------------------------------------------------------------------

function pick(source: JsonObject, keys: string[]): JsonObject {
  return Object.fromEntries(keys.filter(key => source[key] !== undefined && source[key] !== null && source[key] !== '').map(key => [key, source[key]]))
}
/** `disabledPluginIds` and the effort go on every `turn/start` instead: `thread/start` ignores them (report, correction 2). */
function threadRequest(state: CodexProtocolState, resume: boolean): string {
  const params = { ...pick(state.thread, THREAD_KEYS), approvalsReviewer: 'user' }
  return resume ? request(state, 'thread/resume', { threadId: state.threadId, ...params, excludeTurns: true })
    : request(state, 'thread/start', params)
}
/** DM keeps its own transcript: any `thread.turns` in the response is ignored. */
function threadReady(context: Reduction, result: JsonObject): void {
  const threadId = string(object(result.thread)?.id)
  if (!threadId) { failStart(context, 'Codex did not return a thread id.'); return }
  context.state.threadId = threadId
  context.state.ready = true
  context.state.model = string(result.model) || null
  context.events.push({ type: 'status', status: 'idle' })
}
function failStart(context: Reduction, message: string): void {
  errorItem(context, message)
  context.events.push({ type: 'status', status: 'failed', detail: mask(message).slice(0, 2048) })
}
/** A refused steer is queued and sent once the running turn ends; if it already ended, it is sent now. */
function steerRefused(context: Reduction, sent: Sent): void {
  const { state, events } = context
  if (!state.turnActive) { startTurn(context, sent.input ?? []); return }
  state.queue.push(sent.input ?? [])
  events.push({ type: 'queued', count: state.queue.length })
}
function requestFailed(context: Reduction, sent: Sent, message: string): void {
  const { state } = context
  if (sent.method === 'thread/resume' && message.startsWith(MISSING_THREAD)) {
    errorItem(context, 'Previous Codex thread not found; started a new one.')
    state.threadId = null
    context.lines.push(threadRequest(state, false))
  } else if (['initialize', 'thread/start', 'thread/resume'].includes(sent.method)) failStart(context, message)
  else if (sent.method === 'model/list') state.models = { done: state.models.done + 1, data: [], error: mask(message).slice(0, 2048), pages: null }
  else if (sent.method === 'turn/steer') steerRefused(context, sent)
  else {
    errorItem(context, message)
    if (sent.method !== 'turn/start') return
    Object.assign(state, { turnActive: false, turnId: null, stopPending: false })
    nextTurn(context)
  }
}
/** One `model/list` page: the next one is asked for while `nextCursor` names one; the last one finishes the listing. */
function modelPage(context: Reduction, result: JsonObject): void {
  const { state } = context, data = [...(state.models.pages ?? []), ...objects(result.data)], cursor = string(result.nextCursor)
  if (cursor) {
    state.models.pages = data
    context.lines.push(request(state, 'model/list', { cursor }))
  } else state.models = { done: state.models.done + 1, data, error: null, pages: null }
}
const RESULTS: Record<string, (context: Reduction, result: JsonObject) => void> = {
  'initialize': context => context.lines.push(JSON.stringify({ method: 'initialized' }), threadRequest(context.state, context.state.threadId !== null)),
  'thread/start': threadReady,
  'thread/resume': threadReady,
  'turn/start': (context, result) => turnKnown(context, string(object(result.turn)?.id)),
  'model/list': modelPage
}
function response(context: Reduction, frame: JsonObject): void {
  const { state } = context, sent = typeof frame.id === 'number' ? state.sent.get(frame.id) : undefined
  if (!sent) { state.skipped++; return }
  state.sent.delete(frame.id as number)
  const error = object(frame.error)
  if (error) requestFailed(context, sent, string(error.message) || `Codex refused ${sent.method}.`)
  else RESULTS[sent.method]?.(context, object(frame.result) ?? {})
}
function dispatch(context: Reduction, frame: JsonObject): void {
  const method = string(frame.method), isId = typeof frame.id === 'number' || typeof frame.id === 'string'
  if (method && isId) serverRequest(context, frame)
  else if (method) NOTIFICATIONS[method]?.(context, object(frame.params) ?? {})
  else if (isId) response(context, frame)
  else context.state.skipped++
}

/** Translate one stdout line. An unknown notification or malformed line is skipped without throwing. */
export function translateCodexLine(line: string, previous: CodexProtocolState, at: string): Translation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], at, allowances: [], internalEvents: [] }
  let frame: JsonObject | null
  try { frame = object(JSON.parse(line)) } catch { frame = null }
  if (frame) dispatch(context, frame)
  else context.state.skipped++
  return { state: context.state, events: mask(context.events), lines: context.lines, allowances: context.allowances, internalEvents: context.internalEvents }
}

/**
 * Call once per process. Writes `initialize`; its response sends `initialized` and then `thread/start`, or
 * `thread/resume` (`excludeTurns`) for a stored thread id. The chat is ready only after that response.
 */
export function codexInitLines(previous: CodexProtocolState, start: CodexStart): Translation {
  const state = structuredClone(previous)
  if (state.sent.size || state.ready) return { state, events: [], lines: [], allowances: [], internalEvents: [] }
  state.thread = { ...start.thread }
  state.threadId = start.thread.threadId
  return { state, events: [{ type: 'status', status: 'starting' }], lines: [request(state, 'initialize', {
    clientInfo: { name: 'dark-mechanicus', version: start.clientVersion }, capabilities: { experimentalApi: true } })], allowances: [], internalEvents: [] }
}

// ---- Commands ------------------------------------------------------------------------------------------------

type Answer = Extract<CodexCommand, { type: 'answer' }>
type Decision = 'allow_once' | 'allow_chat' | 'deny'
const DECISIONS: Record<Decision, string> = { allow_once: 'accept', allow_chat: 'acceptForSession', deny: 'decline' }
function approvalResult(held: HeldPrompt, decision: Decision): JsonObject {
  if (held.kind === 'decision') return { decision: DECISIONS[decision] }
  if (decision === 'deny') return { permissions: {} }
  return { permissions: object(held.params.permissions) ?? {}, scope: decision === 'allow_chat' ? 'session' : 'turn' }
}
/** One question's answers: exactly one chosen option or one free text. */
function fieldAnswer(question: JsonObject, optionIds: string[], text: string | undefined): string[] | null {
  const labels = optionIds.map(id => /^option_\d+$/.test(id) ? string(objects(question.options)[Number(id.slice('option_'.length))]?.label) : '')
  const values = [...labels, ...(text?.trim() ? [text] : [])]
  return values.length === 1 && values.every(Boolean) ? values : null
}
function singleAnswer(held: HeldPrompt, command: Answer, question: JsonObject): string[] | null {
  if (!('optionId' in command) || !held.prompt.options.some(option => option.id === command.optionId)) return null
  return command.optionId === 'text' ? fieldAnswer(question, [], command.text) : fieldAnswer(question, [command.optionId], undefined)
}
function questionAnswers(held: HeldPrompt, command: Answer): Record<string, string[]> | null {
  const questions = objects(held.params.questions), form = held.prompt.kind === 'question' && held.prompt.form
  if (!form) {
    const answer = 'fields' in command ? null : singleAnswer(held, command, questions[0])
    return answer && { [string(questions[0].id)]: answer }
  }
  if (!('fields' in command) || command.fields.length !== questions.length) return null
  const answers: Record<string, string[]> = {}
  for (const [index, question] of questions.entries()) {
    const field = command.fields.find(entry => entry.fieldId === `field_${index}`)
    const answer = field ? fieldAnswer(question, field.optionIds, field.text) : null
    if (!answer) return null
    Object.defineProperty(answers, string(question.id), { value: answer, enumerable: true, configurable: true, writable: true })
  }
  return answers
}
function answerResult(context: Reduction, held: HeldPrompt, command: Answer): JsonObject | null {
  if (held.kind !== 'question') {
    if (!('optionId' in command) || !held.prompt.options.some(option => option.id === command.optionId)) return null
    return approvalResult(held, command.optionId as Decision)
  }
  const answers = questionAnswers(held, command)
  if (!answers) return null
  item(context.events, { kind: 'user_message', id: `answer:${held.prompt.id}`, at: context.at, text: Object.values(answers).map(values => values.join(', ')).join('\n') })
  const wrapped = Object.fromEntries(Object.entries(answers).map(([id, values]) => [id, { answers: values }]))
  return { answers: { ...wrapped, ...emptyAnswers(held.secretIds) } }
}
function encodeAnswer(context: Reduction, command: Answer): void {
  const { state, events, at } = context, held = state.pending.get(command.promptId)
  const result = held ? answerResult(context, held, command) : null
  if (!held || !result) { events.length = 0; return }
  state.pending.delete(command.promptId)
  const decision = held.kind === 'question' || !('optionId' in command) ? 'allow_once' : command.optionId as Decision
  events.unshift({ type: 'item', item: { kind: 'approval_decision', id: `decision:${command.promptId}`, at, requestId: command.promptId, decision, decidedBy: 'person' } })
  events.push({ type: 'pending', prompt: [...state.pending.values()].at(-1)?.prompt ?? null })
  context.lines.push(reply(held.requestId, result))
}
/** While a turn runs a message steers it (`expectedTurnId`); before its id is known it waits for the turn to end. */
function encodeSend(context: Reduction, command: Extract<CodexCommand, { type: 'send' }>): void {
  const { state, events, at } = context, input = turnInput(command.text, command.images)
  if (!state.ready || !input.length) return
  item(events, { kind: 'user_message', id: command.id, at, text: command.text })
  if (!state.turnActive) startTurn(context, input)
  else if (state.turnId) context.lines.push(request(state, 'turn/steer', { threadId: state.threadId, expectedTurnId: state.turnId, input }, input))
  else {
    state.queue.push(input)
    events.push({ type: 'queued', count: state.queue.length })
  }
}
/** One listing at a time: a `list_models` while one runs waits for that one's result. */
function listModels(context: Reduction): void {
  if (context.state.models.pages !== null) return
  context.state.models.pages = []
  context.lines.push(request(context.state, 'model/list', {}))
}
/** Main-to-CLI wire lines only. With no active or starting turn, Stop sends nothing. */
export function encodeCodexCommand(command: CodexCommand, previous: CodexProtocolState, at: string): Translation {
  const context: Reduction = { state: structuredClone(previous), events: [], lines: [], at, allowances: [], internalEvents: [] }
  const { state } = context
  if (command.type === 'send') encodeSend(context, command)
  else if (command.type === 'answer') encodeAnswer(context, command)
  else if (command.type === 'set_model') state.overrides = { model: command.model, ...(command.effort ? { effort: command.effort } : {}) }
  else if (command.type === 'list_models') listModels(context)
  else if (state.turnActive && state.turnId) interrupt(context)
  else if (state.turnActive) state.stopPending = true
  return { state, events: mask(context.events), lines: context.lines, allowances: context.allowances, internalEvents: context.internalEvents }
}

/** Codex's stderr tail as a status detail: masked, tracing timestamps dropped, the last 2 KiB. */
export function codexStderrDetail(stderr: string): string {
  const lines = mask(stderr).split(/\r?\n/).map(line => line.replace(/^\S+Z\s+/, '').trimEnd()).filter(Boolean)
  return lines.join('\n').slice(-2048)
}
