import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentChatEventSchema, type AgentChatAnswer, type PendingPrompt } from '../../shared/agents/agentChat'
import type { ChatItem } from '../../shared/agents/chat'
import {
  CODEX_ELICITATION_MESSAGE, CODEX_SECRET_INPUT_MESSAGE, CODEX_UNSUPPORTED_REQUEST, codexInitLines, codexStderrDetail, createCodexProtocolState,
  encodeCodexCommand, translateCodexLine, type CodexCommand, type CodexProtocolEvent, type CodexProtocolState
} from './codexProtocol'
import type { AgentChatLaunchSpec } from './agentChatLaunch'
import type { CodexUsageEvent } from './translatorEvents'

const at = '2026-12-02T00:00:00.000Z'
const root = join(import.meta.dirname, '__fixtures__', 'codex')
const DISABLED = ['computer-use@openai-bundled', 'unified-computer-use@openai-bundled', 'browser@openai-bundled', 'chrome@openai-bundled']
type CodexThread = NonNullable<AgentChatLaunchSpec['codexThread']>
const THREAD: CodexThread = { threadId: null, excludeTurns: false, cwd: 'C:/fixture', sandbox: 'workspace-write', approvalPolicy: 'on-request',
  approvalsReviewer: 'user', developerInstructions: 'Be brief.', disabledPluginIds: DISABLED, model: null, effort: null }
/** DM-1097's spec for a stored thread id: resume. */
const resumeOf = (threadId: string, extra: Partial<CodexThread> = {}): CodexThread => ({ ...THREAD, threadId, excludeTurns: true, ...extra })
const CLAIM = 'at_01j0000000000000000000000a.fixtureSecretAAAAAAAAAAAAAAAAAAA'
const GRANT = `dmg_${'a'.repeat(48)}`
type Json = Record<string, unknown>

// ---- A draft-07 subset validator for the committed schema bundle ---------------------------------------------

type Schema = Json & { $ref?: string; allOf?: Schema[]; anyOf?: Schema[]; oneOf?: Schema[]; enum?: unknown[]; type?: string | string[]; format?: string;
  properties?: Record<string, Schema | boolean>; required?: string[]; additionalProperties?: Schema | boolean; items?: Schema; minimum?: number;
  minLength?: number; pattern?: string; definitions?: Record<string, Schema> }
function schema(name: string): Schema { return JSON.parse(readFileSync(join(root, 'schema', `${name}.json`), 'utf8')) }
function typeOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}
function typeValid(node: Schema, type: string): boolean {
  return node.type === undefined || [node.type].flat().some(entry => entry === type || (entry === 'number' && type === 'integer'))
}
function stringValid(node: Schema, value: string): boolean {
  return (node.minLength ?? 0) <= value.length && (!node.pattern || new RegExp(node.pattern, 'u').test(value))
}
function scalarValid(node: Schema, value: unknown): boolean {
  const checks = [
    () => typeValid(node, typeOf(value)),
    () => !node.enum || node.enum.some(entry => JSON.stringify(entry) === JSON.stringify(value)),
    () => node.format !== 'int64' || typeof value !== 'number' || Number.isSafeInteger(value),
    () => typeof node.minimum !== 'number' || typeof value !== 'number' || value >= node.minimum,
    () => typeof value !== 'string' || stringValid(node, value)
  ]
  return checks.every(check => check())
}
function objectValid(rootSchema: Schema, node: Schema, value: unknown): boolean {
  if (typeOf(value) !== 'object') return !node.required && !node.properties
  const record = value as Json
  if (node.required?.some(key => !(key in record))) return false
  return Object.entries(record).every(([key, entry]) => {
    const property = node.properties?.[key] ?? node.additionalProperties ?? true
    return valid(rootSchema, property, entry)
  })
}
function combinatorsValid(rootSchema: Schema, node: Schema, value: unknown): boolean {
  return (!node.allOf || node.allOf.every(entry => valid(rootSchema, entry, value)))
    && (!node.anyOf || node.anyOf.some(entry => valid(rootSchema, entry, value)))
    && (!node.oneOf || node.oneOf.filter(entry => valid(rootSchema, entry, value)).length === 1)
}
function valid(rootSchema: Schema, node: Schema | boolean, value: unknown): boolean {
  if (typeof node === 'boolean') return node
  if (node.$ref) return valid(rootSchema, rootSchema.definitions![node.$ref.replace('#/definitions/', '')], value)
  if (!combinatorsValid(rootSchema, node, value) || !scalarValid(node, value)) return false
  if (Array.isArray(value) && node.items) return value.every(entry => valid(rootSchema, node.items!, entry))
  return node.properties || node.required || node.additionalProperties !== undefined ? objectValid(rootSchema, node, value) : true
}
function matches(name: string, value: unknown): boolean {
  const rootSchema = schema(name)
  return valid(rootSchema, rootSchema, value)
}
const RESPONSES: Record<string, string> = {
  'item/commandExecution/requestApproval': 'CommandExecutionRequestApprovalResponse',
  'item/fileChange/requestApproval': 'FileChangeRequestApprovalResponse',
  'item/permissions/requestApproval': 'PermissionsRequestApprovalResponse',
  'item/tool/requestUserInput': 'ToolRequestUserInputResponse',
  'mcpServer/elicitation/request': 'McpServerElicitationRequestResponse'
}

// ---- Harness ---------------------------------------------------------------------------------------------------

function harness(namespace = '') {
  let state: CodexProtocolState = createCodexProtocolState(namespace)
  const events: CodexProtocolEvent[] = [], usage: CodexUsageEvent[] = [], written: Json[] = [], serverRequests = new Map<unknown, string>()
  const take = (result: { state: CodexProtocolState; events: CodexProtocolEvent[]; lines: string[]; internalEvents: CodexUsageEvent[] }) => {
    state = result.state
    events.push(...result.events)
    usage.push(...result.internalEvents)
    const frames = result.lines.map(line => JSON.parse(line) as Json)
    for (const frame of frames) checkWritten(frame, serverRequests)
    written.push(...frames)
    return frames
  }
  return {
    get state() { return state },
    events, usage, written,
    init: (thread: CodexThread = THREAD) => take(codexInitLines(state, { clientVersion: '1.2.3', thread })),
    feed(frame: unknown) {
      const value = frame as Json
      if (typeof value.method === 'string' && value.id !== undefined) serverRequests.set(value.id, value.method)
      return take(translateCodexLine(typeof frame === 'string' ? frame : JSON.stringify(frame), state, at))
    },
    send: (command: CodexCommand) => take(encodeCodexCommand(command, state, at)),
    items() {
      const items = new Map<string, ChatItem>()
      for (const event of events) if (event.type === 'item') items.set(event.item.id, event.item)
      return [...items.values()]
    },
    prompt: () => [...events].reverse().find(event => event.type === 'pending')?.type === 'pending'
      ? ([...events].reverse().find(event => event.type === 'pending') as { prompt: PendingPrompt | null }).prompt : null,
    deltas: (itemId: string) => events.filter(event => event.type === 'delta' && event.itemId === itemId).map(event => (event as { text: string }).text).join('')
  }
}
/** Every written frame is a schema-valid JSON-RPC message; requests, notifications and answers match their own schema. */
function checkWritten(frame: Json, serverRequests: Map<unknown, string>): void {
  expect(matches('JSONRPCMessage', frame), JSON.stringify(frame)).toBe(true)
  expect(frame).not.toHaveProperty('jsonrpc')
  if (typeof frame.method === 'string') {
    expect(matches(frame.id === undefined ? 'ClientNotification' : 'ClientRequest', frame), JSON.stringify(frame)).toBe(true)
    return
  }
  const method = serverRequests.get(frame.id)
  if (frame.error) expect(matches('JSONRPCError', frame)).toBe(true)
  else if (method && RESPONSES[method]) expect(matches(RESPONSES[method], frame.result), JSON.stringify(frame)).toBe(true)
}
function expectValidEvents(events: CodexProtocolEvent[]): void {
  for (const event of events) expect(agentChatEventSchema.safeParse({ folder: null, chatId: 'fixture', ...event }).success, JSON.stringify(event)).toBe(true)
}
/** A ready chat on thread T1 (initialize, thread/start), events cleared. */
function ready(namespace = '') {
  const h = harness(namespace)
  h.init()
  h.feed({ id: 1, result: {} })
  h.feed({ id: 2, result: { thread: { id: 'T1', turns: [] } } })
  h.events.length = 0
  return h
}
/** A ready chat with turn U1 running: turn/start was request 3. */
function running(namespace = '') {
  const h = ready(namespace)
  h.send({ type: 'send', id: 'm1', text: 'hello' })
  h.feed({ id: 3, result: { turn: { id: 'U1', status: 'inProgress' } } })
  h.events.length = 0
  return h
}

