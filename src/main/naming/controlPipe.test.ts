import { testWorkspace } from '../desktop/__mocks__/projectWorkspaceFixture'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { DomainError } from '../../core/errors'
import { openWorkspace, type Workspace } from '../../core/workspace'
import { NAMING_CONTROL, type NamingOperation, type NamingReply } from '../../shared/agents/chatNaming'
import { createTestClock, type TestClock } from '../../test/testContext'
import { createFakeGit } from '../../test/workspaceHarness'
import { createChatGrants, type ChatGrants } from '../agents/chatGrants'
import { FakeClock, gate } from '../terminals/__mocks__/terminalSessionsRig'
import { createChildChatDispatcher } from '../agents/childChatControl'
import type { ChildChats, ChildView } from '../agents/childChats'
import { createControlPipe, type ControlPipe, type NamingDispatcher, type NamingOperationContext } from './controlPipe'
import { desktopPipeFile, recordDesktopPipe } from './desktopPipeFile'
import { missingAddressMessage } from '../../core/desktop/controlClient'
import { dmLauncherScript, writeDmLauncher } from '../terminals/dmLauncher'

let root: string
let repo: string
let workspace: Workspace
let projectClient: ReturnType<typeof testWorkspace>
let grants: ChatGrants
let clock: TestClock
let logged: string[]
let servers: ControlPipe[]
let sockets: Socket[]
let issued: { token: string; grantId: string }

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-control-')))
  repo = join(root, 'repo')
  mkdirSync(repo)
  clock = createTestClock('2026-04-01T09:00:00.000Z')
  workspace = openWorkspace({ repoRoot: repo, homeDir: join(root, 'home'), role: 'desktop', label: 'test', transport: 'desktop', clock, git: createFakeGit({ branch: 'main', commit: 'b'.repeat(40), detached: false }) })
  projectClient = testWorkspace(workspace)
  await workspace.initializeRepository({ name: 'transport-test' })
  logged = []
  servers = []
  sockets = []
  grants = createChatGrants({
    workspaceFor: () => projectClient,
    cliFor: () => ({ command: 'node', args: [], env: {} }),
    minutes: 60, log: (line) => logged.push(line),
  })
  const grant = await grants.issueChatCli(repo, { role: 'worker', allowSave: false, label: 'worker' })
  issued = { token: grant.cli.env['DM_SESSION_TOKEN']!, grantId: grant.grantId }
  await grants.bindChatGrant(issued.grantId, { folder: repo, chatId: 'chat-one', generation: 'pty-one' })
})
afterEach(async () => {
  for (const socket of sockets) { socket.destroy() }
  await Promise.all(servers.map((server) => server.close()))
  await grants.dispose()
  workspace.close()
  rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

async function endpoint(dispatch?: NamingDispatcher, timers?: FakeClock): Promise<ControlPipe> {
  const server = await createControlPipe({ authorize: (token) => grants.authorizeNaming(token), dispatch,
    ...(timers === undefined ? {} : { clock: { now: () => timers.now, after: (callback: () => void, ms: number) => timers.after(callback, ms) } }) })
  servers.push(server)
  return server
}
function wire(operation: NamingOperation = { op: 'name_chat', args: { title: 'Semantic label' } }, token = issued.token): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, requestId: 'test-id', token, ...operation }) + '\n')
}
function raw(address: string, chunks: Buffer[], end = false): { socket: Socket; reply: Promise<NamingReply> } {
  const socket = createConnection(address)
  sockets.push(socket)
  const reply = new Promise<NamingReply>((resolve, reject) => {
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    socket.once('error', reject)
    socket.once('end', () => {
      try { resolve(JSON.parse(Buffer.concat(received).toString()) as NamingReply) } catch (error) { reject(error) }
    })
    socket.once('connect', () => {
      void (async () => {
        for (const chunk of chunks) { socket.write(chunk); await turn() }
        if (end) { socket.end() }
      })()
    })
  })
  // Attach a rejection observer immediately; assertions still await the original rejecting promise.
  void reply.catch(() => {})
  return { socket, reply }
}
const NAME = { op: 'name_chat', args: { title: 'Semantic label' } } as const

