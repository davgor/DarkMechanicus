/**
 * Antigravity model catalogs: a live chat answers from its own session, an agent with no running chat from a catalog
 * session that spends no turn (`initialize`, `session/new` in an empty temporary folder, `session/close`), cached ten
 * minutes per agent. The real fake agy (`fakeAntigravity.mjs`) plays the successful session; stub processes play the
 * ones that never answer, exit or refuse.
 */
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { goneWithin } from '../../test/goneWithin'
import { checkModelChoice } from '../agents/modelChoice'
import { antigravityModelOptions } from '../../shared/agents/models'
import type { AgentView } from '../../shared/desktop/api'
import { builtInAgent } from '../agents/__mocks__/chatFixtures'
import { agentChatRig } from './__mocks__/agentChatRig'
import { startAgentProcess, type AgentProcess, type AgentProcessExit } from './agentProcess'
import { ANTIGRAVITY_CATALOG_CACHE_MS, createAntigravityModels, type AntigravityModelsDeps } from './antigravityModels'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const INIT_OUT = readFileSync(new URL('./__fixtures__/antigravity/init.out.jsonl', import.meta.url), 'utf8').split(/\r?\n/).filter(Boolean)
const EXPECTED = antigravityModelOptions(JSON.parse(INIT_OUT[1]).result)

interface Frame { jsonrpc: string; id?: number; method?: string; params?: Record<string, unknown> }
const frames = (file: string): { pid: number; frame: Frame }[] =>
  existsSync(file) ? readFileSync(file, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { pid: number; frame: Frame }) : []

/** The rig's fake agy, started for real but without the Windows job supervisor, as the session tests start it. */
function fakeRig(overrides: Partial<AntigravityModelsDeps> = {}) {
  const r = agentChatRig('antigravity')
  cleanups.push(r.cleanup)
  const log = join(r.root, 'catalog-frames.jsonl')
  r.env.FAKE_AGENT_CONTROL_LOG = log
  const clock = { now: 1_000_000 }
  const models = createAntigravityModels({
    sessions: r.sessions, agentFor: id => r.deps.agentFor(id), chatAgent: ref => r.store.getChat(ref)?.agent ?? null,
    platform: process.platform, env: r.env, tempRoot: r.root, now: () => clock.now,
    start: spec => startAgentProcess(spec, undefined, false), ...overrides
  })
  return { ...r, models, clock, log, cwds: () => frames(log).filter(row => row.frame.method === 'session/new').map(row => String(row.frame.params?.cwd)) }
}

describe('the catalog session against the fake agy', () => {
  it('writes exactly initialize, session/new and session/close, never a prompt, then removes its empty folder', async () => {
    const r = fakeRig()
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
    const received = frames(r.log)
    expect(received.map(row => row.frame.method)).toEqual(['initialize', 'session/new', 'session/close'])
    expect(new Set(received.map(row => row.pid)).size).toBe(1)
    expect(received[1].frame.params).toEqual({ cwd: expect.stringContaining('dm-agy-models-'), mcpServers: [] })
    expect(received[2].frame.params).toEqual({ sessionId: 'session-0001' })
    expect(existsSync(r.cwds()[0])).toBe(false)
    const neon = EXPECTED.find(option => option.id === 'gemini-4-neon')
    expect(neon?.efforts).toContain('high')
    // The agent runs as the one the chat launches run: its `acp` argument alone, with no skip-permissions flag.
    const launches = readFileSync(r.env.FAKE_AGENT_LOG!, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line) as { mode: string; argv: string[] })
    expect(launches.filter(row => row.mode === 'acp').map(row => row.argv)).toEqual([['acp']])
  })

})

