/**
 * The fake agent CLI's Antigravity persona (`__fixtures__/fakeAntigravity.mjs`) against the DM-1215 goldens, in process,
 * plus one real process run for the launch log. The goldens' `.in` lines are the client side of each scenario.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as tick } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { removeScratch } from '../../test/removeScratch'
import { antigravityLog, antigravityMode, antigravityRun } from './__fixtures__/fakeAntigravity.mjs'

const goldens = resolve('src/main/agentChat/__fixtures__/antigravity')
const lines = (file: string): string[] => readFileSync(join(goldens, file), 'utf8').split(/\r?\n/).filter(line => line.trim() !== '')
const outFile = (name: string): string => `${name}.${name === 'init' || name === 'resume_unknown' || name === 'resume' ? '' : 'synthetic.'}out.jsonl`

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

const goldenOut = (name: string): string[] => lines(outFile(name))
afterEach(() => { /* each test owns its streams */ })

describe('fake Antigravity replay', () => {
  it('replays turn_text: initialize, session/new, set_model and the keyword prompt equal the golden agent lines', async () => {
    const written = await replay('turn_text')
    expect(written).toEqual(goldenOut('turn_text'))
  })

  it('replays approval_allow, pausing at the permission request until the client answers it', async () => {
    const written = await replay('approval_allow')
    expect(written).toEqual(goldenOut('approval_allow'))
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
    expect(JSON.parse(written.at(-1)!)).toMatchObject({ id: 102, method: 'session/request_permission' })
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
      { jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'session-0001', update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' } } },
      { jsonrpc: '2.0', id: 3, result: {} },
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
