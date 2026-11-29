import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baselineDeliveryPolicy } from '../../shared/domain/standardsPrompts'
import type { KanbanPacket } from '../../shared/domain/kanban'
import type { PushedContext } from '../../shared/domain/knowledge'
import { createHarness, type Harness } from '../../test/workspaceHarness'
import { openDatabase } from '../db/database'
import { LIMITS } from '../schemas'
import type { Workspace } from '../workspace'

async function failureOf(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise
  } catch (error: unknown) {
    const { code, message } = error as { code: string; message: string }
    return { code, message }
  }
  return { code: 'ok', message: '' }
}

let harness: Harness
let desktop: Workspace

beforeEach(async () => {
  harness = createHarness()
  desktop = harness.open('desktop')
  await desktop.initializeRepository({ name: 'kanban-repo', keyPrefix: 'KB' })
})

afterEach(() => {
  harness.cleanup()
})

describe('Kanban card read contention', () => {
  it('reads the committed card and board while a second connection owns the writer lock', async () => {
    const card = await desktop.createKanbanCard({ title: 'Committed title' })
    const reader = harness.open('reader')
    reader.ctx().db.exec('PRAGMA busy_timeout = 0')
    const writer = openDatabase(reader.ctx().db.path)
    try {
      writer.exec('BEGIN IMMEDIATE')
      writer.run('UPDATE kanban_cards SET title = ? WHERE id = ?', 'Concurrent title', card.id)
      expect(await reader.getKanbanCard({ cardId: card.id })).toMatchObject({ title: 'Committed title' })
      expect((await reader.listKanbanCards({})).lanes.backlog).toEqual([expect.objectContaining({ id: card.id, title: 'Committed title' })])
      writer.exec('COMMIT')
      expect(await reader.getKanbanCard({ cardId: card.id })).toMatchObject({ title: 'Concurrent title' })
    } finally {
      writer.close()
    }
  })
})

describe('kanban card commands', () => {
  it('creates, edits, lists and reads a card across sessions', async () => {
    const planner = harness.open('planner')
    const card = await planner.createKanbanCard({
      title: 'Isolated fix',
      body: 'Only this.',
      acceptanceCriteria: ['It is fixed'],
      priority: 'high'
    })
    expect(card).toMatchObject({
      key: 'KB-1',
      lane: 'backlog',
      revision: 1,
      createdBy: { role: 'planner', label: 'planner session' },
      acceptanceCriteria: [{ id: 'c1', text: 'It is fixed' }]
    })

    const edited = await desktop.updateKanbanCard({ cardId: card.id, expectedRevision: 1, body: 'Only this, carefully.' })
    expect([edited.body, edited.revision]).toEqual(['Only this, carefully.', 2])

    const reader = harness.open('reader')
    expect(await desktop.getKanbanOpenCount()).toBe(1)
    expect(await reader.getEventHead()).toBeGreaterThan(0)
    const board = await reader.listKanbanCards({})
    expect(board.lanes.backlog).toEqual([
      {
        id: card.id,
        key: 'KB-1',
        title: 'Isolated fix',
        lane: 'backlog',
        priority: 'high',
        updatedAt: edited.updatedAt,
        playPending: false,
        openAttempt: null,
        kickBackCount: 0,
        summary: null
      }
    ])
    expect(await reader.getKanbanCard({ cardId: card.id })).toEqual(edited)
  })

  it('refuses card writes to reader and worker sessions', async () => {
    for (const role of ['reader', 'worker'] as const) {
      const session = harness.open(role)
      expect((await failureOf(session.createKanbanCard({ title: 'Not allowed' }))).code).toBe('unauthorized')
    }
    expect((await desktop.listKanbanCards({})).lanes.backlog).toEqual([])
  })
})

