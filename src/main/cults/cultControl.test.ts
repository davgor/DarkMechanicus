/**
 * Cult commands through the real control pipe (`src/main/naming/controlPipe.ts`) and the real desktop client
 * (`src/core/desktop/desktopClient.ts`). Each caller holds the real chat grant its member's launch bound
 * (`src/main/agents/chatGrants.ts`); main derives its run and role from that grant alone. The runs are real supervised
 * runs over the cult rig (`__mocks__/cultRig.ts`): the cult store on a real app database, real workspaces with their
 * mailboxes, fake PTYs, and a fake run clock that nothing here advances.
 */
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDesktopClient } from '../../core/desktop/desktopClient'
import { fail } from '../../core/errors'
import { readInbox } from '../../core/services/agentMailStore'
import { openWorkspace } from '../../core/workspace'
import { NAMING_CONTROL, type NamingOperation, type NamingReply } from '../../shared/agents/chatNaming'
import { STANDARD_WORKER_TYPES } from '../../shared/cults/archetypes'
import type { CultInput, CultMemberView, CultRunView } from '../../shared/cults/cult'
import { MAGOS_OPERATIONS, MAX_LONG_TEXT_BYTES } from '../../shared/cults/cultControl'
import { createTestClock } from '../../test/testContext'
import { createControlPipe, type ControlPipe, type NamingDispatcher } from '../naming/controlPipe'
import { eventually, FakeClock, gate, settle } from '../terminals/__mocks__/terminalSessionsRig'
import { cultHarness, disposeCultHarness, hearingHost, folderCultInput, ptyOf, type CultHarness } from './__mocks__/cultRig'
import { createCultDispatcher, planTargetRevision, type CultCommandDeps } from './cultCommands'
import { cultControlPath } from './cultControl'
import { createCultLedger } from './cultLedger'
import { createCultSupervisor, type CultSupervisor } from './cultSupervisor'
import { cheapest, parseOmpModels } from './ompModels'

const MODELS = parseOmpModels(readFileSync(new URL('./__fixtures__/omp-models.json', import.meta.url), 'utf8'), ['anthropic'])!
const CHEAPEST = cheapest(MODELS)!
const BASE = Date.parse('2026-11-26T09:00:00.000Z')

interface Fixture {
  h: CultHarness
  clock: FakeClock
  supervisor: CultSupervisor
  pipe: ControlPipe
  /** What the pipe dispatches to; a test may swap in a dispatcher with other dependencies. */
  dispatch: NamingDispatcher
}

let f: Fixture

const runTime = (clock: FakeClock) => () => new Date(BASE + clock.now).toISOString()

function supervisorOver(h: CultHarness, clock: FakeClock): CultSupervisor {
  return createCultSupervisor({
    cults: h.cults, launcher: h.launcher, control: h.control, ledger: createCultLedger({ userData: h.rig.userData }),
    host: hearingHost(h, () => true),
    grants: h.grants, chatStore: h.rig.store,
    revokeGrantIn: async (folder, grantId) => {
      await h.pool.get(folder).revokeGrant({ grantId })
    },
    folders: { resolve: (path) => (h.rig.tracked.has(path) ? path : null) },
    leftovers: { commandLine: async () => null, killTree: async () => {} },
    userData: h.rig.userData,
    clock: { now: runTime(clock), after: (callback, ms) => clock.after(callback, ms) },
    onError: () => {}
  })
}

/** The dispatcher main builds (`startCults` in `bootstrap.ts`), over the rig's pieces. */
function commandDeps(overrides: Partial<CultCommandDeps> = {}): CultCommandDeps {
  const { h } = f
  return {
    supervisor: f.supervisor, cults: h.cults, models: async () => MODELS,
    sendOrder: (order) => h.pool.get(order.folder).call('sendCultOrder', order),
    targetRevision: planTargetRevision(h.cults, (folder, epicId) => h.pool.get(folder).getEpic({ epicId })),
    now: runTime(f.clock),
    ...overrides
  }
}

beforeEach(async () => {
  const clock = new FakeClock()
  const h = await cultHarness({ now: runTime(clock) })
  f = { h, clock, supervisor: supervisorOver(h, clock), pipe: null as never, dispatch: null as never }
  f.dispatch = createCultDispatcher(commandDeps())
  f.pipe = await createControlPipe({ authorize: (token) => h.grants.authorizeNaming(token), dispatch: (operation, context) => f.dispatch(operation, context) })
})

afterEach(async () => {
  await f.pipe.close()
  await f.supervisor.dispose()
  await settle()
  await disposeCultHarness(f.h)
})

type Member = Pick<CultMemberView, 'chatId'>

/** The grant token the member's launch runs with, as its `dm` reads it. */
const tokenOf = (member: Member): string => ptyOf(f.h, member).spec.env['DM_SESSION_TOKEN']!