describe('the catalog and a chat that starts on its model', () => {
  it('a model chosen from the catalog (its bare id) passes checkModelChoice and reaches the new session as session/set_model', async () => {
    const r = fakeRig()
    const option = (await r.models.catalogModels('antigravity')).find(candidate => candidate.id === 'gemini-4-neon')!
    await expect(checkModelChoice({ agents: { get: id => r.deps.agentFor(id) }, models: r.models }, 'antigravity', { model: option.id, thinking: 'high' })).resolves.toBeUndefined()
    const chat = r.store.createChat({ folder: r.repo, agent: 'antigravity', model: option.id, thinking: 'high', role: 'worker', allowSave: false, surface: 'gui' })
    await r.sessions.start(chat)
    // The fake's frames arrive on its own stdout after `start` resolves: wait for the frame the test means.
    const setModels = () => frames(r.log).filter(row => row.frame.method === 'session/set_model').map(row => row.frame.params)
    await vi.waitFor(() => expect(setModels()).toHaveLength(1))
    expect(setModels()).toEqual([{ sessionId: 'session-0001', modelId: 'gemini-4-neon-high' }])
  })

})

describe('the catalog cache', () => {
  it('serves the second call from the cache without starting a process, until ten minutes pass or a refresh asks', async () => {
    const r = fakeRig()
    await r.models.catalogModels('antigravity')
    r.clock.now += ANTIGRAVITY_CATALOG_CACHE_MS - 1
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
    expect(new Set(frames(r.log).map(row => row.pid)).size).toBe(1)
    r.clock.now += 1
    await r.models.catalogModels('antigravity')
    expect(new Set(frames(r.log).map(row => row.pid)).size).toBe(2)
    await r.models.catalogModels('antigravity', { refresh: true })
    expect(new Set(frames(r.log).map(row => row.pid)).size).toBe(3)
    expect(frames(r.log).some(row => row.frame.method === 'session/prompt')).toBe(false)
  })

  it('runs one catalog session for concurrent callers', async () => {
    const r = fakeRig()
    const [first, second] = await Promise.all([r.models.catalogModels('antigravity'), r.models.catalogModels('antigravity')])
    expect(first).toEqual(second)
    expect(new Set(frames(r.log).map(row => row.pid)).size).toBe(1)
  })

  it('answers a live chat from its own session, starting no catalog process', async () => {
    const r = fakeRig(), chat = r.newChat()
    expect(r.sessions.antigravityModelList(chat)).toBeNull()
    await r.sessions.start(chat)
    const pids = new Set(frames(r.log).map(row => row.pid))
    expect(await r.models.chatModels(chat)).toEqual(EXPECTED)
    expect(new Set(frames(r.log).map(row => row.pid))).toEqual(pids)
    await r.sessions.stop(chat)
    // Stopped: the catalog session answers, in a process of its own.
    expect(await r.models.chatModels(chat)).toEqual(EXPECTED)
    expect(new Set(frames(r.log).map(row => row.pid)).size).toBe(2)
  })
})

/** A stand-in agy: `react` answers each frame the app writes, through the line and exit listeners. */
function stubProcess(react: (frame: Frame, say: (line: object) => void, exit: (code: number) => void) => void) {
  const lines = new Set<(line: string) => void>(), exits = new Set<(exit: AgentProcessExit) => void>()
  const stop = vi.fn(async () => undefined)
  const child: AgentProcess = {
    pid: 1, stop,
    write: line => { queueMicrotask(() => react(JSON.parse(line) as Frame, value => { for (const listener of lines) listener(JSON.stringify(value)) }, code => { for (const listener of exits) listener({ code, signal: null, stderr: '' }) })); return true },
    onLine: listener => { lines.add(listener); return () => lines.delete(listener) },
    onStderr: () => () => undefined,
    onExit: listener => { exits.add(listener); return () => exits.delete(listener) }
  }
  return { child, stop }
}

function stubRig(react: Parameters<typeof stubProcess>[0], overrides: Partial<AntigravityModelsDeps> = {}) {
  const r = agentChatRig('antigravity')
  cleanups.push(r.cleanup)
  const started: { cwd: string }[] = []
  const stub = stubProcess(react)
  const agent = builtInAgent('antigravity', { executablePath: '/opt/agy/agy' })
  const models = createAntigravityModels({
    sessions: { antigravityModelList: () => null }, agentFor: id => (id === 'antigravity' ? agent : id === 'omp' ? builtInAgent('omp') : null),
    chatAgent: () => 'antigravity', platform: 'linux', env: {}, tempRoot: r.root, timeoutMs: 50,
    start: spec => { started.push(spec); return stub.child }, ...overrides
  })
  return { models, started, stop: stub.stop }
}