describe('Kanban card messages', () => {
  it('records desktop and worker authors, lists oldest first and replays idempotently', async () => {
    const card = await desktop.createKanbanCard({ title: 'Discuss this card' })
    const first = await desktop.addKanbanMessage({ cardId: card.id, body: 'Person question', idempotencyKey: 'person-1' })
    harness.clock.advanceSeconds(1)
    const worker = harness.open('worker')
    const second = await worker.addKanbanMessage({ cardId: card.id, body: 'Agent answer', idempotencyKey: 'agent-1' })
    const replay = await worker.addKanbanMessage({ cardId: card.id, body: 'Agent answer', idempotencyKey: 'agent-1' })

    expect(replay).toEqual(second)
    expect(await desktop.listKanbanMessages({ cardId: card.id })).toEqual([
      expect.objectContaining({ id: first.id, body: 'Person question', authorRole: 'desktop', authorLabel: 'desktop session' }),
      expect.objectContaining({ id: second.id, body: 'Agent answer', authorRole: 'worker', authorLabel: 'worker session' })
    ])
  })

  it('refuses a session without comment.write and leaves the thread unchanged', async () => {
    const card = await desktop.createKanbanCard({ title: 'Protected thread' })
    const reader = harness.open('reader')
    expect((await failureOf(reader.addKanbanMessage({ cardId: card.id, body: 'Not allowed' }))).code).toBe('unauthorized')
    expect(await reader.listKanbanMessages({ cardId: card.id })).toEqual([])
  })
})

describe('kanban card command input', () => {
  it('takes no lane, key or author from the input', async () => {
    const raw = desktop.createKanbanCard as (input: unknown) => Promise<unknown>
    for (const extra of [{ lane: 'done' }, { key: 'DM-99' }, { createdBy: { role: 'desktop', label: 'Ada' } }]) {
      const failure = await failureOf(raw({ title: 'Forged', ...extra }))
      expect(failure.code).toBe('invalid_input')
      expect(failure.message).toContain(Object.keys(extra)[0])
    }
    expect((await desktop.listKanbanCards({})).lanes.backlog).toEqual([])
  })

  it('requires a title and an expectedRevision, and bounds doneLimit to 1..100', async () => {
    const raw = (name: 'createKanbanCard' | 'updateKanbanCard' | 'listKanbanCards') =>
      desktop[name] as (input: unknown) => Promise<unknown>
    expect((await failureOf(raw('createKanbanCard')({ title: '' }))).code).toBe('invalid_input')
    expect((await failureOf(raw('createKanbanCard')({ title: 'x', priority: 'urgent' }))).code).toBe('invalid_input')
    const card = await desktop.createKanbanCard({ title: 'Bounded' })
    expect((await failureOf(raw('updateKanbanCard')({ cardId: card.id, title: 'No revision' }))).code).toBe('invalid_input')
    expect((await failureOf(raw('updateKanbanCard')({ cardId: 'KB-1', expectedRevision: 1 }))).code).toBe('invalid_input')
    expect((await failureOf(raw('listKanbanCards')({ doneLimit: 101 }))).code).toBe('invalid_input')
    expect((await failureOf(raw('listKanbanCards')({ doneLimit: 0 }))).code).toBe('invalid_input')
    expect((await desktop.listKanbanCards({ doneLimit: 100 })).lanes.backlog.map((item) => item.id)).toEqual([card.id])
  })
})

/** A card the person created and pressed Play on, claimed by an orchestrator session. */
async function claimed(leaseSeconds?: number): Promise<{ packet: KanbanPacket & PushedContext; claimToken: string }> {
  const card = await desktop.createKanbanCard({ title: 'Isolated fix', acceptanceCriteria: ['It is fixed'] })
  await desktop.playKanbanCard({ cardId: card.id })
  const packet = await harness
    .open('orchestrator')
    .claimKanbanCard(leaseSeconds === undefined ? { cardId: card.id } : { cardId: card.id, leaseSeconds })
  if (packet.claimToken === null) {
    throw new Error('A first claim returns its token.')
  }
  return { packet, claimToken: packet.claimToken }
}

describe('gamedev guidance on a Kanban card claim', () => {
  it.each(['active', 'off', 'non-game', 'unknown pack root'] as const)('handles %s', async (scenario) => {
    const packRoot = join(harness.homeDir, 'gamedev-skills')
    if (scenario !== 'non-game') {
      writeFileSync(join(harness.root, 'project.godot'), 'config/features=PackedStringArray("4.7", "Forward Plus")\n')
    }
    if (scenario === 'off') await desktop.setGamedevSkills({ setting: 'off' })
    const card = await desktop.createKanbanCard({ title: 'Scoped card' })
    await desktop.playKanbanCard({ cardId: card.id })
    const agent = harness.open('orchestrator', scenario === 'unknown pack root' ? {} : { gamedevPackRoot: packRoot })
    const packet = await agent.claimKanbanCard({ cardId: card.id })

    if (scenario === 'active') {
      expect(packet.gamedev?.instructions).toContain('Godot 4.7')
      expect(packet.gamedev?.instructions).toContain('Official agent surface: godot CLI')
      expect(packet.gamedev?.instructions).toContain(join(packRoot, 'router', 'SKILL.md'))
    } else {
      expect(packet).not.toHaveProperty('gamedev')
    }
  })
})