/** One cult operation through the desktop client, as `member` (its token) or as the holder of a raw token. */
function call(member: Member | string, op: string, args: object = {}): Promise<NamingReply> {
  const token = typeof member === 'string' ? member : tokenOf(member)
  return createDesktopClient({ env: { DM_DESKTOP_PIPE: f.pipe.address, DM_SESSION_TOKEN: token } }).request({ op, args } as NamingOperation)
}

async function data<T = Record<string, unknown>>(reply: Promise<NamingReply>): Promise<T> {
  const settled = await reply
  if (!settled.ok) throw new Error(`Refused with ${settled.error.code}.`)
  return settled.data as T
}

const refusal = (code: string) => ({ ok: false, error: { code } })

/** A request written straight to the pipe, past the client's own checks: what the server alone refuses. */
async function raw(token: string, op: string, args: object): Promise<unknown> {
  const socket = createConnection(f.pipe.address)
  let text = ''
  socket.on('data', (chunk) => (text += String(chunk)))
  const closed = once(socket, 'close')
  await once(socket, 'connect')
  socket.write(`${JSON.stringify({ version: 1, requestId: 'raw-1', token, op, args })}\n`)
  await closed
  return JSON.parse(text)
}

async function startRun(overrides: Partial<CultInput> = {}) {
  const cult = f.h.cults.createCult(folderCultInput(f.h, overrides))
  const { run, members } = await f.supervisor.start(cult.id)
  return { run, magos: members[0]! }
}

const memberNamed = (runId: string, name: string): CultMemberView =>
  f.h.cults.listMembers(runId).find((member) => member.displayName === name)!

async function summon(magos: Member, args: object = {}): Promise<{ summoned: string; model: string; tier: string; tierReason: string | null }> {
  return data(call(magos, 'cult_summon_acolyte', { mission: 'Sweep the nave.', ...args }))
}

function actionsOf(member: Member): string[] {
  const path = cultControlPath(f.h.rig.userData, member.chatId)
  if (!existsSync(path)) return []
  return (JSON.parse(readFileSync(path, 'utf8')) as { actions: { action: string }[] }).actions.map((entry) => entry.action)
}

/** The member's mailbox messages, read straight from its folder's store. */
function inboxOf(run: CultRunView, member: Member) {
  const endpointId = f.h.rig.store.getChat({ folder: run.workDir, id: member.chatId })!.endpointId!
  return readInbox(f.h.pool.get(run.workDir).ctx(), { endpointId }).messages
}

const ordersOf = (runId: string) => f.h.cults.pageEvents(runId).events.filter((event) => event.kind === 'order_all')

/** Valid arguments of every operation, so a refusal is the caller's, never the input's. */
const ARGS: Readonly<Record<string, object>> = {
  cult_status: {},
  cult_summon_acolyte: { mission: 'Sweep the nave.' },
  cult_dismiss_acolyte: { name: 'Acolyte Brass' },
  cult_list_acolytes: {},
  cult_petition: { kind: 'allow_save', reason: 'Save the plan.' },
  cult_order_all: { body: 'Kneel.' },
  cult_conclude_run: { chronicle: 'It is done.' },
  cult_conclude_service: { report: 'It is done.' },
  cult_create_worker_type: { displayName: 'Scribe', description: 'Writes.', mission: 'Write.', rationale: 'Needed.', requiredForConclusion: false },
  cult_list_worker_types: {},
  cult_retire_worker_type: { workerTypeId: 'dyn_1', reason: 'Unused.' },
  cult_publish_shrine: { path: 'shrine.html' },
  cult_record_synthesis: { draftRevision: 1, recommendations: [{ workerType: 'security', recommendation: 'Hold.', decision: 'accepted', reason: 'Sound.' }] },
  cult_record_job: { company: 'Acme', title: 'Engineer', url: 'https://acme.example/j/1', location: 'Remote', remote: 'remote', salaryText: '', source: 'Board', matchRationale: 'Fits.', evidence: 'Posted.' },
  cult_record_verdict: { jobId: 'cj_1', verdict: 'keep', reason: 'Fits.' },
  cult_withdraw_job: { jobId: 'cj_1', reason: 'Closed.' },
  cult_list_jobs: {}
}

