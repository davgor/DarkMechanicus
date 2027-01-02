/**
 * The fake agent CLI's Antigravity persona (`__fixtures__/fakeAntigravity.mjs`) against the recorded goldens, in process,
 * plus one real process run for the launch log. The goldens' `.in` lines are the client side of each scenario.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { antigravityLog, antigravityMode, antigravityRun } from './__fixtures__/fakeAntigravity.mjs'
import { stubComputerServer } from './__mocks__/stubComputerServer'
import { stubMcpServer } from './__mocks__/stubMcpServer'

const goldens = resolve('src/main/agentChat/__fixtures__/antigravity')
const lines = (file: string): string[] => readFileSync(join(goldens, file), 'utf8').split(/\r?\n/).filter(line => line.trim() !== '')

/** Plays the golden's client lines (a prompt's text becomes the scenario keyword) and returns what the fake wrote. */
async function replay(name: string, argvMode = 'acp'): Promise<string[]> {
  const input = new PassThrough()
  const written: string[] = []
  const run = antigravityRun({ mode: argvMode, io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!
  run()
  for (const line of lines(`${name}.in.jsonl`)) {
    const message = JSON.parse(line)
    if (message.method === 'session/prompt') message.params.prompt = [{ type: 'text', text: `please run ${name}` }]
    input.write(`${JSON.stringify(message)}\n`)
    await tick()
    await tick()
  }
  input.end()
  return written
}

/** The golden's agent lines without the settings updates, which the fake leaves out of a turn. Key order does not count. */
const parsed = (rows: string[]) => rows.map(row => JSON.parse(row)).filter(row => !['config_option_update', 'current_mode_update'].includes(row.params?.update?.sessionUpdate))
const goldenOut = (name: string): string[] => lines(`${name}.out.jsonl`)
afterEach(() => { /* each test owns its streams */ })

describe('fake Antigravity replay', () => {
  it('replays turn_text: initialize, session/new, set_model and the keyword prompt equal the golden agent lines', async () => {
    const written = await replay('turn_text')
    expect(parsed(written)).toEqual(parsed(goldenOut('turn_text')))
  })

  it('replays approval_allow, pausing at the permission request until the client answers it', async () => {
    const written = await replay('approval_allow')
    expect(parsed(written)).toEqual(parsed(goldenOut('approval_allow')))
  })

  it('stops the turn at the permission request while the client has not answered', async () => {
    const input = new PassThrough()
    const written: string[] = []
    antigravityRun({ mode: 'acp', io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!()
    for (const row of lines('approval_allow.in.jsonl').slice(0, 5)) {
      const message = JSON.parse(row)
      if (message.method === 'session/prompt') message.params.prompt = [{ type: 'text', text: 'approval_allow' }]
      input.write(`${JSON.stringify(message)}\n`)
    }
    await tick(); await tick()
    expect(JSON.parse(written.at(-1)!)).toMatchObject({ id: '1', method: 'session/request_permission' })
    expect(written.some(row => JSON.parse(row).id === 5)).toBe(false)
  })

})

describe('fake Antigravity requests', () => {
  it('answers the prompt with the id the client sent', async () => {
    const input = new PassThrough()
    const written: string[] = []
    antigravityRun({ mode: 'acp', io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!()
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 41, method: 'session/prompt', params: { sessionId: 'session-0001', prompt: [{ type: 'text', text: 'hello' }] } })}\n`)
    await tick()
    const last = JSON.parse(written.at(-1)!)
    expect(last).toMatchObject({ id: 41, result: { stopReason: 'end_turn' } })
  })

  it('answers a resume of the recorded session, and an unknown one with the golden error', async () => {
    const input = new PassThrough()
    const written: string[] = []
    antigravityRun({ mode: 'acp', io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!()
    const resume = (id: number, sessionId: string) => `${JSON.stringify({ jsonrpc: '2.0', id, method: 'session/resume', params: { sessionId, cwd: 'C:/scratch/repo', mcpServers: [] } })}\n`
    input.write(resume(7, 'session-0001') + resume(8, 'session-9999'))
    await tick()
    expect(JSON.parse(written[0])).toMatchObject({ id: 7, result: { sessionId: 'session-0001' } })
    expect(JSON.parse(written[1])).toMatchObject({ id: 8, error: { code: -32603 } })
  })

  it('answers close and set_mode, which announces the mode it set', async () => {
    const input = new PassThrough()
    const written: string[] = []
    antigravityRun({ mode: 'acp', io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!()
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/set_mode', params: { sessionId: 'session-0001', modeId: 'plan' } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'session/close', params: { sessionId: 'session-0001' } })}\n`)
    await tick()
    expect(written.map(row => JSON.parse(row))).toEqual([
      { jsonrpc: '2.0', id: 3, result: {} },
      { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-0001', update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } },
      { jsonrpc: '2.0', id: 4, result: {} }
    ])
  })

  it('answers an unknown method with -32601 and ignores notifications and lines that are not JSON', async () => {
    const input = new PassThrough()
    const written: string[] = []
    antigravityRun({ mode: 'acp', io: { input, write: line => { written.push(typeof line === 'string' ? line : JSON.stringify(line)) } } })!()
    input.write('not json\n')
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'session-0001' } })}\n`)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'fs/read_text_file', params: {} })}\n`)
    await tick()
    expect(written.map(row => JSON.parse(row))).toEqual([{ jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'Method not found' } }])
  })

  it('plays only acp: other modes get no run', () => {
    expect(antigravityRun({ mode: 'tui', io: { input: new PassThrough(), write: () => {} } })).toBeUndefined()
    expect(antigravityMode(['acp'])).toBe('acp')
    expect(antigravityMode(['models'])).toBeUndefined()
  })
})

