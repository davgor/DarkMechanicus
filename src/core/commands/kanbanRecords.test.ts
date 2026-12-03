/**
 * Kanban cards in both storage modes, end to end through workspaces on scratch folders: in `repo` mode every card
 * travels as `kanban/<cardId>/card.json` plus one immutable event file per transition, and a clone rebuilds the same
 * board from them; in `db` mode the repository folder gains nothing.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { SubmitKanbanCardInput } from '../../shared/domain/api'
import type { KanbanPacket } from '../../shared/domain/kanban'
import { createHarness, type Harness, TEST_STORAGE } from '../../test/workspaceHarness'
import { bindForge, FORGE_POINTER, withForgeTransfer } from '../repo/forgeBinding'
import type { FsAdapter } from '../repo/types'
import { kanbanCardRecord, kanbanEventRecord, parseRecord } from '../repo/portable'
import { dbProjectDir } from '../repo/storageMode'
import {
  approveKanbanCard,
  claimKanbanCard,
  heartbeatKanbanCard,
  kickBackKanbanCard,
  playKanbanCard,
  submitKanbanCard
} from '../services/kanban/attempts'
import { createKanbanCard, updateKanbanCard } from '../services/kanban/cards'
import type { Workspace } from '../workspace'

let harness: Harness

beforeEach(() => {
  harness = createHarness()
})

afterEach(() => {
  harness.cleanup()
})

interface Sessions {
  desktop: Workspace
  orchestrator: Workspace
}

async function sessions(mode: 'repo' | 'db'): Promise<Sessions> {
  const desktop = harness.open('desktop', { mode })
  await desktop.initializeRepository({ name: 'kanban-records', keyPrefix: 'KR' })
  return { desktop, orchestrator: harness.open('orchestrator') }
}

function tokenOf(packet: KanbanPacket): string {
  if (packet.claimToken === null) {
    throw new Error('The claim returned no token.')
  }
  return packet.claimToken
}

/** The worker pastes the claim token into its report, as agents do; the stored report masks it. */
function reportOf(packet: KanbanPacket, summary: string): SubmitKanbanCardInput {
  const token = tokenOf(packet)
  return {
    attemptId: packet.attemptId,
    claimToken: token,
    outputs: { summary: `${summary} (claimed with ${token})`, commits: ['0123abc'] },
    evidence: { checks: [{ name: 'lint', status: 'passed', detail: `token ${token}` }], notes: token }
  }
}

/** Create, Play, claim, submit and approve: returns the card id and the claim token. */
async function cardToDone(s: Sessions): Promise<{ cardId: string; token: string }> {
  const card = await s.desktop.createKanbanCard({ title: 'Fix the flaky upload test', acceptanceCriteria: ['It passes'] })
  await s.desktop.playKanbanCard({ cardId: card.id })
  const packet = await s.orchestrator.claimKanbanCard({ cardId: card.id })
  await s.orchestrator.submitKanbanCard(reportOf(packet, 'Made the upload test wait for the server.'))
  await s.desktop.approveKanbanCard({ cardId: card.id })
  return { cardId: card.id, token: tokenOf(packet) }
}

/** Every file under `dir`, recursively, relative to it. */
function filesUnder(dir: string, prefix = ''): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((entry) => {
      const path = join(dir, entry)
      const shown = `${prefix}${entry}`
      return statSync(path).isDirectory() ? filesUnder(path, `${shown}/`) : [shown]
    })
}

function recordsDir(root = harness.root): string {
  return join(root, '.darkmechanicus')
}

describe('Kanban records in repo mode', () => {
  it('writes card.json and one event file per transition, and no file holds the claim secret', async () => {
    const s = await sessions('repo')
    const { cardId, token } = await cardToDone(s)
    const cardDir = join(recordsDir(), 'kanban', cardId)
    const card = parseRecord(kanbanCardRecord, readFileSync(join(cardDir, 'card.json'), 'utf8'), 'card.json')
    expect(card).toMatchObject({ format: 'darkmechanicus.kanban-card', formatVersion: 1, id: cardId, key: 'KR-1', generation: 1 })
    const eventFiles = readdirSync(join(cardDir, 'events')).sort()
    const kinds = eventFiles.map((name) => {
      const event = parseRecord(kanbanEventRecord, readFileSync(join(cardDir, 'events', name), 'utf8'), name)
      expect([event.format, event.cardId, `${event.id}.json`]).toEqual(['darkmechanicus.kanban-event', cardId, name])
      return event.kind
    })
    expect(kinds).toEqual(['created', 'played', 'claimed', 'submitted', 'approved'])
    const secret = token.slice(token.indexOf('.') + 1)
    const tracked = filesUnder(recordsDir()).filter((path) => !path.startsWith('local/'))
    expect(tracked.filter((path) => path.startsWith('kanban/'))).toHaveLength(6)
    for (const path of tracked) {
      const text = readFileSync(join(recordsDir(), path), 'utf8')
      expect([path, text.includes(secret)]).toEqual([path, false])
    }
    expect((await s.desktop.getStorageStatus()).outbox).toEqual({ pending: 0, failed: 0, lastError: null })
  })
})