describe('cult control: the caller comes only from its bound grant (c3)', () => {
  it('refuses a chat that is not a member, and a token no live grant holds', async () => {
    const { run } = await startRun()
    const outsider = await f.h.grants.issueChatCli(run.workDir, { role: 'orchestrator', allowSave: false, label: 'Outsider' })
    await f.h.grants.bindChatGrant(outsider.grantId, { folder: run.workDir, chatId: 'ch_outsider', generation: 'outsider-1' })
    const token = outsider.cli.env['DM_SESSION_TOKEN']!

    for (const op of Object.keys(ARGS)) expect(await call(token, op, ARGS[op]!), op).toMatchObject(refusal('unauthorized'))
    expect(await call('dmg_foreign_token', 'cult_status')).toMatchObject(refusal('unauthorized'))
    expect(f.h.cults.listMembers(run.id)).toHaveLength(1)
    expect(f.h.cults.listPetitions(run.id)).toEqual([])
  })

  it('refuses an acolyte every Magos-only command and the Magos the acolyte-only one; both read their status', async () => {
    const { run, magos } = await startRun()
    await summon(magos, { name: 'Acolyte Brass' })
    const acolyte = memberNamed(run.id, 'Acolyte Brass')

    for (const op of MAGOS_OPERATIONS) expect(await call(acolyte, op, ARGS[op]!), op).toMatchObject(refusal('unauthorized'))
    expect(await call(magos, 'cult_conclude_service', ARGS['cult_conclude_service']!)).toMatchObject(refusal('unauthorized'))
    expect(await data(call(acolyte, 'cult_status'))).toMatchObject({ name: 'Acolyte Brass', role: 'acolyte', magosName: 'Magos Ferrum', state: 'running' })
    expect(await data(call(magos, 'cult_status'))).toMatchObject({
      name: 'Magos Ferrum', role: 'magos', state: 'running', remainingMs: 60 * 60_000, cap: 6, liveAcolytes: 1, pendingPetitions: []
    })
    expect(memberNamed(run.id, 'Acolyte Brass').state).toBe('active')
    expect(f.h.cults.listMembers(run.id)).toHaveLength(2)
  })

  it('takes no run, role or sender from the arguments, and acts only on the caller\'s own run', async () => {
    const a = await startRun()
    const b = await startRun({ name: 'Order of the Gear', magosName: 'Magos Aes' })
    await summon(a.magos, { name: 'Acolyte Brass' })
    await summon(b.magos, { name: 'Acolyte Rust' })

    for (const extra of [{ runId: b.run.id }, { role: 'magos' }, { sender: b.magos.chatId }]) {
      expect(await raw(tokenOf(a.magos), 'cult_order_all', { body: 'Kneel.', ...extra })).toMatchObject(refusal('invalid_request'))
      expect(await call(a.magos, 'cult_order_all', { body: 'Kneel.', ...extra })).toMatchObject(refusal('invalid_request'))
    }
    expect(await data(call(a.magos, 'cult_order_all', { body: 'Kneel.' }))).toMatchObject({ recipients: ['Acolyte Brass'] })
    expect(inboxOf(b.run, memberNamed(b.run.id, 'Acolyte Rust'))).toEqual([])
    expect(ordersOf(b.run.id)).toEqual([])
    const listed = await data<{ acolytes: { name: string }[] }>(call(b.magos, 'cult_list_acolytes'))
    expect(listed.acolytes.map((acolyte) => acolyte.name)).toEqual(['Acolyte Rust'])
  })
})

describe('cult control: summoning acolytes, model and tier', () => {
  it('runs a summon without a model on the cheapest signed-in model, and refuses one outside the list with the ids (c1)', async () => {
    const { run, magos } = await startRun()
    expect(await summon(magos, { name: 'Acolyte Brass' })).toMatchObject({ summoned: 'Acolyte Brass', model: CHEAPEST.id, tier: CHEAPEST.tier })
    expect(memberNamed(run.id, 'Acolyte Brass')).toMatchObject({ model: CHEAPEST.id, state: 'active' })
    expect(ptyOf(f.h, memberNamed(run.id, 'Acolyte Brass')).spec.args).toContain(CHEAPEST.id)

    const refused = await call(magos, 'cult_summon_acolyte', { mission: 'Sweep.', model: 'anthropic/claude-unknown-9' })
    expect(refused).toMatchObject({ ok: false, error: { code: 'model_unavailable', details: { available: MODELS.map((model) => model.id) } } })
    expect(f.h.cults.listMembers(run.id)).toHaveLength(2)
  })

  it('refuses a higher tier without a tierReason, and stores the reason on the member with one (c2)', async () => {
    const { run, magos } = await startRun()
    const higher = MODELS.find((model) => model.tier === 'high')!
    const sameTier = MODELS.find((model) => model.tier === CHEAPEST.tier && model.id !== CHEAPEST.id)!

    expect(await call(magos, 'cult_summon_acolyte', { mission: 'Prove it.', model: higher.id })).toMatchObject(refusal('tier_reason_required'))
    expect(await summon(magos, { name: 'Acolyte Cheap', model: sameTier.id })).toMatchObject({ model: sameTier.id, tierReason: null })
    const reason = 'The proof needs the deepest reasoning.'
    expect(await summon(magos, { name: 'Acolyte Deep', model: higher.id, tierReason: reason })).toMatchObject({ model: higher.id, tier: 'high', tierReason: reason })
    expect(memberNamed(run.id, 'Acolyte Deep')).toMatchObject({ model: higher.id, tier: 'high', tierReason: reason })
    expect(f.h.cults.listMembers(run.id).map((member) => member.displayName)).toEqual(['Magos Ferrum', 'Acolyte Cheap', 'Acolyte Deep'])
  })
})