describe('fake Antigravity process', () => {
  let scratch: string
  afterEach(() => { removeScratch(scratch) })

  it.each([
    { argv: ['acp'], skip: false },
    { argv: ['acp', '--dangerously-skip-permissions'], skip: true }
  ])('logs its argv and whether it saw the skip-permissions flag ($argv)', ({ argv, skip }) => {
    scratch = mkdtempSync(join(tmpdir(), 'dm fake agy '))
    const log = join(scratch, 'agent.jsonl')
    const result = spawnSync(process.execPath, [resolve('src/main/agentChat/__fixtures__/fakeAgentCli.mjs'), ...argv], {
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } })}\n`,
      env: { ...process.env, FAKE_AGENT_LOG: log }, encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout.split('\n')[0])).toEqual(JSON.parse(goldenOut('init')[0]))
    expect(JSON.parse(readFileSync(log, 'utf8').trim())).toMatchObject({ mode: 'acp', persona: 'antigravity', argv, skipPermissions: skip })
    expect(antigravityLog(argv)).toEqual({ skipPermissions: skip })
  })
})

describe('fake Antigravity persona', () => {
  const persona = { FAKE_AGENT_PERSONA: 'antigravity' }

  it('names each run of a fake-antigravity shim by its arguments, and none of another shim\'s', () => {
    const modes = [['acp'], ['--version'], ['models'], ['mcp', 'list'], ['--conversation', 'x']].map(argv => antigravityMode(argv, persona))
    expect(modes).toEqual(['acp', 'version', 'auth', 'mcp', 'tui'])
    expect(antigravityMode(['--version'], { FAKE_AGENT_PERSONA: 'omp' })).toBeUndefined()
  })

  it('prints its version and models, and refuses the models when signed out', () => {
    const written: string[] = [], exits: number[] = []
    const io = { input: new PassThrough(), write: (line: string | object) => { written.push(String(line)) }, exit: (code: number) => { exits.push(code) } }
    antigravityRun({ mode: 'version', env: persona, io })!()
    antigravityRun({ mode: 'auth', env: persona, io })!()
    expect(written[0]).toMatch(/^\d+\.\d+\.\d+$/)
    expect(written[1]!.split('\n')[0]).toBe('Fetching available models...')
    expect(exits).toEqual([])
    vi.stubEnv('FAKE_AGENT_SIGNED_OUT', '1')
    antigravityRun({ mode: 'auth', env: persona, io })!()
    vi.unstubAllEnvs()
    expect([written[2], exits]).toEqual(['Error: authentication required', [1]])
    expect(antigravityRun({ mode: 'version', env: { FAKE_AGENT_PERSONA: 'omp' }, io })).toBeUndefined()
  })
})

type Row = { id?: number | string; method?: string; result?: { sessionId?: string; stopReason?: string }; error?: { code: number }; params?: { sessionId?: string; update?: { sessionUpdate: string; toolCallId?: string; content?: { text?: string } } } }

/** The run's own home folder with kept sessions on (FAKE_AGENT_AGY_SESSIONS), for each test of the block that calls it. */
let home: string
function keptSessions(): void {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'dm fake agy kept '))
    for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home)
    vi.stubEnv('FAKE_AGENT_AGY_SESSIONS', '1')
  })
  afterEach(() => { vi.unstubAllEnvs(); removeScratch(home) })
}

/** One in-process run: `ask` sends a request and settles with its reply, `seen` settles with the first row `match` accepts. */
function agy() {
  const input = new PassThrough(), rows: Row[] = [], waits: Array<() => void> = []
  antigravityRun({ mode: 'acp', io: { input, write: line => { rows.push((typeof line === 'string' ? JSON.parse(line) : line) as Row); waits.forEach(check => { check() }) } } })!()
  const seen = (match: (row: Row) => boolean) => new Promise<Row>(done => {
    const check = (): void => { const row = rows.find(match); if (row !== undefined) done(row) }
    waits.push(check)
    check()
  })
  const send = (message: object): void => { input.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`) }
  const ask = (id: number, method: string, params: object) => { send({ id, method, params }); return seen(row => row.id === id && row.method === undefined) }
  const prompt = (id: number, sessionId: string, text: string) => ask(id, 'session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  const open = async (params: object = {}) => (await ask(1, 'session/new', { cwd: home, mcpServers: [], ...params })).result!.sessionId!
  const replies = () => rows.flatMap(row => row.params?.update?.sessionUpdate === 'agent_message_chunk' ? [row.params.update.content!.text] : [])
  return { rows, send, ask, prompt, open, seen, replies }
}