// ---- Golden replay ---------------------------------------------------------------------------------------------

function golden(name: string, direction: 'in' | 'out'): Json[] {
  const file = direction === 'out' && name === 'plan_diff' ? 'plan_diff.synthetic.out.jsonl' : `${name}.${direction}.jsonl`
  return readFileSync(join(root, file), 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line) as Json)
}
type Driver = {
  thread?: CodexThread
  /** Called after every fed line; returns commands to encode at that point. */
  act: (frame: Json, h: ReturnType<typeof harness>) => CodexCommand[]
}
/**
 * Replays `<name>.out.jsonl` into the translator, encoding the commands the driver issues at the points the probe did.
 * Codex's response ids are mapped from the probe's request ids to the translator's own (a live server answers the
 * ids it was sent); responses to requests the translator never makes (model/list, thread/read) are left out.
 */
function replay(name: string, driver: Driver) {
  const h = harness(), recorded = golden(name, 'in').filter(frame => typeof frame.method === 'string' && frame.id !== undefined)
  const toOurs = new Map<unknown, number>(), toGolden = new Map<number, unknown>()
  const pair = (frames: Json[]) => {
    for (const frame of frames) {
      if (typeof frame.method !== 'string' || frame.id === undefined) continue
      const index = recorded.findIndex(entry => entry.method === frame.method && !toOurs.has(entry.id))
      if (index < 0) continue
      toOurs.set(recorded[index].id, frame.id as number)
      toGolden.set(frame.id as number, recorded[index].id)
    }
  }
  pair(h.init(driver.thread ?? THREAD))
  for (const frame of golden(name, 'out')) {
    const response = frame.method === undefined
    if (response && !toOurs.has(frame.id)) continue
    pair(h.feed(response ? { ...frame, id: toOurs.get(frame.id) } : frame))
    for (const command of driver.act(frame, h)) pair(h.send(command))
  }
  expectValidEvents(h.events)
  /** Our written frame for a probe request, with the probe's id, so it can be compared to the recorded line. */
  const ours = (method: string): Json[] => h.written.filter(frame => frame.method === method).map(frame => ({ ...frame, id: toGolden.get(frame.id as number) }))
  return { h, ours, recordedFrame: (method: string) => recorded.filter(frame => frame.method === method) }
}
function firstText(name: string): string {
  const turn = golden(name, 'in').find(frame => frame.method === 'turn/start')!
  return ((turn.params as Json).input as Json[])[0].text as string
}
/** Sends the probe's first message as soon as the thread is ready. */
function sendOnReady(name: string, extra?: (frame: Json, h: ReturnType<typeof harness>) => CodexCommand[]): Driver['act'] {
  let sent = false
  return (frame, h) => {
    if (!sent && h.state.ready) { sent = true; return [{ type: 'send', id: `${name}-m1`, text: firstText(name) }] }
    return extra?.(frame, h) ?? []
  }
}
function answerOnPrompt(answer: (prompt: PendingPrompt) => AgentChatAnswer): (frame: Json, h: ReturnType<typeof harness>) => CodexCommand[] {
  return frame => frame.method === 'item/commandExecution/requestApproval' || frame.method === 'item/fileChange/requestApproval' || frame.method === 'item/tool/requestUserInput'
    ? [{ type: 'answer', ...answer({ id: `request:${String(frame.id)}` } as PendingPrompt) }] : []
}
const kinds = (items: ChatItem[]) => items.map(entry => entry.kind)

describe('codex golden replay: turns', () => {
  it('turn_text: ready after thread/start, streams pong and stores it whole', () => {
    const { h, ours, recordedFrame } = replay('turn_text', { act: sendOnReady('turn_text') })
    expect(ours('turn/start').map(frame => frame.params)).toEqual(recordedFrame('turn/start').map(frame => frame.params))
    expect(h.written[0]).toEqual({ id: 1, method: 'initialize', params: { clientInfo: { name: 'dark-mechanicus', version: '1.2.3' }, capabilities: { experimentalApi: true } } })
    expect(h.written[1]).toEqual({ method: 'initialized' })
    expect(h.written[2]).toEqual({ id: 2, method: 'thread/start', params: { cwd: 'C:/fixture', sandbox: 'workspace-write', approvalPolicy: 'on-request', developerInstructions: 'Be brief.', approvalsReviewer: 'user' } })
    const id = 'msg_0fb93b0b906aa53e016b1053e7b9ac87d1923c92ddbbe3b86a'
    expect(h.deltas(id)).toBe('pong')
    expect(h.items()).toEqual([
      { kind: 'user_message', id: 'turn_text-m1', at, text: 'Reply with exactly the word: pong' },
      { kind: 'assistant_text', id, at, text: 'pong' }
    ])
    expect(h.events.filter(event => event.type === 'status').map(event => (event as { status: string }).status)).toEqual(['starting', 'idle', 'busy', 'idle'])
    expect(h.state).toMatchObject({ threadId: '01a237c7-a863-7f73-9160-82ca45e22707', turnActive: false, turnId: null })
  })

  it('interrupt: Stop sends turn/interrupt {threadId, turnId}, closes the open reply and records turn_stopped', () => {
    let stopped = false
    const { h, ours, recordedFrame } = replay('interrupt', { act: sendOnReady('interrupt', frame => {
      if (stopped || frame.method !== 'item/started' || ((frame.params as Json).item as Json).type !== 'agentMessage') return []
      stopped = true
      return [{ type: 'interrupt' }]
    }) })
    expect(ours('turn/interrupt')).toEqual(recordedFrame('turn/interrupt'))
    expect(kinds(h.items())).toEqual(['user_message', 'assistant_text', 'turn_stopped'])
    expect(h.items()[1]).toMatchObject({ id: 'msg_0b1e38650e9cedaf016b105834eca887d1b9c2d54a3110796e', text: 'At' })
    expect(h.items()[2].id).toBe('stopped:01a237d8-7184-7f40-a549-5a77f30bd955')
  })

  it('steer: a message while busy steers with expectedTurnId and the abandoned reply is closed', () => {
    let steered = false
    const steer = (golden('steer', 'in').find(frame => frame.method === 'turn/steer')!.params as Json).input as Json[]
    const { h, ours, recordedFrame } = replay('steer', { act: sendOnReady('steer', frame => {
      if (steered || frame.method !== 'item/agentMessage/delta') return []
      steered = true
      return [{ type: 'send', id: 'steer-m2', text: steer[0].text as string }]
    }) })
    expect(ours('turn/steer')).toEqual(recordedFrame('turn/steer'))
    expect(ours('turn/start')).toHaveLength(1)
    expect(h.items().map(entry => entry.kind === 'assistant_text' || entry.kind === 'user_message' ? entry.text : entry.kind)).toEqual([
      'Count from 1 to 40, one number per line, slowly. Do not use any tools.', 'Stop counting now and reply only with the word STEERED.', '1  \n', 'STEERED'
    ])
  })
})