describe('cult control: summoning acolytes, cap and names', () => {
  it('refuses a summon at the cap with cap_reached, and while the run is paused or ending (c5)', async () => {
    const { run, magos } = await startRun({ defaultCap: 3 })
    for (const name of ['Acolyte Brass', 'Acolyte Cog', 'Acolyte Gear']) await summon(magos, { name })

    expect(await call(magos, 'cult_summon_acolyte', ARGS['cult_summon_acolyte']!)).toMatchObject(refusal('cap_reached'))
    const listed = await data<{ acolytes: { name: string; model: string; state: string }[] }>(call(magos, 'cult_list_acolytes'))
    expect(listed.acolytes).toEqual([
      expect.objectContaining({ name: 'Acolyte Brass', model: CHEAPEST.id, state: 'active' }),
      expect.objectContaining({ name: 'Acolyte Cog', model: CHEAPEST.id, state: 'active' }),
      expect.objectContaining({ name: 'Acolyte Gear', model: CHEAPEST.id, state: 'active' })
    ])
    await f.supervisor.pause(run.id)
    expect(await call(magos, 'cult_summon_acolyte', ARGS['cult_summon_acolyte']!)).toMatchObject(refusal('run_paused'))
    await f.supervisor.resume(run.id)
    await f.supervisor.stop(run.id)
    expect(await call(magos, 'cult_summon_acolyte', ARGS['cult_summon_acolyte']!)).toMatchObject(refusal('run_ending'))
    expect(f.h.cults.listMembers(run.id)).toHaveLength(4)
  })

  it('generates a unique name for a summon without one, and refuses a taken name with name_taken (c6)', async () => {
    const { run, magos } = await startRun()
    const first = await summon(magos)
    const second = await summon(magos)
    await summon(magos, { name: 'Acolyte Brass' })

    expect(first.summoned).toMatch(/^Acolyte /)
    expect(second.summoned).toMatch(/^Acolyte /)
    expect(first.summoned).not.toBe(second.summoned)
    for (const name of ['Magos Ferrum', 'acolyte brass', first.summoned]) {
      expect(await call(magos, 'cult_summon_acolyte', { mission: 'Sweep.', name }), name).toMatchObject(refusal('name_taken'))
    }
    expect(new Set(f.h.cults.listMembers(run.id).map((member) => member.displayName.toLowerCase())).size).toBe(4)
  })
})

describe('cult control: petitions (c5)', () => {
  it('creates a pending petition of each kind, folder access on a tracked folder only', async () => {
    const other = join(f.h.rig.root, 'other')
    mkdirSync(other)
    f.h.rig.tracked.add(other)
    const { run, magos } = await startRun()

    const asked = [
      { kind: 'acolytes', additional: 2, reason: 'More hands.' },
      { kind: 'allow_save', reason: 'Save the plan.' },
      { kind: 'folder_access', folder: other, reason: 'Read the other plan.' }
    ]
    for (const args of asked) expect(await data(call(magos, 'cult_petition', args))).toMatchObject({ kind: args.kind, state: 'pending' })
    const untracked = { kind: 'folder_access', folder: join(f.h.rig.root, 'nowhere'), reason: 'Read it.' }
    expect(await call(magos, 'cult_petition', untracked)).toMatchObject(refusal('folder_not_tracked'))
    expect(await call(magos, 'cult_petition', { kind: 'acolytes', reason: 'How many?' })).toMatchObject(refusal('invalid_request'))

    expect(f.h.cults.listPetitions(run.id).map(({ kind, state, additional, folderPath }) => ({ kind, state, additional, folderPath }))).toEqual([
      { kind: 'acolytes', state: 'pending', additional: 2, folderPath: null },
      { kind: 'allow_save', state: 'pending', additional: null, folderPath: null },
      { kind: 'folder_access', state: 'pending', additional: null, folderPath: other }
    ])
    const status = await data<{ pendingPetitions: { kind: string }[] }>(call(magos, 'cult_status'))
    expect(status.pendingPetitions.map((petition) => petition.kind)).toEqual(['acolytes', 'allow_save', 'folder_access'])
  })
})

