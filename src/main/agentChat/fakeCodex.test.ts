/**
 * The fake agent CLI's Codex persona (`__fixtures__/fakeCodex.mjs`), in process: its command line, `login status`,
 * `--version`, terminal and the app-server's frames against the codex-cli 0.171.0-alpha.13.2 goldens.
 * fakeAgentCli.test.ts runs the same persona as a real process.
 */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { CODEX_CONTAINMENT_ARGS } from './codexContainment'
import { CodexAppServer, codexMode, codexPersona, codexRun, rehearsalCommand } from './__fixtures__/fakeCodex.mjs'
import { terminalLaunchSpec } from '../terminals/terminalLaunchSpec'

interface Turn { id: string; status: string }
/** The results these tests read; each test reads only the fields of the method it called. */
interface Result {
  turn: Turn; turnId: string; thread: { id: string; sessionId: string }
  data: { name: string; runtimeStatus: string }[]; marketplaces: { plugins: { id: string; enabled: boolean }[] }[]
}
interface Frame {
  id?: number; method?: string; result?: Result; error?: { code: number; message: string }; emittedAtMs?: number
  params?: { threadId?: string; delta?: string; requestId?: number; thread?: { id: string }; turn?: Turn; status?: string }
}

const VERSION = 'codex-cli 0.171.0-alpha.13.2'
const CONTAINMENT = ['-c', 'plugins.computer-use@openai-bundled.enabled=false', '-c', 'plugins.unified-computer-use@openai-bundled.enabled=false',
  '-c', 'plugins.browser@openai-bundled.enabled=false', '-c', 'plugins.chrome@openai-bundled.enabled=false', '-c', 'mcp_servers.node_repl.enabled=false',
  '-c', 'computer_use.default_app_access="deny"', '-c', 'notify=[]']
const BUNDLED = ['computer-use', 'unified-computer-use', 'browser', 'chrome'].map((name) => `${name}@openai-bundled`)
const goldens = resolve('src/main/agentChat/__fixtures__/codex')
const golden = (name: string, direction = 'out'): Frame[] =>
  readFileSync(join(goldens, `${name}.${direction}.jsonl`), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as Frame)
const text = (value: string): object[] => [{ type: 'text', text: value }]
let scratch: string

beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), 'dm-fake-codex-')) })
afterEach(() => { removeScratch(scratch) })

/** An app-server on `argv` whose frames the test reads, after `initialize`. */
function server(argv: string[] = [], env: Record<string, string> = {}) {
  const frames: Frame[] = []
  const app = new CodexAppServer({ argv, env, write: (frame) => { frames.push(frame as Frame) } })
  const send = (frame: object): Frame[] => {
    const from = frames.length
    app.receive(frame)
    return frames.slice(from)
  }
  send({ id: 0, method: 'initialize', params: {} })
  frames.length = 0
  const thread = (id = 1): string => send({ id, method: 'thread/start', params: {} })[0].result!.thread.id
  return { frames, send, thread }
}

/** Golden `name`'s frames from `from` on, as sent on `thread` and `turn` with no `emittedAtMs`. */
function expected(name: string, from: number, to: number, ids: { thread: string; turn: string }): Frame[] {
  const frames = golden(name)
  const thread = frames.find((frame) => frame.method === 'turn/started')!.params!.threadId!
  const turn = frames.find((frame) => frame.method === 'turn/started')!.params!.turn!.id
  return frames.slice(from, to).map((frame) => withoutTime(JSON.parse(JSON.stringify(frame).replaceAll(thread, ids.thread).replaceAll(turn, ids.turn)) as Frame))
}

function withoutTime(frame: Frame): Frame {
  const { emittedAtMs: _at, ...rest } = frame
  return rest
}

