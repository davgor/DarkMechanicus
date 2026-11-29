import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { AsyncResource } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import { existsSync, linkSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHarness } from '../../test/workspaceHarness'
import { gitIn } from '../../test/gitScratch'
import { resolveLayout } from '../../core/repo/layout'
import { nodeFs } from '../../core/repo/nodeFs'
import { dbProjectDir } from '../../core/repo/storageMode'
import { bindForge, currentForgeTransfer, FORGE_POINTER, withForgeTransfer } from '../../core/repo/forgeBinding'
import { inThreadLane, type SyncLane } from './syncLane'
import type { Work, WorkspaceRequest, WorkspaceResponse } from './workspaceClient'
import { serveWorkspaceOwner } from './workspaceOwnerRuntime'
import { readInstalledApp } from '../../core/installedApp'
import type * as InstalledApp from '../../core/installedApp'

const installedApp = vi.hoisted(() => ({ fail: false }))
vi.mock('../../core/installedApp', async (importOriginal) => {
  const actual = await importOriginal<typeof InstalledApp>()
  return {
    ...actual,
    recordInstalledApp: (...args: Parameters<typeof actual.recordInstalledApp>) => {
      if (installedApp.fail) throw new Error('database is locked')
      actual.recordInstalledApp(...args)
    }
  }
})

const harness = new Set<ReturnType<typeof createHarness>>()
const closers = new Set<() => Promise<unknown>>()
afterEach(async () => {
  for (const close of closers) await close()
  closers.clear()
  for (const fixture of harness) fixture.cleanup()
  harness.clear()
})

function fixture() {
  const h = createHarness()
  harness.add(h)
  return h
}

function owner(home: string, generation = 1, lane?: SyncLane, packaged = false) {
  const parent = new EventEmitter()
  const child = new EventEmitter()
  const observed: WorkspaceResponse[] = []
  serveWorkspaceOwner({ home, generation, version: '1.0.0-test', packaged, ownerPid: process.pid, ...(lane ? { lane } : {}) }, {
    on(_event, listener) { child.on('message', listener); return this as Electron.ParentPort },
    postMessage(response: WorkspaceResponse) {
      observed.push(response)
      parent.emit('reply:' + response.id, response)
    }
  })
  let next = 0
  // A utility receives a request with no async context of the sender's: only the authority the request carries counts.
  const deliver = AsyncResource.bind((request: WorkspaceRequest) => { child.emit('message', { data: request }) })
  function send(request: WorkspaceRequest): Promise<WorkspaceResponse> {
    return new Promise(resolve => {
      parent.once('reply:' + request.id, resolve)
      deliver(request)
    })
  }
  function work(path: string, work: Work, expected?: string): Promise<WorkspaceResponse> {
    return send({ type: 'work', generation, id: ++next, path, work, expected, authority: currentForgeTransfer() })
  }
  function sync(path: string, mode: 'heartbeat' | 'member' | 'explicit', expected?: string): Promise<WorkspaceResponse> {
    return send({ type: 'sync', generation, id: ++next, path, mode, expected, authority: currentForgeTransfer() })
  }
  function close() { return send({ type: 'close', generation, id: ++next }) }
  closers.add(close)
  return { work, sync, close, observed, child }
}

/** A real reconcile whose work or reply waits at a barrier. */
function heldLane(hold: 'before' | 'reply' = 'before') {
  const inner = inThreadLane()
  let release: () => void = () => undefined
  const barrier = new Promise<void>(resolve => { release = resolve })
  const entered: string[] = []
  const finished: string[] = []
  const lane: SyncLane = {
    async reconcile(request) {
      try {
        if (hold === 'before') {
          entered.push(request.mode)
          await barrier
        }
        const result = await inner.reconcile(request)
        if (hold === 'reply') {
          entered.push(request.mode)
          await barrier
        }
        return result
      } finally { finished.push(request.mode) }
    },
    release: () => inner.release(),
    close: () => inner.close()
  }
  return { lane, release, entered, finished }
}

/** Every card id on a board response, across its lanes. */
function boardIds(response: WorkspaceResponse): string[] {
  if (!response.ok) throw new Error(response.error.message)
  const board = response.result.value as { lanes: Record<string, { id: string }[]> }
  return Object.values(board.lanes).flat().map(card => card.id)
}