describe('codex golden replay: models and resume', () => {
  it('models: set_model is stored and sent as the next turn/start model and effort', () => {
    let chosen = false
    const { ours, recordedFrame } = replay('models', { act: (_frame, h) => {
      if (chosen || !h.state.ready) return []
      chosen = true
      return [{ type: 'set_model', model: 'gpt-6.2-astra', effort: 'low' }, { type: 'send', id: 'models-m1', text: firstText('models') }]
    } })
    expect(ours('turn/start').map(frame => frame.params)).toEqual(recordedFrame('turn/start').map(frame => frame.params))
  })

  it('resume: thread/resume with excludeTurns; the response turns are ignored and the next turn streams', () => {
    const threadId = '01a237c7-a863-7f73-9160-82ca45e22707'
    const { h, ours, recordedFrame } = replay('resume', { thread: resumeOf(threadId), act: sendOnReady('resume') })
    expect(ours('thread/resume')).toEqual(recordedFrame('thread/resume').map(frame => ({ ...frame, params: { ...(frame.params as Json), developerInstructions: 'Be brief.', excludeTurns: true } })))
    expect(ours('thread/start')).toEqual([])
    expect(h.items().map(entry => entry.kind === 'assistant_text' || entry.kind === 'user_message' ? entry.text : entry.kind)).toEqual([firstText('resume'), 'pong'])
    expect(h.state.threadId).toBe(threadId)
  })

  it('resume_errors: a thread held by another writer fails the start and keeps the stored id', () => {
    const { h } = replay('resume_errors', { thread: resumeOf('01a237c7-a863-7f73-9160-82ca45e22707'), act: () => [] })
    expect(h.state).toMatchObject({ ready: false, threadId: '01a237c7-a863-7f73-9160-82ca45e22707' })
    expect(h.events.at(-1)).toEqual({ type: 'status', status: 'failed', detail: 'thread 01a237c7-a863-7f73-9160-82ca45e22707 already has an active writer' })
    expect(h.written.filter(frame => frame.method === 'thread/start')).toEqual([])
  })
})

describe('codex golden replay: prompts, to-dos and changes', () => {
  it('approval_command: holds an approval PendingPrompt, then Allow encodes {id, result:{decision:"accept"}}', () => {
    let held: PendingPrompt | null = null
    const { h, ours, recordedFrame } = replay('approval_command', { act: sendOnReady('approval_command', (frame, hh) => {
      if (frame.method !== 'item/commandExecution/requestApproval') return []
      held = hh.prompt()
      return [{ type: 'answer', promptId: held!.id, optionId: 'allow_once' }]
    }) })
    expect(held).toMatchObject({ id: 'request:0', kind: 'approval', attributed: true, threadId: null, arbitration: { state: 'off', reason: null },
      options: [{ id: 'allow_once', label: 'Allow' }, { id: 'allow_chat', label: 'Allow for this chat' }, { id: 'deny', label: 'Deny' }] })
    expect(h.written.find(frame => frame.id === 0)).toEqual({ id: 0, result: { decision: 'accept' } })
    expect(golden('approval_command', 'in').find(frame => frame.id === 0)).toEqual({ id: 0, result: { decision: 'accept' } })
    // The probe forced `approvalPolicy: untrusted` on this turn to provoke the approval; DM's turns keep the thread's policy.
    expect(ours('turn/start').map(frame => frame.params)).toEqual(recordedFrame('turn/start').map(frame => {
      const { approvalPolicy: _forced, ...params } = frame.params as Json
      return params
    }))
    const tool = h.items().find(entry => entry.kind === 'tool_call')
    expect(tool).toMatchObject({ id: 'exec-a63b6e6f-3306-44d9-99e2-a3d6cc349bf7', name: 'shell', status: 'completed', resultSummary: 'set\r\n' })
    expect(kinds(h.items())).toEqual(['user_message', 'assistant_text', 'tool_call', 'approval_request', 'approval_decision', 'assistant_text'])
    expect(h.prompt()).toBeNull()
  })

  it('approval_decline: Deny encodes decline and the declined command is denied', () => {
    const { h } = replay('approval_decline', { act: sendOnReady('approval_decline', answerOnPrompt(prompt => ({ promptId: prompt.id, optionId: 'deny' }))) })
    expect(h.written.find(frame => frame.id === 0)).toEqual(golden('approval_decline', 'in').find(frame => frame.id === 0))
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ status: 'denied' })
  })

  it('approval_file: the approval names the fileChange item paths and the Changes card gets a completed write', () => {
    let held: PendingPrompt | null = null
    const { h } = replay('approval_file', { act: sendOnReady('approval_file', (frame, hh) => {
      if (frame.method !== 'item/fileChange/requestApproval') return []
      held = hh.prompt()
      return [{ type: 'answer', promptId: held!.id, optionId: 'allow_once' }]
    }) })
    expect(held).toMatchObject({ kind: 'approval', title: 'Change files', request: { kind: 'file_edit', missing: 0, text: 'path: "C:/fixture\\\\hello.txt"\ntype: "add"\ndiff: "hello\\n"' }, tool: { name: 'apply_patch', input: { paths: ['C:/fixture\\hello.txt'] } } })
    expect(h.written.find(frame => frame.id === 0)).toEqual({ id: 0, result: { decision: 'accept' } })
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ id: 'exec-7549c853-7593-47ba-869c-522de7c392f2', name: 'write', status: 'completed',
      input: { path: 'C:/fixture\\hello.txt', kind: 'add', diff: 'hello\n' } })
  })
})

describe('codex golden replay: to-dos and questions', () => {
  it('plan_diff: turn/plan/updated becomes the thread to-dos with the existing states', () => {
    const { h } = replay('plan_diff', { act: sendOnReady('plan_diff', answerOnPrompt(prompt => ({ promptId: prompt.id, optionId: 'allow_once' }))) })
    expect(h.events.filter(event => event.type === 'todos')).toEqual([
      { type: 'todos', threadId: null, phases: [{ name: '', tasks: [{ id: null, content: 'Create hello.txt', status: 'in_progress' }, { id: null, content: 'Report', status: 'pending' }] }] },
      { type: 'todos', threadId: null, phases: [{ name: '', tasks: [{ id: null, content: 'Create hello.txt', status: 'completed' }, { id: null, content: 'Report', status: 'completed' }] }] }
    ])
  })

  it('question: a requestUserInput question with isOther, answered {answers:{id:{answers}}}', () => {
    let held: PendingPrompt | null = null
    const { h } = replay('question', { act: sendOnReady('question', (frame, hh) => {
      if (frame.method !== 'item/tool/requestUserInput') return []
      held = hh.prompt()
      return [{ type: 'answer', promptId: held!.id, optionId: 'option_0' }]
    }) })
    expect(held).toMatchObject({ kind: 'question', title: 'Which colour do you prefer?', multi: false,
      options: [{ id: 'option_0', label: 'Red (Recommended)', description: 'Choose red.' }, { id: 'option_1', label: 'Blue', description: 'Choose blue.' }, { id: 'text', label: 'Other' }] })
    expect(h.written.find(frame => frame.id === 0)).toEqual(golden('question', 'in').find(frame => frame.id === 0))
    expect(h.items().find(entry => entry.kind === 'user_message' && entry.id === 'answer:request:0')).toMatchObject({ text: 'Red (Recommended)' })
  })
})

// ---- Unit behaviour -------------------------------------------------------------------------------------------

function commandRequest(id: number, extra: Json = {}): Json {
  return { id, method: 'item/commandExecution/requestApproval', params: { threadId: 'T1', turnId: 'U1', itemId: 'exec-1', startedAtMs: 1, command: 'dir', cwd: 'C:/fixture', ...extra } }
}

