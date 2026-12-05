import { createServer, type Server } from 'node:net'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachAgentSummon, summonText } from '../../../resources/skitarii/extension/agentSummon'
import type { DmClientDeps } from '../../../resources/skitarii/extension/dmClient'
import type { MailApi, MailContext, MailToolDefinition } from '../../../resources/skitarii/extension/messaging'
import { reachTargets } from '../agents/chatReach'
import { writeDmClientDescriptor, writeWorldMailDescriptor } from './terminalFiles'

const roots: string[] = []
const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

type Handler = (event: unknown, ctx: MailContext) => unknown
type Request = { op: string; args: Record<string, unknown>; token: string; requestId: string }

const NAMES = ['summon_agent', 'message_agent', 'wait_agent', 'stop_agent', 'list_agents']
const schema = (kind: string) => (...args: unknown[]) => ({ kind, args })
const typebox = { Type: { Object: schema('object'), String: schema('string'), Integer: schema('integer'), Boolean: schema('boolean'), Array: schema('array'), Optional: schema('optional') } }

function fakeHost(): { pi: MailApi; tools: MailToolDefinition[]; start: (kind: string) => Promise<void> } {
  const handlers: Handler[] = []
  const tools: MailToolDefinition[] = []
  const pi: MailApi = {
    on: (event, handler) => { if (event === 'session_start') handlers.push(handler) },
    registerTool: tool => { tools.push(tool) },
    typebox: typebox as unknown as MailApi['typebox']
  }
  const start = async (kind: string): Promise<void> => {
    for (const handler of handlers) await handler({}, { hasUI: true, ui: {}, agent: { kind } })
  }
  return { pi, tools, start }
}