describe('fake Antigravity kept sessions', () => {
  keptSessions()

  it('speaks of its own session, and gives each turn\'s requests and tool calls ids of their own', async () => {
    const run = agy(), sessionId = await run.open()
    expect(sessionId).not.toBe('session-0001')
    for (const [turn, id] of [[1, '1'], [2, '2']] as const) {
      const done = run.prompt(10 + turn, sessionId, 'question words, then [approval_allow]')
      expect(await run.seen(row => row.id === id)).toMatchObject({ method: 'session/request_permission', params: { sessionId } })
      run.send({ id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } })
      expect((await done).result).toMatchObject({ stopReason: 'end_turn' })
    }
    const text = JSON.stringify(run.rows)
    expect([text.includes('session-0001'), /"toolCallId":"call_\d+-T1"/.test(text), /"toolCallId":"call_\d+-T2"/.test(text)]).toEqual([false, true, true])
  })

  it('gives two [image_result] turns of one chat tool calls of their own, the permission request\'s included', async () => {
    const run = agy(), sessionId = await run.open()
    for (const [turn, id] of [[1, '1'], [2, '2']] as const) {
      const done = run.prompt(10 + turn, sessionId, '[image_result]')
      await run.seen(row => row.id === id)
      run.send({ id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } })
      await done
    }
    const ids = [...JSON.stringify(run.rows).matchAll(/"toolCallId":"([^"]+)"/g)].map(([, id]) => id)
    expect(ids.map(id => id.replace(/^call_\d+/, 'call'))).toEqual([...Array<string>(5).fill('call-T1'), ...Array<string>(5).fill('call-T2')])
  })

  it('takes the last bracketed scenario, never an ordinary word, and runs [cancel] until it is cancelled', async () => {
    const run = agy(), sessionId = await run.open()
    await run.prompt(2, sessionId, 'please cancel the question')
    expect(run.replies().join('')).toMatch(/^Seven is the fourth prime number/)
    const stopped = run.prompt(3, sessionId, '[question] then [cancel]')
    await tick()
    expect(run.rows.some(row => row.id === 3)).toBe(false)
    run.send({ method: 'session/cancel', params: { sessionId } })
    expect((await stopped).result).toMatchObject({ stopReason: 'cancelled' })
  })

  it('resumes a recorded session, and refuses an unknown or the goldens\' own', async () => {
    const sessionId = await agy().open(), run = agy()
    expect((await run.ask(5, 'session/resume', { sessionId, mcpServers: [] })).error).toBeUndefined()
    expect((await run.ask(6, 'session/resume', { sessionId: 'session-0001', mcpServers: [] })).error).toMatchObject({ code: -32603 })
    await run.prompt(7, sessionId, 'hello')
    expect(run.rows.filter(row => row.method === 'session/update').every(row => row.params!.sessionId === sessionId)).toBe(true)
  })
})