describe('what a codex approval shows', () => {
  it('is the whole command with its folder and every other field asked for, and the reason as the detail', () => {
    const h = running(), command = `echo ${'z'.repeat(5_000)} && del /q C:\\\\`
    h.feed(commandRequest(5, { command, reason: 'To tidy up', networkApprovalContext: { host: 'evil.example' } }))
    expect(h.prompt()).toMatchObject({ detail: 'To tidy up', request: { kind: 'command', outsideSandbox: false, missing: 0,
      text: `command: ${JSON.stringify(command)}\ncwd: "C:/fixture"\nnetworkApprovalContext: {"host":"evil.example"}` } })
  })

  it('is the whole of every parsed action when Codex sends no command line', () => {
    const h = running(), long = `echo ${'z'.repeat(5_000)}`
    h.feed(commandRequest(5, { command: null, commandActions: [{ type: 'unknown', command: long }, { type: 'unknown', command: 'del /q dist' }] }))
    expect(h.prompt()).toMatchObject({ request: { missing: 0, text: `command: ${JSON.stringify(`${long}\ndel /q dist`)}\ncwd: "C:/fixture"` } })
  })

  it('is the whole diff of every file changed, and says so when Codex named none', () => {
    const h = running(), diff = `${'+x\n'.repeat(1_000)}+last`, ask = (id: string, itemId: string) => ({ id, method: 'item/fileChange/requestApproval', params: { threadId: 'T1', turnId: 'U1', itemId, startedAtMs: 1, reason: null, grantRoot: null } })
    h.feed({ method: 'item/started', params: { threadId: 'T1', turnId: 'U1', item: { type: 'fileChange', id: 'patch-1', status: 'inProgress',
      changes: [{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff }, { path: 'b.ts', kind: { type: 'delete' }, diff: '-gone' }] } } })
    h.feed(ask('f1', 'patch-1'))
    expect(h.prompt()).toMatchObject({ request: { kind: 'file_edit', missing: 0,
      text: `path: "a.ts"\ntype: "update"\nmove_path: null\ndiff: ${JSON.stringify(diff)}\n\npath: "b.ts"\ntype: "delete"\ndiff: "-gone"` } })
    h.send({ type: 'answer', promptId: 'request:f1', optionId: 'deny' })
    h.feed(ask('f2', 'unknown'))
    expect(h.prompt()).toMatchObject({ request: { text: 'Codex did not say which files.' } })
  })
})

describe('codex answers encode to the schema shapes', () => {
  it.each([['allow_once', 'accept'], ['allow_chat', 'acceptForSession'], ['deny', 'decline']] as const)('command %s → %s', (optionId, decision) => {
    const h = running()
    h.feed(commandRequest(5))
    expect(h.send({ type: 'answer', promptId: 'request:5', optionId })).toEqual([{ id: 5, result: { decision } }])
    expect(h.items().find(entry => entry.kind === 'approval_decision')).toMatchObject({ requestId: 'request:5', decision: optionId, decidedBy: 'person' })
  })

  it.each([['allow_once', 'accept'], ['allow_chat', 'acceptForSession'], ['deny', 'decline']] as const)('file change %s → %s', (optionId, decision) => {
    const h = running()
    h.feed({ id: 'f1', method: 'item/fileChange/requestApproval', params: { threadId: 'T1', turnId: 'U1', itemId: 'patch-1', startedAtMs: 1, reason: null, grantRoot: null } })
    expect(h.send({ type: 'answer', promptId: 'request:f1', optionId })).toEqual([{ id: 'f1', result: { decision } }])
  })

  it('humanCommand hides Allow for this chat and refuses it', () => {
    const h = running()
    h.feed(commandRequest(6, { kind: 'humanCommand' }))
    expect(h.prompt()?.options.map(option => option.id)).toEqual(['allow_once', 'deny'])
    expect(h.send({ type: 'answer', promptId: 'request:6', optionId: 'allow_chat' })).toEqual([])
    expect(h.send({ type: 'answer', promptId: 'request:6', optionId: 'allow_once' })).toEqual([{ id: 6, result: { decision: 'accept' } }])
  })

  it('a permissions approval replies with the requested profile and a scope, or none on Deny', () => {
    const permissions = { fileSystem: { write: ['C:/fixture/out'] }, network: { enabled: true } }
    const request = (id: number) => ({ id, method: 'item/permissions/requestApproval', params: { threadId: 'T1', turnId: 'U1', itemId: 'perm', startedAtMs: 1, cwd: 'C:/fixture', reason: 'Needs output', permissions } })
    const h = running()
    h.feed(request(7)); h.feed(request(8)); h.feed(request(9))
    expect(h.send({ type: 'answer', promptId: 'request:7', optionId: 'allow_once' })).toEqual([{ id: 7, result: { permissions, scope: 'turn' } }])
    expect(h.send({ type: 'answer', promptId: 'request:8', optionId: 'allow_chat' })).toEqual([{ id: 8, result: { permissions, scope: 'session' } }])
    expect(h.send({ type: 'answer', promptId: 'request:9', optionId: 'deny' })).toEqual([{ id: 9, result: { permissions: {} } }])
  })

  it('a multi-question requestUserInput is one form, answered in one reply, with isOther free text', () => {
    const h = running()
    h.feed({ id: 10, method: 'item/tool/requestUserInput', params: { threadId: 'T1', turnId: 'U1', itemId: 'call-q', questions: [
      { id: 'colour', header: 'Colour', question: 'Which colour?', isOther: true, isSecret: false, options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }] },
      { id: 'size', header: 'Size', question: 'Which size?', isOther: false, isSecret: false, options: [{ label: 'S', description: 's' }, { label: 'L', description: 'l' }] }
    ], isBlocking: true, autoResolutionMs: null } })
    const prompt = h.prompt()!
    expect(prompt).toMatchObject({ kind: 'question', title: 'Answer 2 questions', options: [], form: { fields: [
      { id: 'field_0', multi: false, text: 'other', required: true }, { id: 'field_1', multi: false, text: 'none', required: true }] } })
    expect(h.send({ type: 'answer', promptId: prompt.id, fields: [{ fieldId: 'field_0', optionIds: ['option_0', 'option_1'] }, { fieldId: 'field_1', optionIds: ['option_1'] }] })).toEqual([])
    expect(h.send({ type: 'answer', promptId: prompt.id, fields: [{ fieldId: 'field_0', optionIds: [], text: 'Green' }, { fieldId: 'field_1', optionIds: ['option_1'] }] }))
      .toEqual([{ id: 10, result: { answers: { colour: { answers: ['Green'] }, size: { answers: ['L'] } } } }])
  })
})

describe('codex security: secrets, refusals and masking', () => {
  it('a secret question is never shown: it gets an empty answer, an error item, and nothing typed is stored', () => {
    const h = running()
    h.feed({ id: 11, method: 'item/tool/requestUserInput', params: { threadId: 'T1', turnId: 'U1', itemId: 'call-s', questions: [
      { id: 'pw', header: 'Password', question: 'Your password?', isOther: false, isSecret: true, options: null }
    ], isBlocking: true, autoResolutionMs: null } })
    expect(h.written.at(-1)).toEqual({ id: 11, result: { answers: { pw: { answers: [] } } } })
    expect(h.events.some(event => event.type === 'pending')).toBe(false)
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message: CODEX_SECRET_INPUT_MESSAGE })])
  })

  it('a secret question beside a shown one: only the shown one is asked, and the secret is answered empty', () => {
    const h = running()
    h.feed({ id: 12, method: 'item/tool/requestUserInput', params: { threadId: 'T1', turnId: 'U1', itemId: 'call-m', questions: [
      { id: 'pw', header: 'Password', question: 'Your password?', isSecret: true },
      { id: 'name', header: 'Name', question: 'Your name?', isOther: false, isSecret: false, options: null }
    ] } })
    const prompt = h.prompt()!
    expect(prompt).toMatchObject({ title: 'Your name?', options: [{ id: 'text', label: 'Answer' }] })
    expect(JSON.stringify(h.events)).not.toContain('Your password?')
    expect(h.send({ type: 'answer', promptId: prompt.id, optionId: 'text', text: 'Ada' })).toEqual([{ id: 12, result: { answers: { name: { answers: ['Ada'] }, pw: { answers: [] } } } }])
  })

  it('MCP elicitation is declined with an error item', () => {
    const h = running()
    h.feed({ id: 13, method: 'mcpServer/elicitation/request', params: { threadId: 'T1', turnId: 'U1', serverName: 'docs', mode: 'form', message: 'Sign in', requestedSchema: { type: 'object', properties: {} } } })
    expect(h.written.at(-1)).toEqual({ id: 13, result: { action: 'decline' } })
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message: CODEX_ELICITATION_MESSAGE })])
  })

  it.each(['item/tool/call', 'applyPatchApproval', 'execCommandApproval', 'account/chatgptAuthTokens/refresh', 'attestation/generate', 'future/unknown'])(
    '%s gets a JSON-RPC error so the turn never hangs', method => {
      const h = running()
      h.feed({ id: 14, method, params: {} })
      expect(h.written.at(-1)).toEqual({ id: 14, error: { code: -32601, message: CODEX_UNSUPPORTED_REQUEST } })
      expect(h.items()).toEqual([expect.objectContaining({ kind: 'error' })])
      expect(h.events.some(event => event.type === 'pending')).toBe(false)
    })
})