it('lazily initializes the requested project and refuses a different path or injected operation', async () => {
  const h = fixture()
  const worker = owner(h.homeDir, 4)
  expect(existsSync(resolveLayout(h.root).dbFile)).toBe(false)
  worker.child.emit('message', { data: { type: 'close', generation: 3, id: 0 } })
  const initialized = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Owner' } })
  expect(initialized).toMatchObject({ ok: true, generation: 4, result: { binding: expect.any(String) } })
  expect(existsSync(resolveLayout(h.root).dbFile)).toBe(true)
  await expect(worker.work(h.root, { kind: 'native', name: 'attachment', args: ['missing'] })).resolves.toMatchObject({ ok: true, result: { value: null } })
  await expect(worker.work(h.root, { kind: 'native', name: 'exec', args: [] } as unknown as Work))
    .resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  await expect(worker.work(h.root, { kind: 'command', name: 'claimTicket', input: {} } as unknown as Work))
    .resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  const otherPath = join(h.root, 'other')
  mkdirSync(otherPath)
  await expect(worker.work(otherPath, { kind: 'heartbeat' })).resolves.toMatchObject({ ok: false, error: { details: { bindingChanged: true } } })
  await expect(worker.close()).resolves.toMatchObject({ ok: true })
  await expect(worker.work(h.root, { kind: 'heartbeat' })).resolves.toMatchObject({ ok: false, error: { code: 'conflict' } })
  expect(worker.observed.every(response => response.generation === 4)).toBe(true)
})

it('serves as the desktop with its packaged state and records its own observation of the installed build', async () => {
  const h = fixture()
  const worker = owner(h.homeDir, 1, undefined, true)
  // A folder initialized through the owner is observed right after the command, not only at the next open.
  await expect(worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Observed' } })).resolves.toMatchObject({ ok: true })
  const capabilities = await worker.work(h.root, { kind: 'command', name: 'getCapabilities', input: undefined })
  expect(capabilities).toMatchObject({ ok: true, result: { value: { server: { name: 'darkmechanicus-desktop', version: '1.0.0-test', packaged: true } } } })
  const ctx = h.open('desktop').ctx()
  expect(readInstalledApp(ctx)).toEqual({ version: '1.0.0-test', packaged: true, machineId: ctx.machineId, observedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) })
  expect(readInstalledApp({ db: ctx.db, machineId: 'another-machine' })).toBeNull()
})

it('records an unpackaged desktop as unpackaged when it opens an initialized project', async () => {
  const h = fixture()
  await h.open('desktop').initializeRepository({ name: 'Dev build' })
  const worker = owner(h.homeDir, 1, undefined, false)
  await expect(worker.work(h.root, { kind: 'native', name: 'initialized', args: [] })).resolves.toMatchObject({ ok: true })
  const ctx = h.open('desktop').ctx()
  expect(readInstalledApp(ctx)).toMatchObject({ version: '1.0.0-test', packaged: false, machineId: ctx.machineId })
})