it('authenticates a real per-instance naming reply with a live usable worker grant', async () => {
  const server = await endpoint(() => ({ applied: true }))
  const client = createDesktopClient({ env: { DM_DESKTOP_PIPE: server.address, DM_SESSION_TOKEN: issued.token } })
  expect(await client.request({ op: 'name_chat', args: { title: 'Semantic label' } })).toMatchObject({ ok: true, data: { applied: true } })
  if (process.platform !== 'win32') {
    expect(statSync(server.address).mode & 0o777).toBe(0o600)
    expect(statSync(dirname(server.address)).mode & 0o777).toBe(0o700)
  }
  const unavailable = await endpoint()
  expect(await raw(unavailable.address, [wire()]).reply).toMatchObject({ ok: false, error: { code: 'operation_unavailable' } })
})
it('decodes fragmented UTF-8 only after the complete raw-bounded frame arrives', async () => {
  const seen: NamingOperation[] = []
  const server = await endpoint((operation) => { seen.push(operation); return { applied: true } })
  const bytes = wire({ op: 'name_chat', args: { title: 'Repair \u732b display' } })
  const split = bytes.indexOf(Buffer.from('\u732b')) + 1
  expect(await raw(server.address, [bytes.subarray(0, split), bytes.subarray(split)]).reply).toMatchObject({ ok: true })
  expect(seen).toEqual([{ op: 'name_chat', args: { title: 'Repair \u732b display' } }])
  expect(JSON.stringify(seen)).not.toContain(issued.token)
})
it('rejects an unterminated frame past the largest request bound before JSON parsing or authorization', async () => {
  const server = await endpoint()
  expect(await raw(server.address, [Buffer.alloc(NAMING_CONTROL.cultRequestBytes + 1, 120)], false).reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
})
it.each([
  () => Buffer.from('{bad}\n'),
  () => Buffer.from([0xff, 10]),
  () => Buffer.concat([wire(), wire()]),
  () => Buffer.from(JSON.stringify({ version: 2, requestId: 'test-id', token: issued.token, op: 'name_chat', args: { title: 'Semantic label' } }) + '\n'),
  () => Buffer.from(JSON.stringify({ version: 1, requestId: 'test-id', token: issued.token, op: 'name_chat', args: { title: 'Semantic label' }, chatId: 'other' }) + '\n'),
  () => Buffer.from(JSON.stringify({ version: 1, requestId: 'test-id', token: issued.token, op: 'constructor', args: {} }) + '\n'),
  () => wire({ op: 'capture_pane', args: { pane: 'terminal', waitForLoad: true } } as unknown as NamingOperation),
  () => wire({ op: 'open_in_pane', args: { url: 'https://example.com', path: '/tmp/file' } } as unknown as NamingOperation),
  () => wire({ op: 'name_chat', args: { title: 'bad' + String.fromCharCode(0) } }),
  () => wire({ op: 'open_in_pane', args: { path: '/tmp/file', pane: 'browser' } } as unknown as NamingOperation)
])('rejects malformed, extra, versioned and unknown-field input without dispatch (%#)', async (input) => {
  const dispatch = vi.fn(() => ({ applied: true }))
  const server = await endpoint(dispatch)
  expect(await raw(server.address, [input()]).reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect(dispatch).not.toHaveBeenCalled()
})
it('cancels an active handler on a subsequent extra frame with no late publication', async () => {
  const held = gate<void>()
  const entered = gate<NamingOperationContext>()
  let published = false
  const server = await endpoint(async (_operation, context) => {
    entered.open(context)
    await held.promise
    await context.publish(() => { published = true })
    return { applied: true }
  })
  const request = raw(server.address, [wire(NAME)], false)
  const context = await entered.promise
  request.socket.write(wire())
  expect(await request.reply).toMatchObject({ error: { code: 'invalid_request' } })
  expect(context.signal.aborted).toBe(true)
  held.open()
  await turn()
  expect(published).toBe(false)
})
it('bounds responses and sanitizes thrown token/raw-request text', async () => {
  let big = true
  const server = await endpoint(() => {
    if (big) { return 'x'.repeat(NAMING_CONTROL.responseBytes) }
    throw new Error(`secret ${issued.token} ${wire().toString()}`)
  })
  expect(await raw(server.address, [wire(NAME)]).reply).toMatchObject({ error: { code: 'internal_error' } })
  big = false
  const reply = await raw(server.address, [wire(NAME)]).reply
  expect(reply).toMatchObject({ error: { code: 'internal_error' } })
  expect(JSON.stringify(reply) + logged.join()).not.toContain(issued.token)
})
it('bounds 32 total open connections and the 2s incomplete-frame deadline', async () => {
  const timers = new FakeClock()
  const server = await endpoint(undefined, timers)
  const waiting = Array.from({ length: NAMING_CONTROL.connections }, () => raw(server.address, [Buffer.from('{')], false))
  await vi.waitFor(() => expect(timers.pending).toBe(NAMING_CONTROL.connections))
  expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'busy' } })
  timers.advance(NAMING_CONTROL.frameMs)
  expect(await Promise.all(waiting.map((request) => request.reply))).toEqual(Array.from({ length: NAMING_CONTROL.connections }, () => expect.objectContaining({ error: expect.objectContaining({ code: 'timeout' }) })))
  expect(timers.pending).toBe(0)
})
it('expires blocked-active plus eight queued metadata operations at admission deadlines, not dequeue', async () => {
  const timers = new FakeClock()
  const held = gate<void>()
  const entered = gate<NamingOperationContext>()
  let calls = 0
  let published = 0
  const server = await endpoint(async (_operation, context) => {
    calls += 1
    entered.open(context)
    await held.promise
    await context.publish(() => { published += 1 })
    return { applied: true }
  }, timers)
  const active = raw(server.address, [wire(NAME)])
  const context = await entered.promise
  expect(context.deadline).toBe(NAMING_CONTROL.serverMs)
  const queued = Array.from({ length: 8 }, () => raw(server.address, [wire(NAME)]))
  await vi.waitFor(() => expect(timers.pending).toBe(18))
  expect(await raw(server.address, [wire(NAME)]).reply).toMatchObject({ error: { code: 'busy' } })
  timers.advance(NAMING_CONTROL.serverMs - 1)
  timers.advance(1)
  const replies = await Promise.all([active.reply, ...queued.map((request) => request.reply)])
  expect(replies.every((reply) => !reply.ok && reply.error.code === 'timeout')).toBe(true)
  expect(context.signal.aborted).toBe(true)
  held.open()
  await turn()
  expect([calls, published, timers.pending]).toEqual([1, 0, 0])
})
it('passes only remaining queue-inclusive budget to a dequeued handler ', async () => {
  const timers = new FakeClock()
  const held = gate<void>()
  const entered = gate<void>()
  const seen: NamingOperationContext[] = []
  const server = await endpoint(async (_operation, context) => {
    seen.push(context)
    if (seen.length === 1) { entered.open(); await held.promise }
    return { applied: true }
  }, timers)
  const active = raw(server.address, [wire(NAME)])
  await entered.promise
  timers.advance(2_000)
  const queued = raw(server.address, [wire(NAME)])
  await vi.waitFor(() => expect(timers.pending).toBe(4))
  timers.advance(17_000)
  held.open()
  expect(await active.reply).toMatchObject({ ok: true })
  expect(await queued.reply).toMatchObject({ ok: true })
  expect(seen[1]!.deadline).toBe(22_000)
  expect(seen[1]!.remainingMs()).toBe(3_000)
})
it('treats a caller half-close as cancellation rather than authorizing detached work', async () => {
  const held = gate<void>()
  let context: NamingOperationContext | undefined
  let published = false
  const server = await endpoint(async (_operation, current) => { context = current; await held.promise; await current.publish(() => { published = true }); return { applied: true } })
  const pending = raw(server.address, [wire(NAME)], true)
  // Windows named-pipe EOF may also close its read side, so a cancellation reply is not guaranteed.
  const reply = await pending.reply.catch(() => null)
  expect(reply === null || (!reply.ok && reply.error.code === 'cancelled')).toBe(true)
  await vi.waitFor(() => expect(context?.signal.aborted).toBe(true))
  held.open()
  await turn()
  expect(published).toBe(false)
})
it('removes disconnected queued work immediately and never invokes it', async () => {
  const timers = new FakeClock()
  const held = gate<void>()
  const entered = gate<void>()
  let calls = 0
  const server = await endpoint(async () => { calls += 1; entered.open(); await held.promise; return { applied: true } }, timers)
  const active = raw(server.address, [wire(NAME)])
  await entered.promise
  const disconnected = createConnection(server.address)
  sockets.push(disconnected)
  await new Promise<void>((resolve) => disconnected.once('connect', resolve))
  disconnected.write(wire(NAME))
  await vi.waitFor(() => expect(timers.pending).toBe(4))
  disconnected.destroy()
  await vi.waitFor(() => expect(timers.pending).toBe(2))
  held.open()
  expect(await active.reply).toMatchObject({ ok: true })
  await turn()
  expect(calls).toBe(1)
})
it('cancels disconnected active work before final metadata publication', async () => {
  const held = gate<void>()
  const entered = gate<NamingOperationContext>()
  let published = false
  const server = await endpoint(async (_operation, context) => {
    entered.open(context)
    await held.promise
    await context.publish(() => { published = true })
    return { applied: true }
  })
  const socket = createConnection(server.address)
  sockets.push(socket)
  await new Promise<void>((resolve) => socket.once('connect', resolve))
  socket.write(wire(NAME))
  const context = await entered.promise
  socket.destroy()
  await vi.waitFor(() => expect(context.signal.aborted).toBe(true))
  held.open()
  await turn()
  expect(published).toBe(false)
})

