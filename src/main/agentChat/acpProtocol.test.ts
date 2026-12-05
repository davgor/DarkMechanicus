import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import Ajv2020 from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'
import { agentChatEventSchema } from '../../shared/agents/agentChat'
import type { ChatItem } from '../../shared/agents/chat'
import {
  ACP_SESSION_LOST_MESSAGE, ACP_UNSUPPORTED_REQUEST, acpInitLines, createAcpState, encodeAcpCommand, translateAcpLine,
  type AcpCommand, type AcpProtocolEvent, type AcpProtocolState, type AcpSessionSpec, type AcpTranslation
} from './acpProtocol'
import type { ToolResultBlob } from './toolResultImages'

// The goldens are agy 1.5.25 recordings only for init, resume, resume_unknown, error and account_disabled. Every scenario that
// needs model output (turn_text, tool_command, edit_file, image_in, image_result, cancel, auth_required) is a SYNTHETIC fixture
// (`<name>.synthetic.out.jsonl`, provenance.json): written from the ACP v1 schema, never produced by agy.

const at = '2026-12-05T00:00:00.000Z'
const dir = join(import.meta.dirname, '__fixtures__', 'antigravity')
const AGENT = 'cu_00000000000000000000000000'
const SESSION: AcpSessionSpec = { cwd: 'C:/scratch/repo', sessionId: null, mcpServers: [], systemPromptAppend: null }
const GRANT = `dmg_${'a'.repeat(48)}`
const CLAIM = 'at_01j0000000000000000000000a.fixtureSecretAAAAAAAAAAAAAAAAAAA'
type Json = Record<string, unknown>

const schema = JSON.parse(readFileSync(join(dir, 'schema', 'schema.json'), 'utf8'))
const ajv = new Ajv2020({ strict: false, allErrors: false })
for (const format of ['uint64', 'uint32', 'int64', 'int32', 'uint16']) ajv.addFormat(format, true)
ajv.addSchema(schema, 'acp')
// anyOf[1] is the Client side: what the host writes.
const clientSide = ajv.getSchema('acp#/anyOf/1')!

const lines = (file: string): string[] => readFileSync(join(dir, file), 'utf8').split(/\r?\n/).filter(line => line.trim() !== '')
const frames = (file: string): Json[] => lines(file).map(line => JSON.parse(line) as Json)
const outFile = (name: string): string => `${name}.out.jsonl`
const syntheticOut = (name: string): string => `${name}.synthetic.out.jsonl`

function harness(namespace = '') {
  let state: AcpProtocolState = createAcpState(namespace)
  const events: AcpProtocolEvent[] = [], written: Json[] = [], blobs: ToolResultBlob[] = []
  const take = (result: AcpTranslation) => {
    state = result.state
    events.push(...result.events)
    blobs.push(...result.blobs)
    const out = result.lines.map(line => JSON.parse(line) as Json)
    for (const frame of out) expect(clientSide(frame), `${JSON.stringify(frame)} ${JSON.stringify(clientSide.errors?.slice(0, 2))}`).toBe(true)
    written.push(...out)
    return out
  }
  return {
    get state() { return state },
    events, written, blobs,
    init: (session: AcpSessionSpec = SESSION) => take(acpInitLines(state, { clientVersion: '1.2.3', agent: AGENT, session })),
    feed: (frame: unknown) => take(translateAcpLine(typeof frame === 'string' ? frame : JSON.stringify(frame), state, at)),
    send: (command: AcpCommand) => take(encodeAcpCommand(command, state, at)),
    items() {
      const items = new Map<string, ChatItem>()
      for (const event of events) if (event.type === 'item') items.set(event.item.id, event.item)
      return [...items.values()]
    },
    statuses: () => events.filter(event => event.type === 'status').map(event => (event as { status: string }).status),
    deltas: (itemId: string) => events.filter(event => event.type === 'delta' && event.itemId === itemId).map(event => (event as { text: string }).text).join('')
  }
}
type Harness = ReturnType<typeof harness>
function expectValidEvents(events: AcpProtocolEvent[]): void {
  for (const event of events) expect(agentChatEventSchema.safeParse({ folder: null, chatId: 'fixture', ...event }).success, JSON.stringify(event)).toBe(true)
}
const SEND: AcpCommand = { type: 'send', id: 'p1', text: 'go' }