describe('the Codex command line', () => {
  it('runs app-server and login status as their own modes, past -c overrides', () => {
    expect(codexMode(['app-server'])).toBe('codex')
    expect(codexMode(['-c', 'notify=[]', 'app-server'])).toBe('codex')
    expect(codexMode(['--config', 'app-server', 'login', 'status'])).toBe('auth')
    expect(codexMode(['-c', 'login', 'app-server'])).toBe('codex')
    expect(codexMode(['login', 'status'])).toBe('auth')
    for (const argv of [['login'], ['login', 'logout'], ['status', 'login'], ['resume', '--no-daemon', 'x'], ['--version'], ['-p', '--output-format', 'stream-json']]) {
      expect(codexMode(argv), argv.join(' ')).toBeUndefined()
    }
  })

  it('plays Codex for a Codex-only subcommand or a fake-codex shim, and nothing else', () => {
    for (const argv of [['app-server'], ['login', 'status'], ['-c', 'notify=[]', 'resume', '--no-daemon', 'x']]) expect(codexPersona(argv, {}), argv.join(' ')).toBe('codex')
    expect(codexPersona(['--version'], { FAKE_AGENT_PERSONA: 'codex' })).toBe('codex')
    expect(codexPersona(['--version'], { FAKE_AGENT_PERSONA: 'omp' })).toBeUndefined()
    expect(codexPersona(['--resume', 'x'], {})).toBeUndefined()
    expect(codexPersona(['-c', 'resume', 'auth', 'status'], {})).toBeUndefined()
  })
})

/** A process for `codexRun`: what it wrote to stdout and stderr, and its exit code. */
function io(input = new PassThrough()) {
  const out = { lines: [] as unknown[], stderr: '', code: undefined as number | undefined }
  return { out, io: { input, write: (line: string | object) => { out.lines.push(line) }, stderr: (value: string) => { out.stderr += value }, exit: (code: number) => { out.code = code } } }
}

describe('codexRun', () => {
  it('leaves every run that is not Codex to the CLI', () => {
    expect(codexRun({ mode: 'version', argv: ['--version'], env: {}, io: io().io })).toBeUndefined()
    expect(codexRun({ mode: 'tui', argv: ['--session-id', 'x'], env: { FAKE_AGENT_PERSONA: 'omp' }, io: io().io })).toBeUndefined()
    expect(codexRun({ mode: 'models', argv: ['models', '--json'], env: { FAKE_AGENT_PERSONA: 'codex' }, io: io().io })).toBeUndefined()
  })

  it('prints the recorded codex-cli version', () => {
    const { out, io: process } = io()
    codexRun({ mode: 'version', argv: ['--version'], env: { FAKE_AGENT_PERSONA: 'codex' }, io: process })!()
    expect(out).toEqual({ lines: [VERSION], stderr: '', code: undefined })
  })

  it('answers login status on stderr as Codex does: signed in exits 0, signed out exits 1', () => {
    const signedIn = io()
    codexRun({ mode: 'auth', argv: ['login', 'status'], env: {}, io: signedIn.io })!()
    expect(signedIn.out).toEqual({ lines: [], stderr: 'Logged in using ChatGPT\n', code: 0 })
    const signedOut = io()
    codexRun({ mode: 'auth', argv: ['login', 'status'], env: { FAKE_AGENT_SIGNED_OUT: '1' }, io: signedOut.io })!()
    expect(signedOut.out).toEqual({ lines: [], stderr: 'Not logged in\n', code: 1 })
  })
})

describe('codexRun terminal and app-server', () => {
  it('opens the terminal on the thread resume --no-daemon names and echoes each line', async () => {
    const input = new PassThrough()
    const { out, io: process } = io(input)
    codexRun({ mode: 'tui', argv: ['-c', 'notify=[]', 'resume', '--no-daemon', 'thread-7', '-c', 'x=1'], env: {}, io: process })!()
    input.end('hello\r\nagain\n')
    await once(input, 'end')
    await tick()
    expect(out.lines).toEqual(['fake-tui ready thread-7', 'hello', 'again'])
  })

  it('opens the terminal on the thread of the exact argv the terminal launch spec resumes Codex with, past -m', async () => {
    const thread = '01a2ffff-0000-7000-8000-000000000042'
    const spec = terminalLaunchSpec({
      chat: { agent: 'codex', role: 'worker', allowSave: false, model: 'gpt-6.2-astra', sessionId: thread, sessionStarted: true, kickoffSent: true },
      kickoff: null, agent: { id: 'codex', kind: 'codex', executablePath: '/opt/codex/codex', args: [] }, folder: '/work/repo',
      cli: { command: '/opt/dm', args: ['cli.js', '--repo', '/work/repo'], env: { DM_SESSION_TOKEN: 'grant-token' } }, files: { instructions: '/tmp/i.md', launcherDir: '/tmp/bin' },
      platform: 'darwin', env: {}, newSessionId: () => thread
    })
    const argv: string[] = ('args' in spec && spec.args) || []
    expect(argv).toEqual(['resume', ...CODEX_CONTAINMENT_ARGS, '--no-daemon', '-m', 'gpt-6.2-astra', thread])
    for (const extra of [[], ['-C', '/work/repo'], ['--model', 'x', '--cd', '/work/repo']]) {
      const input = new PassThrough()
      const { out, io: process } = io(input)
      codexRun({ mode: 'tui', argv: [...extra, ...argv], env: {}, io: process })!()
      input.end()
      await once(input, 'end')
      expect(out.lines, extra.join(' ')).toEqual([`fake-tui ready ${thread}`])
    }
    expect(codexMode(['-m', 'app-server', 'login', 'status'])).toBe('auth')
  })

  it('serves the app-server on stdin, one frame per non-blank line', async () => {
    const input = new PassThrough()
    const { out, io: process } = io(input)
    codexRun({ mode: 'codex', argv: ['app-server'], env: {}, io: process })!()
    input.end(`${JSON.stringify({ id: 9, method: 'model/list', params: {} })}\n   \n`)
    await once(input, 'end')
    await tick()
    expect(out.lines).toEqual([{ id: 9, result: golden('models')[2].result }])
  })
})