describe('cult control: order_all (c7)', () => {
  it('sends one mailbox message to each live acolyte and records one order_all event with the message ids', async () => {
    const { run, magos } = await startRun({ defaultCap: 3 })
    for (const name of ['Acolyte Brass', 'Acolyte Cog', 'Acolyte Gear']) await summon(magos, { name })
    const gear = memberNamed(run.id, 'Acolyte Gear')
    const dismissing = call(magos, 'cult_dismiss_acolyte', { name: 'Acolyte Gear' })
    await eventually(() => actionsOf(gear).includes('shutdown'), 'the dismissal')
    ptyOf(f.h, gear).exit()
    expect(await data(dismissing)).toEqual({ dismissed: 'Acolyte Gear' })

    const body = 'Every acolyte: report your findings by the next bell.'
    const order = await data<{ orderId: string; recipients: string[] }>(call(magos, 'cult_order_all', { body }))
    expect(order.recipients).toEqual(['Acolyte Brass', 'Acolyte Cog'])
    const events = ordersOf(run.id)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ memberName: 'Magos Ferrum', data: { orderId: order.orderId, recipients: order.recipients } })
    const messageIds = events[0]!.data!.messageIds
    expect(messageIds).toHaveLength(2)
    order.recipients.forEach((name, index) => {
      const inbox = inboxOf(run, memberNamed(run.id, name))
      expect(inbox.map(({ id, body: text }) => ({ id, text }))).toEqual([{ id: messageIds[index], text: body }])
      expect(inbox[0]!.from.endpointId).toBe(f.h.rig.store.getChat({ folder: run.workDir, id: magos.chatId })!.endpointId)
    })
    expect(inboxOf(run, magos)).toEqual([])
  })

  it('is refused with no acolytes, while paused, while ending and from an acolyte', async () => {
    const { run, magos } = await startRun()
    const order = { body: 'Kneel.' }
    expect(await call(magos, 'cult_order_all', order)).toMatchObject(refusal('no_acolytes'))
    await summon(magos, { name: 'Acolyte Brass' })
    const acolyte = memberNamed(run.id, 'Acolyte Brass')
    expect(await call(acolyte, 'cult_order_all', order)).toMatchObject(refusal('unauthorized'))
    await f.supervisor.pause(run.id)
    expect(await call(magos, 'cult_order_all', order)).toMatchObject(refusal('run_paused'))
    await f.supervisor.resume(run.id)
    await f.supervisor.stop(run.id)
    expect(await call(magos, 'cult_order_all', order)).toMatchObject(refusal('run_ending'))
    expect(ordersOf(run.id)).toEqual([])
    expect(inboxOf(run, acolyte)).toEqual([])
  })
})

describe('cult control: order_all route discovery (DM-1276)', () => {
  const changes = [['pause', 'run_paused'], ['dismiss', 'invalid_state'], ['revoke', 'unauthorized']] as const
  it.each(changes)('refuses an order after %s during route discovery', async (change, code) => {
    const { run, magos } = await startRun()
    await summon(magos, { name: 'Acolyte Brass' })
    const acolyte = memberNamed(run.id, 'Acolyte Brass')
    const discovering = gate<void>()
    const release = gate<void>()
    f.dispatch = createCultDispatcher(commandDeps({ orderRoute: async () => {
      discovering.open()
      await release.promise
      return { folder: run.workDir }
    } }))
    const reply = call(magos, 'cult_order_all', { body: 'Conclude your service.' })
    await discovering.promise
    try {
      if (change === 'pause') await f.supervisor.pause(run.id)
      else if (change === 'revoke') {
        const { grantId } = f.h.grants.authorizeNaming(tokenOf(magos))
        await f.h.pool.get(run.workDir).revokeGrant({ grantId })
      } else {
        const dismiss = f.supervisor.dismissAcolyte(run.id, acolyte.chatId)
        await eventually(() => actionsOf(acolyte).includes('shutdown'), 'the dismissal')
        ptyOf(f.h, acolyte).exit()
        await dismiss
      }
    } finally { release.open() }
    expect(await reply).toMatchObject(refusal(code))
    expect(ordersOf(run.id)).toEqual([])
    expect(inboxOf(run, acolyte)).toEqual([])
  })
})

describe('cult control: order_all and the pipeline (DM-667)', () => {
  it('sends and records the order inside the run pipeline\'s exclusive step', async () => {
    const steps: string[] = []
    const pipeline = {
      exclusive: async <T>(runId: string, work: () => Promise<T>): Promise<T> => {
        steps.push(`enter ${runId}`)
        const result = await work()
        steps.push(`leave, ${ordersOf(runId).length} order recorded`)
        return result
      }
    }
    const sendOrder: CultCommandDeps['sendOrder'] = async (order) => {
      steps.push('send')
      return f.h.pool.get(order.folder).call('sendCultOrder', order)
    }
    f.dispatch = createCultDispatcher(commandDeps({ pipeline, sendOrder }))
    const { run, magos } = await startRun()
    await summon(magos, { name: 'Acolyte Brass' })
    expect(await data(call(magos, 'cult_order_all', { body: 'Kneel.' }))).toMatchObject({ recipients: ['Acolyte Brass'] })
    expect(steps).toEqual([`enter ${run.id}`, 'send', 'leave, 1 order recorded'])
  })
})