describe('fake Antigravity tools in a session', () => {
  keptSessions()

  it('calls the prompt\'s tool on the session\'s server, and puts the last claim token into later arguments', async () => {
    const stub = stubMcpServer(home), run = agy()
    const sessionId = await run.open({ mcpServers: [{ name: 'darkmechanicus', command: stub.command, args: stub.args }] })
    await run.prompt(2, sessionId, '[mcp dm_call] {"prompt":"<claim token>"}')
    await run.prompt(3, sessionId, '[mcp claim] {"ticket":"t"}')
    await run.prompt(4, sessionId, '[mcp dm_call] {"prompt":"Claim token: <claim token>"}')
    await run.prompt(5, sessionId, '[mcp refuse] {"a":1}')
    await run.prompt(6, sessionId, '[bridge]')
    expect(stub.calls().map(call => call.args)).toEqual([{ prompt: '<claim token>' }, { ticket: 't' }, { prompt: 'Claim token: at_stub.secret' }, { a: 1 }, { command: 'get_capabilities' }])
    expect(run.replies()).toEqual(['dm_call ok: answered', 'claim ok: {\n  "claimToken": "at_stub.secret"\n}', 'dm_call ok: answered', 'refuse failed: not allowed', 'The bridge answered.'])
  })

  it('names its chat once, and only when the run and its instructions ask for it', async () => {
    const stub = stubMcpServer(home)
    const asked = { mcpServers: [{ name: 'darkmechanicus', command: stub.command, args: stub.args }], _meta: { antigravity: { systemPrompt: { append: '## First-message chat naming' } } } }
    const unasked = agy()
    await unasked.prompt(2, await unasked.open(asked), '[mcp dm_call] {"from":"not asked"}')
    vi.stubEnv('FAKE_AGENT_NAME_CHATS', '1')
    const run = agy(), sessionId = await run.open(asked)
    await run.prompt(2, sessionId, 'first')
    await vi.waitFor(() => { expect(stub.calls()).toHaveLength(2) })
    await run.prompt(3, sessionId, '[mcp dm_call] {"from":"second turn"}')
    expect(stub.calls().map(call => call.args)).toEqual([{ from: 'not asked' }, { command: 'name_chat', args: { title: 'Fake agent conversation' } }, { from: 'second turn' }])
  })

  it('without kept sessions writes nothing to the home folder and calls the session\'s first server for the bridge word', async () => {
    vi.stubEnv('FAKE_AGENT_AGY_SESSIONS', '')
    const stub = stubMcpServer(home), run = agy()
    expect(await run.open({ mcpServers: [{ name: 'any', command: stub.command, args: stub.args }] })).toBe('session-0001')
    await run.prompt(2, 'session-0001', 'try the bridge')
    expect([stub.calls().map(call => call.args), existsSync(join(home, '.gemini'))]).toEqual([[{ command: 'get_capabilities' }], false])
  })
})

const TITLE = 'Probe window'
/** Runs the turn on `servers`, answering every permission request with `optionId`; the requests and the finished calls. */
async function computerRun(servers: object[], optionId = 'allow', text = `[computer title="${TITLE}"]`) {
  const run = agy(), asked: unknown[] = []
  const sessionId = await run.open({ mcpServers: servers })
  const done = run.prompt(2, sessionId, text)
  let ended = false
  void done.then(() => { ended = true })
  for (let next = 0; !ended; next++) {
    const request = await Promise.race([run.seen(row => row.method === 'session/request_permission' && !asked.includes(row.id)), done])
    if (request.method === undefined) break
    asked.push(request.id)
    run.send({ id: request.id, result: { outcome: { outcome: 'selected', optionId } } })
  }
  const finished = run.rows.flatMap(row => row.params?.update?.sessionUpdate === 'tool_call_update' ? [row.params.update as unknown as { status: string; rawOutput: string }] : [])
  return { result: (await done).result, replies: run.replies(), asked: asked.length, askedIds: asked, finished, rows: run.rows }
}