describe('the app-server requests', () => {
  it('answers initialize with the recorded result under the request id, then the remote control status', () => {
    const frames: Frame[] = []
    const app = new CodexAppServer({ argv: [], env: {}, write: (frame) => { frames.push(frame as Frame) } })
    const before = Date.now()
    app.receive({ id: 41, method: 'initialize', params: {} })
    expect(frames).toHaveLength(2)
    expect(frames[0]).toEqual({ id: 41, result: golden('turn_text')[0].result })
    expect(withoutTime(frames[1])).toEqual(withoutTime(golden('turn_text')[1]))
    expect(frames[1].emittedAtMs).toBeGreaterThanOrEqual(before)
  })

  it('answers model/list and refuses an unknown method under the request id', () => {
    const { send } = server()
    expect(send({ id: 42, method: 'model/list', params: {} })).toEqual([{ id: 42, result: golden('models')[2].result }])
    expect(send({ id: 43, method: 'thread/list', params: {} })).toEqual([{ id: 43, error: { code: -32601, message: 'unknown method: thread/list' } }])
    expect(send({ method: 'initialized' })).toEqual([])
  })

  it('reports the containment overrides it was started with through config/read, plugin/list and mcpServerStatus/list', () => {
    const { send } = server(CONTAINMENT)
    const flags = {
      plugins: Object.fromEntries(BUNDLED.map((id) => [id, { enabled: false }])),
      mcp_servers: { node_repl: { enabled: false } }, computer_use: { default_app_access: 'deny' }, notify: []
    }
    expect(send({ id: 2, method: 'config/read', params: { includeLayers: true } })).toEqual([
      { id: 2, result: { config: flags, origins: {}, layers: [{ name: { type: 'sessionFlags' }, version: 'fake', config: flags, disabledReason: null }] } }
    ])
    expect(send({ id: 3, method: 'config/read', params: {} })[0].result).toEqual({ config: flags, origins: {}, layers: null })
    const plugins = send({ id: 4, method: 'plugin/list', params: { marketplaceKinds: ['local'] } })[0].result!.marketplaces[0].plugins
    expect(plugins.map(({ id, enabled }) => [id, enabled])).toEqual(BUNDLED.map((id) => [id, false]))
    expect(plugins[0]).toMatchObject({ name: 'computer-use', installed: true, source: { type: 'local', path: join(goldens, 'plugins', 'computer-use') } })
    expect(send({ id: 5, method: 'mcpServerStatus/list', params: {} })).toEqual([{ id: 5, result: { nextCursor: null, data: [
      { name: 'node_repl', pluginId: null, authStatus: 'unsupported', runtimeStatus: 'disabled', tools: {}, resources: [], resourceTemplates: [], toolsError: null }
    ] } }])
  })

  it('without the overrides reports the bundled plugins on and the computer-use server connected', () => {
    const { send } = server(['app-server', 'x=1', '-c', 'novalue', '--config', 'quoted."a.b"=c', '-c', 'model=gpt'])
    expect(send({ id: 2, method: 'config/read', params: {} })[0].result).toEqual({ config: { 'quoted': { '"a': { 'b"': 'c' } }, model: 'gpt' }, origins: {}, layers: null })
    expect(send({ id: 3, method: 'plugin/list', params: {} })[0].result!.marketplaces[0].plugins.map(({ enabled }) => enabled)).toEqual([true, true, true, true])
    expect(send({ id: 4, method: 'mcpServerStatus/list', params: {} })[0].result!.data.map(({ name, runtimeStatus }) => [name, runtimeStatus]))
      .toEqual([['node_repl', 'connected'], ['cua_repl', 'connected']])
  })
})