describe('Kanban cards in db mode', () => {
  it('writes nothing under the repository, and the board still lists the card in Done', async () => {
    const s = await sessions('db')
    const { cardId } = await cardToDone(s)
    expect(readdirSync(harness.root)).toEqual([])
    const projectDir = dbProjectDir(harness.root, harness.homeDir)
    expect(existsSync(join(projectDir, 'kanban'))).toBe(false)
    expect(filesUnder(projectDir).filter((path) => !path.startsWith('local/'))).toEqual(['project.json'])
    const board = await s.desktop.listKanbanCards({})
    expect([board.lanes.done.map((card) => card.id), board.doneTotal]).toEqual([[cardId], 1])
    expect(board.lanes.done[0]?.summary?.outcome).toMatch(/^Made the upload test wait for the server\./)
    expect((await s.desktop.getStorageStatus()).outbox).toEqual({ pending: 0, failed: 0, lastError: null })
  })
})

/**
 * A card edited, kicked back once and approved, and a second card claimed and still open: the full history staged
 * through the services and exported in one flush, so the records hold the same files the per-command flushes write.
 */
async function richBoard(s: Sessions): Promise<{ done: string; open: KanbanPacket }> {
  const desktop = s.desktop.ctx()
  const orchestrator = s.orchestrator.ctx()
  const card = createKanbanCard(desktop, { title: 'Ship the export', body: 'Write it.', priority: 'high' })
  updateKanbanCard(desktop, { cardId: card.id, expectedRevision: 1, body: 'Write it carefully.' })
  playKanbanCard(desktop, { cardId: card.id })
  const first = claimKanbanCard(orchestrator, { cardId: card.id, leaseSeconds: 600 })
  harness.clock.advanceSeconds(30)
  heartbeatKanbanCard(orchestrator, { attemptId: first.attemptId, claimToken: tokenOf(first) })
  submitKanbanCard(orchestrator, reportOf(first, 'First try.'))
  kickBackKanbanCard(desktop, { cardId: card.id, comment: 'Cover the empty export too.' })
  harness.clock.advanceSeconds(30)
  const second = claimKanbanCard(orchestrator, { cardId: card.id })
  submitKanbanCard(orchestrator, reportOf(second, 'Covered the empty export.'))
  harness.clock.advanceSeconds(30)
  approveKanbanCard(desktop, { cardId: card.id })
  const other = createKanbanCard(desktop, { title: 'Still running' })
  playKanbanCard(desktop, { cardId: other.id })
  const open = claimKanbanCard(orchestrator, { cardId: other.id })
  expect(await s.desktop.flushPortableState()).toMatchObject({ failed: 0, errors: [] })
  return { done: card.id, open }
}