describe('live database authority over real sockets', () => {
  it('denies a currently usable grant that lost chat.name, even to raw callers', async () => {
    workspace.ctx().db.run('UPDATE grants SET role = ? WHERE id = ?', 'reader', issued.grantId)
    const server = await endpoint()
    expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'unauthorized' } })
  })
  it.each(['manual revoke', 'expiry', 'machine', 'exit'] as const)('denies %s while the PTY binding exists and blocks final publication', async (reason) => {
    const held = gate<void>()
    const entered = gate<NamingOperationContext>()
    let published = false
    const server = await endpoint(async (_operation, context) => {
      entered.open(context)
      await held.promise
      await context.publish(() => { published = true })
      return { applied: true }
    })
    const pending = raw(server.address, [wire(NAME)])
    const context = await entered.promise
    if (reason === 'manual revoke') { await workspace.revokeGrant({ grantId: issued.grantId }) }
    if (reason === 'expiry') { clock.advanceSeconds(3601) }
    if (reason === 'machine') { workspace.ctx().db.run('UPDATE grants SET machine_id = ? WHERE id = ?', 'other-machine', issued.grantId) }
    if (reason === 'exit') { void grants.revokeChatGrant(issued.grantId) }
    await expect(context.publish(() => { published = true })).rejects.toThrow()
    expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    await vi.waitFor(() => expect(context.signal.aborted).toBe(true))
    held.open()
    expect(await pending.reply).toMatchObject({ ok: false })
    expect(published).toBe(false)
  })
})
describe('instance and generation isolation over real sockets', () => {
  it('rejects unbound/historical, wrong-instance, wrong-repo and replaced-generation authority', async () => {
    const server = await endpoint()
    const historical = await grants.issueChatCli(repo, { role: 'worker', allowSave: false, label: 'not spawned' })
    expect(await raw(server.address, [wire(undefined, historical.cli.env['DM_SESSION_TOKEN']!)]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    const otherRepo = join(root, 'other')
    mkdirSync(otherRepo)
    await expect(grants.bindChatGrant(historical.grantId, { folder: otherRepo, chatId: 'chat-one', generation: 'wrong' })).rejects.toThrow()
    const foreign = await workspace.issueGrant({ role: 'reader', label: 'not app-issued' })
    expect(await raw(server.address, [wire(undefined, foreign.token)]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    await grants.bindChatGrant(historical.grantId, { folder: repo, chatId: 'chat-one', generation: 'pty-two' })
    expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    expect(await raw(server.address, [wire(undefined, historical.cli.env['DM_SESSION_TOKEN']!)]).reply).toMatchObject({ error: { code: 'operation_unavailable' } })
    await grants.dispose()
    expect(await raw(server.address, [wire(undefined, historical.cli.env['DM_SESSION_TOKEN']!)]).reply).toMatchObject({ error: { code: 'unauthorized' } })
  })
  it('rejects an old app token on a newly started instance even while its database grant remains usable', async () => {
    const replacement = createChatGrants({
      workspaceFor: () => projectClient, cliFor: () => ({ command: 'node', args: [], env: {} }),
      minutes: 60, log: (line) => logged.push(line)
    })
    const server = await createControlPipe({ authorize: (token) => replacement.authorizeNaming(token) })
    servers.push(server)
    expect((await workspace.listGrants()).find((grant) => grant.id === issued.grantId)?.active).toBe(true)
    expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    replacement.dispose()
  })
  it('invalidates before a failing asynchronous revoke, without echoing the exception secret', async () => {
    let fail: (error: Error) => void = () => {}
    const revoke = new Promise<never>((_resolve, reject) => { fail = reject })
    const original = projectClient.call
    vi.spyOn(projectClient, 'call').mockImplementation(((operation, ...args) => operation === 'revokeChatGrant' ? revoke : original(operation, ...args as never)) as typeof original)
    const server = await endpoint()
    const revoking = grants.revokeChatGrant(issued.grantId)
    expect(await raw(server.address, [wire()]).reply).toMatchObject({ error: { code: 'unauthorized' } })
    fail(new Error(`database failure includes ${issued.token}`))
    await revoking
    expect((await workspace.listGrants()).find((grant) => grant.id === issued.grantId)?.active).toBe(true)
    expect(logged).toHaveLength(1)
    expect(logged.join()).not.toContain(issued.token)
  })
})
it('cancels shutdown work, cleans timers/listeners and closes the real endpoint', async () => {
  const timers = new FakeClock()
  const entered = gate<NamingOperationContext>()
  const held = gate<void>()
  let published = false
  const server = await endpoint(async (_operation, context) => { entered.open(context); await held.promise; await context.publish(() => { published = true }); return { applied: true } }, timers)
  const request = raw(server.address, [wire(NAME)])
  const context = await entered.promise
  await server.close()
  expect(await request.reply).toMatchObject({ error: { code: 'cancelled' } })
  expect([context.signal.aborted, timers.pending]).toEqual([true, 0])
  held.open()
  await turn()
  expect(published).toBe(false)
  const client = createDesktopClient({ env: { DM_DESKTOP_PIPE: server.address, DM_SESSION_TOKEN: issued.token } })
  expect(await client.request({ op: 'name_chat', args: { title: 'Semantic label' } })).toMatchObject({ error: { code: 'desktop_unavailable' } })
})

describe('hostile handler output containment over real sockets', () => {
  it('rejects an unrecognized thrown error code without leaking its attacker-controlled fields', async () => {
    const server = await endpoint(() => { throw Object.assign(new Error(`private ${issued.token}`), { code: `forged-${issued.token}` }) })
    const reply = await raw(server.address, [wire(NAME)]).reply
    expect(reply).toMatchObject({ ok: false, error: { code: 'internal_error' } })
    expect(JSON.stringify(reply) + logged.join()).not.toContain(issued.token)
  })

  it.each(['cycle', 'bigint'] as const)('contains an unserializable %s response and releases the chat lane', async (kind) => {
    const server = await endpoint(() => {
      if (kind === 'bigint') return { private: issued.token, value: 1n }
      const value: { private: string; self?: unknown } = { private: issued.token }
      value.self = value
      return value
    })
    const reply = await raw(server.address, [wire(NAME)]).reply
    expect(reply).toMatchObject({ ok: false, error: { code: 'internal_error' } })
    expect(JSON.stringify(reply) + logged.join()).not.toContain(issued.token)
  })
})

it('refuses EOF before a complete frame without dispatching and keeps the endpoint usable', async () => {
  const dispatch = vi.fn(() => { throw new Error('incomplete input reached handler') })
  const server = await endpoint(dispatch)
  const reply = await raw(server.address, [Buffer.from('{"version":1')], true).reply.catch(() => null)
  // Named-pipe EOF can also close the caller read side, as with active cancellation.
  if (reply !== null) expect(reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect(dispatch).not.toHaveBeenCalled()
})

it('retires cooperative active work and queued mutations while shutdown also closes an incomplete caller', async () => {
  const timers = new FakeClock()
  const entered = gate<NamingOperationContext>()
  let queuedEntered = false
  let published = false
  let activeEntered = false
  const server = await endpoint(async (_operation, context) => {
    if (activeEntered) queuedEntered = true
    activeEntered = true
    entered.open(context)
    const cancelled = gate<void>()
    context.signal.addEventListener('abort', () => cancelled.open(), { once: true })
    await cancelled.promise
    await context.publish(() => { published = true })
    return { applied: true }
  }, timers)
  const active = raw(server.address, [wire(NAME)])
  const context = await entered.promise
  const queued = raw(server.address, [wire(NAME)])
  const incomplete = createConnection(server.address)
  sockets.push(incomplete)
  const incompleteClosed = gate<void>()
  const connected = gate<void>()
  incomplete.once('close', () => incompleteClosed.open())
  incomplete.once('connect', () => connected.open())
  await connected.promise
  incomplete.write('{')
  await vi.waitFor(() => expect(timers.pending).toBe(5))
  const closing = server.close()
  expect(context.signal.aborted).toBe(true)
  expect(await active.reply).toMatchObject({ ok: false, error: { code: 'cancelled' } })
  expect(await queued.reply).toMatchObject({ ok: false, error: { code: 'cancelled' } })
  await Promise.all([closing, incompleteClosed.promise])
  expect(queuedEntered).toBe(false)
  expect(published).toBe(false)
  expect(timers.pending).toBe(0)
})

it('preserves a recognized application error code without exposing its private message', async () => {
  const server = await endpoint(() => { throw new DomainError('not_found', `private ${issued.token}`) })
  const reply = await raw(server.address, [wire(NAME)]).reply
  expect(reply).toMatchObject({ ok: false, error: { code: 'not_found' } })
  expect(JSON.stringify(reply) + logged.join()).not.toContain(issued.token)
})

it.each([null, 'private foreign rejection'])('contains a non-Error handler rejection and keeps subsequent requests usable (%j)', async (rejection) => {
  let reject = true
  const server = await endpoint(() => {
    if (reject) { throw rejection }
    return { applied: true }
  })
  expect(await raw(server.address, [wire(NAME)]).reply).toMatchObject({ ok: false, error: { code: 'internal_error' } })
  reject = false
  expect(await raw(server.address, [wire(NAME)]).reply).toMatchObject({ ok: true, data: { applied: true } })
})

it('keeps serialized credentials and naming envelopes independently bounded before grant admission', async () => {
  const dispatched = vi.fn(() => ({ applied: true }))
  const server = await endpoint(dispatched)
  const expandedCredential = wire(NAME, '\x01'.repeat(1024))
  const expandedNaming = wire({ op: 'name_chat', args: { title: '漢'.repeat(120) } }, '\x01'.repeat(620))
  for (const frame of [expandedCredential, expandedNaming]) {
    expect(frame.byteLength).toBeGreaterThan(NAMING_CONTROL.namingRequestBytes)
    expect(frame.byteLength).toBeLessThan(NAMING_CONTROL.requestBytes)
    expect(await raw(server.address, [frame]).reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  }
  expect(dispatched).not.toHaveBeenCalled()
})

it('admits an authenticated repair diagnostic larger than naming without enlarging naming authority', async () => {
  const planner = await grants.issueChatCli(repo, { role: 'planner', allowSave: false, label: 'repair caller' })
  await grants.bindChatGrant(planner.grantId, { folder: repo, chatId: 'repair-caller', generation: 'repair-generation' })
  const dispatched = vi.fn(() => ({ applied: true }))
  const server = await endpoint(dispatched)
  const operation: NamingOperation = { op: 'recover_tooling', args: { action: 'escalate', incidentId: 'fixture',
    diagnostic: { command: 'get_ticket', code: 'internal_error', message: 'x'.repeat(4000), reproduction: 'Read fixture', expected: 'Fixture packet' } } }
  const frame = wire(operation, planner.cli.env['DM_SESSION_TOKEN']!)
  expect(frame.byteLength).toBeGreaterThan(NAMING_CONTROL.namingRequestBytes)
  expect(await raw(server.address, [frame]).reply).toMatchObject({ ok: true, data: { applied: true } })
  expect(dispatched).toHaveBeenCalledOnce()
})

it('lets a bound worker receive a repair notice with its grant but refuses repair escalation', async () => {
  const worker = await grants.issueChatCli(repo, { role: 'worker', allowSave: false, label: 'working peer' })
  await grants.bindChatGrant(worker.grantId, { folder: repo, chatId: 'active-worker', generation: 'worker-generation' })
  const dispatched = vi.fn(() => ({ messages: [{ id: 'notice', text: 'A repair is underway' }] }))
  const server = await endpoint(dispatched)
  const token = worker.cli.env['DM_SESSION_TOKEN']!
  const read = { op: 'recovery_context', args: { chatId: 'active-worker', generation: 'worker-generation' } } as const
  expect(await raw(server.address, [wire(read, token)]).reply).toMatchObject({
    ok: true, data: { messages: [{ id: 'notice', text: 'A repair is underway' }] }
  })
  expect(await raw(server.address, [wire({ op: 'recover_tooling', args: { action: 'status', incidentId: 'notice' } }, token)]).reply)
    .toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(dispatched).toHaveBeenCalledOnce()
})

describe('the human_wait operation', () => {
  const request = { op: 'human_wait', args: { question: 'Approve the rollout?', why: 'Deployment may not start without it.' } } as const
  const claim = { op: 'human_wait', args: { waitId: '123e4567-e89b-42d3-a456-426614174000' } } as const

  it('dispatches a registration and a claim for the chat the live grant is bound to', async () => {
    const dispatched = vi.fn((operation: NamingOperation, _context: NamingOperationContext) => (
      operation.op === 'human_wait' && 'waitId' in operation.args ? { question: 'q', why: 'w' } : { registered: true as const }
    ))
    const server = await endpoint(dispatched)
    expect(await raw(server.address, [wire(request)]).reply).toMatchObject({ ok: true, data: { registered: true } })
    expect(await raw(server.address, [wire(claim)]).reply).toMatchObject({ ok: true, data: { question: 'q', why: 'w' } })
    expect(dispatched.mock.calls.map(([operation, context]) => [operation.op, context.binding.chatId])).toEqual([['human_wait', 'chat-one'], ['human_wait', 'chat-one']])
  })

  it('refuses a revoked grant before dispatching', async () => {
    const dispatched = vi.fn(() => ({ registered: true as const }))
    const server = await endpoint(dispatched)
    await workspace.revokeGrant({ grantId: issued.grantId })
    expect(await raw(server.address, [wire(request)]).reply).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(dispatched).not.toHaveBeenCalled()
  })

  it.each([
    ['a question over its bound', { question: 'q'.repeat(1501), why: 'w' }],
    ['a reason over its bound', { question: 'q', why: 'w'.repeat(1501) }],
    ['a blank question', { question: '   ', why: 'w' }],
    ['a request carrying both shapes', { question: 'q', why: 'w', waitId: claim.args.waitId }],
    ['a wait id of the wrong length', { waitId: 'short' }]
  ])('refuses %s without dispatching', async (_name, args) => {
    const dispatched = vi.fn(() => ({ registered: true as const }))
    const server = await endpoint(dispatched)
    expect(await raw(server.address, [wire({ op: 'human_wait', args } as unknown as NamingOperation)]).reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    expect(dispatched).not.toHaveBeenCalled()
  })
})

describe('reply bounds per operation', () => {
  const acolyte = (n: number) => ({
    name: `${'a'.repeat(76)}${String(n).padStart(4, '0')}`, model: 'm'.repeat(200), tier: 't'.repeat(20), state: 'active',
    workerType: 'w'.repeat(80), slotId: 's'.repeat(80), reported: false
  })
  const slot = (n: number) => ({ slotId: `${'s'.repeat(76)}${String(n).padStart(4, '0')}`, workerType: 'w'.repeat(40), required: true, holder: 'h'.repeat(80), reported: false })
  const list = { op: 'cult_list_acolytes', args: {} } as const

  it('passes a cult reply above the naming bound but within the cult bound, and refuses one above the cult bound', async () => {
    const within = { acolytes: Array.from({ length: 20 }, (_, n) => acolyte(n)), slots: [], missingSlots: [] }
    expect(Buffer.byteLength(JSON.stringify(within))).toBeGreaterThan(NAMING_CONTROL.responseBytes)
    const server = await endpoint(() => within)
    expect(await raw(server.address, [wire(list)]).reply).toMatchObject({ ok: true, data: { acolytes: within.acolytes } })
    const over = { acolytes: Array.from({ length: 48 }, (_, n) => acolyte(n)), slots: Array.from({ length: 24 }, (_, n) => slot(n)), missingSlots: [] }
    expect(Buffer.byteLength(JSON.stringify(over))).toBeGreaterThan(NAMING_CONTROL.cultResponseBytes)
    const large = await endpoint(() => over)
    expect(await raw(large.address, [wire(list)]).reply).toMatchObject({ ok: false, error: { code: 'response_too_large' } })
  })
})

it('refuses a recovery read from a binding that carries no recovery authority, before dispatching it', async () => {
  const dispatched = vi.fn(() => ({ messages: [] }))
  const server = await createControlPipe({
    authorize: (token) => {
      const { assertRecovery: _dropped, ...naming } = grants.authorizeNaming(token)
      return naming
    },
    dispatch: dispatched
  })
  servers.push(server)
  const read = { op: 'recovery_context', args: { chatId: 'chat-one', generation: 'pty-one' } } as const
  expect(await raw(server.address, [wire(read)]).reply).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(dispatched).not.toHaveBeenCalled()
})

describe.skipIf(process.platform === 'win32')('a dm call from a process without DM_* reaches the live pipe through the recorded address (DM-1151)', () => {
  it('resolves the address from the desktop pipe file, stays token-gated, and tells a missing address from a dead pipe', async () => {
    const server = await endpoint(() => ({ applied: true }))
    const userData = join(root, 'userData')
    await recordDesktopPipe(userData, server.address)
    expect(readFileSync(desktopPipeFile(userData), 'utf8')).toBe(server.address)
    expect(statSync(desktopPipeFile(userData)).mode & 0o777).toBe(0o600)
    // The launcher the chat's tools run: its runtime reports the pipe address it was started with.
    const runtime = join(root, 'runtime')
    writeFileSync(runtime, '#!/bin/sh\nprintf \'%s\' "${DM_DESKTOP_PIPE-}"\n')
    chmodSync(runtime, 0o700)
    const launcher = await writeDmLauncher(join(root, 'bin'), dmLauncherScript({ command: runtime, args: ['/cli.js', '--repo', repo] }, repo, desktopPipeFile(userData)))
    // An eval kernel's environment: no DM_* names at all, as the incident's Python kernel had.
    const run = spawnSync(launcher, ['call', 'cult_status', '{}'], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
    expect(run.status, run.stderr).toBe(0)
    const resolved = run.stdout
    expect(resolved).toBe(server.address)

    const NAME = { op: 'name_chat', args: { title: 'Semantic label' } } as const
    expect(await createDesktopClient({ env: { DM_DESKTOP_PIPE: resolved, DM_SESSION_TOKEN: issued.token } }).request(NAME)).toMatchObject({ ok: true, data: { applied: true } })
    expect(await createDesktopClient({ env: { DM_DESKTOP_PIPE: resolved } }).request(NAME)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(await createDesktopClient({ env: { DM_DESKTOP_PIPE: resolved, DM_SESSION_TOKEN: 'not-a-grant' } }).request(NAME)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })

    const missing = await createDesktopClient({ env: { DM_SESSION_TOKEN: issued.token } }).request(NAME)
    await server.close()
    const dead = await createDesktopClient({ env: { DM_DESKTOP_PIPE: resolved, DM_SESSION_TOKEN: issued.token } }).request(NAME)
    expect(missing).toMatchObject({ ok: false, error: { code: 'desktop_unavailable', message: missingAddressMessage('DM_DESKTOP_PIPE') } })
    expect(dead).toMatchObject({ ok: false, error: { code: 'desktop_unavailable', message: 'The desktop naming transport is unavailable.' } })
  })
})

const view = (chatId: string): ChildView => ({ chatId, threadId: `child:${chatId}`, label: 'Helper', host: 'antigravity', state: 'running' })
const own = [view('kid-one')]
let service: { [Name in keyof ChildChats]: ReturnType<typeof vi.fn> }
let parents: Record<string, string | undefined>
beforeEach(() => {
  parents = {}
  service = {
    summon: vi.fn(async () => view('kid-new')), message: vi.fn(async () => {}), stop: vi.fn(async () => {}),
    wait: vi.fn(async () => ({ state: 'idle', reply: 'done' })), list: vi.fn(() => own), dispose: vi.fn()
  }
})
const child = (): Promise<ControlPipe> => endpoint(createChildChatDispatcher({
  store: { getChat: (ref) => ({ id: ref.id, parentChatId: parents[ref.id] }) as never },
  chats: () => service as unknown as ChildChats
}))
const send = async (operation: unknown, token = issued.token): Promise<NamingReply> => raw((await child()).address, [wire(operation as NamingOperation, token)]).reply

describe('child-chat operations over real sockets', () => {
  it('summons for the grant\'s own chat and answers in the declared shape for each operation', async () => {
    const server = await child()
    const call = (operation: unknown): Promise<NamingReply> => raw(server.address, [wire(operation as NamingOperation)]).reply
    expect(await call({ op: 'summon_agent', args: { host: 'antigravity', label: 'Helper', prompt: 'Do it' } })).toMatchObject({ ok: true, data: { chatId: 'kid-new', state: 'running' } })
    expect(service['summon']).toHaveBeenCalledWith({ parent: { folder: repo, id: 'chat-one' }, host: 'antigravity', label: 'Helper', prompt: 'Do it' })
    expect(await call({ op: 'message_agent', args: { child: 'kid-one', text: 'hi' } })).toMatchObject({ ok: true, data: { sent: true } })
    expect(await call({ op: 'wait_agent', args: { child: 'kid-one', timeoutSeconds: 5 } })).toMatchObject({ ok: true, data: { state: 'idle', reply: 'done' } })
    expect(await call({ op: 'list_agents', args: {} })).toMatchObject({ ok: true, data: { agents: own } })
    expect(await call({ op: 'stop_agent', args: { child: 'kid-one' } })).toMatchObject({ ok: true, data: { stopped: true } })
  })
  it('never takes the parent from the request', async () => {
    const reply = await send({ op: 'summon_agent', args: { parent: 'chat-two', host: 'omp', label: 'Helper', prompt: 'Do it' } })
    expect(reply).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    expect(service['summon']).not.toHaveBeenCalled()
  })
})
describe('child-chat refusals over real sockets', () => {
  it('refuses a child chat caller, another chat\'s child, an oversized prompt and a refused service call with specific codes', async () => {
    parents['chat-one'] = 'someone'
    expect(await send({ op: 'summon_agent', args: { host: 'omp', label: 'Helper', prompt: 'Do it' } })).toMatchObject({ ok: false, error: { code: 'child_caller' } })
    parents['chat-one'] = undefined
    for (const op of ['message_agent', 'wait_agent', 'stop_agent']) {
      const args = { child: 'kid-of-b', text: 'hi', timeoutSeconds: 1 }
      expect(await send({ op, args: op === 'stop_agent' ? { child: args.child } : op === 'wait_agent' ? { child: args.child, timeoutSeconds: 1 } : { child: args.child, text: 'hi' } }))
        .toMatchObject({ ok: false, error: { code: 'not_your_child' } })
    }
    expect(await send({ op: 'summon_agent', args: { host: 'omp', label: 'Helper', prompt: 'x'.repeat(9000) } })).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
    service['summon']!.mockRejectedValueOnce(new DomainError('capacity_exceeded', 'secret-ish detail'))
    expect(await send({ op: 'summon_agent', args: { host: 'omp', label: 'Helper', prompt: 'Do it' } })).toMatchObject({ ok: false, error: { code: 'capacity_exceeded', message: expect.not.stringContaining('secret') } })
    for (const name of ['message', 'stop', 'wait'] as const) expect(service[name]).not.toHaveBeenCalled()
    expect(service['summon']).toHaveBeenCalledTimes(1)
  })
  it('refuses a revoked grant without effect', async () => {
    const server = await child()
    await workspace.revokeGrant({ grantId: issued.grantId })
    expect(await raw(server.address, [wire({ op: 'stop_agent', args: { child: 'kid-one' } } as NamingOperation)]).reply).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
    expect(service['stop']).not.toHaveBeenCalled()
  })
  it('answers list_agents and stop_agent while a wait_agent is in flight', async () => {
    const held = gate<{ state: string; reply: string }>()
    service['wait']!.mockReturnValueOnce(held.promise)
    const server = await child()
    const waiting = raw(server.address, [wire({ op: 'wait_agent', args: { child: 'kid-one', timeoutSeconds: 15 } } as NamingOperation)])
    await vi.waitFor(() => expect(service['wait']).toHaveBeenCalled())
    expect(await raw(server.address, [wire({ op: 'list_agents', args: {} } as NamingOperation)]).reply).toMatchObject({ ok: true })
    expect(await raw(server.address, [wire({ op: 'stop_agent', args: { child: 'kid-one' } } as NamingOperation)]).reply).toMatchObject({ ok: true })
    held.open({ state: 'exited', reply: 'bye' })
    expect(await waiting.reply).toMatchObject({ ok: true, data: { state: 'exited' } })
  })
})
describe('per-operation deadlines over real sockets', () => {
  const held = async (operation: NamingOperation): Promise<{ timers: FakeClock; reply: Promise<NamingReply>; release: () => void }> => {
    const timers = new FakeClock()
    const release = gate<void>()
    const entered = gate<void>()
    const server = await endpoint(async () => { entered.open(); await release.promise; return { agents: [] } }, timers)
    const { reply } = raw(server.address, [wire(operation)])
    await entered.promise
    return { timers, reply, release: () => release.open() }
  }
  it('holds a 30 s wait_agent past the shared 20 s deadline and cancels it after its own plus the margin', async () => {
    const { timers, reply, release } = await held({ op: 'wait_agent', args: { child: 'kid-one', timeoutSeconds: 30 } })
    timers.advance(24_000)
    await turn()
    release()
    expect(await reply).toMatchObject({ ok: true })
    const late = await held({ op: 'wait_agent', args: { child: 'kid-one', timeoutSeconds: 30 } })
    late.timers.advance(NAMING_CONTROL.serverMs * 2)
    expect(await late.reply).toMatchObject({ ok: false, error: { code: 'timeout' } })
  })
  it('keeps the shared 20 s deadline for every other operation', async () => {
    const { timers, reply } = await held({ op: 'list_agents', args: {} })
    timers.advance(NAMING_CONTROL.serverMs)
    expect(await reply).toMatchObject({ ok: false, error: { code: 'timeout' } })
  })
})
describe('child-chat dispatcher guards', () => {
  const ctx = { binding: { folder: '/repo', chatId: 'chat-one' }, verifyActive: async () => {} } as unknown as NamingOperationContext
  const list = { op: 'list_agents', args: {} } as NamingOperation
  const store = (chat: { id: string; parentChatId?: string } | null): { getChat: () => never } => ({ getChat: () => chat as never })
  it('is unavailable before the service exists, refuses an unknown caller and any other operation, and hides a service crash', async () => {
    await expect(createChildChatDispatcher({ store: store({ id: 'chat-one' }), chats: () => null })(list, ctx)).rejects.toMatchObject({ code: 'operation_unavailable' })
    const chats = { list: () => { throw new Error('secret transcript') } } as unknown as ChildChats
    await expect(createChildChatDispatcher({ store: store(null), chats: () => chats })(list, ctx)).rejects.toMatchObject({ code: 'not_found' })
    await expect(createChildChatDispatcher({ store: store({ id: 'chat-one' }), chats: () => chats })(NAME, ctx)).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(createChildChatDispatcher({ store: store({ id: 'chat-one' }), chats: () => chats })(list, ctx)).rejects.toMatchObject({ code: 'internal_error' })
  })
})