describe('cult control: concluding a run', () => {
  it('stores a chronicle of at most 32 KiB and ends a run with no acolyte at once, keeping its Magos open with its tools closed', async () => {
    const { run, magos } = await startRun()
    const over = 'a'.repeat(MAX_LONG_TEXT_BYTES + 1)
    expect(await call(magos, 'cult_conclude_run', { chronicle: over })).toMatchObject(refusal('invalid_request'))
    expect(await raw(tokenOf(magos), 'cult_conclude_run', { chronicle: over })).toMatchObject(refusal('invalid_request'))
    expect(f.h.cults.getRun(run.id)).toMatchObject({ state: 'running', chronicle: null })

    const chronicle = 'é'.repeat(MAX_LONG_TEXT_BYTES / 2)
    expect(await data(call(magos, 'cult_conclude_run', { chronicle }))).toEqual({ concluding: 'run' })
    expect(f.h.cults.getRun(run.id)).toMatchObject({ state: 'ended', endReason: 'completed', chronicle })
    expect(f.h.host.isRunning(magos.chatId)).toBe(true)
    expect(await call(magos, 'cult_status')).toMatchObject(refusal('unauthorized'))
  })
})

async function planForge() {
  const epic = await f.h.pool.get(f.h.rig.repo).createEpic({ title: 'Target plan' })
  return { epic, ...(await startRun({ archetype: 'plan_forge', targetEpicId: epic.id })) }
}

describe('cult control: a Plan Forge council (c8)', () => {
  it('refuses a real launch failure and leaves the required slot available for a different acolyte', async () => {
    const { magos } = await planForge()
    f.h.host.failNextStart('posix_spawnp failed.')
    const args = { name: 'Acolyte Ward', mission: 'Review.', slotId: 'security' }
    expect(await call(magos, 'cult_summon_acolyte', args)).toMatchObject(refusal('internal_error'))
    const listed = await data(call(magos, 'cult_list_acolytes'))
    expect(listed.acolytes).toMatchObject([{ name: args.name, slotId: args.slotId, state: 'left' }])
    expect(listed.slots).toContainEqual(expect.objectContaining({ slotId: args.slotId, holder: null }))
    expect(await summon(magos, { name: 'Acolyte Gold', slotId: args.slotId })).toMatchObject({ summoned: 'Acolyte Gold' })
  })

  it('rejects unknown and occupied slots, and exposes the six roles and their report states', async () => {
    const { run, magos } = await planForge()
    expect(await call(magos, 'cult_summon_acolyte', { mission: 'Review.' })).toMatchObject(refusal('slot_unknown'))
    expect(await call(magos, 'cult_summon_acolyte', { mission: 'Review.', slotId: 'astrology' })).toMatchObject(refusal('slot_unknown'))
    expect(await summon(magos, { name: 'Acolyte Ward', slotId: 'security' })).toMatchObject({ summoned: 'Acolyte Ward' })
    expect(await call(magos, 'cult_summon_acolyte', { mission: 'Review.', slotId: 'security' })).toMatchObject(refusal('slot_occupied'))

    const listed = await data<{ slots: object[]; missingSlots: string[] }>(call(magos, 'cult_list_acolytes'))
    expect(listed.slots).toEqual(STANDARD_WORKER_TYPES.map((slotId) => ({
      slotId, workerType: slotId, required: true, holder: slotId === 'security' ? 'Acolyte Ward' : null, reported: false
    })))
    expect(listed.missingSlots).toEqual([...STANDARD_WORKER_TYPES])
    const ward = memberNamed(run.id, 'Acolyte Ward')
    expect(await data(call(ward, 'cult_status'))).toMatchObject({ role: 'acolyte', workerType: 'security', slotId: 'security', reported: false })
  })

  it('persists a report under the bound member, then refuses to conclude with typed failures', async () => {
    const { epic, run, magos } = await planForge()
    await summon(magos, { name: 'Acolyte Ward', slotId: 'security' })
    const ward = memberNamed(run.id, 'Acolyte Ward')
    const report = 'Security review: the grant scope holds.'
    expect(await data(call(ward, 'cult_conclude_service', { report }))).toEqual({ concluding: 'service', reportStored: true })
    const seen = await f.h.pool.get(run.workDir).getEpic({ epicId: epic.id })
    expect(f.h.cults.listReports(run.id)).toEqual([expect.objectContaining({
      memberChatId: ward.chatId, slotId: 'security', text: report,
      targetRevision: `saved ${seen.currentRevisionNumber ?? 0}, draft ${seen.draftRevision ?? 0}`
    })])
    await eventually(() => actionsOf(ward).includes('shutdown'), 'the conclusion')
    ptyOf(f.h, ward).exit()

    const listed = await data<{ missingSlots: string[] }>(call(magos, 'cult_list_acolytes'))
    expect(listed.missingSlots).toEqual(STANDARD_WORKER_TYPES.filter((slot) => slot !== 'security'))
    expect(await call(magos, 'cult_conclude_run', { chronicle: 'Done.' })).toMatchObject(refusal('reports_missing'))
    for (const code of ['target_stale', 'plan_invalid'] as const) {
      const council = { governs: () => true, status: async () => null, recordSynthesis: () => fail('invalid_state', 'Unused.'), assertConclusion: async () => fail(code, 'The council refuses.') }
      f.dispatch = createCultDispatcher(commandDeps({ council }))
      expect(await call(magos, 'cult_conclude_run', { chronicle: 'Done.' })).toMatchObject(refusal(code))
    }
    expect(f.h.cults.getRun(run.id)).toMatchObject({ state: 'running', chronicle: null })
  })
})