describe('gamedev guidance on folder-wide Kanban claims', () => {
  it('carries only active registered children on folder-wide claims and omits guidance when all present children are Off', async () => {
    const root = join(harness.root, 'collection')
    const packRoot = join(harness.homeDir, 'gamedev-skills')
    for (const repo of ['unity-game', 'godot-game', 'disabled-game', 'missing-game']) {
      mkdirSync(join(root, repo, '.git'), { recursive: true })
    }
    mkdirSync(join(root, 'unity-game', 'Assets'))
    mkdirSync(join(root, 'unity-game', 'ProjectSettings'))
    writeFileSync(join(root, 'unity-game', 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.2f1\n')
    const putGodot = (repo: string, version: string): void => {
      writeFileSync(join(root, repo, 'project.godot'), `config/features=PackedStringArray("${version}", "Forward Plus")\n`)
    }
    putGodot('godot-game', '4.7')
    putGodot('disabled-game', '4.6')

    const folder = harness.open('desktop', { root })
    await folder.initializeRepository({ layout: 'multi_repo' })
    await folder.setGamedevSkills({ setting: 'off', repo: 'disabled-game' })
    await folder.setGamedevSkills({ setting: 'on', repo: 'missing-game' })
    rmSync(join(root, 'missing-game'), { recursive: true })
    const agent = harness.open('orchestrator', { root, gamedevPackRoot: packRoot })
    await agent.rescanRepositories()
    mkdirSync(join(root, 'unregistered-game', '.git'), { recursive: true })
    putGodot('unregistered-game', '4.5')

    const claim = async (title: string): Promise<KanbanPacket> => {
      const card = await folder.createKanbanCard({ title })
      await folder.playKanbanCard({ cardId: card.id })
      return agent.claimKanbanCard({ cardId: card.id })
    }
    const mixed = await claim('Mixed folder')
    expect(mixed.gamedev?.instructions).toContain('Repository `unity-game`: `Unity 6000.3.2f1`')
    expect(mixed.gamedev?.instructions).toContain('Official agent surface: Unity CLI')
    expect(mixed.gamedev?.instructions).toContain('Repository `godot-game`: `Godot 4.7`')
    expect(mixed.gamedev?.instructions).toContain('Official agent surface: godot CLI')
    expect(mixed.gamedev?.instructions).toContain(join(packRoot, 'router', 'SKILL.md'))
    expect(mixed.gamedev?.instructions).not.toMatch(/disabled-game|missing-game|unregistered-game|Godot 4\.[56]/)

    await folder.setGamedevSkills({ setting: 'off', repo: 'unity-game' })
    await folder.setGamedevSkills({ setting: 'off', repo: 'godot-game' })
    expect(await claim('All Off folder')).not.toHaveProperty('gamedev')
  })
})

describe('kanban card lifecycle commands', () => {
  it('requires the submitted merge to be reachable on origin/main before human review', async () => {
    await desktop.setDeliveryStandards({ expectedRevision: 0, policy: baselineDeliveryPolicy })
    const { packet, claimToken } = await claimed()
    const commit = '1'.repeat(40)
    const worker = harness.open('worker', { git: { ...harness.git,
      isAncestor: async (left, right) => left === commit && right === 'refs/remotes/origin/main' } })
    const merge = { branch: 'main', commit, pullRequest: 'https://example.org/pr/1', checksUrl: 'https://example.org/checks/1' }
    const submit = (branch: string, revision: string) => worker.submitKanbanCard({
      attemptId: packet.attemptId, claimToken, outputs: { summary: 'Merged on main', commits: [revision] },
      evidence: { merge: { ...merge, branch, commit: revision }, checks: [{ name: 'Acceptance', status: 'passed', detail: 'Verified' }] }
    })
    await expect(submit('feature', commit)).rejects.toThrow('origin/main')
    await expect(submit('main', '2'.repeat(40))).rejects.toThrow('origin/main')
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).lane).toBe('in_progress')
    await submit('main', commit)
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).lane).toBe('ready_for_review')
  })

  it('carries a card across sessions: the person plays and approves, the orchestrator claims, the worker reports', async () => {
    const { packet, claimToken } = await claimed()
    expect(packet).toMatchObject({ key: 'KB-1', card: { title: 'Isolated fix' }, reviewComments: [] })

    const worker = harness.open('worker')
    const running = await worker.heartbeatKanbanCard({ attemptId: packet.attemptId, claimToken, progressNote: 'Editing the fix' })
    expect([running.state, running.progressNote]).toEqual(['running', 'Editing the fix'])
    // As an agent sends it, leaving out what the schema defaults.
    const submit = worker.submitKanbanCard as (input: unknown) => Promise<unknown>
    await submit({
      attemptId: packet.attemptId,
      claimToken,
      outputs: { summary: 'Fixed the isolated bug.', commits: ['0123abc'] },
      evidence: { checks: [{ name: 'lint', status: 'passed' }], criteria: [{ criterionId: 'c1', met: true }] }
    })
    const review = await desktop.getKanbanCard({ cardId: packet.cardId })
    expect(review.lane).toBe('ready_for_review')
    expect(review.attempts[0]?.evidence).toEqual({
      checks: [{ name: 'lint', status: 'passed', detail: '' }],
      criteria: [{ criterionId: 'c1', met: true, note: '' }],
      notes: ''
    })

    await desktop.approveKanbanCard({ cardId: packet.cardId })
    const board = await harness.open('reader').listKanbanCards({})
    expect(board.lanes.done.map((card) => [card.key, card.summary?.outcome, card.summary?.commits])).toEqual([
      ['KB-1', 'Fixed the isolated bug.', ['0123abc']]
    ])
  })
})