/**
 * Replays a golden's agy side after the init lines. A response carries the id of the probe's request, so it is remapped to
 * the id of the same method's request the translator wrote; a response to a request the translator never makes (the probe's
 * set_model, session/load, session/close) is dropped. `hooks` run after the line at that index.
 */
function replay(h: Harness, name: string, out: string, hooks: Record<number, () => void> = {}, session: AcpSessionSpec = SESSION): void {
  const methods = new Map(frames(`${name}.in.jsonl`).filter(frame => frame.id !== undefined && frame.method).map(frame => [frame.id, frame.method as string]))
  const claimed = new Set<unknown>()
  h.init(session)
  lines(out).forEach((line, index) => {
    const frame = JSON.parse(line) as Json
    if (frame.method === undefined && frame.id !== undefined) {
      const method = methods.get(frame.id)
      const own = h.written.find(candidate => candidate.method === method && !claimed.has(candidate.id))
      if (own) { claimed.add(own.id); h.feed({ ...frame, id: own.id }) }
    } else h.feed(frame)
    hooks[index]?.()
  })
}
const indexOfLine = (out: string, needle: string): number => lines(out).findIndex(line => line.includes(needle))
/** The index of the line that answers `session/new` or `session/resume` (the second line of every golden here). */
const readyIndex = (out: string): number => lines(out).findIndex(line => line.includes('"sessionId"') && line.includes('"result"'))

const COMPARED = ['session/new', 'session/resume', 'session/prompt', 'session/cancel']
/** Every frame the translator wrote for a compared method equals the recorded host frame of that method, in order, once ids are remapped. */
function expectFramesEqualRecorded(h: Harness, name: string, methods: string[] = COMPARED): void {
  const recorded = frames(`${name}.in.jsonl`)
  for (const method of methods) {
    const ours = h.written.filter(frame => frame.method === method), theirs = recorded.filter(frame => frame.method === method)
    ours.forEach((frame, index) => expect(frame, `${method} #${index}`).toEqual({ ...theirs[index], id: frame.id }))
  }
}

describe('acp init', () => {
  it('writes initialize with the DM client identity and no file system or terminal, then session/new after its answer', () => {
    const h = harness()
    const [initialize] = h.init()
    expect(initialize).toEqual({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1,
      clientInfo: { name: 'Dark Mechanicus', version: '1.2.3' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } })
    expect(h.init()).toEqual([])
  })

  it('replays the recorded init: session/new equals the recorded frame, status goes starting then idle', () => {
    const h = harness()
    replay(h, 'init', outFile('init'))
    expect(h.statuses()).toEqual(['starting', 'idle'])
    expect(h.state.sessionId).toBe('session-0001')
    expectFramesEqualRecorded(h, 'init')
    expectValidEvents(h.events)
  })

  it('passes the system prompt append and the MCP servers to session/new', () => {
    const h = harness()
    const mcp = { name: 'dm', command: 'dm.exe', args: ['--mcp'], env: [{ name: 'A', value: 'b' }] }
    h.init({ ...SESSION, mcpServers: [mcp], systemPromptAppend: 'Be brief.' })
    const [frame] = h.feed({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1, agentCapabilities: {} } })
    expect(frame).toEqual({ jsonrpc: '2.0', id: 2, method: 'session/new',
      params: { cwd: 'C:/scratch/repo', mcpServers: [mcp], _meta: { antigravity: { systemPrompt: { append: 'Be brief.' } } } } })
  })

  it('fails the chat when initialize is refused', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'boom' } })
    expect(h.statuses()).toEqual(['starting', 'failed'])
    expect(h.items()).toMatchObject([{ kind: 'error', message: 'boom' }])
  })
})