it('keeps opening and serving its project when the installed app cannot be recorded', async () => {
  const h = fixture()
  installedApp.fail = true
  onTestFinished(() => { installedApp.fail = false })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  onTestFinished(() => warn.mockRestore())
  // A project initialized through the owner is observed after the command; that observation fails, the command stands.
  const initializing = owner(h.homeDir, 1)
  await expect(initializing.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Unrecorded' } }))
    .resolves.toMatchObject({ ok: true, result: { binding: expect.any(String) } })
  await expect(initializing.work(h.root, { kind: 'command', name: 'getCapabilities', input: undefined }))
    .resolves.toMatchObject({ ok: true, result: { value: { server: { name: 'darkmechanicus-desktop' } } } })
  await expect(initializing.close()).resolves.toMatchObject({ ok: true })
  // A new owner observes on open and fails; it is open and bound all the same, so every later request is served.
  const reopened = owner(h.homeDir, 2)
  const opened = await reopened.work(h.root, { kind: 'native', name: 'initialized', args: [] })
  expect(opened).toMatchObject({ ok: true, result: { value: true, binding: expect.any(String) } })
  if (!opened.ok) throw new Error(opened.error.message)
  await expect(reopened.work(h.root, { kind: 'command', name: 'getCapabilities', input: undefined }, opened.result.binding))
    .resolves.toMatchObject({ ok: true, result: { value: { server: { name: 'darkmechanicus-desktop' } } } })
  await expect(reopened.sync(h.root, 'heartbeat', opened.result.binding)).resolves.toMatchObject({ ok: true })
  expect(warn.mock.calls).toEqual([
    [expect.stringContaining('The installed app could not be recorded')],
    [expect.stringContaining('The installed app could not be recorded')]
  ])
  expect(readInstalledApp(h.open('desktop').ctx())).toBeNull()
})

it('answers a heartbeat on an uninitialized folder without reconciling, and refuses a sync once closed', async () => {
  const h = fixture()
  const held = heldLane()
  const worker = owner(h.homeDir, 1, held.lane)
  await expect(worker.sync(h.root, 'heartbeat')).resolves.toMatchObject({ ok: true, result: { value: { result: null, hasLocalCache: false } } })
  expect(held.entered).toEqual([])
  expect(existsSync(resolveLayout(h.root).dbFile)).toBe(false)
  await expect(worker.close()).resolves.toMatchObject({ ok: true })
  await expect(worker.sync(h.root, 'heartbeat')).resolves.toMatchObject({ ok: false, error: { code: 'conflict', message: 'This project worker is closed.' } })
})

it('never uses a stale durable binding after reopening a replacement checkout', async () => {
  const h = fixture()
  const first = owner(h.homeDir)
  const initialized = await first.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Original' } })
  if (!initialized.ok || initialized.result.binding === undefined) throw new Error('Failed to bind original fixture')
  await first.close()
  const replacement = owner(h.homeDir)
  const parked = h.root + '-original'
  renameSync(h.root, parked)
  mkdirSync(h.root)
  try {
    await expect(replacement.work(h.root, { kind: 'native', name: 'revokeChatGrant', args: ['unknown-grant', true] }, initialized.result.binding))
      .resolves.toMatchObject({ ok: false, error: { details: { bindingChanged: true } } })
    expect(existsSync(resolveLayout(h.root).dbFile)).toBe(false)
  } finally {
    rmdirSync(h.root)
    renameSync(parked, h.root)
  }
})

it('validates the live reservation on the receiving end before admitting a migration operation', async () => {
  const h = fixture()
  const worker = owner(h.homeDir)
  const target = join(h.root, 'destination')
  const work: Work = { kind: 'native', name: 'initialized', args: [] }
  let stale: ReturnType<typeof currentForgeTransfer>
  await withForgeTransfer(h.homeDir, h.root, target, async () => {
    stale = currentForgeTransfer()
    await expect(worker.work(h.root, work)).resolves.toMatchObject({ ok: true, result: { value: false } })
  })
  const reply = new Promise<WorkspaceResponse>(resolve => {
    const replyPort: Pick<Electron.ParentPort, 'on' | 'postMessage'> = {
      on(_event, listener) {
        listener({ data: { type: 'work', generation: 7, id: 1, path: h.root, work, expected: undefined, authority: stale }, ports: [] })
        return this as Electron.ParentPort
      },
      postMessage: resolve
    }
    serveWorkspaceOwner({ generation: 7, home: h.homeDir, ownerPid: process.pid, version: '1.0.0-test', packaged: false }, replyPort)
  })
  await expect(reply).resolves.toMatchObject({ ok: false, error: { code: 'conflict', message: 'The Forge conversion reservation ended.' } })
})

it('admits explicit and member syncs under the live Forge move reservation the request carries', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Converting source' })
  await source.createKanbanCard({ title: 'Exported before the move' })
  const worker = owner(h.homeDir)
  const opened = await worker.work(h.root, { kind: 'native', name: 'initialized', args: [] })
  if (!opened.ok) throw new Error(opened.error.message)
  const binding = opened.result.binding
  await withForgeTransfer(h.homeDir, h.root, join(h.root, 'destination'), async () => {
    // A conversion validates its source with an explicit reconcile and imports a member with a member sync.
    await expect(worker.sync(h.root, 'explicit', binding)).resolves.toMatchObject({ ok: true, result: { value: { result: { rejected: [] } } } })
    await expect(worker.sync(h.root, 'member', binding)).resolves.toMatchObject({ ok: true, result: { value: { result: { rejected: [] } } } })
  })
})