/** A launch whose control pipe answers every request with `answer(request)`, and the extension deps pointing at it. */
async function launch(options: { summon: boolean; world?: boolean; answer?: (request: Request) => unknown }): Promise<{ deps: DmClientDeps; requests: Request[] }> {
  const root = mkdtempSync(join(tmpdir(), 'dm1233-summon-')); roots.push(root)
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\dm1233-${crypto.randomUUID()}` : join(root, 'p')
  const requests: Request[] = []
  const server = createServer(socket => {
    let text = ''
    socket.on('data', chunk => {
      text += chunk.toString('utf8')
      if (!text.endsWith('\n')) return
      const request = JSON.parse(text) as Request
      requests.push(request)
      socket.end(JSON.stringify({ version: 1, requestId: request.requestId, ...(options.answer?.(request) as object ?? { ok: true, data: { agents: [] } }) }) + '\n')
    })
  }); servers.push(server)
  await new Promise<void>(resolve => server.listen(address, resolve))
  const folder = join(root, 'repo')
  const args = options.world === true ? [join(root, 'cli.js')] : [join(root, 'cli.js'), '--repo', folder]
  const cli = { command: process.execPath, args, env: { ELECTRON_RUN_AS_NODE: '1', DM_DESKTOP_PIPE: address } as Record<string, string> }
  const base = { userData: root, chatId: 'ch_main', generation: 'gen-1', folder, cli, platform: process.platform, summon: options.summon }
  const reach = reachTargets(join(root, 'agents', 'scratch', 'ch_main'), [join(folder, 'Alpha')])
  const path = options.world === true ? await writeWorldMailDescriptor({ ...base, reach }) : await writeDmClientDescriptor(base)
  const deps: DmClientDeps = {
    env: { DM_SKITARII_CLIENT_DESCRIPTOR: path, DM_SESSION_TOKEN: 'fixture-grant' }, platform: process.platform,
    readFile: async file => readFileSync(file, 'utf8'), spawn: vi.fn()
  }
  return { deps, requests }
}

const text = (result: { content: { text: string }[] }): string => result.content[0]!.text

describe('Skitarii extension: summon tools', () => {
  it('registers the five tools for the main agent of a chat that may summon, and each sends its operation with the token', async () => {
    const { deps, requests } = await launch({ summon: true })
    const host = fakeHost()
    attachAgentSummon(host.pi, deps)
    await host.start('main')
    expect(host.tools.map(tool => tool.name)).toEqual(NAMES)
    const [summon, message, wait, stop, list] = host.tools as [MailToolDefinition, MailToolDefinition, MailToolDefinition, MailToolDefinition, MailToolDefinition]
    await summon.execute('1', { host: 'antigravity', model: 'm', effort: 'low', label: 'Acolyte:DM-1 build', prompt: 'go' })
    await message.execute('2', { child: 'ch_kid', text: 'more' })
    await wait.execute('3', { child: 'ch_kid', timeoutSeconds: 5 })
    await stop.execute('4', { child: 'ch_kid' })
    await list.execute('5', {})
    expect(requests.map(request => [request.op, request.args, request.token])).toEqual([
      ['summon_agent', { host: 'antigravity', model: 'm', effort: 'low', label: 'Acolyte:DM-1 build', prompt: 'go' }, 'fixture-grant'],
      ['message_agent', { child: 'ch_kid', text: 'more' }, 'fixture-grant'],
      ['wait_agent', { child: 'ch_kid', timeoutSeconds: 5 }, 'fixture-grant'],
      ['stop_agent', { child: 'ch_kid' }, 'fixture-grant'],
      ['list_agents', {}, 'fixture-grant']
    ])
  })

  it('leaves out the model and effort the agent did not give', async () => {
    const { deps, requests } = await launch({ summon: true })
    const host = fakeHost()
    attachAgentSummon(host.pi, deps)
    await host.start('main')
    await host.tools[0]!.execute('1', { host: 'omp', label: 'x', prompt: 'p', model: null })
    expect(requests[0]!.args).toEqual({ host: 'omp', label: 'x', prompt: 'p' })
  })

})

describe('Skitarii extension: summon tools, who has them', () => {
  it('registers none for a subagent, and none when the descriptor does not allow summoning', async () => {
    const allowed = await launch({ summon: true })
    const sub = fakeHost()
    attachAgentSummon(sub.pi, allowed.deps)
    await sub.start('sub')
    expect(sub.tools).toEqual([])
    const refused = await launch({ summon: false })
    const child = fakeHost()
    attachAgentSummon(child.pi, refused.deps)
    await child.start('main')
    expect(child.tools).toEqual([])
  })

  it('registers the tools for a Forge World chat that may summon, and sends through the world descriptor\'s control address', async () => {
    const { deps, requests } = await launch({ summon: true, world: true })
    const host = fakeHost()
    attachAgentSummon(host.pi, deps)
    await host.start('main')
    expect(host.tools.map(tool => tool.name)).toEqual(NAMES)
    await host.tools[4]!.execute('1', {})
    expect(requests.map(request => [request.op, request.token])).toEqual([['list_agents', 'fixture-grant']])
  })

  it('registers none for a Forge World chat that may not summon', async () => {
    const { deps } = await launch({ summon: false, world: true })
    const host = fakeHost()
    attachAgentSummon(host.pi, deps)
    await host.start('main')
    expect(host.tools).toEqual([])
  })

  it('shows a refusal as its code and message, not a thrown error', async () => {
    const { deps } = await launch({ summon: true, answer: () => ({ ok: false, error: { code: 'capacity_exceeded', message: 'This chat already has the most summoned agents it may run.' } }) })
    const host = fakeHost()
    attachAgentSummon(host.pi, deps)
    await host.start('main')
    const result = await host.tools[0]!.execute('1', { host: 'omp', label: 'x', prompt: 'p' })
    expect(result.isError).toBe(true)
    expect(text(result)).toBe('summon_agent refused (dm: capacity_exceeded): This chat already has the most summoned agents it may run.')
  })

})

describe('Skitarii extension: summon tools, what the agent reads', () => {
  it('tells the agent to wait again while the child is still running, and lists children one per line', () => {
    expect(text(summonText('wait_agent', { ok: true, data: { state: 'running' } }))).toContain('call wait_agent again')
    expect(text(summonText('wait_agent', { ok: true, data: { state: 'idle', reply: 'done' } }))).toBe('state idle\nreply: "done"')
    const child = { chatId: 'ch_kid', threadId: 't', label: 'Acolyte:DM-1 x', host: 'omp', state: 'running' }
    expect(text(summonText('summon_agent', { ok: true, data: child }))).toBe('child ch_kid state running host omp label "Acolyte:DM-1 x"')
    expect(text(summonText('list_agents', { ok: true, data: { agents: [child, child] } })).split('\n')).toHaveLength(2)
  })
})
