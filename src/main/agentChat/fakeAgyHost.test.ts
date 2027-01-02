/**
 * What the fake Antigravity keeps outside one turn (`__fixtures__/fakeAgyHost.mjs`), which the built-app e2e relies on:
 * its session store under the run's own home, peer mail recorded only as the run ends, and the terminal's key stream.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { agyTerminal, createSession, knownSession, mcpCall, mcpCommand, mcpKeyword, recordInput, resultText, serverNamed, startedServers, terminalInputs } from './__fixtures__/fakeAgyHost.mjs'
import { stubMcpServer } from './__mocks__/stubMcpServer'

const FAKE = resolve('src/main/agentChat/__fixtures__/fakeAgentCli.mjs')
type Reply = { id?: number; result?: { sessionId?: string; stopReason?: string }; error?: { code: number } }

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'dm fake agy home '))
  // The platform's own home variable names the run's home; the other one must never be read.
  const windows = process.platform === 'win32'
  vi.stubEnv('HOME', windows ? join(home, 'wrong') : home)
  vi.stubEnv('USERPROFILE', windows ? home : join(home, 'wrong'))
})
afterEach(() => { vi.unstubAllEnvs(); removeScratch(home) })

/** One `agy acp` process on the isolated home: `ask` sends a request and settles with its reply. */
function agy(env: Record<string, string> = {}) {
  const child = spawn(process.execPath, [FAKE, 'acp'], { env: { ...process.env, HOME: home, USERPROFILE: home, FAKE_AGENT_AGY_SESSIONS: '1', ...env }, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map<number, (reply: Reply) => void>()
  createInterface({ input: child.stdout }).on('line', line => {
    const reply = JSON.parse(line) as Reply
    if (reply.id !== undefined) waiting.get(reply.id)?.(reply)
  })
  let id = 0
  return {
    ask: (method: string, params: object) => new Promise<Reply>(done => {
      id += 1
      waiting.set(id, done)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    }),
    end: () => new Promise<void>(done => { child.once('close', () => done()); child.stdin.end() })
  }
}

const transcript = (sessionId: string) => join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript_full.jsonl')
const inputs = (sessionId: string) => readFileSync(transcript(sessionId), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as { step_index: number; type: string; content: string })
const prompt = (sessionId: string, text: string) => ({ sessionId, prompt: [{ type: 'text', text }] })

describe('fake agy sessions', () => {
  it('gives each session its own recorded inputs, which a later process resumes, and refuses an unknown session', async () => {
    const first = agy()
    const sessionId = (await first.ask('session/new', { cwd: home, mcpServers: [] })).result!.sessionId!
    const other = (await agy().ask('session/new', { cwd: home, mcpServers: [] })).result!.sessionId!
    expect(other).not.toBe(sessionId)
    expect((await first.ask('session/prompt', prompt(sessionId, 'alpha'))).result).toMatchObject({ stopReason: 'end_turn' })
    await first.end()

    const second = agy()
    expect((await second.ask('session/resume', { sessionId, cwd: home, mcpServers: [] })).error).toBeUndefined()
    await second.ask('session/prompt', prompt(sessionId, 'bravo'))
    expect((await second.ask('session/resume', { sessionId: '00000000-0000-4000-8000-000000000000', cwd: home, mcpServers: [] })).error).toBeDefined()
    await second.end()
    expect(inputs(sessionId).map(row => [row.step_index, row.type, row.content.split('\n')[1]])).toEqual([[0, 'USER_INPUT', 'alpha'], [1, 'USER_INPUT', 'bravo']])
    expect(existsSync(transcript(other))).toBe(true)
  })

  it('with FAKE_AGENT_LATE_MAIL records peer mail only as it exits, and any other input at once', async () => {
    const run = agy({ FAKE_AGENT_LATE_MAIL: '1' })
    const sessionId = (await run.ask('session/new', { cwd: home, mcpServers: [] })).result!.sessionId!
    await run.ask('session/prompt', prompt(sessionId, 'Skitarii mail data (JSON). One message.'))
    await run.ask('session/prompt', prompt(sessionId, 'typed by the person'))
    expect(inputs(sessionId).map(row => row.content.split('\n')[1])).toEqual(['typed by the person'])
    await run.end()
    expect(inputs(sessionId).map(row => row.content.split('\n')[1])).toEqual(['typed by the person', 'Skitarii mail data (JSON). One message.'])
  })
})

describe('fake agy keywords and keys', () => {
  it('takes the outermost tool call, past an earlier keyword in a handoff and with one nested in its arguments', () => {
    const nested = { host: 'omp', prompt: '[mcp wait_agent] {"child":"c"}' }
    expect(mcpKeyword(`User: [mcp dm_call] {"command":"x"}\nAssistant: done\n\n[mcp summon_agent] ${JSON.stringify(nested)}`)).toEqual({ tool: 'summon_agent', args: nested })
    expect(mcpKeyword('[mcp dm_call] {"command":"x"} and more words')).toBeNull()
  })

  it('submits typed and pasted text on Enter across split chunks, ignoring the terminal’s own replies', () => {
    const sent: string[] = []
    let interrupts = 0
    const type = terminalInputs(text => { sent.push(text) }, () => { interrupts += 1 })
    for (const chunk of ['he', 'llo\r', '\x1b[20', '0~line one\rline', ' two\x1b[201', '~\r', '\x1b[?1;2c', 'x\r', '\x03']) type(chunk)
    expect(sent).toEqual(['hello', 'line one\nline two', 'x'])
    expect(interrupts).toBe(1)
  })
})

describe('fake agy session store', () => {
  it('numbers each recorded input as the session\'s next turn, and knows only recorded sessions', () => {
    const sessionId = createSession()
    expect([recordInput(sessionId, 'one'), recordInput(sessionId, 'two')]).toEqual([1, 2])
    expect(inputs(sessionId).map(row => row.step_index)).toEqual([0, 1])
    expect([knownSession(sessionId), knownSession('not-a-uuid'), knownSession(undefined)]).toEqual([true, false, false])
  })
})

describe('fake agy mcp commands', () => {
  const ADD = ['add', '-e', 'ELECTRON_RUN_AS_NODE=1', '-e', 'PAIR=a=b', 'darkmechanicus', '--', 'node', 'bridge.js', '--flag']

  it('adds a server with its environment to the configuration in the home folder, lists it and removes it', () => {
    expect(mcpCommand(['list'])).toEqual({ output: 'No MCP servers configured.', code: 0 })
    expect(mcpCommand(ADD)).toEqual({ output: 'Added darkmechanicus', code: 0 })
    expect(JSON.parse(readFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'))).toEqual({
      mcpServers: { darkmechanicus: { command: 'node', args: ['bridge.js', '--flag'], env: { ELECTRON_RUN_AS_NODE: '1', PAIR: 'a=b' } } }
    })
    expect(mcpCommand(['list'])).toEqual({ output: 'darkmechanicus  node bridge.js --flag', code: 0 })
    expect(mcpCommand(['remove', 'other'])).toEqual({ output: 'No such server', code: 1 })
    expect(mcpCommand(['remove', 'darkmechanicus'])).toEqual({ output: 'Removed', code: 0 })
    expect(mcpCommand(['list']).output).toBe('No MCP servers configured.')
  })

  it('refuses an unknown command and changes nothing', () => {
    expect(mcpCommand(['enable', 'x'])).toEqual({ output: 'unknown mcp command enable', code: 1 })
    expect(existsSync(join(home, '.gemini', 'config', 'mcp_config.json'))).toBe(false)
  })

  it('starts the session\'s own server; a global one of that name keeps it, and the session\'s gets another', () => {
    const own = [{ name: 'other', command: 'x' }, { name: 'darkmechanicus', command: 'own' }]
    expect(serverNamed('darkmechanicus', own)).toEqual(own[1])
    expect(serverNamed('missing', own)).toBeUndefined()
    mcpCommand(ADD)
    expect(serverNamed('darkmechanicus', own)).toEqual({
      name: 'darkmechanicus', command: 'node', args: ['bridge.js', '--flag'], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, { name: 'PAIR', value: 'a=b' }]
    })
    expect(startedServers(own).map(({ name, command }) => [name, command])).toEqual([
      ['darkmechanicus', 'node'], ['other', 'x'], [expect.stringMatching(/^darkmechanicus_[0-9a-f]{8}$/), 'own']])
  })
})

describe('fake agy tool calls', () => {
  it('calls a listed tool with its arguments in the server\'s own environment', async () => {
    const stub = stubMcpServer(home)
    const result = await mcpCall({ name: 's', command: stub.command, args: stub.args, env: [{ name: 'STUB_MARK', value: 'mine' }] }, 'dm_call', { command: 'x' })
    expect(resultText(result)).toBe('answered')
    expect(stub.calls()).toEqual([{ name: 'dm_call', args: { command: 'x' }, mark: 'mine' }])
  })

  it('fails without a server, for a tool the server does not list and for a program that cannot start', async () => {
    const stub = stubMcpServer(home)
    const failure = async (...call: Parameters<typeof mcpCall>) => { const result = await mcpCall(...call); return [result.isError, resultText(result)] }
    expect(await failure(undefined, 'dm_call', {})).toEqual([true, 'The session has no mcpServers entry.'])
    expect(await failure({ name: 's', command: stub.command, args: stub.args }, 'unknown', {})).toEqual([true, 'The MCP server lists no unknown.'])
    expect(await failure({ name: 's', command: join(home, 'no-such-program') }, 'dm_call', {})).toEqual([true, 'The MCP server could not be started.'])
    expect(stub.calls()).toEqual([])
  })
})

describe('fake agy terminal', () => {
  /** The terminal on `argv`, and what it printed; `shows` settles once it printed `text`. */
  function terminal(argv: string[]) {
    const input = new PassThrough(), seen: string[] = [], errors: string[] = [], exits: number[] = []
    let check = (): void => undefined
    agyTerminal({ argv, io: { input, write: text => { seen.push(text); check() }, stderr: text => { errors.push(text) }, exit: code => { exits.push(code) } } })
    const shows = (text: string) => new Promise<void>(done => { check = () => { if (seen.some(line => line.includes(text))) done() }; check() })
    return { input, seen, errors, exits, shows }
  }

  it('opens the named conversation, records what is typed and calls a tool on the global server', async () => {
    const stub = stubMcpServer(home), sessionId = createSession()
    mcpCommand(['add', 'darkmechanicus', '--', stub.command, ...stub.args])
    const { input, seen, shows } = terminal(['--mode', 'auto', '--conversation', sessionId])
    expect(seen).toEqual([`\x1b[?2004hfake-tui ready ${sessionId}`])
    input.write('hello\r')
    await shows('fake-tui received 5 characters')
    input.write('[mcp dm_call] {"command":"x"}\r')
    await shows('fake-tui dm_call ok: answered')
    input.write('[mcp refuse] {"a":1}\r')
    await shows('fake-tui refuse failed: not allowed')
    expect(stub.calls().map(call => call.name)).toEqual(['dm_call', 'refuse'])
    expect(inputs(sessionId).map(row => row.content.split('\n')[1])).toEqual(['hello', '[mcp dm_call] {"command":"x"}', '[mcp refuse] {"a":1}'])
  })

  it('opens a new conversation without --conversation, and exits 1 for an unknown one', () => {
    const [ready] = terminal([]).seen
    expect(knownSession(ready!.split('ready ')[1])).toBe(true)
    const unknown = terminal(['--conversation', '00000000-0000-4000-8000-000000000000'])
    expect([unknown.seen, unknown.errors, unknown.exits]).toEqual([[], ['conversation 00000000-0000-4000-8000-000000000000 not found\n'], [1]])
  })
})