describe('importing Kanban records into a fresh database', () => {
  it('rebuilds the same board and the same cards from the records', async () => {
    const s = await sessions('repo')
    const { done, open } = await richBoard(s)
    const cloneRoot = harness.cloneTracked()
    expect(existsSync(join(recordsDir(cloneRoot), 'local'))).toBe(false)
    const clone = harness.open('desktop', { root: cloneRoot })
    expect(await clone.listKanbanCards({})).toEqual(await s.desktop.listKanbanCards({}))
    for (const cardId of [done, open.cardId]) {
      expect(await clone.getKanbanCard({ cardId })).toEqual(await s.desktop.getKanbanCard({ cardId }))
    }
    const reconciled = await clone.reconcileRepository()
    expect([reconciled.imported, reconciled.rejected, reconciled.kanbanConflicts]).toEqual([[], [], []])
  })

  it('round-trips messages without changing the card state', async () => {
    const s = await sessions('repo')
    const { cardId } = await cardToDone(s)
    const before = await s.desktop.getKanbanCard({ cardId })
    await s.desktop.addKanbanMessage({ cardId, body: 'Can this ship?' })
    harness.clock.advanceSeconds(1)
    await harness.open('worker').addKanbanMessage({ cardId, body: 'Yes, the checks passed.' })

    expect(await s.desktop.getKanbanCard({ cardId })).toEqual(before)
    const messages = await s.desktop.listKanbanMessages({ cardId })
    const clone = harness.open('desktop', { root: harness.cloneTracked() })
    expect(await clone.listKanbanMessages({ cardId })).toEqual(messages)
    expect(await clone.getKanbanCard({ cardId })).toEqual(before)
  })

  it('keeps an open attempt from another computer, which this computer refuses to report on', async () => {
    const s = await sessions('repo')
    const { open } = await richBoard(s)
    const cloneRoot = harness.cloneTracked()
    const cloneAgent = harness.open('orchestrator', { root: cloneRoot })
    const original = await s.desktop.getKanbanCard({ cardId: open.cardId })
    const imported = await cloneAgent.getKanbanCard({ cardId: open.cardId })
    const machineFile = readFileSync(join(recordsDir(cloneRoot), 'local', 'machine.json'), 'utf8')
    const cloneMachine = z.object({ machineId: z.string() }).parse(JSON.parse(machineFile)).machineId
    expect(imported.attempts[0]?.machineId).toBe(original.attempts[0]?.machineId)
    expect(imported.attempts[0]?.machineId).not.toBe(cloneMachine)
    expect(imported.openAttempt).toEqual({ number: 1, state: 'claimed' })
    const report = { attemptId: open.attemptId, claimToken: tokenOf(open) }
    await expect(cloneAgent.heartbeatKanbanCard(report)).rejects.toMatchObject({ code: 'card_not_owned' })
    await expect(cloneAgent.failKanbanCard({ ...report, reason: 'Not mine' })).rejects.toMatchObject({ code: 'card_not_owned' })
    await expect(cloneAgent.failKanbanCard({ attemptId: open.attemptId, reason: 'Not my lost token' })).rejects.toMatchObject({
      code: 'card_not_owned'
    })
    // The computer that claimed it still reports on it.
    expect((await s.orchestrator.heartbeatKanbanCard(report)).state).toBe('running')
  })
})

/** `base`, counting every adapter call while `counting.on` is set. */
function countingFs(counting: { on: boolean; calls: number }): FsAdapter {
  const base = TEST_STORAGE.fs as FsAdapter
  return new Proxy(base, {
    get(target, name, receiver) {
      const member: unknown = Reflect.get(target, name, receiver)
      if (typeof member !== 'function') return member
      return (...args: unknown[]) => {
        if (counting.on) counting.calls += 1
        return Reflect.apply(member, target, args)
      }
    }
  })
}

/** One digest over every tracked record file (path and exact bytes), in path order. */
function recordsDigest(): string {
  const hash = createHash('sha256')
  for (const path of filesUnder(recordsDir()).filter((file) => !file.startsWith('local/'))) {
    hash.update(`${path}\0`).update(readFileSync(join(recordsDir(), path))).update('\0')
  }
  return hash.digest('hex')
}

/**
 * Measured on the Sprint 2 base (4338b9f3, before DM-1185) with this very sequence: 3,697 adapter calls, writing records
 * whose digest is `RICH_BOARD_RECORDS`. The bound is half of that baseline, and the records must stay byte-identical.
 */
const BASELINE_ADAPTER_CALLS = 3_697
const RICH_BOARD_RECORDS = '1cd958cb8a7ee6bac2a5ceced470af45b447fd5e856be1e5c5e84c52a959d6b0'