it('keeps serving after a lane reconcile fails with no close awaiting it, and leaves no unhandled rejection', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Failing lane' })
  const unhandled: unknown[] = []
  const record = (reason: unknown) => { unhandled.push(reason) }
  process.on('unhandledRejection', record)
  try {
    const failing: SyncLane = {
      reconcile: async () => { throw new Error('lane worker stopped') },
      release: async () => undefined,
      close: async () => undefined
    }
    const worker = owner(h.homeDir, 1, failing)
    const opened = await worker.work(h.root, { kind: 'native', name: 'initialized', args: [] })
    if (!opened.ok) throw new Error(opened.error.message)
    await expect(worker.sync(h.root, 'member', opened.result.binding)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('lane worker stopped') } })
    // Let every settled promise's handlers run before checking.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(unhandled).toEqual([])
    await expect(worker.work(h.root, { kind: 'command', name: 'listKanbanCards', input: {} }, opened.result.binding)).resolves.toMatchObject({ ok: true })
  } finally {
    process.off('unhandledRejection', record)
  }
})

it('uses the first member reconcile on the lane as the cold import instead of consuming it on open', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Portable history' })
  const card = await source.createKanbanCard({ title: 'Persisted portable card' })
  // The desktop registry resolves short or aliased TEMP paths before posting owner work.
  const clone = realpathSync.native(h.cloneTracked())
  const alias = join(h.homeDir, 'clone-alias')
  symlinkSync(clone, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const worker = owner(h.homeDir)
  await expect(worker.sync(alias, 'member')).resolves.toMatchObject({
    ok: false, error: { code: 'conflict', message: 'The tracked folder moved.' }
  })
  expect(existsSync(resolveLayout(clone).dbFile)).toBe(false)
  const first = await worker.sync(clone, 'member')
  if (!first.ok) throw new Error(first.error.message)
  expect(first.result.value).toMatchObject({
    hasLocalCache: false, result: { imported: expect.arrayContaining(['kanban:' + card.id]), rejected: [] }
  })
  const second = await worker.sync(clone, 'member', first.result.binding)
  expect(second).toMatchObject({ ok: true, result: { value: { hasLocalCache: true, result: { imported: [], rejected: [] } } } })
  // The explicit reconcile is ungated and full; a heartbeat with unchanged inputs passes the fingerprint gate.
  await expect(worker.sync(clone, 'explicit', first.result.binding)).resolves.toMatchObject({ ok: true, result: { value: { result: { imported: [] } } } })
  await expect(worker.sync(clone, 'heartbeat', first.result.binding)).resolves.toMatchObject({ ok: true, result: { value: { result: { imported: [] } } } })
})

it('reads every record on an explicit lane reconcile, but only what git reports on a member or heartbeat one', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Full explicit' })
  await source.createKanbanCard({ title: 'Read by every explicit reconcile' })
  const clone = realpathSync.native(h.cloneTracked())
  gitIn(clone, 'init', '-q')
  gitIn(clone, 'add', '-A')
  gitIn(clone, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'records')
  const lane = inThreadLane()
  const worker = owner(h.homeDir, 1, lane)
  // Each record a reconcile visited: imported, or read and found unchanged. A targeted read lists only what it read.
  const visited = async (mode: 'member' | 'explicit' | 'heartbeat', binding?: string) => {
    const response = await worker.sync(clone, mode, binding)
    if (!response.ok) throw new Error(response.error.message)
    const value = response.result.value as { result: { imported: string[]; unchanged: string[] } | null }
    return { binding: response.result.binding, records: value.result ? [...value.result.imported, ...value.result.unchanged].sort() : [] }
  }
  const cold = await visited('member')
  expect(cold.records).not.toEqual([])
  // Git reports nothing changed since the marker, so a targeted reconcile visits no record.
  expect((await visited('member', cold.binding)).records).toEqual([])
  expect((await visited('explicit', cold.binding)).records).toEqual(cold.records)
  expect((await visited('heartbeat', cold.binding)).records).toEqual([])
})