describe('the app-server threads', () => {
  it('makes a fresh thread per thread/start, keeps the id thread/resume names and refuses a turn on any other thread', () => {
    const { send } = server()
    const recorded = golden('turn_text')[2].result!.thread.id
    const first = send({ id: 7, method: 'thread/start', params: {} })
    const second = send({ id: 8, method: 'thread/start', params: {} })
    const ids = [first[0].result!.thread.id, second[0].result!.thread.id]
    expect(new Set([...ids, recorded]).size).toBe(3)
    for (const [index, frames] of [first, second].entries()) {
      expect(frames.map((frame) => [frame.id, frame.method])).toEqual([[7 + index, undefined], [undefined, 'thread/started']])
      expect(frames[0].result!.thread).toMatchObject({ id: ids[index], sessionId: ids[index] })
      expect(frames[1].params!.thread!.id).toBe(ids[index])
      expect(JSON.stringify(frames)).not.toContain(recorded)
    }
    const resumed = '01a2ffff-0000-7000-8000-000000000042'
    const resume = send({ id: 9, method: 'thread/resume', params: { threadId: resumed } })
    expect(resume).toHaveLength(1)
    expect(resume[0]).toMatchObject({ id: 9, result: { thread: { id: resumed, sessionId: resumed } } })
    expect(send({ id: 10, method: 'turn/start', params: { threadId: 'other', input: text('hi') } })).toEqual([{ id: 10, error: { code: -32600, message: 'thread not found: other' } }])
    expect(send({ id: 11, method: 'turn/start', params: { threadId: resumed, input: text('hi') } }).at(-1)!.params).toMatchObject({ threadId: resumed, turn: { status: 'completed' } })
  })

  it('streams turn_text frame for frame on the live thread and a fresh turn, with the request id and frames emitted now', () => {
    const { send, thread } = server()
    const live = thread()
    const before = Date.now()
    const frames = send({ id: 55, method: 'turn/start', params: { threadId: live, input: [{ type: 'image', url: 'x' }, ...text('Reply with exactly the word: pong')] } })
    const turn = frames[0].result!.turn.id
    expect(turn).not.toBe(golden('turn_text')[6].result!.turn.id)
    expect(frames.map(withoutTime)).toEqual(expected('turn_text', 6, 22, { thread: live, turn }).map((frame, index) => (index === 0 ? { ...frame, id: 55 } : frame)))
    expect(frames[0].emittedAtMs).toBeUndefined()
    expect(frames.slice(1).every((frame) => frame.emittedAtMs! >= before)).toBe(true)
    const again = send({ id: 56, method: 'turn/start', params: { threadId: live, input: text('again') } })
    expect(again[0].result!.turn.id).not.toBe(turn)
  })
})

