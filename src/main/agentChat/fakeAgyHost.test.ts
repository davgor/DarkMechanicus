/**
 * What the fake Antigravity keeps outside one turn (`__fixtures__/fakeAgyHost.mjs`), which the built-app e2e relies on:
 * its session store under the run's own home, peer mail recorded only as the run ends, and the terminal's key stream.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { mcpKeyword, terminalInputs } from './__fixtures__/fakeAgyHost.mjs'

const FAKE = resolve('src/main/agentChat/__fixtures__/fakeAgentCli.mjs')
type Reply = { id?: number; result?: { sessionId?: string; stopReason?: string }; error?: { code: number } }

let home: string
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'dm fake agy home ')) })
afterEach(() => { removeScratch(home) })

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