it('serves an epic read, the Kanban board and a card mutation while its lane reconcile is held at a barrier', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Lane source' })
  const card = await source.createKanbanCard({ title: 'Imported by the lane' })
  const clone = realpathSync.native(h.cloneTracked())
  const { lane, release, entered } = heldLane()
  const worker = owner(h.homeDir, 1, lane)
  const opened = await worker.work(clone, { kind: 'command', name: 'listKanbanCards', input: {} })
  if (!opened.ok) throw new Error(opened.error.message)
  expect(boardIds(opened)).toEqual([])
  const binding = opened.result.binding
  const created = await worker.work(clone, { kind: 'command', name: 'createEpic', input: { title: 'Read while the lane imports' } }, binding)
  if (!created.ok) throw new Error(created.error.message)
  const epicId = (created.result.value as { id: string }).id
  const head = await worker.work(clone, { kind: 'command', name: 'getEventHead', input: undefined }, binding)
  if (!head.ok) throw new Error(head.error.message)

  let released = false
  const reconciled = worker.sync(clone, 'member', binding).then(response => ({ response, released }))
  try {
    await vi.waitFor(() => expect(entered).toEqual(['member']))
    await expect(worker.work(clone, { kind: 'command', name: 'getEpic', input: { epicId } }, binding))
      .resolves.toMatchObject({ ok: true, result: { value: { id: epicId, title: 'Read while the lane imports' } } })
    expect(boardIds(await worker.work(clone, { kind: 'command', name: 'listKanbanCards', input: {} }, binding))).toEqual([])
    await expect(worker.work(clone, { kind: 'command', name: 'createKanbanCard', input: { title: 'Written during the reconcile' } }, binding))
      .resolves.toMatchObject({ ok: true, result: { value: { title: 'Written during the reconcile' } } })
  } finally {
    released = true
    release()
  }
  await expect(reconciled).resolves.toMatchObject({ released: true, response: { ok: true, result: { value: { result: { imported: expect.arrayContaining(['kanban:' + card.id]) } } } } })
  // The reconcile's import is one `repository.reconciled` event, which the renderer refetches on.
  const events = await worker.work(clone, { kind: 'command', name: 'listEvents', input: { sinceSeq: head.result.value } }, binding)
  if (!events.ok) throw new Error(events.error.message)
  expect((events.result.value as { events: { kind: string }[] }).events.filter(event => event.kind === 'repository.reconciled')).toHaveLength(1)
  const board = await worker.work(clone, { kind: 'command', name: 'listKanbanCards', input: {} }, binding)
  expect(boardIds(board)).toContain(card.id)
})

it('closes the lane only after its running reconcile finishes, and replies to that reconcile as stale', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Lane close' })
  const clone = realpathSync.native(h.cloneTracked())
  const { lane, release, entered, finished } = heldLane()
  const worker = owner(h.homeDir, 1, lane)
  const opened = await worker.work(clone, { kind: 'native', name: 'initialized', args: [] })
  if (!opened.ok) throw new Error(opened.error.message)
  const reconciled = worker.sync(clone, 'member', opened.result.binding)
  await vi.waitFor(() => expect(entered).toEqual(['member']))
  const closing = worker.close().then(response => ({ response, laneFinished: [...finished] }))
  release()
  // The close is confirmed only once the lane's reconcile finished; that reconcile's late result is then fenced.
  await expect(closing).resolves.toMatchObject({ response: { ok: true }, laneFinished: ['member'] })
  await expect(reconciled).resolves.toMatchObject({ ok: false, error: { details: { completion: 'stale' } } })
})

it('fences an admitted reconcile when the project is replaced before the lane replies', async () => {
  const h = fixture()
  const held = heldLane('reply')
  const worker = owner(h.homeDir, 1, held.lane)
  const initialized = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'First project' } })
  if (!initialized.ok) throw new Error(initialized.error.message)
  const pending = worker.sync(h.root, 'member', initialized.result.binding)
  try {
    await vi.waitFor(() => expect(held.entered).toEqual(['member']))
    const file = resolveLayout(h.root).projectFile
    const replacement = JSON.parse(readFileSync(file, 'utf8'))
    replacement.projectId = 'pj_00000000000000000000000999'
    writeFileSync(file, JSON.stringify(replacement))
  } finally {
    held.release()
  }
  await expect(pending).resolves.toMatchObject({
    ok: false, error: { code: 'conflict', details: { bindingChanged: true, completion: 'stale' } }
  })
  await expect(worker.close()).resolves.toMatchObject({ ok: true })
})