describe('the app-server server requests', () => {
  it('holds a command approval until it is answered, numbering its own requests from 0', () => {
    const { send, thread } = server()
    const live = thread()
    const held = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('Run it [approval]') } })
    const request = held.at(-1)!
    expect(request).toMatchObject({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: live } })
    expect(send({ id: 4, method: 'turn/start', params: { threadId: live, input: text('more') } })).toEqual([{ id: 4, error: { code: -32600, message: 'a turn is already running on this thread' } }])
    expect(send({ id: 7, result: { decision: 'accept' } })).toEqual([])
    const accepted = send({ id: 0, result: { decision: 'accept' } })
    expect(accepted[0]).toMatchObject({ method: 'serverRequest/resolved', params: { threadId: live, requestId: 0 } })
    expect(accepted.filter((frame) => frame.method === 'item/commandExecution/outputDelta').map((frame) => frame.params!.delta).join('')).toBe('set\r\n')
    expect(accepted.at(-1)!.params!.turn).toMatchObject({ id: held[0].result!.turn.id, status: 'completed' })
    expect(send({ id: 0, result: { decision: 'accept' } })).toEqual([])
    const again = send({ id: 5, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })
    expect(again.at(-1)).toMatchObject({ id: 1, method: 'item/commandExecution/requestApproval' })
    const approval = again.at(-1)!.params as unknown as { itemId: string; command: string; commandActions: unknown[] }
    const declined = send({ id: 1, result: { decision: 'decline' } })
    expect(declined[0].params).toEqual({ threadId: live, requestId: 1 })
    // The decline golden recorded another command: its frames go on with the held item's id, command and actions.
    const recorded = golden('approval_decline')[25].params as unknown as { itemId: string; command: string; commandActions: unknown[] }
    const onHeld = (frame: Frame): Frame => {
      const patched = JSON.parse(JSON.stringify(frame).replaceAll(recorded.itemId, approval.itemId)) as Frame & { params: { item?: Record<string, unknown> } }
      if (patched.params.item?.id === approval.itemId) Object.assign(patched.params.item, { command: approval.command, commandActions: approval.commandActions })
      return patched
    }
    expect(declined.map(withoutTime)).toEqual(expected('approval_decline', 26, 41, { thread: live, turn: again[0].result!.turn.id })
      .map((frame, index) => (index === 0 ? { ...frame, params: { ...frame.params, requestId: 1 } } : onHeld(frame))))
    const completedItem = (declined.find((frame) => frame.method === 'item/completed')!.params as unknown as { item: { id: string; status: string; command: string; commandActions: unknown[] } }).item
    expect(completedItem).toMatchObject({ id: approval.itemId, status: 'declined', command: approval.command, commandActions: approval.commandActions })
    expect(JSON.stringify(declined)).not.toContain(recorded.itemId)
    expect(declined.at(-1)!.params!.turn!.status).toBe('completed')
  })
})

describe('the app-server refusals', () => {
  it('ends the turn interrupted right after the held item completes declined when the approval is cancelled', () => {
    const { send, thread } = server()
    const live = thread()
    const started = send({ id: 6, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })
    const turn = started[0].result!.turn.id
    const itemId = (started.at(-1)!.params as unknown as { itemId: string }).itemId
    const cancelled = send({ id: 0, result: { decision: 'cancel' } })
    expect(cancelled.map((frame) => frame.method)).toEqual(['serverRequest/resolved', 'item/completed', 'thread/status/changed', 'turn/completed'])
    expect(cancelled[1].params).toMatchObject({ item: { id: itemId, status: 'declined' } })
    expect(cancelled.at(-1)!.params).toMatchObject({ threadId: live, turn: { id: turn, status: 'interrupted' } })
    expect(send({ id: 7, method: 'turn/start', params: { threadId: live, input: text('[approval_file]') } }).at(-1)).toMatchObject({ id: 1, method: 'item/fileChange/requestApproval' })
    const file = send({ id: 1, result: { decision: 'cancel' } })
    expect(file.map((frame) => frame.method)).toEqual(['serverRequest/resolved', 'thread/status/changed', 'item/completed', 'thread/status/changed', 'turn/completed'])
    expect(file[2].params).toMatchObject({ item: { type: 'fileChange', status: 'declined' } })
    expect(file.at(-1)!.params!.turn!.status).toBe('interrupted')
  })

  it('completes a declined file change declined with no diff, and answers a question form', () => {
    const { send, thread } = server()
    const live = thread()
    const held = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[approval_file]') } }).at(-1)!
    expect(held).toMatchObject({ id: 0, method: 'item/fileChange/requestApproval' })
    const itemId = (held.params as unknown as { itemId: string }).itemId
    const file = send({ id: 0, result: { decision: 'decline' } })
    expect(file.some((frame) => frame.method === 'turn/diff/updated')).toBe(false)
    const items = file.filter((frame) => frame.method === 'item/completed').map((frame) => (frame.params as unknown as { item: { id: string; status: string } }).item)
    expect(items.find((item) => item.id === itemId)).toMatchObject({ status: 'declined' })
    const last = file.at(-1)!.params as unknown as { turn: Turn & { items: { id: string; status?: string }[] } }
    expect(last.turn.status).toBe('completed')
    expect(last.turn.items.filter((item) => item.id === itemId).every((item) => item.status === 'declined')).toBe(true)
    const accepted = server()
    const other = accepted.thread()
    accepted.send({ id: 3, method: 'turn/start', params: { threadId: other, input: text('[approval_file]') } })
    const applied = accepted.send({ id: 0, result: { decision: 'accept' } })
    expect(applied.filter((frame) => frame.method === 'turn/diff/updated')).toHaveLength(2)
    expect(applied.find((frame) => frame.method === 'item/completed')!.params).toMatchObject({ item: { id: itemId, status: 'completed' } })
    expect(send({ id: 4, method: 'turn/start', params: { threadId: live, input: text('[question]') } }).at(-1)).toMatchObject({ id: 1, method: 'item/tool/requestUserInput' })
    const answered = send({ id: 1, result: { answers: { colour: { answers: ['Red (Recommended)'] } } } })
    expect(answered.filter((frame) => frame.method === 'item/agentMessage/delta').map((frame) => frame.params!.delta).join('')).toBe('Red')
  })

  it('answers the synthetic plan turn, which recorded no turn/start response, with its turn/started turn', () => {
    const { send, thread } = server()
    const live = thread()
    const frames = send({ id: 12, method: 'turn/start', params: { threadId: live, input: text('[plan]') } })
    const turn = frames[0].result!.turn.id
    expect(frames[0]).toEqual({ id: 12, result: { turn: expected('plan_diff.synthetic', 0, 1, { thread: live, turn })[0].params!.turn } })
    expect(frames.slice(1).map(withoutTime)).toEqual(expected('plan_diff.synthetic', 0, 8, { thread: live, turn }))
  })
})