describe('acp turn (turn_text is synthetic)', () => {
  it('streams thinking and text, stores one assistant_text equal to the joined deltas, and goes starting, idle, busy, idle', () => {
    const h = harness()
    replay(h, 'turn_text', syntheticOut('turn_text'), { [readyIndex(syntheticOut('turn_text'))]: () => h.send({ type: 'send', id: 'p1', text: 'Think briefly, then reply with exactly one short sentence about the number 7.' }) })
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'idle'])
    const text = h.items().find(entry => entry.kind === 'assistant_text')
    expect(text).toMatchObject({ text: 'Seven is the only prime number that is one less than a power of two.' })
    expect(h.deltas(text!.id)).toBe((text as { text: string }).text)
    const thinking = h.events.find(event => event.type === 'stream_end')
    expect(h.deltas((thinking as { itemId: string }).itemId)).toBe('The user wants one short sentence about 7. Seven is prime.')
    expect(h.items().filter(entry => entry.kind === 'assistant_text')).toHaveLength(1)
    expectFramesEqualRecorded(h, 'turn_text')
    expectValidEvents(h.events)
  })

  it('queues a message sent during a turn and sends it when the turn ends', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    h.send({ type: 'send', id: 'a', text: 'one' })
    expect(h.send({ type: 'send', id: 'b', text: 'two' })).toEqual([])
    expect(h.events.at(-1)).toEqual({ type: 'queued', count: 1 })
    const frames3 = h.feed({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    expect(frames3).toEqual([{ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'S', prompt: [{ type: 'text', text: 'two' }] } }])
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'busy'])
  })

  it('holds a prompt sent before the session is ready until it answers', () => {
    const h = harness()
    h.init()
    expect(h.send(SEND)).toEqual([])
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    const out = h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    expect(out).toMatchObject([{ method: 'session/prompt', params: { sessionId: 'S' } }])
    expect(h.statuses()).toEqual(['starting', 'busy'])
  })

  it('shows an error for a refused prompt and returns to idle', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'session-0001' } })
    h.send(SEND)
    const recorded = frames(outFile('error')).find(frame => (frame.error as Json | undefined)?.code === -32002)!
    h.feed({ ...recorded, id: 3 })
    expect(h.items()).toMatchObject([{ kind: 'error', message: 'Session not found: session-0001' }])
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'idle'])
  })

  it('shows a stop reason that cut the reply short as an error', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    h.send(SEND)
    h.feed({ jsonrpc: '2.0', id: 3, result: { stopReason: 'max_tokens' } })
    expect(h.items()).toMatchObject([{ kind: 'error', message: expect.stringContaining('token limit') }])
  })

  it('replays the real disabled-account turn as plain reply text', () => {
    const h = harness()
    replay(h, 'account_disabled', outFile('account_disabled'), { [readyIndex(outFile('account_disabled'))]: () => h.send(SEND) })
    expect(h.items()).toMatchObject([{ kind: 'assistant_text', text: expect.stringContaining('disabled in this account') }])
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'idle'])
  })
})