describe('codex security: masking', () => {
  it('masks claim and grant tokens split across reply deltas', () => {
    const h = running()
    h.feed({ method: 'item/started', params: { item: { type: 'agentMessage', id: 'msg-1', text: '' } } })
    const text = `Here: ${CLAIM} and ${GRANT} done`
    for (let index = 0; index < text.length; index += 7) h.feed({ method: 'item/agentMessage/delta', params: { itemId: 'msg-1', delta: text.slice(index, index + 7) } })
    h.feed({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'msg-1', text } } })
    const streamed = h.deltas('msg-1'), stored = JSON.stringify(h.events)
    expect(streamed).toBe('Here: [claim token masked] and [grant token masked] done')
    expect(stored).not.toContain('fixtureSecret')
    expect(stored).not.toContain('aaaaaaaaaaaaaaaa')
    expectValidEvents(h.events)
  })

  it('masks tokens in tool output, errors, JSON-RPC error responses and the stderr detail', () => {
    const h = running()
    h.feed({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'exec-9', command: `echo ${CLAIM}`, cwd: 'C:/fixture', status: 'inProgress', commandActions: [] } } })
    for (const piece of [CLAIM.slice(0, 20), CLAIM.slice(20), ` ${GRANT.slice(0, 12)}`, `${GRANT.slice(12)}\r\n`])
      h.feed({ method: 'item/commandExecution/outputDelta', params: { itemId: 'exec-9', delta: piece } })
    h.feed({ method: 'item/completed', params: { item: { type: 'commandExecution', id: 'exec-9', command: `echo ${CLAIM}`, cwd: 'C:/fixture', status: 'failed', aggregatedOutput: `${CLAIM} ${GRANT}\r\n`, commandActions: [] } } })
    h.feed({ method: 'error', params: { threadId: 'T1', turnId: 'U1', willRetry: false, error: { message: `failed with ${GRANT}`, codexErrorInfo: null, additionalDetails: CLAIM } } })
    h.send({ type: 'send', id: 'm2', text: 'again' })
    h.feed({ id: 4, error: { code: -32600, message: `steer refused ${CLAIM}` } })
    const stored = JSON.stringify(h.events)
    expect(stored).not.toContain('fixtureSecret')
    expect(stored).not.toContain('aaaaaaaaaaaaaaaa')
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ status: 'failed', resultSummary: '[claim token masked] [grant token masked]\r\n' })
    expect(h.items().find(entry => entry.kind === 'error')).toMatchObject({ message: 'failed with [grant token masked]\n[claim token masked]' })
    expect(codexStderrDetail(`2026-12-02T17:00:00.000000Z ERROR codex_core::session: token ${CLAIM}\r\n2026-12-02T17:00:01.000000Z ERROR x: ${GRANT}\r\n`))
      .toBe('ERROR codex_core::session: token [claim token masked]\nERROR x: [grant token masked]')
    expectValidEvents(h.events)
  })
})

describe('codex turns, correlation and robustness', () => {
  it('is ready only after the thread response; nothing is sent before', () => {
    const h = harness()
    h.init()
    expect(h.send({ type: 'send', id: 'early', text: 'hi' })).toEqual([])
    h.feed({ id: 1, result: {} })
    expect(h.state.ready).toBe(false)
    expect(h.send({ type: 'send', id: 'early', text: 'hi' })).toEqual([])
    h.feed({ id: 2, result: { thread: { id: 'T9', turns: [{ id: 'old', items: [{ type: 'agentMessage', id: 'old-msg', text: 'history' }] }] } } })
    expect(h.state).toMatchObject({ ready: true, threadId: 'T9' })
    expect(h.items()).toEqual([])
    expect(h.send({ type: 'send', id: 'm1', text: 'hi', images: [{ path: 'C:/store/img.png' }] })).toEqual([{ id: 3, method: 'turn/start',
      params: { threadId: 'T9', input: [{ type: 'text', text: 'hi' }, { type: 'localImage', path: 'C:/store/img.png' }], disabledPluginIds: DISABLED, approvalsReviewer: 'user' } }])
  })

  it('resume init lines: initialize, then initialized and thread/resume with excludeTurns', () => {
    const h = harness()
    expect(h.init(resumeOf('T5', { model: 'gpt-6.2-astra', effort: 'high' }))).toEqual([{ id: 1, method: 'initialize', params: { clientInfo: { name: 'dark-mechanicus', version: '1.2.3' }, capabilities: { experimentalApi: true } } }])
    expect(h.init(resumeOf('T5'))).toEqual([])
    expect(h.feed({ id: 1, result: {} })).toEqual([{ method: 'initialized' }, { id: 2, method: 'thread/resume', params: {
      threadId: 'T5', cwd: 'C:/fixture', sandbox: 'workspace-write', approvalPolicy: 'on-request', developerInstructions: 'Be brief.', model: 'gpt-6.2-astra', approvalsReviewer: 'user', excludeTurns: true } }])
    h.feed({ id: 2, result: { thread: { id: 'T5' } } })
    expect(h.send({ type: 'send', id: 'm', text: 'x' })[0]).toMatchObject({ params: { model: 'gpt-6.2-astra', effort: 'high' } })
  })

  it('an unknown resumed thread starts a new one with an error item; other errors fail', () => {
    const h = harness()
    h.init(resumeOf('00000000-0000-7000-8000-000000000000'))
    h.feed({ id: 1, result: {} })
    expect(h.feed({ id: 2, error: { code: -32600, message: 'no rollout found for thread id 00000000-0000-7000-8000-000000000000' } }))
      .toEqual([{ id: 3, method: 'thread/start', params: expect.objectContaining({ approvalsReviewer: 'user' }) }])
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message: 'Previous Codex thread not found; started a new one.' })])
    h.feed({ id: 3, result: { thread: { id: 'T-new' } } })
    expect(h.state).toMatchObject({ ready: true, threadId: 'T-new' })
  })
})