describe('fake Antigravity [computer] turn (DM-1249)', () => {
  // Its servers include the global ones of the home folder, which must be the test's own.
  keptSessions()
  let folder: string
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'dm fake agy computer ')) })
  afterEach(() => { removeScratch(folder) })

  it('asks for each call, clicks the centre of the button the tree names, types and presses Escape', async () => {
    const server = stubComputerServer(folder, { front: TITLE })
    const { result, replies, asked, finished } = await computerRun([server])
    expect(server.calls()).toEqual([
      { name: 'computer_screenshot', args: {} }, { name: 'computer_tree', args: {} }, { name: 'computer_click', args: { x: 60, y: 40 } },
      { name: 'computer_type', args: { text: 'hello' } }, { name: 'computer_key', args: { keys: 'escape' } }
    ])
    expect([asked, result?.stopReason]).toEqual([5, 'end_turn'])
    expect(replies).toEqual([`Computer turn on "${TITLE}": the fixture was in front before every input. Input sent: click, text hello, Escape.`])
    // Only the screenshot carries an image, which agy names as the file it wrote.
    expect(finished.map(call => [call.status, call.rawOutput.includes('media_0.png')])).toEqual([['completed', true], ...Array<[string, boolean]>(4).fill(['completed', false])])
  })

  it('stops sending input once another window is in front', async () => {
    const server = stubComputerServer(folder, { front: TITLE, leavesAt: 'computer_click' })
    const { replies } = await computerRun([server])
    expect(server.calls().map(call => call.name)).toEqual(['computer_screenshot', 'computer_tree', 'computer_click'])
    expect(replies).toEqual([`Computer turn on "${TITLE}": "Another window" is in front. Input sent: click.`])
  })

  it('makes no call the person denied, and says when the session has no computer tools', async () => {
    const server = stubComputerServer(folder, { front: TITLE })
    const denied = await computerRun([server], 'deny')
    expect([server.calls(), denied.asked, denied.finished.map(call => call.status)]).toEqual([[], 1, ['failed']])
    expect(denied.replies).toEqual([`Computer turn on "${TITLE}": The permission was refused.. Input sent: none.`])
    expect((await computerRun([])).replies).toEqual([`Computer turn on "${TITLE}": this session has no computer tools. Input sent: none.`])
  })

})

describe('fake Antigravity request ids (DM-1414)', () => {
  keptSessions()
  let folder: string
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'dm fake agy ids ')) })
  afterEach(() => { removeScratch(folder) })

  it('numbers its requests and a recorded turn\'s in one count, so no id of a process repeats', async () => {
    const server = { ...stubComputerServer(folder, { front: TITLE }), name: 'dm_computer_2b' }
    const run = agy(), sessionId = await run.open({ mcpServers: [server] }), asked: unknown[] = []
    for (const [index, text] of ['[approval_allow]', '[computer server=dm_computer_2b]', '[approval_allow]'].entries()) {
      const done = run.prompt(index + 2, sessionId, text)
      const request = await run.seen(row => row.method === 'session/request_permission' && !asked.includes(row.id))
      asked.push(request.id)
      run.send({ id: request.id, result: { outcome: { outcome: 'selected', optionId: 'allow' } } })
      await done
    }
    expect(asked).toEqual(['1', '2', '3'])
  })

  it('asks with string ids for the server a prompt names, and refuses one it has not started without asking', async () => {
    const server = { ...stubComputerServer(folder, { front: TITLE }), name: 'dm_computer_2b' }
    const named = await computerRun([server], 'allow', '[computer server=dm_computer_2b]')
    expect([named.askedIds.map(id => typeof id), server.calls().length]).toEqual([['string'], 1])
    const old = await computerRun([server], 'allow', '[computer server=dm_computer_1a]')
    expect([old.asked, server.calls().length]).toEqual([0, 1])
    expect(old.rows.flatMap(row => row.params?.update?.sessionUpdate === 'tool_call' ? [row.params.update] : [])).toMatchObject([{ status: 'failed', rawInput: { ServerName: 'dm_computer_1a' } }])
  })
})