describe('acp tools (tool_command, edit_file, image_result are synthetic)', () => {
  it('shows a command as one shell tool item that goes from running to completed', () => {
    const h = harness()
    const out = syntheticOut('tool_command')
    replay(h, 'tool_command', out, { [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'Run `git status --short` and say what it printed.' }) })
    const tools = h.events.filter(event => event.type === 'item' && event.item.kind === 'tool_call').map(event => (event as { item: ChatItem }).item)
    expect(tools.map(tool => (tool as { status: string }).status)).toEqual(['running', 'running', 'completed'])
    expect(new Set(tools.map(tool => tool.id)).size).toBe(1)
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ name: 'shell', input: { command: 'git status --short' }, status: 'completed', resultSummary: null })
    expect(h.items().find(entry => entry.kind === 'assistant_text')).toMatchObject({ text: 'The command printed nothing; the tree is clean.' })
    expectValidEvents(h.events)
  })

  it('keeps the diff in the item input so Changes can read it, and cuts long output', () => {
    const h = harness()
    const out = syntheticOut('edit_file')
    replay(h, 'edit_file', out, { [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'Edit hello.txt so that it reads "hello world".' }) })
    expect(h.items().find(entry => entry.kind === 'tool_call')).toMatchObject({ name: 'edit', status: 'completed',
      input: { path: 'C:/scratch/repo/hello.txt', old_string: 'hello\n', new_string: 'hello world\n' } })
    const long = harness()
    long.init()
    long.feed({ jsonrpc: '2.0', id: 1, result: {} })
    long.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    const update = (status: string, text: string) => long.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'x', status, content: [{ type: 'content', content: { type: 'text', text } }] } } })
    update('completed', 'z'.repeat(9000))
    expect((long.items()[0] as { resultSummary: string }).resultSummary).toHaveLength(4000)
  })

  it('lifts an image a tool returned to a blob and keeps it out of the item', () => {
    const h = harness()
    const out = syntheticOut('image_result')
    replay(h, 'image_result', out, { [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'View red.png and tell me its colour.' }) })
    const tool = h.items().find(entry => entry.kind === 'tool_call')!
    expect(h.blobs).toEqual([{ itemId: tool.id, mime: 'image/png', base64: expect.any(String) }])
    expect(JSON.stringify(h.items())).not.toContain(h.blobs[0].base64)
    expect(tool).toMatchObject({ name: 'read', status: 'completed', resultSummary: null })
  })

  it('notes an image it cannot show instead of lifting it', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'completed',
      content: [{ type: 'content', content: { type: 'image', mimeType: 'image/gif', data: 'AAAA' } }] } } })
    expect(h.blobs).toEqual([])
    expect(h.items()[0]).toMatchObject({ resultSummary: '1 image (image/gif, not shown)' })
  })

  it('sends image blocks after the text in the prompt (image_in)', () => {
    const h = harness()
    const out = syntheticOut('image_in')
    const base64 = (frames('image_in.in.jsonl').find(frame => frame.method === 'session/prompt')!.params as { prompt: Json[] }).prompt[1].data as string
    replay(h, 'image_in', out, { [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'What colour is this image? One word.', images: [{ mime: 'image/png', base64 }] }) })
    expectFramesEqualRecorded(h, 'image_in')
    expect(h.items()).toMatchObject([{ kind: 'assistant_text', text: 'Red' }])
  })

  it('marks a running tool cancelled when its turn is cancelled', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    h.send(SEND)
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'sleep', kind: 'execute', status: 'in_progress', rawInput: { command: 'sleep 9' } } } })
    const call = (toolCallId: string, status: string) => h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call', toolCallId, title: 'x', status } } })
    call('done', 'completed')
    h.feed({ jsonrpc: '2.0', id: 3, result: { stopReason: 'cancelled' } })
    expect(h.items().filter(entry => entry.kind === 'tool_call')).toMatchObject([{ status: 'cancelled' }, { status: 'completed' }])
  })
})

describe('acp cancel (cancel is synthetic)', () => {
  it('writes session/cancel mid-turn and stores a turn_stopped item when the turn ends cancelled', () => {
    const h = harness()
    const out = syntheticOut('cancel')
    replay(h, 'cancel', out, {
      [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'Write an 800 word essay about telescopes.' }),
      [indexOfLine(out, 'The telescope was invented')]: () => h.send({ type: 'interrupt' })
    })
    expect(h.written.filter(frame => frame.method === 'session/cancel')).toEqual([{ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'session-0001' } }])
    expectFramesEqualRecorded(h, 'cancel')
    expect(h.items().map(entry => entry.kind)).toEqual(['assistant_text', 'turn_stopped'])
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'idle'])
    expectValidEvents(h.events)
  })

  it('writes nothing when no turn runs', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    expect(h.send({ type: 'interrupt' })).toEqual([])
  })
})