describe('codex turns: Stop and steer', () => {
  it('Stop before the turn id is kept and sent when the turn/start response gives it; Stop when idle sends nothing', () => {
    const h = ready()
    expect(h.send({ type: 'interrupt' })).toEqual([])
    h.send({ type: 'send', id: 'm1', text: 'go' })
    expect(h.send({ type: 'interrupt' })).toEqual([])
    expect(h.feed({ id: 3, result: { turn: { id: 'U7' } } })).toEqual([{ id: 4, method: 'turn/interrupt', params: { threadId: 'T1', turnId: 'U7' } }])
    h.feed({ method: 'turn/completed', params: { threadId: 'T1', turn: { id: 'U7', status: 'interrupted', items: [] } } })
    expect(h.items().at(-1)).toMatchObject({ kind: 'turn_stopped' })
    expect(h.state).toMatchObject({ turnActive: false, stopPending: false })
  })

  it('correlates out-of-order responses by id; a refused steer is queued and sent after turn/completed', () => {
    const h = ready()
    h.send({ type: 'send', id: 'm1', text: 'one' })
    h.feed({ method: 'turn/started', params: { threadId: 'T1', turn: { id: 'U2' } } })
    expect(h.send({ type: 'send', id: 'm2', text: 'two' })).toEqual([{ id: 4, method: 'turn/steer', params: { threadId: 'T1', expectedTurnId: 'U2', input: [{ type: 'text', text: 'two' }] } }])
    h.feed({ id: 4, error: { code: -32600, message: 'no active turn to steer' } })
    h.feed({ id: 3, result: { turn: { id: 'U2' } } })
    expect(h.events.filter(event => event.type === 'queued')).toEqual([{ type: 'queued', count: 1 }])
    expect(h.feed({ method: 'turn/completed', params: { threadId: 'T1', turn: { id: 'U2', status: 'completed' } } }))
      .toEqual([{ id: 5, method: 'turn/start', params: { threadId: 'T1', input: [{ type: 'text', text: 'two' }], disabledPluginIds: DISABLED, approvalsReviewer: 'user' } }])
    expect(h.state).toMatchObject({ turnActive: true, queue: [] })
    expect(h.feed({ id: 3, result: {} })).toEqual([])
    expect(h.state.skipped).toBe(1)
  })
})

describe('codex robustness', () => {
  it('fragmented and interleaved reply and reasoning deltas stay apart and are stored whole', () => {
    const h = running()
    h.feed({ method: 'item/started', params: { item: { type: 'reasoning', id: 'r1', summary: [], content: [] } } })
    h.feed({ method: 'item/started', params: { item: { type: 'agentMessage', id: 'a1', text: '' } } })
    for (const [itemId, delta] of [['a1', 'Hel'], ['r1', 'Thin'], ['a1', 'lo'], ['r1', 'king']])
      h.feed({ method: itemId === 'r1' ? 'item/reasoning/summaryTextDelta' : 'item/agentMessage/delta', params: { itemId, delta, summaryIndex: 0 } })
    h.feed({ method: 'item/completed', params: { item: { type: 'reasoning', id: 'r1' } } })
    h.feed({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'a1', text: 'Hello' } } })
    expect(h.deltas('a1')).toBe('Hello')
    expect(h.deltas('r1:summary')).toBe('Thinking')
    expect(h.events).toContainEqual({ type: 'stream_end', itemId: 'r1:summary' })
    expect(h.items()).toEqual([{ kind: 'assistant_text', id: 'a1', at, text: 'Hello' }])
  })

  it('an unknown notification, a malformed line and an unknown response are skipped without throwing', () => {
    const h = running('ns:')
    expect(() => h.feed({ method: 'thread/realtime/started', params: { x: 1 } })).not.toThrow()
    expect(() => h.feed('not json')).not.toThrow()
    expect(() => h.feed({ id: 99, result: {} })).not.toThrow()
    expect(() => h.feed({ method: 'item/completed', params: null })).not.toThrow()
    expect(h.events).toEqual([])
    h.feed(commandRequest(0))
    expect(h.prompt()?.id).toBe('ns:request:0')
  })

  it('a failed turn/start returns the chat to idle with a masked error', () => {
    const h = ready()
    h.send({ type: 'send', id: 'm1', text: 'go' })
    h.feed({ id: 3, error: { code: -32600, message: `bad ${CLAIM}` } })
    expect(h.items().at(-1)).toMatchObject({ kind: 'error', message: 'bad [claim token masked]' })
    expect(h.state.turnActive).toBe(false)
    expect(h.events.at(-1)).toEqual({ type: 'status', status: 'idle' })
  })
})

describe('codex failed turns and launch specs', () => {
  it('a failed turn/start starts the next queued message instead of stranding it', () => {
    const h = ready()
    h.send({ type: 'send', id: 'a', text: 'A' })
    expect(h.send({ type: 'send', id: 'b', text: 'B' })).toEqual([])
    expect(h.feed({ id: 3, error: { code: -32600, message: 'turn refused' } }))
      .toEqual([{ id: 4, method: 'turn/start', params: { threadId: 'T1', input: [{ type: 'text', text: 'B' }], disabledPluginIds: DISABLED, approvalsReviewer: 'user' } }])
    expect(h.state).toMatchObject({ turnActive: true, queue: [] })
    expect(h.events.filter(event => event.type === 'queued')).toEqual([{ type: 'queued', count: 1 }, { type: 'queued', count: 0 }])
    expect(h.events.some(event => event.type === 'status' && event.status === 'idle')).toBe(false)
  })

  it('takes DM-1097\'s CodexThreadSpec as it is', () => {
    const codexThread: CodexThread = { threadId: null, excludeTurns: false, cwd: 'C:/fixture', sandbox: 'workspace-write',
      approvalPolicy: 'on-request', approvalsReviewer: 'user', developerInstructions: 'Be brief.', disabledPluginIds: DISABLED, model: null, effort: null }
    const h = harness()
    h.init(codexThread)
    expect(h.feed({ id: 1, result: {} })[1]).toEqual({ id: 2, method: 'thread/start', params: {
      cwd: 'C:/fixture', sandbox: 'workspace-write', approvalPolicy: 'on-request', developerInstructions: 'Be brief.', approvalsReviewer: 'user' } })
    h.feed({ id: 2, result: { thread: { id: 'T1' } } })
    expect(h.send({ type: 'send', id: 'm', text: 'x' })[0].params).toEqual({ threadId: 'T1', input: [{ type: 'text', text: 'x' }], disabledPluginIds: DISABLED, approvalsReviewer: 'user' })
  })
})

describe('codex output bounds', () => {
  it('keeps stored running output bounded and masks a token straddling the shown limit', () => {
    const h = running()
    h.feed({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'exec-big', command: 'build', cwd: 'C:/fixture', status: 'inProgress', commandActions: [] } } })
    const head = 'x'.repeat(3990)
    for (const delta of [head, CLAIM.slice(0, 30), `${CLAIM.slice(30)}\n`, ...Array.from({ length: 200 }, () => 'y'.repeat(10_000))])
      h.feed({ method: 'item/commandExecution/outputDelta', params: { itemId: 'exec-big', delta } })
    expect(h.state.outputs.get('exec-big')!.length).toBeLessThanOrEqual(4512)
    const tool = h.items().find(entry => entry.kind === 'tool_call' && entry.id === 'exec-big')
    expect(tool).toMatchObject({ status: 'running' })
    const summary = (tool as Extract<ChatItem, { kind: 'tool_call' }>).resultSummary!
    expect(summary.length).toBeLessThanOrEqual(4000)
    expect(summary.startsWith(`${head}[claim`)).toBe(true)
    expect(JSON.stringify(h.events)).not.toContain('fixtureSecret')
  })
})

describe('codex MCP calls', () => {
  const call = (method: string, extra: Json): Json => ({ method, params: { item: { type: 'mcpToolCall', id: 'mcp-1', server: 'docs', tool: 'search', arguments: { q: 'x', limit: 3, deep: null, flags: { a: 1 } }, ...extra } } })

  it('shows the server, tool and arguments, then its progress, then its text result', () => {
    const h = running()
    h.feed(call('item/started', { status: 'inProgress' }))
    expect(h.items()).toEqual([{ kind: 'tool_call', id: 'mcp-1', at, name: 'mcp__docs__search', status: 'running', input: { q: 'x', limit: 3, deep: null, flags: '{"a":1}' }, resultSummary: null }])
    h.feed({ method: 'item/mcpToolCall/progress', params: { itemId: 'mcp-1', message: 'Half way' } })
    expect(h.items()).toEqual([expect.objectContaining({ status: 'running', resultSummary: 'Half way' })])
    h.feed(call('item/completed', { status: 'completed', result: { content: [{ type: 'text', text: 'One' }, { type: 'image' }, { type: 'text', text: 'Two' }] } }))
    h.feed({ method: 'item/mcpToolCall/progress', params: { itemId: 'mcp-1', message: 'Too late' } })
    expect(h.items()).toEqual([expect.objectContaining({ status: 'completed', resultSummary: 'One\nTwo' })])
    expectValidEvents(h.events)
  })

  it.each([
    [{ status: 'completed', result: 'plain' }, 'completed', 'plain'],
    [{ status: 'completed', result: { content: [], structuredContent: { n: 1 } } }, 'completed', '{"content":[],"structuredContent":{"n":1}}'],
    [{ status: 'completed', result: null }, 'completed', null],
    [{ status: 'failed', error: { message: 'no such server' }, arguments: null }, 'failed', 'no such server'],
    [{ status: 'future' }, 'completed', null]
  ])('a call ended by %j is %s with %j', (extra, status, resultSummary) => {
    const h = running()
    h.feed(call('item/completed', extra))
    expect(h.items()).toEqual([expect.objectContaining({ status, resultSummary })])
  })
})