describe('a catalog session that fails', () => {
  it('times out with a DomainError when agy never answers, stops it and removes the folder, and caches nothing', async () => {
    const r = stubRig(() => undefined)
    await expect(r.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'timeout', message: 'Antigravity did not list its models within 0.05 seconds.' })
    expect(r.stop).toHaveBeenCalledTimes(1)
    expect(existsSync(r.started[0].cwd)).toBe(false)
    await expect(r.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'timeout' })
    expect(r.started).toHaveLength(2)
  })

  it('fails with a DomainError when agy exits with a non-zero code before listing', async () => {
    const r = stubRig((_frame, _say, exit) => exit(2))
    await expect(r.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'operation_unavailable', message: 'Antigravity ended before listing its models (exit code 2).' })
    expect(existsSync(r.started[0].cwd)).toBe(false)
  })

  it('fails with a DomainError when agy refuses a request, as it does for a signed-out account', async () => {
    const r = stubRig((frame, say) => say(frame.method === 'initialize' ? { jsonrpc: '2.0', id: frame.id, result: {} } : { jsonrpc: '2.0', id: frame.id, error: { code: -32000, message: 'Authentication required' } }))
    await expect(r.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'operation_unavailable', message: 'Antigravity could not list its models: Authentication required' })
  })

  it('ignores a line that is not JSON or not a response, and lists once session/new answers', async () => {
    const r = stubRig((frame, say) => {
      if (frame.method === 'initialize') { say({ jsonrpc: '2.0', method: 'session/update', params: {} }); say({ jsonrpc: '2.0', id: 1, result: {} }) }
      if (frame.method === 'session/new') say({ jsonrpc: '2.0', id: 2, result: JSON.parse(INIT_OUT[1]).result })
    })
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
  })
})

describe('a catalog session with odd frames', () => {
  const sessionNew = JSON.parse(INIT_OUT[1]).result as Record<string, unknown>

  it('lists once session/new answers even with no session id to close, and sends no close', async () => {
    const seen: string[] = []
    const r = stubRig((frame, say) => {
      seen.push(String(frame.method))
      if (frame.method === 'initialize') say({ jsonrpc: '2.0', id: 1, result: {} })
      if (frame.method === 'session/new') say({ jsonrpc: '2.0', id: 2, result: { ...sessionNew, sessionId: undefined } })
    })
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
    expect(seen).toEqual(['initialize', 'session/new'])
  })

  it('fails with the generic refusal when the error carries no message, and ignores an unrelated response id', async () => {
    const r = stubRig((frame, say) => {
      if (frame.method === 'initialize') { say({ jsonrpc: '2.0', id: 99, result: {} }); say({ jsonrpc: '2.0', id: 1, error: {} }) }
    })
    await expect(r.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'operation_unavailable', message: 'Antigravity could not list its models: it refused the request.' })
  })

  it('reports an exit without a code, and an agy that accepts no input', async () => {
    const exited = stubRig((_frame, _say, exit) => exit(null as unknown as number))
    await expect(exited.models.catalogModels('antigravity')).rejects.toMatchObject({ message: 'Antigravity ended before listing its models (exit code none).' })
    const dead = stubRig(() => undefined, { start: spec => ({ ...stubProcess(() => undefined).child, write: () => { void spec; return false } }) })
    await expect(dead.models.catalogModels('antigravity')).rejects.toMatchObject({ code: 'operation_unavailable', message: 'Antigravity did not start to list its models.' })
  })

  it('ignores lines that are not JSON objects', async () => {
    const lines = new Set<(line: string) => void>()
    const child: AgentProcess = { ...stubProcess(() => undefined).child, onLine: listener => { lines.add(listener); return () => lines.delete(listener) },
      write: line => { const frame = JSON.parse(line) as Frame; queueMicrotask(() => {
        for (const listener of lines) { listener('not json'); listener('null'); listener('"text"') }
        if (frame.method === 'initialize') for (const listener of lines) listener(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }))
        if (frame.method === 'session/new') for (const listener of lines) listener(JSON.stringify({ jsonrpc: '2.0', id: 2, result: sessionNew }))
      }); return true } }
    const r = stubRig(() => undefined, { start: () => child })
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
  })
})