const JOB = { company: 'Acme', title: 'Engineer', url: 'https://acme.example/j/1', location: 'Remote', remote: 'remote', salaryText: '', source: 'Board', matchRationale: 'Fits.', evidence: 'Posted.' }

async function startHunt() {
  const resume = join(f.h.rig.root, 'resume.md')
  writeFileSync(resume, '# Ten years of brass polishing.')
  const [staged] = await f.h.documents.stage([resume])
  return startRun({ archetype: 'job_hunt', documents: [staged!.stagedId] })
}

async function huntRun() {
  const started = await startHunt()
  await summon(started.magos, { name: 'Acolyte Hunter', slotId: 'job_hunter' })
  await summon(started.magos, { name: 'Acolyte Grump', slotId: 'disgruntled_recruiter' })
  return { ...started, hunter: memberNamed(started.run.id, 'Acolyte Hunter'), recruiter: memberNamed(started.run.id, 'Acolyte Grump') }
}

/** Place a real background mailbox sweep at the head of a cold workspace's queue. */
async function queueSweep(run: CultRunView, magos: Member) {
  const { pool, rig } = f.h
  // Displace the hunt owner and use all three processes recently enough that
  // the sweep cannot evict any of them for 60 s, longer than a pipe deadline.
  const screen = (name: string) => join(rig.root, name)
  for (const name of ['a', 'b', 'c']) mkdirSync(screen(name))
  await pool.get(screen('a')).call('initialized')
  await pool.get(screen('b')).call('initialized')
  await pool.background(screen('c')).call('initialized')
  await pool.get(screen('c')).call('initialized')
  const mail = pool.background(run.workDir).call('listMailboxRoutes', [magos.chatId])
  return async () => {
    await pool.close(screen('c'))
    await mail
  }
}

/** Each native tool invocation has its own CLI workspace, even for calls from the same grant. */
async function magosCommand(run: CultRunView, magos: Member, command: 'getCapabilities' | 'cultStatus' | 'cultListJobs', args: object) {
  const grantToken = tokenOf(magos)
  const workspace = openWorkspace({
    repoRoot: run.workDir, homeDir: f.h.dmHome, clock: createTestClock(runTime(f.clock)()), grantToken,
    transport: 'cli', role: 'reader', label: 'dm CLI',
    desktopClient: createDesktopClient({ env: { DM_DESKTOP_PIPE: f.pipe.address, DM_SESSION_TOKEN: grantToken } })
  })
  try { return await workspace.execute(command, args) }
  finally { workspace.close() }
}