describe('kanban learning submissions', () => {

  it('refuses a learning submission for an attempt that does not exist as not_found, without reading Git', async () => {
    const attemptId = 'ka_00000000000000000000000099'
    const worker = harness.open('worker', { git: { ...harness.git, isAncestor: async () => { throw new Error('Git was read.') } } })
    const failure = await failureOf(worker.submitKanbanCard({
      attemptId, claimToken: `${attemptId}.secret`, outputs: { summary: 'Learnings' }, learning: { dispositions: [], drafts: [], manifests: [] }
    }))
    expect(failure).toEqual({ code: 'not_found', message: `Kanban attempt ${attemptId} does not exist.` })
  })
})

describe('kanban progress alarms', () => {

  it('keeps a productive DM-820-style worker on its original card and claim beyond ten minutes', async () => {
    const { packet, claimToken } = await claimed()
    const watchdog = packet.context?.facts.find((fact) => fact.id === 'orchestrator.time-box')
    expect(watchdog?.body).toMatch(/productive.*continue.*same.*claim/i)
    const worker = harness.open('worker')
    const orchestrator = harness.open('orchestrator')
    for (const progressNote of [
      '5-minute check: consumer regressions RED then GREEN; implementing delivery; next targeted tests; no blockers.',
      '10-minute alarm: 48 targeted tests pass; finishing criteria; next full verification; no blockers.',
      'Subsequent alarm: authorized long-running verification still progressing; next check result; no blockers.'
    ]) {
      harness.clock.advanceSeconds(300)
      await worker.heartbeatKanbanCard({ attemptId: packet.attemptId, claimToken, progressNote })
      const inspected = await orchestrator.getKanbanCard({ cardId: packet.cardId })
      expect(inspected.lane).toBe('in_progress')
      expect(inspected.attempts).toHaveLength(1)
      expect(inspected.attempts[0]).toMatchObject({ id: packet.attemptId, state: 'running', progressNote })
    }
    await orchestrator.submitKanbanCard({
      attemptId: packet.attemptId, claimToken, outputs: { summary: 'Original scope and verification completed.' }
    })
    const reviewed = await desktop.getKanbanCard({ cardId: packet.cardId })
    expect(reviewed.lane).toBe('ready_for_review')
    expect(reviewed.attempts.map((attempt) => [attempt.id, attempt.state])).toEqual([[packet.attemptId, 'submitted']])
    expect(await desktop.listEpics()).toEqual([])
  })
})

describe('kanban card kick-back commands', () => {

  it('kicks a card back to the same orchestrator, whose next claim lists the comment', async () => {
    const { packet, claimToken } = await claimed()
    const orchestrator = harness.open('orchestrator')
    await orchestrator.submitKanbanCard({ attemptId: packet.attemptId, claimToken, outputs: { summary: 'First try.' } })
    const kicked = await desktop.kickBackKanbanCard({ cardId: packet.cardId, comment: 'Handle the empty input.' })
    expect([kicked.lane, kicked.playPending, kicked.kickBackCount]).toEqual(['in_progress', true, 1])
    expect((await orchestrator.claimKanbanCard({ cardId: packet.cardId })).reviewComments).toEqual(['Handle the empty input.'])
  })
})