describe('codex streams and files', () => {
  it('a reply whose first delta comes before its item/started is one reply', () => {
    const h = running()
    h.feed({ method: 'item/agentMessage/delta', params: { itemId: 'a1', delta: 'Hel' } })
    h.feed({ method: 'item/started', params: { item: { type: 'agentMessage', id: 'a1', text: '' } } })
    h.feed({ method: 'item/agentMessage/delta', params: { itemId: 'a1', delta: 'lo' } })
    h.feed({ method: 'item/completed', params: { item: { type: 'agentMessage', id: 'a1', text: 'Hello' } } })
    expect(h.deltas('a1')).toBe('Hello')
    expect(h.items()).toEqual([{ kind: 'assistant_text', id: 'a1', at, text: 'Hello' }])
  })

  it('raw reasoning text streams as thinking and ends with its item', () => {
    const h = running()
    h.feed({ method: 'item/reasoning/textDelta', params: { itemId: 'r1', delta: 'Hmm' } })
    h.feed({ method: 'item/completed', params: { item: { type: 'reasoning', id: 'r1' } } })
    expect(h.events).toEqual([{ type: 'delta', itemId: 'r1:reasoning', kind: 'thinking', text: 'Hmm' }, { type: 'stream_end', itemId: 'r1:reasoning' }])
  })

  it('a moved file names both paths', () => {
    const h = running()
    h.feed({ method: 'item/completed', params: { item: { type: 'fileChange', id: 'p1', status: 'completed', changes: [{ path: 'a.ts', kind: { type: 'update', move_path: 'b.ts' }, diff: '' }] } } })
    expect(h.items()).toEqual([expect.objectContaining({ name: 'edit', input: { path: 'a.ts', kind: 'update', movePath: 'b.ts', diff: '' } })])
  })

  it.each([
    { method: 'item/agentMessage/delta', params: { itemId: 'a1', delta: '' } },
    { method: 'item/commandExecution/outputDelta', params: { itemId: 'unknown', delta: 'x' } },
    { method: 'item/mcpToolCall/progress', params: { itemId: 'unknown', message: 'x' } },
    { method: 'item/started', params: {} },
    { params: {} }
  ])('skips %j', frame => {
    const h = running(), before = h.state.skipped
    expect(h.feed(frame)).toEqual([])
    expect(h.events).toEqual([])
    expect(h.state.skipped).toBe(before + 1)
  })
})

describe('codex turn endings', () => {
  it('ending a turn cancels its running tool and takes its prompt away', () => {
    const h = running()
    h.feed({ method: 'item/started', params: { item: { type: 'commandExecution', id: 'exec-1', command: 'dir', cwd: 'C:/fixture', status: 'inProgress' } } })
    h.feed(commandRequest(5))
    h.feed({ method: 'turn/completed', params: { turn: { status: 'interrupted' } } })
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ status: 'cancelled' })
    expect(h.items().at(-1)).toMatchObject({ kind: 'turn_stopped' })
    expect(h.prompt()).toBeNull()
    expect(h.send({ type: 'answer', promptId: 'request:5', optionId: 'allow_once' })).toEqual([])
  })

  it.each([
    [[], { status: 'failed', error: { message: 'Out of credit' } }, 'Out of credit'],
    [[], { status: 'failed' }, 'The Codex turn failed.'],
    [[{ method: 'error', params: {} }], { status: 'failed', error: { message: 'again' } }, 'Codex reported an error.']
  ])('after %j a turn ending as %j shows one error: %s', (before, turn, message) => {
    const h = running()
    for (const frame of before) h.feed(frame)
    h.feed({ method: 'turn/completed', params: { turn } })
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message })])
    expect(h.events.at(-1)).toEqual({ type: 'status', status: 'idle' })
  })

  it('an error Codex will retry is not shown', () => {
    const h = running()
    h.feed({ method: 'error', params: { willRetry: true, error: { message: 'Reconnecting' } } })
    expect(h.events).toEqual([])
  })

  it('a refused Stop shows its error and leaves the turn running', () => {
    const h = running(), [stop] = h.send({ type: 'interrupt' })
    expect(h.feed({ id: stop.id, error: { code: -32600, message: 'cannot stop' } })).toEqual([])
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message: 'cannot stop' })])
    expect(h.state.turnActive).toBe(true)
  })

  it('a steer refused after its turn ended starts a turn of its own', () => {
    const h = running(), [steer] = h.send({ type: 'send', id: 'm2', text: 'two' })
    h.feed({ method: 'turn/completed', params: { turn: { id: 'U1', status: 'completed' } } })
    expect(h.feed({ id: steer.id, error: { code: -32600, message: 'no active turn' } }))
      .toEqual([expect.objectContaining({ method: 'turn/start', params: expect.objectContaining({ input: [{ type: 'text', text: 'two' }] }) })])
  })

  it('a to-do status Codex adds later counts as pending', () => {
    const h = running()
    h.feed({ method: 'turn/plan/updated', params: { explanation: 'Plan', plan: [{ step: 'Look', status: 'future' }, { step: ' ', status: 'pending' }] } })
    expect(h.events).toEqual([{ type: 'todos', threadId: null, phases: [{ name: 'Plan', tasks: [{ id: null, content: 'Look', status: 'pending' }] }] }])
  })
})

describe('codex starts and models', () => {
  it.each([
    [[{ id: 1, error: { code: -32600 } }], 'Codex refused initialize.'],
    [[{ id: 1, result: {} }, { id: 2 }], 'Codex did not return a thread id.']
  ])('a start answered %j fails with its reason', (frames, detail) => {
    const h = harness()
    h.init()
    for (const frame of frames) h.feed(frame)
    expect(h.events.at(-1)).toEqual({ type: 'status', status: 'failed', detail })
    expect(h.state.ready).toBe(false)
  })

  it('lists models page by page, one listing at a time, and keeps why a listing failed', () => {
    const h = ready(), [first] = h.send({ type: 'list_models' })
    expect(h.send({ type: 'list_models' })).toEqual([])
    const [second] = h.feed({ id: first.id, result: { data: [{ id: 'a' }], nextCursor: 'c1' } })
    expect(second).toMatchObject({ method: 'model/list', params: { cursor: 'c1' } })
    h.feed({ id: second.id, result: { data: [{ id: 'b' }], nextCursor: null } })
    expect(h.state.models).toEqual({ done: 1, data: [{ id: 'a' }, { id: 'b' }], error: null, pages: null })
    const [again] = h.send({ type: 'list_models' })
    h.feed({ id: again.id, error: { code: -32600, message: 'offline' } })
    expect(h.state.models).toEqual({ done: 2, data: [], error: 'offline', pages: null })
  })

  it('a message of images alone sends no empty text, with a model chosen without an effort', () => {
    const h = ready()
    h.send({ type: 'set_model', model: 'gpt-6.2-astra' })
    const [turn] = h.send({ type: 'send', id: 'm1', text: '', images: [{ path: 'C:/store/a.png' }] })
    expect(turn.params).toEqual({ threadId: 'T1', input: [{ type: 'localImage', path: 'C:/store/a.png' }], disabledPluginIds: DISABLED, approvalsReviewer: 'user', model: 'gpt-6.2-astra' })
  })
})