describe('the app-server interrupt and steer', () => {
  it('holds an [interrupt] turn until turn/interrupt, which it answers under its id before ending the turn interrupted', () => {
    const { send, thread } = server()
    const live = thread()
    const started = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[interrupt]') } })
    const turn = started[0].result!.turn.id
    expect(started.map(withoutTime)).toEqual(expected('interrupt', 7, 17, { thread: live, turn }).map((frame, index) => (index === 0 ? { ...frame, id: 3 } : frame)))
    expect(send({ id: 4, method: 'model/list', params: {} })).toHaveLength(1)
    const interrupted = send({ id: 9, method: 'turn/interrupt', params: { threadId: live, turnId: turn } })
    expect(interrupted.map(withoutTime)).toEqual([{ id: 9, result: {} }, ...expected('interrupt', 18, 20, { thread: live, turn })])
    expect(send({ id: 10, method: 'turn/interrupt', params: { threadId: live } })).toEqual([{ id: 10, result: {} }])
  })

  it('interrupts a turn held at an approval as the interrupt golden ended, and forgets the approval', () => {
    const { send, thread } = server()
    const live = thread()
    const turn = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })[0].result!.turn.id
    const interrupted = send({ id: 4, method: 'turn/interrupt', params: { threadId: live } })
    expect(interrupted.map(withoutTime)).toEqual([{ id: 4, result: {} }, ...expected('interrupt', 18, 20, { thread: live, turn })])
    expect(send({ id: 0, result: { decision: 'accept' } })).toEqual([])
  })

  it('holds a [steer] turn until turn/steer and goes on with it; refuses a steer with no turn and leaves any other turn as it is', () => {
    const { send, thread } = server()
    const live = thread()
    expect(send({ id: 2, method: 'turn/steer', params: { threadId: live } })).toEqual([{ id: 2, error: { code: -32600, message: 'no active turn to steer' } }])
    const turn = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[steer]') } })[0].result!.turn.id
    const steered = send({ id: 6, method: 'turn/steer', params: { threadId: live, expectedTurnId: turn } })
    expect(steered[0]).toEqual({ id: 6, result: { turnId: turn } })
    expect(steered.slice(1).map(withoutTime)).toEqual(expected('steer', 17, 33, { thread: live, turn }))
    send({ id: 7, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })
    const other = send({ id: 8, method: 'turn/steer', params: { threadId: live } })
    expect(other).toHaveLength(1)
    expect(other[0].id).toBe(8)
    expect(send({ id: 0, result: { decision: 'accept' } }).at(-1)!.params!.turn!.status).toBe('completed')
  })
})