describe('lost Kanban claim response recovery', () => {
  it('replays the claim without its secret, releases it and reclaims without another Play', async () => {
    const orchestrator = harness.open('orchestrator')
    const card = await desktop.createKanbanCard({ title: 'Recover a lost response' })
    await desktop.playKanbanCard({ cardId: card.id })
    const request = { cardId: card.id, idempotencyKey: 'lost-claim' }
    const first = await orchestrator.claimKanbanCard(request)
    const replay = await orchestrator.claimKanbanCard(request)
    expect(replay).toEqual({ ...first, claimToken: null })
    expect((await desktop.getKanbanCard({ cardId: card.id })).attempts).toHaveLength(1)

    const release = orchestrator.failKanbanCard
    const failure = { attemptId: replay.attemptId, reason: 'Claim response was lost', idempotencyKey: 'release-lost-claim' }
    await expect(release(failure)).resolves.toMatchObject({ id: first.attemptId, state: 'failed', leaseExpiresAt: null })
    expect(await desktop.getKanbanCard({ cardId: card.id })).toMatchObject({ playPending: true, openAttempt: null })

    const next = await orchestrator.claimKanbanCard({ cardId: card.id, idempotencyKey: 'replacement-claim' })
    expect(next.attemptId).not.toBe(first.attemptId)
    expect(next.claimToken).toBeTypeOf('string')
    expect(next.claimToken).not.toBe(first.claimToken)
    await release(failure)
    expect(await desktop.getKanbanCard({ cardId: card.id })).toMatchObject({
      lane: 'in_progress', playPending: false, openAttempt: { number: 2, state: 'claimed' }
    })
    for (const report of [
      () => orchestrator.heartbeatKanbanCard({ attemptId: first.attemptId, claimToken: first.claimToken ?? '' }),
      () => orchestrator.submitKanbanCard({ attemptId: first.attemptId, claimToken: first.claimToken ?? '', outputs: { summary: 'Late' } }),
      () => orchestrator.failKanbanCard({ attemptId: first.attemptId, claimToken: first.claimToken ?? '', reason: 'Late' }),
      () => release({ attemptId: first.attemptId, reason: 'Late tokenless release' })
    ]) {
      expect((await failureOf(report())).code).toBe('stale_claim')
    }
    expect((await desktop.getKanbanCard({ cardId: card.id })).attempts.map(({ state }) => state)).toEqual(['failed', 'claimed'])
  })
})

describe('lost Kanban claim recovery authority', () => {
  it('requires orchestrator authority for tokenless release, while a worker still proves its token', async () => {
    const { packet, claimToken } = await claimed()
    for (const role of ['worker', 'reviewer', 'planner', 'reader', 'desktop'] as const) {
      const release = harness.open(role).failKanbanCard
      expect((await failureOf(release({ attemptId: packet.attemptId, reason: 'Not authorized' }))).code).toBe('unauthorized')
    }
    expect(await desktop.getKanbanCard({ cardId: packet.cardId })).toMatchObject({ playPending: false, openAttempt: { state: 'claimed' } })
    await harness.open('worker').failKanbanCard({ attemptId: packet.attemptId, claimToken, reason: 'Cannot finish' })
    expect(await desktop.getKanbanCard({ cardId: packet.cardId })).toMatchObject({ playPending: false, openAttempt: null })
  })

  it('does not tokenlessly release expired or submitted work or bypass a supplied invalid token', async () => {
    const orchestrator = harness.open('orchestrator')
    const release = orchestrator.failKanbanCard
    const expired = await claimed(30)
    harness.clock.advanceSeconds(31)
    expect((await failureOf(release({ attemptId: expired.packet.attemptId, reason: 'Too late' }))).code).toBe('expired_claim')

    const { packet, claimToken } = await claimed()
    expect((await failureOf(release({ attemptId: packet.attemptId, claimToken: `${packet.attemptId}.wrong`, reason: 'Bad token' }))).code)
      .toBe('stale_claim')
    await orchestrator.submitKanbanCard({ attemptId: packet.attemptId, claimToken, outputs: { summary: 'Ready for human review' } })
    expect((await failureOf(release({ attemptId: packet.attemptId, reason: 'Cannot withdraw review' }))).code).toBe('stale_claim')
    expect(await desktop.getKanbanCard({ cardId: packet.cardId })).toMatchObject({ lane: 'ready_for_review', playPending: false })
  })
})