it('preserves a successful reconcile reply when the checkout moves before its portable flush', async () => {
  const h = fixture()
  gitIn(h.root, 'init', '-q', '-b', 'main')
  const held = heldLane('reply')
  const worker = owner(h.homeDir, 1, held.lane)
  const initialized = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Branch fence' } })
  if (!initialized.ok) throw new Error(initialized.error.message)
  const pending = worker.sync(h.root, 'explicit', initialized.result.binding)
  try {
    await vi.waitFor(() => expect(held.entered).toEqual(['explicit']))
    gitIn(h.root, 'symbolic-ref', 'HEAD', 'refs/heads/elsewhere')
  } finally {
    held.release()
  }
  await expect(pending).resolves.toMatchObject({
    ok: true, result: { binding: initialized.result.binding, value: { result: { rejected: [] } } }
  })
  const flush: Work = { kind: 'command', name: 'flushPortableState', input: {} }
  await expect(worker.work(h.root, flush)).resolves.toMatchObject({ ok: false, error: { code: 'branch_changed' } })
  await expect(worker.close()).resolves.toMatchObject({ ok: true })
})

it.each(['close', 'initialize again'] as const)('waits for a failed reconcile before exclusive work: %s', async (operation) => {
  const h = fixture()
  let reject!: (reason: Error) => void
  const failure = new Promise<never>((_resolve, rejectLane) => { reject = rejectLane })
  const lane = {
    reconcile: vi.fn<SyncLane['reconcile']>(() => failure),
    close: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined)
  }
  const worker = owner(h.homeDir, 1, lane)
  const initialize: Work = { kind: 'command', name: 'initializeRepository', input: { name: 'Closing project' } }
  const initialized = await worker.work(h.root, initialize)
  if (!initialized.ok) throw new Error(initialized.error.message)
  const reader = operation === 'close' ? h.open('reader', { autoReconcile: false }) : undefined
  lane.release.mockClear()
  const pending = worker.sync(h.root, 'member', initialized.result.binding)
  await vi.waitFor(() => expect(lane.reconcile).toHaveBeenCalledOnce())
  const originalSession = lane.reconcile.mock.calls[0][0].sessionId
  const endedAt = () => reader?.ctx().db.get<{ ended_at: string | null }>(
    'SELECT ended_at FROM sessions WHERE id = ?', originalSession
  )?.ended_at
  const exclusive = operation === 'close'
    ? worker.close()
    : worker.work(h.root, initialize, initialized.result.binding)
  try {
    if (operation === 'close') expect(endedAt()).toBeNull()
    // Let exclusive work reach the owner queue while the lane still holds the reconcile.
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(lane.close).not.toHaveBeenCalled()
    expect(lane.release).not.toHaveBeenCalled()
  } finally {
    reject(new Error('Reconcile connection failed'))
  }
  await expect(pending).resolves.toMatchObject({ ok: false, error: { message: 'Reconcile connection failed' } })
  await expect(exclusive).resolves.toMatchObject({ ok: true })
  const board: Work = { kind: 'command', name: 'listKanbanCards', input: {} }
  if (operation === 'close') {
    expect(lane.close).toHaveBeenCalledOnce()
    expect(endedAt()).toEqual(expect.any(String))
    await expect(worker.work(h.root, board)).resolves.toMatchObject({ ok: false, error: { code: 'conflict' } })
    const reopened = owner(h.homeDir, 2)
    await expect(reopened.work(h.root, board, initialized.result.binding)).resolves.toMatchObject({ ok: true })
  } else {
    expect(lane.release).toHaveBeenCalledOnce()
    expect(await exclusive).toMatchObject({ result: { value: { alreadyInitialized: true } } })
    await expect(worker.work(h.root, board)).resolves.toMatchObject({ ok: true })
  }
})