describe('the per-command portable flush', () => {
  it('runs the 13-command rich board through the workspace commands with at most half the adapter calls of the baseline', async () => {
    const counting = { on: false, calls: 0 }
    const fs = countingFs(counting)
    const desktop = harness.open('desktop', { mode: 'repo', fs })
    await desktop.initializeRepository({ name: 'kanban-records', keyPrefix: 'KR' })
    const orchestrator = harness.open('orchestrator', { fs })
    counting.on = true
    const card = await desktop.createKanbanCard({ title: 'Ship the export', body: 'Write it.', priority: 'high' })
    await desktop.updateKanbanCard({ cardId: card.id, expectedRevision: 1, body: 'Write it carefully.' })
    await desktop.playKanbanCard({ cardId: card.id })
    const first = await orchestrator.claimKanbanCard({ cardId: card.id, leaseSeconds: 600 })
    harness.clock.advanceSeconds(30)
    await orchestrator.heartbeatKanbanCard({ attemptId: first.attemptId, claimToken: tokenOf(first) })
    await orchestrator.submitKanbanCard(reportOf(first, 'First try.'))
    await desktop.kickBackKanbanCard({ cardId: card.id, comment: 'Cover the empty export too.' })
    harness.clock.advanceSeconds(30)
    const second = await orchestrator.claimKanbanCard({ cardId: card.id })
    await orchestrator.submitKanbanCard(reportOf(second, 'Covered the empty export.'))
    harness.clock.advanceSeconds(30)
    await desktop.approveKanbanCard({ cardId: card.id })
    const other = await desktop.createKanbanCard({ title: 'Still running' })
    await desktop.playKanbanCard({ cardId: other.id })
    await orchestrator.claimKanbanCard({ cardId: other.id })
    counting.on = false
    expect((await desktop.getStorageStatus()).outbox).toEqual({ pending: 0, failed: 0, lastError: null })
    expect(recordsDigest()).toBe(RICH_BOARD_RECORDS)
    expect(counting.calls).toBeLessThanOrEqual(Math.floor(BASELINE_ADAPTER_CALLS / 2))
  })
})

/** Every tracked record file with its exact text. */
function trackedRecords(): Map<string, string> {
  const tracked = filesUnder(recordsDir()).filter((path) => !path.startsWith('local/'))
  return new Map(tracked.map((path) => [path, readFileSync(join(recordsDir(), path), 'utf8')]))
}

/** How a store changes between two commands, and the existing refusal each meets. */
const STORE_CHANGES: [string, () => Promise<void>, string][] = [
  [
    'moved (a Forge World conversion of it is pending)',
    async () => {
      const member = join(harness.homeDir, 'World', 'Project')
      await expect(withForgeTransfer(harness.homeDir, harness.root, member, async (_phase, advance) => {
        advance(1)
        throw new Error('interrupted')
      })).rejects.toThrow('interrupted')
    },
    'Forge World conversion is pending'
  ],
  [
    'replaced by a link (its Forge pointer is a symbolic link or junction)',
    async () => {
      const elsewhere = join(harness.homeDir, 'elsewhere')
      mkdirSync(elsewhere)
      symlinkSync(elsewhere, join(harness.root, FORGE_POINTER), 'junction')
    },
    'retrieve its Forge World'
  ],
  [
    'replaced (another Forge binding took its place)',
    async () => {
      const member = join(harness.homeDir, 'World', 'Project')
      mkdirSync(member, { recursive: true })
      bindForge(harness.homeDir, harness.root, { member, note: 'Forge World: elsewhere' })
    },
    'Ticket storage changed'
  ],
  [
    'retired (it moved to a Forge World)',
    async () => {
      writeFileSync(join(recordsDir(), 'local', 'forge-retired.json'), JSON.stringify({ member: join(harness.homeDir, 'World') }))
    },
    'This ticket store moved to a Forge World'
  ]
]

describe('a store changed between two commands', () => {
  it.each(STORE_CHANGES)('refuses the next command when it was %s, before any record is written', async (_label, change, message) => {
    const desktop = harness.open('desktop', { mode: 'repo' })
    await desktop.initializeRepository({ name: 'kanban-records', keyPrefix: 'KR' })
    const card = await desktop.createKanbanCard({ title: 'Ship the export' })
    const before = trackedRecords()
    await change()
    await expect(desktop.updateKanbanCard({ cardId: card.id, expectedRevision: 1, body: 'Edited after the change.' })).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining(message)
    })
    expect(trackedRecords()).toEqual(before)
  })

  it('refuses to flush the next command through a records folder replaced by a link, writing nothing through it', async () => {
    const desktop = harness.open('desktop', { mode: 'repo' })
    await desktop.initializeRepository({ name: 'kanban-records', keyPrefix: 'KR' })
    const card = await desktop.createKanbanCard({ title: 'Ship the export' })
    const outside = join(harness.homeDir, 'outside')
    renameSync(join(recordsDir(), 'kanban'), outside)
    symlinkSync(outside, join(recordsDir(), 'kanban'), 'junction')
    const before = filesUnder(outside).map((path) => [path, readFileSync(join(outside, path), 'utf8')])
    await desktop.updateKanbanCard({ cardId: card.id, expectedRevision: 1, body: 'Edited after the change.' })
    expect((await desktop.getStorageStatus()).outbox.lastError).toContain('symbolic links and junctions are not allowed')
    expect(filesUnder(outside).map((path) => [path, readFileSync(join(outside, path), 'utf8')])).toEqual(before)
  })
})