describe('catalog session plumbing', () => {
  it('starts the real agy process under the system temp folder by default, and it has ended once the list is answered', async () => {
    const r = fakeRig({ tempRoot: undefined, start: undefined })
    expect(await r.models.catalogModels('antigravity')).toEqual(EXPECTED)
    expect(await goneWithin(frames(r.log)[0].pid, 0)).toBe(true)
    expect(r.cwds()[0].startsWith(tmpdir())).toBe(true)
    expect(existsSync(r.cwds()[0])).toBe(false)
  })

  it('removes the folder and rethrows when the process cannot start, or cannot be stopped', async () => {
    let cwd = ''
    const failing = stubRig(() => undefined, { start: spec => { cwd = spec.cwd; throw new Error('spawn failed') } })
    await expect(failing.models.catalogModels('antigravity')).rejects.toThrow('spawn failed')
    expect(existsSync(cwd)).toBe(false)
    const hung = stubProcess((frame, say) => { if (frame.method === 'initialize') say({ jsonrpc: '2.0', id: 1, result: {} }); if (frame.method === 'session/new') say({ jsonrpc: '2.0', id: 2, result: {} }) })
    hung.stop.mockRejectedValueOnce(new Error('already gone'))
    const stuck = stubRig(() => undefined, { start: () => hung.child })
    expect(await stuck.models.catalogModels('antigravity')).toEqual([])
  })

  it('keys an agent with no known version as one', async () => {
    const react: Parameters<typeof stubProcess>[0] = (frame, say) => { if (frame.method === 'initialize') say({ jsonrpc: '2.0', id: 1, result: {} }); if (frame.method === 'session/new') say({ id: 2 }) }
    const bare = { ...builtInAgent('antigravity', { executablePath: '/opt/agy/agy' }), version: undefined } as unknown as AgentView
    const r = stubRig(react, { agentFor: () => bare })
    expect(await r.models.catalogModels('antigravity')).toEqual([])
    expect(await r.models.catalogModels('antigravity')).toEqual([])
    expect(r.started).toHaveLength(1)
  })
})

describe('who may list', () => {
  it('refuses an agent that is not Antigravity and one that is not connected, and a chat that is gone', async () => {
    const r = stubRig(() => undefined)
    await expect(r.models.catalogModels('omp')).rejects.toMatchObject({ code: 'unsupported' })
    await expect(r.models.catalogModels('missing')).rejects.toMatchObject({ code: 'not_found' })
    const gone = stubRig(() => undefined, { chatAgent: () => null })
    await expect(gone.models.chatModels({ folder: '/work', id: 'chat_1' })).rejects.toMatchObject({ code: 'not_found' })
    expect(r.started).toEqual([])
  })

  it('keys the cache by agent, executable and version', async () => {
    const agents: Record<string, AgentView> = { antigravity: builtInAgent('antigravity', { executablePath: '/opt/agy/agy', version: '1.5.25' }) }
    const r = stubRig((frame, say) => {
      if (frame.method === 'initialize') say({ jsonrpc: '2.0', id: 1, result: {} })
      if (frame.method === 'session/new') say({ jsonrpc: '2.0', id: 2, result: JSON.parse(INIT_OUT[1]).result })
    }, { agentFor: id => agents[id] ?? null })
    await r.models.catalogModels('antigravity')
    await r.models.catalogModels('antigravity')
    expect(r.started).toHaveLength(1)
    agents.antigravity = { ...agents.antigravity, version: '1.6.0' }
    await r.models.catalogModels('antigravity')
    expect(r.started).toHaveLength(2)
  })
})