it('refuses a hard-linked database before admitting workspace operations', async () => {
  const h = fixture()
  const source = h.open('desktop')
  await source.initializeRepository({ name: 'Linked database' })
  source.close()
  const database = resolveLayout(h.root).dbFile
  const secondName = join(h.homeDir, 'linked.sqlite')
  const before = readFileSync(database)
  linkSync(database, secondName)
  const worker = owner(h.homeDir)
  await expect(worker.work(h.root, { kind: 'command', name: 'createKanbanCard', input: { title: 'Must not write' } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', message: 'The project database has unexpected hard links.' } })
  expect(readFileSync(secondName)).toEqual(before)
})

it('refuses a source path whose link would open a different project inside the owner', async () => {
  const h = fixture()
  const member = join(h.homeDir, 'member')
  mkdirSync(member)
  const pointer = `Forge World: https://github.com/example/world.git
Project folder: Member
`
  writeFileSync(join(h.root, FORGE_POINTER), pointer)
  bindForge(h.homeDir, h.root, { member, note: pointer })
  const worker = owner(h.homeDir)
  await expect(worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Must not initialize' } }))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', details: { bindingChanged: true } } })
  expect(existsSync(resolveLayout(member).projectFile)).toBe(false)
})

it('fences replies when project metadata changes after work admission', async () => {
  const h = fixture()
  const worker = owner(h.homeDir)
  const initialized = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Original' } })
  expect(initialized.ok).toBe(true)
  const projectFile = resolveLayout(h.root).projectFile
  const replacement = JSON.parse(readFileSync(projectFile, 'utf8'))
  replacement.projectId = 'pj_00000000000000000000000999'
  // Schedule the replacement from the owner’s first canonical identity check, after the request
  // reaches the queue head. It then lands before the operation's asynchronous result is returned.
  const identity = vi.spyOn(realpathSync, 'native').mockImplementationOnce(() => {
    queueMicrotask(() => writeFileSync(projectFile, JSON.stringify(replacement)))
    return h.root
  })
  try {
    await expect(worker.work(h.root, { kind: 'native', name: 'initialized', args: [] })).resolves.toMatchObject({
      ok: false, error: { code: 'conflict', details: { bindingChanged: true, completion: 'stale' } }
    })
  } finally { identity.mockRestore() }
})

it('uses a moved open handle only for a grant revocation with the exact durable binding', async () => {
  const h = fixture()
  const worker = owner(h.homeDir)
  await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Original grant owner' } })
  const issued = await worker.work(h.root, { kind: 'native', name: 'issueChatGrant', args: [{ role: 'worker', label: 'Moved grant' }] })
  if (!issued.ok) throw new Error(issued.error.message)
  const { binding, value } = issued.result
  const grantId = (value as { grant: { id: string } }).grant.id
  const path = vi.spyOn(realpathSync, 'native')
  const missing = () => path.mockImplementationOnce(() => {
    throw Object.assign(new Error('The original folder disappeared.'), { code: 'ENOENT' })
  })
  try {
    missing()
    await expect(worker.work(h.root, { kind: 'native', name: 'revokeChatGrant', args: [grantId, false] }, 'new binding'))
      .resolves.toMatchObject({ ok: false, error: { message: 'The original folder disappeared.' } })
    missing()
    await expect(worker.work(h.root, { kind: 'command', name: 'createKanbanCard', input: { title: 'Refused' } }, binding))
      .resolves.toMatchObject({ ok: false, error: { message: 'The original folder disappeared.' } })
    missing()
    await expect(worker.work(h.root, { kind: 'native', name: 'revokeChatGrant', args: [grantId, false] }, binding))
      .resolves.toMatchObject({ ok: true, result: { binding, value: false } })
  } finally { path.mockRestore() }
  await worker.close()
  expect(await h.open('desktop').listGrants()).toEqual([expect.objectContaining({ id: grantId, active: false })])
})

it('publishes a confirmed storage change under its new binding and rejects the old generation fence', async () => {
  const h = fixture()
  gitIn(h.root, 'init', '-b', 'main')
  const worker = owner(h.homeDir)
  const original = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name: 'Portable project', mode: 'repo' } })
  if (!original.ok) throw new Error(original.error.message)
  const switchMode: Work = { kind: 'command', name: 'switchStorageMode', input: { mode: 'db', confirmed: true } }
  await expect(worker.work(h.root, switchMode, original.result.binding)).resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('commit') } })
  gitIn(h.root, 'add', '.darkmechanicus')
  gitIn(h.root, 'commit', '-m', 'Track the portable store')
  const moved = await worker.work(h.root, switchMode, original.result.binding)
  if (!moved.ok) throw new Error(moved.error.message)
  expect(moved.result).toMatchObject({ value: { mode: 'db', cleanupPending: false }, binding: expect.any(String) })
  expect(moved.result.binding).not.toBe(original.result.binding)
  const read: Work = { kind: 'command', name: 'getStorageStatus', input: undefined }
  await expect(worker.work(h.root, read, original.result.binding)).resolves.toMatchObject({ ok: false, error: { details: { bindingChanged: true } } })
  await expect(worker.work(h.root, read, moved.result.binding)).resolves.toMatchObject({ ok: true, result: { value: { storage: { mode: 'db' } } } })
})