describe('codex prompts beside the usual ones', () => {
  it('a request sent twice is held once, and one settled elsewhere gives way to the one before it', () => {
    const h = running()
    for (const id of [5, 5, 6]) h.feed(commandRequest(id))
    expect(h.events.filter(event => event.type === 'pending')).toHaveLength(2)
    h.feed({ method: 'serverRequest/resolved', params: { threadId: 'T1', requestId: 6 } })
    expect(h.prompt()?.id).toBe('request:5')
    h.feed({ method: 'serverRequest/resolved', params: { threadId: 'T1', requestId: 5 } })
    expect(h.prompt()).toBeNull()
  })

  it('a network approval without a command shows what it asks for', () => {
    const h = running()
    h.feed(commandRequest(5, { command: null, networkApprovalContext: { host: 'evil.example' } }))
    expect(h.prompt()).toMatchObject({ request: { text: 'cwd: "C:/fixture"\nnetworkApprovalContext: {"host":"evil.example"}' } })
  })

  it('a permissions request that names none grants none', () => {
    const h = running()
    h.feed({ id: 7, method: 'item/permissions/requestApproval' })
    expect(h.send({ type: 'answer', promptId: 'request:7', optionId: 'allow_once' })).toEqual([{ id: 7, result: { permissions: {}, scope: 'turn' } }])
  })
})

describe('codex questions beside the usual ones', () => {
  const ask = (id: number, questions: Json[]): Json => ({ id, method: 'item/tool/requestUserInput', params: { threadId: 'T1', turnId: 'U1', itemId: 'call-q', questions } })

  it.each([
    [{ id: 'q', question: 'Which?', header: 'Pick', isOther: false, options: [{ label: 'A' }, { description: 'no label' }] }, 'Which?', [{ id: 'option_0', label: 'A' }]],
    [{ id: 'q', header: 'Pick', options: [] }, 'Pick', [{ id: 'text', label: 'Answer' }]],
    [{ id: 'q' }, 'Codex asks', [{ id: 'text', label: 'Answer' }]]
  ])('the question %j is shown as "%s"', (question, title, options) => {
    const h = running()
    h.feed(ask(10, [question]))
    expect(h.prompt()).toMatchObject({ kind: 'question', title, options })
  })

  it('refuses an answer of the wrong shape or to no question, and keeps the prompt', () => {
    const h = running()
    h.feed(ask(10, [{ id: 'one', question: 'One?', options: [{ label: 'A' }] }]))
    expect(h.send({ type: 'answer', promptId: 'request:10', fields: [{ fieldId: 'field_0', optionIds: ['option_0'] }] })).toEqual([])
    h.feed(ask(11, [{ id: 'one', question: 'One?', options: [{ label: 'A' }] }, { id: 'two', question: 'Two?' }]))
    expect(h.prompt()).toMatchObject({ form: { fields: [{ text: 'none' }, { text: 'only' }] } })
    const two = { fieldId: 'field_1', optionIds: [], text: 'mine' }
    expect(h.send({ type: 'answer', promptId: 'request:11', optionId: 'option_0' })).toEqual([])
    expect(h.send({ type: 'answer', promptId: 'request:11', fields: [{ fieldId: 'field_9', optionIds: ['option_0'] }, two] })).toEqual([])
    expect(h.send({ type: 'answer', promptId: 'request:11', fields: [{ fieldId: 'field_0', optionIds: ['text'] }, two] })).toEqual([])
    expect(h.send({ type: 'answer', promptId: 'request:99', optionId: 'option_0' })).toEqual([])
    expect([...h.state.pending.keys()]).toEqual(['request:10', 'request:11'])
    expect(h.send({ type: 'answer', promptId: 'request:11', fields: [{ fieldId: 'field_0', optionIds: ['option_0'] }, two] }))
      .toEqual([{ id: 11, result: { answers: { one: { answers: ['A'] }, two: { answers: ['mine'] } } } }])
  })

  it('more than the 20 questions a form holds are answered empty, with an error saying so', () => {
    const h = running(), questions = Array.from({ length: 21 }, (_, index) => ({ id: `q${index}`, question: 'Why?' }))
    expect(h.feed(ask(10, questions))).toEqual([{ id: 10, result: { answers: Object.fromEntries(questions.map(({ id }) => [id, { answers: [] }])) } }])
    expect(h.items()).toEqual([expect.objectContaining({ kind: 'error', message: 'Codex asked more questions than a GUI chat can show; they were left unanswered.' })])
    expect(h.state.pending.size).toBe(0)
  })
})

describe('codex allowance report', () => {
  it('reads the rate-limit snapshot into one allowance reading, with the window reset in ms and its report time', () => {
    const REPORTED = '2026-11-01T10:00:00.000Z'
    const line = readFileSync(join(root, 'turn_text.out.jsonl'), 'utf8').split('\n')[18]
    const result = translateCodexLine(line, createCodexProtocolState(), REPORTED)
    expect(result.allowances).toEqual([{
      provider: 'codex', account: 'Account 1', plan: 'pro', source: 'codex_stream', status: 'ok', measuredAt: Date.parse(REPORTED),
      windows: [{ id: 'openai-codex:7d', label: 'Codex 7 Day', usedFraction: 0, resetsAt: 1796836965000, durationMs: 604800000, measuredAt: Date.parse(REPORTED) }]
    }])
  })
})

describe('codex token usage (DM-1383)', () => {
  const THREAD_ID = '01a237c7-a863-7f73-9160-82ca45e22707', TURN_ID = '01a237c7-a924-7493-9968-a5a1e0fefdba'
  const usageFrame = (params: Json): Json => ({ method: 'thread/tokenUsage/updated', params: { threadId: 'T1', turnId: 'U1', ...params } })

  it('turn_text: the running total becomes one internal usage event and adds no event, item or stdin line', () => {
    const { h } = replay('turn_text', { act: sendOnReady('turn_text') })
    expect(h.usage).toEqual([{ type: 'usage', threadId: THREAD_ID, turnId: TURN_ID, total: {
      format: 'codex_app_server', input: 18128, cachedInput: 13952, cacheWrite: 0, output: 5, reasoning: 0, total: 18133, totalBasis: 'reported', listPriceUsd: null, unknown: {} } }])
    expect(kinds(h.items())).toEqual(['user_message', 'assistant_text'])
    const line = JSON.stringify(golden('turn_text', 'out').find(frame => frame.method === 'thread/tokenUsage/updated'))
    const result = translateCodexLine(line, h.state, at)
    expect(result.internalEvents).toHaveLength(1)
    expect([result.events, result.lines]).toEqual([[], []])
  })

  it('ignores another thread, and an update that states no total', () => {
    const h = running()
    h.feed(usageFrame({ threadId: 'T2', tokenUsage: { total: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } } }))
    h.feed(usageFrame({ tokenUsage: { total: null } }))
    h.feed(usageFrame({}))
    expect(h.usage).toEqual([])
    expect(h.events).toEqual([])
  })

  it('names the model the running turn uses: the thread’s own, then a switched one only from the next turn', () => {
    const h = harness()
    h.init()
    h.feed({ id: 1, result: {} })
    expect(h.state.model).toBeNull()
    h.feed({ id: 2, result: { thread: { id: 'T1', turns: [] }, model: 'gpt-6.2-astra' } })
    h.send({ type: 'send', id: 'm1', text: 'hello' })
    expect(h.state.model).toBe('gpt-6.2-astra')
    h.send({ type: 'set_model', model: 'gpt-6-luna' })
    expect(h.state.model).toBe('gpt-6.2-astra')
    h.feed({ method: 'turn/completed', params: { turn: { id: 'U1', status: 'completed' } } })
    h.send({ type: 'send', id: 'm2', text: 'again' })
    expect(h.state.model).toBe('gpt-6-luna')
  })
})