describe('cult control: parallel Job hunt reads (DM-1273)', () => {
  it('answers the first parallel Magos reads while a mailbox sweep waits for a cold workspace', async () => {
    const { run, magos } = await startHunt()
    const finishSweep = await queueSweep(run, magos)

    const timers = new FakeClock()
    const admitted = gate<void>()
    let requests = 0
    await f.pipe.close()
    f.pipe = await createControlPipe({
      authorize(token) {
        if (++requests === 2) admitted.open()
        return f.h.grants.authorizeNaming(token)
      },
      dispatch: f.dispatch, clock: { now: () => timers.now, after: (callback, ms) => timers.after(callback, ms) }
    })
    try {
      await magosCommand(run, magos, 'getCapabilities', {})
      const reads = Promise.allSettled([magosCommand(run, magos, 'cultStatus', {}), magosCommand(run, magos, 'cultListJobs', { state: 'ready' })])
      await admitted.promise
      // The rig's owners use synchronous SQLite; drain their promises before firing the real server deadline.
      await turn()
      timers.advance(NAMING_CONTROL.serverMs)
      expect((await reads).map(result => result.status === 'fulfilled' ? result.value : result.reason)).toMatchObject([
        { role: 'magos', state: 'running', liveAcolytes: 0, jobHunt: { jobCounts: { ready: 0 } } },
        { jobs: [], total: 0, truncated: false }
      ])
    } finally {
      await finishSweep()
    }
  })

  it('returns the verified job but not a candidate alongside the full run counts', async () => {
    const { run, magos, hunter, recruiter } = await huntRun()
    const { jobId } = await data<{ jobId: string }>(call(hunter, 'cult_record_job', JOB))
    await data(call(hunter, 'cult_record_job', { ...JOB, url: 'https://acme.example/j/2' }))
    await data(call(recruiter, 'cult_record_verdict', { jobId, verdict: 'keep', reason: 'Fits.' }))
    await summon(magos, { name: 'Acolyte Tailor', slotId: 'outsourcing_recruiter' })
    await summon(magos, { name: 'Acolyte Checker', slotId: 'fact_checker' })
    writeFileSync(join(run.workDir, 'target.md'), '# Ten years of brass polishing.')
    const { sha256 } = await data<{ sha256: string }>(call(memberNamed(run.id, 'Acolyte Tailor'), 'cult_record_resume', {
      jobId, path: 'target.md', changeSummary: 'Lead with brass.'
    }))
    await data(call(memberNamed(run.id, 'Acolyte Checker'), 'cult_record_fact_check', {
      jobId, resumeSha256: sha256, verdict: 'verified', findings: 'Matches the founding resume.'
    }))
    expect(await Promise.all([call(magos, 'cult_status'), call(magos, 'cult_list_jobs', { state: 'ready' })])).toMatchObject([
      { ok: true, data: { jobHunt: { jobCounts: { ready: 1, candidate: 1 } } } },
      { ok: true, data: { jobs: [{ jobId, state: 'ready', resume: { sha256 } }], total: 1, truncated: false } }
    ])
  })
})

describe('cult control: the Job hunt board through the pipe (DM-1130)', () => {
  it('takes the slot from the bound grant: the recruiter cannot record a job, the hunter can, and the recruiter rejects it for good', async () => {
    const { run, magos, hunter, recruiter } = await huntRun()
    expect(await call(recruiter, 'cult_record_job', JOB)).toMatchObject(refusal('unauthorized'))
    expect(f.h.cults.listJobs(run.id)).toEqual([])
    const { jobId } = await data<{ jobId: string }>(call(hunter, 'cult_record_job', JOB))
    expect(await call(hunter, 'cult_record_job', JOB)).toMatchObject(refusal('job_duplicate'))
    expect(await call(hunter, 'cult_record_verdict', { jobId, verdict: 'keep', reason: 'Mine.' })).toMatchObject(refusal('unauthorized'))
    expect(await data(call(recruiter, 'cult_record_verdict', { jobId, verdict: 'reject', reason: 'Below the floor.' }))).toEqual({ jobId, verdict: 'reject', state: 'rejected' })
    expect(await call(recruiter, 'cult_record_verdict', { jobId, verdict: 'keep', reason: 'On reflection.' })).toMatchObject(refusal('job_rejected'))
    const listed = await data<{ jobs: { state: string }[] }>(call(magos, 'cult_list_jobs'))
    expect(listed.jobs.map((job) => job.state)).toEqual(['rejected'])
    expect(f.supervisor.snapshot(run.id).jobCounts).toMatchObject({ rejected: 1, candidate: 0 })
  })

  it('refuses the board outside a Job hunt run with invalid_state', async () => {
    const { magos } = await startRun()
    expect(await call(magos, 'cult_list_jobs')).toMatchObject(refusal('invalid_state'))
  })

  it('dispatches a Job hunt conclusion to its council: jobs_unsettled with the job, then shutting_down once it is settled (DM-1132)', async () => {
    const { run, magos, hunter, recruiter } = await huntRun()
    await summon(magos, { name: 'Acolyte Tailor', slotId: 'outsourcing_recruiter' })
    const tailor = memberNamed(run.id, 'Acolyte Tailor')
    for (const member of [hunter, recruiter, tailor])
      f.h.cults.submitReport(run.id, { memberChatId: member.chatId, slotId: member.slotId, runWorkerTypeId: null, text: 'Reported.', targetRevision: null })
    const { jobId } = await data<{ jobId: string }>(call(hunter, 'cult_record_job', JOB))
    expect(await call(magos, 'cult_conclude_run', { chronicle: 'Done.' })).toMatchObject({
      ok: false, error: { code: 'jobs_unsettled', details: { unsettledJobs: [{ jobId, state: 'candidate' }] } }
    })
    expect(await data(call(magos, 'cult_status'))).toMatchObject({ planForge: null, jobHunt: { missingFixed: [], jobCounts: { candidate: 1 } } })
    await data(call(recruiter, 'cult_record_verdict', { jobId, verdict: 'reject', reason: 'Below the floor.' }))
    expect(await data(call(magos, 'cult_conclude_run', { chronicle: 'None found.' }))).toEqual({ concluding: 'run' })
    expect(f.h.cults.getRun(run.id)).toMatchObject({ state: 'shutting_down', chronicle: 'None found.' })
  })
})