describe('kanban card lifecycle authority and leases', () => {
  it('refuses Play, approve and kick back to agent sessions, and the claim and every report to the desktop', async () => {
    const { packet, claimToken } = await claimed()
    for (const role of ['orchestrator', 'planner', 'worker', 'reviewer'] as const) {
      const agent = harness.open(role)
      expect((await failureOf(agent.playKanbanCard({ cardId: packet.cardId }))).code).toBe('unauthorized')
      expect((await failureOf(agent.approveKanbanCard({ cardId: packet.cardId }))).code).toBe('unauthorized')
      expect((await failureOf(agent.kickBackKanbanCard({ cardId: packet.cardId, comment: 'Redo' }))).code).toBe('unauthorized')
    }
    const { attemptId } = packet
    expect((await failureOf(desktop.claimKanbanCard({ cardId: packet.cardId }))).code).toBe('unauthorized')
    expect((await failureOf(desktop.heartbeatKanbanCard({ attemptId, claimToken }))).code).toBe('unauthorized')
    expect((await failureOf(desktop.submitKanbanCard({ attemptId, claimToken, outputs: { summary: 'x' } }))).code).toBe('unauthorized')
    expect((await failureOf(desktop.failKanbanCard({ attemptId, claimToken, reason: 'x' }))).code).toBe('unauthorized')
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).attempts.map((attempt) => attempt.state)).toEqual(['claimed'])
  })

  it('expires a lapsed lease when the board is read, so the card shows In progress with no open attempt', async () => {
    const { packet } = await claimed(30)
    harness.clock.advanceSeconds(31)

    const board = await desktop.listKanbanCards({})

    expect(board.lanes.in_progress.map((card) => [card.id, card.openAttempt, card.playPending])).toEqual([[packet.cardId, null, false]])
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).attempts.map((attempt) => attempt.state)).toEqual(['lease_expired'])
    expect((await desktop.playKanbanCard({ cardId: packet.cardId })).playPending).toBe(true)
  })
})

describe('kanban card lifecycle command input', () => {
  it('refuses a blank or oversized kick-back comment, an oversized progress note and a lease under 30 seconds', async () => {
    const { packet, claimToken } = await claimed()
    const worker = harness.open('worker')
    const heartbeat = worker.heartbeatKanbanCard as (input: unknown) => Promise<unknown>
    const note = 'n'.repeat(LIMITS.progressNote + 1)
    expect((await failureOf(heartbeat({ attemptId: packet.attemptId, claimToken, progressNote: note }))).code).toBe('invalid_input')
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).attempts[0]?.progressNote).toBeNull()
    await worker.submitKanbanCard({ attemptId: packet.attemptId, claimToken, outputs: { summary: 'Done.' } })

    const kickBack = desktop.kickBackKanbanCard as (input: unknown) => Promise<unknown>
    for (const comment of ['', '   ', 'c'.repeat(LIMITS.comment + 1)]) {
      expect((await failureOf(kickBack({ cardId: packet.cardId, comment }))).code).toBe('invalid_input')
    }
    expect((await failureOf(kickBack({ cardId: packet.cardId }))).code).toBe('invalid_input')
    expect((await desktop.getKanbanCard({ cardId: packet.cardId })).lane).toBe('ready_for_review')

    const second = await desktop.createKanbanCard({ title: 'Second' })
    await desktop.playKanbanCard({ cardId: second.id })
    const claim = harness.open('orchestrator').claimKanbanCard as (input: unknown) => Promise<unknown>
    expect((await failureOf(claim({ cardId: second.id, leaseSeconds: 29 }))).code).toBe('invalid_input')
    expect((await desktop.getKanbanCard({ cardId: second.id })).attempts).toEqual([])
  })

  it('takes no lane, attempt or player from the input', async () => {
    const card = await desktop.createKanbanCard({ title: 'Strict' })
    const play = desktop.playKanbanCard as (input: unknown) => Promise<unknown>
    for (const extra of [{ lane: 'in_progress' }, { playRequestedBy: 'someone else' }]) {
      const failure = await failureOf(play({ cardId: card.id, ...extra }))
      expect(failure.code).toBe('invalid_input')
      expect(failure.message).toContain(Object.keys(extra)[0])
    }
    expect((await desktop.getKanbanCard({ cardId: card.id })).playPending).toBe(false)
  })
})