describe('acp resume', () => {
  it('resumes a stored session with session/resume and starts no new one', () => {
    const h = harness()
    replay(h, 'resume', outFile('resume'), {}, { ...SESSION, sessionId: 'session-0001' })
    expectFramesEqualRecorded(h, 'resume')
    expect(h.written.map(frame => frame.method)).toEqual(['initialize', 'session/resume'])
    expect(h.statuses()).toEqual(['starting', 'idle'])
    expect(h.items()).toEqual([])
  })

  it('starts a new session after the recorded unknown-session error and stores one context_reset item', () => {
    const h = harness('n:')
    replay(h, 'resume_unknown', outFile('resume_unknown'), {}, { ...SESSION, sessionId: 'session-0001' })
    expect(h.written.map(frame => frame.method)).toEqual(['initialize', 'session/resume', 'session/new'])
    // The recording follows the failed resume with session/load; the translator starts a new session instead.
    expectFramesEqualRecorded(h, 'resume_unknown', ['session/resume'])
    expect(h.written[2]).toEqual({ jsonrpc: '2.0', id: 3, method: 'session/new', params: { cwd: 'C:/scratch/repo', mcpServers: [] } })
    expect(h.items()).toMatchObject([{ kind: 'context_reset', reason: 'session_lost', message: ACP_SESSION_LOST_MESSAGE }])
    expect(h.items()[0].id.startsWith('n:')).toBe(true)
    h.feed({ jsonrpc: '2.0', id: 3, result: { sessionId: 'session-0007' } })
    expect(h.state.sessionId).toBe('session-0007')
    expect(h.statuses()).toEqual(['starting', 'idle'])
    expectValidEvents(h.events)
  })

  it.each([
    ['another -32603 message', { code: -32603, message: 'Internal failure' }],
    ['the unknown-session message with another code', { code: -32002, message: 'Failed to read session s' }],
    ['a refusal of the session', { code: -32602, message: 'Invalid params' }]
  ])('shows %s as an error and starts no new session', (_, error) => {
    const h = harness()
    h.init({ ...SESSION, sessionId: 'S' })
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    const out = h.feed({ jsonrpc: '2.0', id: 2, error })
    expect(out).toEqual([])
    expect(h.items()).toMatchObject([{ kind: 'error', message: error.message }])
    expect(h.items().some(entry => entry.kind === 'context_reset')).toBe(false)
    expect(h.statuses()).toEqual(['starting', 'failed'])
  })
})

describe('acp sign-in (auth_required is synthetic)', () => {
  it('turns -32000 into signed_out status and an auth_required item', () => {
    const h = harness()
    const out = syntheticOut('auth_required')
    replay(h, 'auth_required', out, { [readyIndex(out)]: () => h.send({ type: 'send', id: 'p1', text: 'hello' }) })
    expectFramesEqualRecorded(h, 'auth_required')
    expect(h.items()).toMatchObject([{ kind: 'auth_required', agent: AGENT, message: 'Authentication required', cutShort: true }])
    expect(h.statuses()).toEqual(['starting', 'idle', 'busy', 'signed_out'])
    expect(h.state.turnActive).toBe(false)
    expectValidEvents(h.events)
  })
})

describe('acp secrets', () => {
  const ready = () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    h.send(SEND)
    return h
  }
  const chunk = (h: Harness, kind: string, text: string) => h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: kind, content: { type: 'text', text } } } })

  it.each([['grant token', GRANT], ['claim token', CLAIM]])('masks a %s split across two chunks in the deltas and the stored item', (_, secret) => {
    const h = ready()
    chunk(h, 'agent_message_chunk', `use ${secret.slice(0, 11)}`)
    chunk(h, 'agent_message_chunk', `${secret.slice(11)} now`)
    h.feed({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    const stored = h.items().find(entry => entry.kind === 'assistant_text') as { id: string; text: string }
    const wire = JSON.stringify(h.events)
    expect(wire).not.toContain(secret.slice(0, 11) + secret.slice(11, 20))
    expect(stored.text).not.toMatch(/dmg_a|at_01j/)
    expect(h.deltas(stored.id)).toBe(stored.text)
    expect(stored.text.endsWith(' now')).toBe(true)
  })

  it('masks a token split across two thinking chunks', () => {
    const h = ready()
    chunk(h, 'agent_thought_chunk', `a ${GRANT.slice(0, 9)}`)
    chunk(h, 'agent_thought_chunk', GRANT.slice(9))
    h.feed({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    expect(JSON.stringify(h.events)).not.toMatch(/dmg_a/)
  })

  it('masks tokens in tool input and output', () => {
    const h = ready()
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'x', kind: 'execute', status: 'completed',
      rawInput: { command: `echo ${GRANT}` }, content: [{ type: 'content', content: { type: 'text', text: `out ${CLAIM}` } }] } } })
    expect(JSON.stringify(h.events)).not.toMatch(/dmg_a|at_01j/)
    expect(JSON.stringify(h.state.tools.get('t'))).not.toMatch(/dmg_a|at_01j/)
  })
})