/** Ages a file past the owner's settle window, so its stamp may be trusted. */
function settle(file: string): void {
  const past = new Date(Date.now() - 60_000)
  utimesSync(file, past, past)
}

async function warmOwner(name: string) {
  const h = fixture()
  const worker = owner(h.homeDir)
  const initialized = await worker.work(h.root, { kind: 'command', name: 'initializeRepository', input: { name } })
  if (!initialized.ok || initialized.result.binding === undefined) throw new Error('Failed to initialize the fixture')
  const projectFile = resolveLayout(h.root).projectFile
  settle(projectFile)
  const read: Work = { kind: 'native', name: 'initialized', args: [] }
  await expect(worker.work(h.root, read, initialized.result.binding)).resolves.toMatchObject({ ok: true })
  return { h, worker, read, projectFile, binding: initialized.result.binding }
}

// The operation itself (a reconcile, say) reads what it needs; the owner's own identity check reads nothing.
it('checks identity without reading an unchanged project.json once its stamp is known', async () => {
  const { h, worker, read, projectFile, binding } = await warmOwner('Stamped')
  const stacks: string[] = []
  const original = nodeFs.readFile
  const reads = vi.spyOn(nodeFs, 'readFile').mockImplementation((path) => { const stack = new Error().stack ?? ''; if (path === projectFile && stack.includes('workspaceOwnerRuntime.ts')) stacks.push(stack); return original(path) })
  try {
    await expect(worker.work(h.root, read, binding)).resolves.toMatchObject({ ok: true, result: { binding } })
    await expect(worker.work(h.root, { kind: 'heartbeat' }, binding)).resolves.toMatchObject({ ok: true, result: { binding } })
    expect(stacks).toEqual([])
  } finally { reads.mockRestore() }
})

it('still rejects a changed project, a hard-linked database, a new binding and a moved folder on a warm owner', async () => {
  const changed = await warmOwner('Project change')
  const replacement = JSON.parse(readFileSync(changed.projectFile, 'utf8'))
  replacement.projectId = 'pj_00000000000000000000000998'
  writeFileSync(changed.projectFile + '.new', JSON.stringify(replacement))
  renameSync(changed.projectFile + '.new', changed.projectFile)
  settle(changed.projectFile)
  await expect(changed.worker.work(changed.h.root, changed.read, changed.binding))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', details: { bindingChanged: true } } })

  const linked = await warmOwner('Linked later')
  linkSync(resolveLayout(linked.h.root).dbFile, join(linked.h.homeDir, 'linked-later.sqlite'))
  await expect(linked.worker.work(linked.h.root, linked.read, linked.binding))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', message: 'The project database has unexpected hard links.' } })

  const bound = await warmOwner('Bound later')
  const member = join(bound.h.homeDir, 'member')
  mkdirSync(member)
  bindForge(bound.h.homeDir, bound.h.root, { member, note: '' })
  await expect(bound.worker.work(bound.h.root, bound.read, bound.binding))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', details: { bindingChanged: true } } })

  // Windows refuses to rename a folder whose database is open, so the folder's real path moves instead.
  const moved = await warmOwner('Moved later')
  const elsewhere = vi.spyOn(realpathSync, 'native').mockImplementationOnce(() => moved.h.root + '-elsewhere')
  try {
    await expect(moved.worker.work(moved.h.root, moved.read, moved.binding))
      .resolves.toMatchObject({ ok: false, error: { code: 'conflict', message: 'The tracked folder moved.' } })
  } finally { elsewhere.mockRestore() }
})

it('rejects a storage change made outside a warm owner', async () => {
  const { h, worker, read, binding } = await warmOwner('Mode change')
  // A database-only project file in the home directory switches the folder's storage mode.
  const dbProject = dbProjectDir(h.root, h.homeDir)
  mkdirSync(dbProject, { recursive: true })
  writeFileSync(join(dbProject, 'project.json'), readFileSync(resolveLayout(h.root).projectFile, 'utf8'))
  await expect(worker.work(h.root, read, binding))
    .resolves.toMatchObject({ ok: false, error: { code: 'conflict', details: { bindingChanged: true } } })
})