describe('the app-server control log', () => {
  it('records every frame it receives to FAKE_AGENT_CONTROL_LOG exactly as sent, and nothing without it', () => {
    const log = join(scratch, 'controls.jsonl')
    const { send, thread } = server([], { FAKE_AGENT_CONTROL_LOG: log })
    const live = thread()
    send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })
    send({ id: 0, result: { decision: 'decline' } })
    send({ method: 'initialized' })
    const records = readFileSync(log, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as { pid: number; at: number; activeTurnId: string | null; frame: Frame })
    expect(records.map((record) => record.frame)).toEqual([
      { id: 0, method: 'initialize', params: {} }, { id: 1, method: 'thread/start', params: {} },
      { id: 3, method: 'turn/start', params: { threadId: live, input: text('[approval]') } }, { id: 0, result: { decision: 'decline' } }, { method: 'initialized' }
    ])
    expect(records.every((record) => record.pid === process.pid && record.at > 0)).toBe(true)
    expect(records.map((record) => record.activeTurnId)).toEqual([null, null, null, expect.any(String), null])
    server().send({ id: 1, method: 'model/list', params: {} })
    expect(existsSync(join(scratch, 'none.jsonl'))).toBe(false)
  })
})

describe('the app-server in the built-app e2e (DM-1102)', () => {
  const msgIds = (frames: Frame[]): string[] => [...new Set(JSON.stringify(frames).match(/msg_[^"]*/g) ?? [])]

  it('asks the [questions] form: the recorded colour question, then a second synthetic size question, in one request', () => {
    const { send, thread } = server()
    const live = thread()
    const held = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[questions]') } }).at(-1)!
    const recorded = golden('question').find((frame) => frame.method === 'item/tool/requestUserInput')!.params as unknown as { questions: object[] }
    expect(held).toMatchObject({ id: 0, method: 'item/tool/requestUserInput' })
    expect((held.params as unknown as { questions: object[] }).questions).toEqual([...recorded.questions, {
      id: 'size', header: 'Size', question: 'Which size do you want?', isOther: false, isSecret: false,
      options: [{ label: 'Small', description: 'Choose small.' }, { label: 'Large', description: 'Choose large.' }]
    }])
    const answered = send({ id: 0, result: { answers: { colour: { answers: ['Blue'] }, size: { answers: ['Large'] } } } })
    expect(answered[0]).toMatchObject({ method: 'serverRequest/resolved', params: { requestId: 0 } })
    expect(answered.at(-1)!.params!.turn!.status).toBe('completed')
  })

  it('keeps the recorded item ids by default, and gives each turn its own with FAKE_AGENT_CONTINUE_TURNS', () => {
    const plain = server()
    const onPlain = plain.thread()
    const first = plain.send({ id: 3, method: 'turn/start', params: { threadId: onPlain, input: text('one') } })
    expect(msgIds(first)).toEqual(msgIds(golden('turn_text')))
    const { send, thread } = server([], { FAKE_AGENT_CONTINUE_TURNS: '1' })
    const live = thread()
    const turns = [4, 5].map((id) => send({ id, method: 'turn/start', params: { threadId: live, input: text('again') } }))
    const [one, two] = turns.map(msgIds)
    expect(one).toHaveLength(1)
    expect(one[0]).toBe(`${msgIds(golden('turn_text'))[0]}-${turns[0][0].result!.turn.id}`)
    expect(two[0]).not.toBe(one[0])
    expect(turns[1].filter((frame) => frame.method === 'item/agentMessage/delta').map((frame) => frame.params!.delta).join('')).toBe('pong')
  })

  it('declines a held command on its own item id with FAKE_AGENT_CONTINUE_TURNS', () => {
    const { send, thread } = server([], { FAKE_AGENT_CONTINUE_TURNS: '1' })
    const live = thread()
    const started = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('[approval]') } })
    const turn = started[0].result!.turn.id
    const itemId = (started.at(-1)!.params as unknown as { itemId: string }).itemId
    expect(itemId.endsWith(`-${turn}`)).toBe(true)
    const declined = send({ id: 0, result: { decision: 'decline' } })
    const completed = declined.filter((frame) => frame.method === 'item/completed').map((frame) => (frame.params as unknown as { item: { id: string; status?: string } }).item)
    expect(completed.find((item) => item.id === itemId)).toMatchObject({ status: 'declined' })
    expect(completed.every((item) => item.id.endsWith(`-${turn}`) || !/^(msg_|call_|exec-)/.test(item.id))).toBe(true)
    expect(declined.at(-1)!.params!.turn!.status).toBe('completed')
  })
})

describe('the app-server rehearsing the live smoke (FAKE_CODEX_REHEARSE, DM-1104)', () => {
  const DM_LINE = `ELECTRON_RUN_AS_NODE=1 '${process.execPath}' -e "console.log(JSON.stringify({ok:true,data:{role:'worker'}}))" --`
  const INSTRUCTIONS = ['Run it exactly like this, from this folder:', '```sh', `${DM_LINE} call get_capabilities '{}'  # run a command`, '```'].join('\n')
  type Item = { id: string; status: string; command: string; aggregatedOutput: string; exitCode: number; text: string; phase?: string }
  const itemOf = (frame: Frame): Item | undefined => (frame.params as unknown as { item?: Item } | undefined)?.item

  it('plans the listing through PowerShell and the grant check as the instructions\' own dm line through Git Bash', () => {
    expect(rehearsalCommand('run exactly `git ls-files` now')).toMatchObject({ file: 'git', args: ['ls-files'], action: 'git ls-files', kind: 'listing' })
    const grant = rehearsalCommand('run `call get_capabilities \'{}\'`', INSTRUCTIONS, 'win32')!
    expect(grant).toMatchObject({ file: 'C:\\Program Files\\Git\\bin\\bash.exe', args: ['-lc', `${DM_LINE} call get_capabilities '{}'`], kind: 'capabilities' })
    expect(grant.command).toContain('call get_capabilities')
    expect(rehearsalCommand('call get_capabilities', 'no dm line here', 'win32')).toBeNull()
    expect(rehearsalCommand('hello')).toBeNull()
  })

  it('docks the listing\'s approval and, accepted, runs git ls-files in the thread\'s folder and replies with what it listed', () => {
    const repo = join(scratch, 'repo')
    execFileSync('git', ['init', '-q', repo])
    writeFileSync(join(repo, 'README.md'), 'x')
    execFileSync('git', ['-C', repo, 'add', 'README.md'])
    const { send } = server([], { FAKE_CODEX_REHEARSE: '1' })
    const live = send({ id: 1, method: 'thread/start', params: { cwd: repo, developerInstructions: INSTRUCTIONS } })[0].result!.thread.id
    const held = send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('Run `git ls-files` once.') } }).at(-1)!
    expect(held).toMatchObject({ id: 0, method: 'item/commandExecution/requestApproval', params: { command: expect.stringContaining("-Command 'git ls-files'"), commandActions: [{ command: 'git ls-files' }] } })
    const accepted = send({ id: 0, result: { decision: 'accept' } })
    const ran = accepted.map(itemOf).find((item) => item?.status === 'completed' && item.command?.includes('git ls-files'))
    expect(ran).toMatchObject({ exitCode: 0, aggregatedOutput: 'README.md\n' })
    expect(accepted.map(itemOf).find((item) => item?.phase === 'final_answer')?.text).toBe('git ls-files listed README.md.')
    expect(accepted.at(-1)!.params!.turn!.status).toBe('completed')
  })

  it('runs the grant check\'s dm line through a shell once accepted, and reports a failed one as failed', () => {
    const { send } = server([], { FAKE_CODEX_REHEARSE: '1' })
    const live = send({ id: 1, method: 'thread/start', params: { cwd: scratch, developerInstructions: INSTRUCTIONS.replace(DM_LINE, `'${process.execPath}' -e "process.exit(3)" --`) } })[0].result!.thread.id
    send({ id: 3, method: 'turn/start', params: { threadId: live, input: text('Now run `call get_capabilities \'{}\'` once.') } })
    const accepted = send({ id: 0, result: { decision: 'accept' } })
    expect(accepted.map(itemOf).find((item) => item?.command?.includes('get_capabilities') && item.status !== 'inProgress')).toMatchObject({ status: 'failed', exitCode: 3 })
    expect(accepted.map(itemOf).find((item) => item?.phase === 'final_answer')?.text).toBe('The command failed with exit code 3.')
  })

  it('replays the goldens as before without FAKE_CODEX_REHEARSE', () => {
    const { send, thread } = server()
    const held = send({ id: 3, method: 'turn/start', params: { threadId: thread(), input: text('Run `git ls-files` once.') } })
    expect(held.some((frame) => frame.method === 'item/commandExecution/requestApproval')).toBe(false)
  })
})