describe('acp server requests', () => {
  it('refuses a request it does not handle with -32601 and shows an error item, never an approval', () => {
    const h = harness()
    const out = syntheticOut('tool_command')
    replay(h, 'tool_command', out, { [readyIndex(out)]: () => h.send(SEND) })
    expect(h.written.filter(frame => frame.id === 100 || (frame.error as Json | undefined)?.code === -32601)).toEqual([
      { jsonrpc: '2.0', id: 100, error: { code: -32601, message: 'Method not found: session/request_permission' } }
    ])
    expect(h.written.some(frame => JSON.stringify(frame).includes('allow_once'))).toBe(false)
    expect(h.items()).toContainEqual(expect.objectContaining({ kind: 'error', message: ACP_UNSUPPORTED_REQUEST }))
    expectValidEvents(h.events)
  })

  it('refuses an unknown method with a string id', () => {
    const h = harness()
    h.init()
    expect(h.feed({ jsonrpc: '2.0', id: 'x', method: 'fs/read_text_file', params: { path: 'a' } })).toEqual([
      { jsonrpc: '2.0', id: 'x', error: { code: -32601, message: 'Method not found: fs/read_text_file' } }
    ])
  })
})

describe('acp robustness', () => {
  it('skips malformed lines, unknown notifications, empty chunks and other sessions without throwing', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    const before = h.state.skipped
    h.feed('not json')
    h.feed('[1]')
    h.feed({ jsonrpc: '2.0', id: 99, result: {} })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'usage_update', used: 1, size: 2 } } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } } } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'OTHER', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } } } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call_update' } } })
    expect(h.state.skipped - before).toBe(7)
    expect(h.items()).toEqual([])
  })

  it('does not send an empty message', () => {
    const h = harness()
    h.init()
    expect(h.send({ type: 'send', id: 'p', text: '' })).toEqual([])
    expect(h.state.queue).toEqual([])
  })

  it('fails the chat when the session answer names no session id', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: {} })
    expect(h.statuses()).toEqual(['starting', 'failed'])
  })

  it('shows a new file as write, several diffs as one card with its files, a command with its cwd, and an unknown status as running', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    const call = (toolCallId: string, update: Json) => h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call', toolCallId, title: 't', status: 'weird', ...update } } })
    call('w', { content: [{ type: 'diff', path: 'a.txt', newText: 'x' }] })
    call('m', { content: [{ type: 'diff', path: 'a', oldText: 'o', newText: 'n' }, { type: 'diff', path: 'b', oldText: 'o', newText: 'n' }] })
    call('c', { kind: 'execute', rawInput: { cwd: 'C:/r' } })
    call('g', { kind: 'fetch', rawInput: { n: 1, flag: true, none: null, nested: { a: 1 } }, content: [{ type: 'text', text: 'direct' }, { type: 'content' }] })
    expect(h.items()).toMatchObject([
      { name: 'write', status: 'running', input: { path: 'a.txt', old_string: '', new_string: 'x' } },
      { name: 'edit', input: { path: 'a', files: '["a","b"]' } },
      { name: 'shell', input: { command: 't', cwd: 'C:/r' } },
      { name: 'fetch', input: { n: 1, flag: true, none: null, nested: '{"a":1}' }, resultSummary: 'direct' }
    ])
  })

  it('skips non-text chunks, a response with a string id and a notification it does not know, and words an error with no message', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    const before = h.state.skipped
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AAAA' } } } })
    h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'agent_thought_chunk' } } })
    h.feed({ jsonrpc: '2.0', id: 'x', result: {} })
    h.feed({ jsonrpc: '2.0', method: 'session/other', params: {} })
    h.feed({ jsonrpc: '2.0' })
    expect(h.state.skipped - before).toBe(5)
    h.send(SEND)
    h.feed({ jsonrpc: '2.0', id: 3, error: { code: -32603 } })
    expect(h.items()).toMatchObject([{ kind: 'error', message: 'Antigravity reported an error.' }])
  })

  it('names a generic tool by its kind and falls back to its title', () => {
    const h = harness()
    h.init()
    h.feed({ jsonrpc: '2.0', id: 1, result: {} })
    h.feed({ jsonrpc: '2.0', id: 2, result: { sessionId: 'S' } })
    const call = (toolCallId: string, kind: string, title: string) => h.feed({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'S', update: { sessionUpdate: 'tool_call', toolCallId, kind, title, status: 'pending' } } })
    call('a', 'search', 'Search the repo')
    call('b', 'other', 'Custom tool')
    expect(h.items()).toMatchObject([{ name: 'search', input: { title: 'Search the repo' } }, { name: 'Custom tool' }])
  })
})
