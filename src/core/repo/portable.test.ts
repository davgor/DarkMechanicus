import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeBundle, makeTicket, sid, tid } from '../../test/bundles'
import { createMemoryFs } from '../../test/memoryFs'
import {
  domainErrorOf,
  idOf,
  insertAttempt,
  insertCheckpoint,
  insertComment,
  insertDeliveryCheck,
  insertEpic,
  insertProfile,
  insertReport,
  insertRevision,
  insertRowCheck,
  insertRun,
  insertTicketStatus,
  T0
} from '../../test/repoFixtures'
import { createTestDb } from '../../test/testContext'
import { defaultCapabilityProfile } from '../../shared/domain/bundle'
import { contentHash, prettyJson } from '../canonical'
import type { Db } from '../db/database'
import { LIMITS } from '../schemas'
import { resolveLayout } from './layout'
import {
  buildCommentRecord,
  buildEpicPointerRecord,
  buildEpicStateRecord,
  buildProfileRecord,
  buildRunHistoryRecord,
  buildSnapshotRecord,
  commentRecord,
  epicPointerRecord,
  epicStateRecord,
  MAX_RECORD_BYTES,
  parseRecord,
  profileRecord,
  projectRecord,
  readCommentRecord,
  readOwnedRecord,
  readOwnedText,
  runHistoryRecord,
  snapshotRecord,
  trackedCommentHash,
  trackedEpicHash,
  trackedProfileHash,
  trackedRunHash
} from './portable'

const EPIC = idOf('epic', 1)
const REV = idOf('revision', 1)
const RUN = idOf('run', 1)
const PATH = '.darkmechanicus/project.json'
const BUNDLE = makeBundle([[1, 2]], [[1, 2]])

const PROJECT = {
  format: 'darkmechanicus.project',
  formatVersion: 1,
  projectId: idOf('project', 1),
  name: 'Demo',
  keyPrefix: 'DM',
  createdAt: T0
}

function rejection(action: () => unknown): { code: string; message: string } {
  const error = domainErrorOf(action)
  return { code: error.code, message: error.message }
}

function padTo(text: string, length: number): string {
  return text + ' '.repeat(length - text.length)
}

describe('project record repositories', () => {
  it('parses a project.json without repositories and re-serializes it byte-identical', () => {
    const text = prettyJson({ ...PROJECT, repoRoot: '/work/demo' })
    const parsed = parseRecord(projectRecord, text, PATH)
    expect(parsed).not.toHaveProperty('repositories')
    expect(prettyJson(parsed)).toBe(text)
  })

  it('keeps a folder of repositories even when every one is missing', () => {
    const record = { ...PROJECT, repositories: [{ name: 'alpha', missing: true }] }
    expect(parseRecord(projectRecord, prettyJson(record), PATH)).toEqual(record)
  })

  it.each([
    ['an empty name', [{ name: '' }]],
    ['a slash', [{ name: 'a/b' }]],
    ['a backslash', [{ name: 'a\\b' }]],
    ['a NUL', [{ name: 'a\0b' }]],
    ['a dot', [{ name: '.' }]],
    ['two dots', [{ name: '..' }]],
    ['a name over 255 characters', [{ name: 'a'.repeat(256) }]],
    ['a repeated name', [{ name: 'alpha' }, { name: 'alpha' }]],
    ['missing other than true', [{ name: 'alpha', missing: false }]]
  ])('rejects %s', (_label, repositories) => {
    expect(projectRecord.safeParse({ ...PROJECT, repositories }).success).toBe(false)
  })
})

describe('parseRecord size and markers', () => {
  it('parses a valid record written with prettyJson', () => {
    expect(parseRecord(projectRecord, prettyJson(PROJECT), PATH)).toEqual(PROJECT)
  })

  it('accepts a record of exactly 8 MiB and rejects one byte more', () => {
    const padded = padTo(prettyJson(PROJECT), MAX_RECORD_BYTES)
    expect(parseRecord(projectRecord, padded, PATH)).toEqual(PROJECT)
    const error = rejection(() => parseRecord(projectRecord, `${padded} `, PATH))
    expect(error).toEqual({ code: 'import_rejected', message: `${PATH} is larger than the 8 MiB record limit.` })
  })

  it('counts bytes, not characters, against the size limit', () => {
    const padded = padTo(prettyJson({ ...PROJECT, name: 'é' }), MAX_RECORD_BYTES)
    expect(rejection(() => parseRecord(projectRecord, padded, PATH)).code).toBe('import_rejected')
  })

  it.each([
    ['<<<<<<< HEAD', `<<<<<<< HEAD\n${prettyJson(PROJECT)}`],
    ['>>>>>>> theirs', `${prettyJson(PROJECT)}>>>>>>> theirs\n`],
    ['=======', `{\n=======\n}`],
    ['======= (CRLF)', `{\r\n=======\r\n}`],
    ['||||||| base', `{\n||||||| base\n}`],
    ['<<<<<<< HEAD (CRLF)', `{\r\n<<<<<<< HEAD\r\n}`],
    ['>>>>>>> theirs (CRLF)', `{\r\n>>>>>>> theirs\r\n}`],
    ['||||||| base (CRLF)', `{\r\n||||||| base\r\n}`],
    ['======= on the last line', `{\n=======`],
    ['======= (CRLF) on the last line', `{\r\n=======\r`]
  ])('rejects unresolved merge markers (%s)', (_label, text) => {
    expect(rejection(() => parseRecord(projectRecord, text, PATH))).toEqual({
      code: 'import_rejected',
      message: `${PATH} contains unresolved merge conflict markers.`
    })
  })

  it('does not mistake marker-like lines for merge markers', () => {
    for (const text of ['{\n========\n}', '{\n======= x\n}', '<<<<<<<HEAD\n', '  <<<<<<< HEAD\n', '{\r=======\r}']) {
      expect(rejection(() => parseRecord(projectRecord, text, PATH)).message).toBe(`${PATH} is not valid JSON.`)
    }
  })

  it.each([
    ['U+2028', '\u2028'],
    ['U+2029', '\u2029']
  ])('accepts marker-like text after %s, which JSON leaves unescaped, as no line break', (_label, separator) => {
    const body = ['Decision', '=======', 'Use the v2 schema', '<<<<<<< HEAD', '>>>>>>> theirs', '||||||| base'].join(separator)
    const text = prettyJson({ ...COMMENT, body })
    expect(text).toContain(`${separator}=======${separator}`)
    expect(parseRecord(commentRecord, text, PATH)).toEqual({ ...COMMENT, body })
  })
})

describe('parseRecord schema errors', () => {
  it('names the first schema issue and its path', () => {
    const error = rejection(() => parseRecord(projectRecord, JSON.stringify({ ...PROJECT, keyPrefix: 'lower' }), PATH))
    expect(error.code).toBe('import_rejected')
    expect(error.message).toMatch(/^\.darkmechanicus\/project\.json is not a valid record: keyPrefix: /)
  })

  it('reports root-level schema issues', () => {
    expect(rejection(() => parseRecord(projectRecord, '[]', PATH)).message).toMatch(/is not a valid record: \(root\): /)
  })

  it('rejects unknown keys, unsupported format versions, and wrong-kind ids', () => {
    const variants = [
      { ...PROJECT, extra: true },
      { ...PROJECT, formatVersion: 2 },
      { ...PROJECT, projectId: idOf('epic', 1) },
      { ...PROJECT, name: '' },
      { ...PROJECT, createdAt: 'yesterday' }
    ]
    for (const variant of variants) {
      expect(rejection(() => parseRecord(projectRecord, JSON.stringify(variant), PATH)).code).toBe('import_rejected')
    }
  })
})

const SNAPSHOT = {
  format: 'darkmechanicus.plan-snapshot',
  formatVersion: 1,
  epicId: EPIC,
  revisionId: REV,
  number: 1,
  baseRevisionId: null,
  contentHash: contentHash(BUNDLE),
  createdAt: T0,
  savedAt: T0,
  bundle: BUNDLE
}

function stateWith(ticketStatuses: Record<string, string>): unknown {
  return {
    format: 'darkmechanicus.epic-state',
    formatVersion: 1,
    epicId: EPIC,
    title: 'Epic',
    status: 'backlog',
    branch: null,
    provenance: null,
    outcome: null,
    createdAt: T0,
    completedAt: null,
    ticketStatuses,
    generation: 1,
    updatedAt: T0
  }
}

function statuses(count: number): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, index) => [tid(index + 1), 'backlog']))
}

describe('snapshot, state, and pointer schemas', () => {
  it('accepts a snapshot whose hash matches its bundle and rejects a mismatch', () => {
    expect(snapshotRecord.parse(SNAPSHOT)).toEqual(SNAPSHOT)
    const tampered = { ...SNAPSHOT, bundle: { ...BUNDLE, rationale: 'changed' } }
    const error = rejection(() => parseRecord(snapshotRecord, JSON.stringify(tampered), 'snap.json'))
    expect(error.message).toBe('snap.json is not a valid record: contentHash: Snapshot contentHash does not match its bundle.')
  })

  it('bounds ticket statuses at the ticket limit and requires ticket ids as keys', () => {
    expect(Object.keys(epicStateRecord.parse(stateWith(statuses(LIMITS.tickets))).ticketStatuses)).toHaveLength(LIMITS.tickets)
    expect(epicStateRecord.safeParse(stateWith(statuses(LIMITS.tickets + 1))).success).toBe(false)
    expect(epicStateRecord.safeParse(stateWith({ [EPIC]: 'backlog' })).success).toBe(false)
  })

  it('requires positive revision numbers and generations in pointers', () => {
    const pointer = {
      format: 'darkmechanicus.epic-pointer',
      formatVersion: 1,
      epicId: EPIC,
      revisionId: REV,
      revisionNumber: 1,
      contentHash: contentHash(BUNDLE),
      generation: 1,
      updatedAt: T0
    }
    expect(epicPointerRecord.parse(pointer)).toEqual(pointer)
    expect(epicPointerRecord.safeParse({ ...pointer, generation: 0 }).success).toBe(false)
    expect(epicPointerRecord.safeParse({ ...pointer, contentHash: 'sha256:abc' }).success).toBe(false)
  })
})

const OUTCOME = { summary: 'Done', successCriteria: [{ criterionId: 's1', met: true, note: '' }], recordedAt: T0, runId: RUN }

function seededDb(): Db {
  const db = createTestDb()
  insertEpic(db, {
    id: EPIC,
    title: 'Seeded epic',
    status: 'in_progress',
    currentRevisionId: REV,
    branch: { repository: null, name: 'epic/seeded', startCommit: 'abcdef1' },
    provenance: { sourceEpicId: idOf('epic', 9), note: 'follow-up' },
    outcome: OUTCOME
  })
  insertRevision(db, { id: REV, epicId: EPIC, number: 1, bundle: makeBundle([[1, 2]]), createdAt: '2026-01-02T00:00:00.000Z' })
  insertTicketStatus(db, { ticketId: tid(2), epicId: EPIC, status: 'in_progress' })
  insertTicketStatus(db, { ticketId: tid(1), epicId: EPIC, status: 'completed' })
  return db
}

describe('buildSnapshotRecord', () => {
  it('builds a snapshot record from a pending revision, dating it by its creation', () => {
    const db = seededDb()
    expect(buildSnapshotRecord(db, REV)).toEqual({
      format: 'darkmechanicus.plan-snapshot',
      formatVersion: 1,
      epicId: EPIC,
      revisionId: REV,
      number: 1,
      baseRevisionId: null,
      contentHash: contentHash(makeBundle([[1, 2]])),
      createdAt: '2026-01-02T00:00:00.000Z',
      savedAt: '2026-01-02T00:00:00.000Z',
      bundle: makeBundle([[1, 2]])
    })
    db.run("UPDATE plan_revisions SET saved_at = '2026-01-03T00:00:00.000Z' WHERE id = ?", REV)
    expect(buildSnapshotRecord(db, REV).savedAt).toBe('2026-01-03T00:00:00.000Z')
  })

  it('refuses to export a missing revision or one whose hash does not match its bundle', () => {
    const db = seededDb()
    expect(domainErrorOf(() => buildSnapshotRecord(db, idOf('revision', 99))).code).toBe('not_found')
    db.run('UPDATE plan_revisions SET content_hash = ? WHERE id = ?', `sha256:${'f'.repeat(64)}`, REV)
    const error = domainErrorOf(() => buildSnapshotRecord(db, REV))
    expect(error.code).toBe('internal')
    expect(error.message).toBe(`Cannot export snapshot ${REV}: contentHash: Snapshot contentHash does not match its bundle`)
  })
})

describe('buildEpicPointerRecord', () => {
  it('points at the snapshot with the given generation and refuses generation 0', () => {
    const snapshot = buildSnapshotRecord(seededDb(), REV)
    expect(buildEpicPointerRecord(snapshot, { generation: 2, updatedAt: T0 })).toEqual({
      format: 'darkmechanicus.epic-pointer',
      formatVersion: 1,
      epicId: EPIC,
      revisionId: REV,
      revisionNumber: 1,
      contentHash: snapshot.contentHash,
      generation: 2,
      updatedAt: T0
    })
    const error = domainErrorOf(() => buildEpicPointerRecord(snapshot, { generation: 0, updatedAt: T0 }))
    expect(error.code).toBe('internal')
    expect(error.message).toMatch(new RegExp(`^Cannot export pointer for ${EPIC}: generation: `))
  })
})

describe('buildEpicStateRecord', () => {
  it('builds epic state with sorted ticket statuses and the given generation', () => {
    const db = seededDb()
    const record = buildEpicStateRecord(db, EPIC, { generation: 3, updatedAt: '2026-02-01T00:00:00.000Z' })
    expect(record).toEqual({
      format: 'darkmechanicus.epic-state',
      formatVersion: 1,
      epicId: EPIC,
      title: 'Seeded epic',
      status: 'in_progress',
      branch: { repository: null, name: 'epic/seeded', startCommit: 'abcdef1' },
      provenance: { sourceEpicId: idOf('epic', 9), note: 'follow-up' },
      outcome: OUTCOME,
      createdAt: T0,
      completedAt: null,
      ticketStatuses: { [tid(1)]: 'completed', [tid(2)]: 'in_progress' },
      generation: 3,
      updatedAt: '2026-02-01T00:00:00.000Z'
    })
    expect(Object.keys(record.ticketStatuses)).toEqual([tid(1), tid(2)])
  })

  it('refuses a missing epic', () => {
    const db = seededDb()
    expect(domainErrorOf(() => buildEpicStateRecord(db, idOf('epic', 99), { generation: 1, updatedAt: T0 })).code).toBe('not_found')
  })
})

const TRANSFER = {
  target: 'linear',
  projectUrl: 'https://linear.app/acme/project/demo-1a2b',
  revisionId: REV,
  packetHash: contentHash({ packet: 'demo' }),
  items: [
    { key: 'DM-1', identifier: 'ENG-1', url: 'https://linear.app/acme/issue/ENG-1' },
    { key: 'DM-2', identifier: 'ENG-2', url: null }
  ]
}

const TRANSFERRED = {
  summary: 'Transferred to Linear: https://linear.app/acme/project/demo-1a2b',
  successCriteria: [],
  recordedAt: T0,
  runId: null,
  transfer: TRANSFER
}

describe('epic state outcome.transfer', () => {
  it('exports outcome.transfer and parses it back to the same record and bytes', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC, status: 'completed', outcome: TRANSFERRED, completedAt: T0 })
    const record = buildEpicStateRecord(db, EPIC, { generation: 2, updatedAt: T0 })
    expect(record.outcome).toEqual(TRANSFERRED)
    const text = prettyJson(record)
    const parsed = parseRecord(epicStateRecord, text, 'state.json')
    expect(parsed).toEqual(record)
    expect(prettyJson(parsed)).toBe(text)
  })

  it('adds no transfer key to an outcome without one, so it re-exports byte for byte', () => {
    const text = prettyJson(buildEpicStateRecord(seededDb(), EPIC, { generation: 3, updatedAt: T0 }))
    expect(text).not.toContain('transfer')
    const parsed = parseRecord(epicStateRecord, text, 'state.json')
    expect(Object.keys(parsed.outcome ?? {})).toEqual(['summary', 'successCriteria', 'recordedAt', 'runId'])
    expect(prettyJson(parsed)).toBe(text)
  })

  it.each([
    ['an unknown key', { ...TRANSFER, extra: 1 }],
    ['another target', { ...TRANSFER, target: 'jira' }],
    ['an empty project URL', { ...TRANSFER, projectUrl: '' }],
    ['an identifier without a team key', { ...TRANSFER, items: [{ key: 'DM-1', identifier: '12', url: null }] }],
    ['an item without its url', { ...TRANSFER, items: [{ key: 'DM-1', identifier: 'ENG-1' }] }],
    ['more items than an epic has tickets', { ...TRANSFER, items: Array.from({ length: LIMITS.tickets + 1 }, () => TRANSFER.items[1]) }]
  ])('rejects a transfer with %s', (_label, transfer) => {
    const state = { ...(stateWith({}) as Record<string, unknown>), status: 'completed', outcome: { ...TRANSFERRED, transfer } }
    expect(epicStateRecord.safeParse(state).success).toBe(false)
    expect(epicStateRecord.safeParse({ ...state, outcome: TRANSFERRED }).success).toBe(true)
  })
})

function seedRunHistory(db: Db): void {
  insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV, autoContinue: true, host: { label: 'Host', type: 'test' }, activeSprintId: sid(1) })
  insertAttempt(db, {
    id: idOf('attempt', 2),
    runId: RUN,
    ticketId: tid(2),
    revisionId: REV,
    state: 'running',
    claimSecret: 'top-secret',
    leaseExpiresAt: '2026-01-01T00:15:00.000Z'
  })
  insertAttempt(db, {
    id: idOf('attempt', 1),
    runId: RUN,
    ticketId: tid(1),
    revisionId: REV,
    outputs: { summary: 'Built it' },
    evidence: { checks: [{ name: 'unit', status: 'passed', detail: '' }] },
    failure: { reason: 'flaky' },
    decision: { outcome: 'accepted', notes: 'ok', reasons: [], decidedBy: 'desktop' }
  })
  insertReport(db, { id: idOf('report', 1), runId: RUN, sprintId: sid(1), content: { summary: 'Sprint done' } })
  insertCheckpoint(db, { id: idOf('checkpoint', 1), runId: RUN, sprintId: sid(1), reportId: idOf('report', 1) })
}

describe('buildRunHistoryRecord exclusions', () => {
  it('builds run history without leases, secrets, sessions, approvals, or auto-continue', () => {
    const db = seededDb()
    seedRunHistory(db)
    const record = buildRunHistoryRecord(db, RUN)
    const text = prettyJson(record)
    for (const secret of ['top-secret', 'lease', 'heartbeat', 'claimSecret', 'autoContinue', 'approval', 'ss_00000000000000000000000009']) {
      expect(text).not.toContain(secret)
    }
    expect(record).toMatchObject({ runId: RUN, epicId: EPIC, state: 'running', host: { label: 'Host', type: 'test' }, activeSprintId: sid(1) })
    // The report was stored as written ({ summary } only) and hashed over that, so the file keeps that form (an import
    // checks the hash over the content as written); parsing fills the defaults back in, everything else round-trips.
    const parsed = parseRecord(runHistoryRecord, text, 'run.json')
    expect({ ...parsed, reports: [] }).toEqual({ ...record, reports: [] })
    expect(parsed.reports[0]).toEqual({
      ...record.reports[0],
      content: {
        summary: 'Sprint done',
        accepted: [],
        failed: [],
        blocked: [],
        changes: { files: [], commits: [] },
        checks: [],
        risks: [],
        followUps: [],
        exitCriteria: [],
        epicOutcome: null
      }
    })
  })

  it('refuses to export a missing run or one with malformed stored JSON', () => {
    const db = seededDb()
    expect(domainErrorOf(() => buildRunHistoryRecord(db, RUN)).code).toBe('not_found')
    insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
    insertAttempt(db, { id: idOf('attempt', 1), runId: RUN, ticketId: tid(1), revisionId: REV, worker: { label: 'w', surprise: 1 } })
    const error = domainErrorOf(() => buildRunHistoryRecord(db, RUN))
    expect(error.code).toBe('internal')
    expect(error.message).toContain('attempts.0.worker')
  })
})

describe('buildRunHistoryRecord contents', () => {
  it('orders rows by id and fills defaults for partially stored JSON', () => {
    const db = seededDb()
    seedRunHistory(db)
    const record = buildRunHistoryRecord(db, RUN)
    expect(record.attempts.map((attempt) => attempt.id)).toEqual([idOf('attempt', 1), idOf('attempt', 2)])
    expect(record.attempts[0]?.worker).toEqual({
      sessionId: null,
      label: 'worker-1',
      modelId: null,
      hostId: null,
      catalogRevision: null,
      rationale: null
    })
    expect(record.attempts[0]?.outputs).toEqual({ summary: 'Built it', artifacts: [], commits: [], changedFiles: [], branch: null })
    expect(record.attempts[0]?.evidence?.notes).toBe('')
    expect(record.attempts[0]?.failure).toEqual({ reason: 'flaky', details: '', retryable: false })
    expect(record.attempts[1]?.outputs).toBeNull()
    // Report content is the exception: its content hash binds it as written, so it is exported unfilled.
    expect(record.reports[0]?.content).toEqual({ summary: 'Sprint done' })
    expect(contentHash(record.reports[0]?.content)).toBe(record.reports[0]?.contentHash)
    expect(record.checkpoints).toEqual([
      { id: idOf('checkpoint', 1), sprintId: sid(1), reportId: idOf('report', 1), outcome: 'advanced', policy: 'human', decidedBy: 'desktop', decidedAt: T0 }
    ])
  })
})

function runRecord(attempts: unknown[], reports: unknown[] = []): unknown {
  return {
    format: 'darkmechanicus.run',
    formatVersion: 1,
    runId: RUN,
    epicId: EPIC,
    number: 1,
    revisionId: REV,
    state: 'running',
    activeSprintId: null,
    host: null,
    hostCatalogId: null,
    skillVersion: null,
    ownerMachineId: idOf('machine', 1),
    pauseReason: null,
    createdAt: T0,
    startedAt: null,
    updatedAt: T0,
    endedAt: null,
    attempts,
    reports,
    checkpoints: []
  }
}

function attempt(n: number, ticket: number, state: string, number = 1): unknown {
  return {
    id: idOf('attempt', n),
    ticketId: tid(ticket),
    number,
    kind: 'work',
    state,
    fencingToken: number,
    worker: { label: 'w' },
    revisionId: REV,
    ticketContentHash: 'sha256:x',
    outputs: null,
    evidence: null,
    failure: null,
    decision: null,
    createdAt: T0,
    updatedAt: T0,
    submittedAt: null,
    decidedAt: null,
    reconciledAt: null,
    supersededAt: null
  }
}

function report(n: number, revision: number): unknown {
  return { id: idOf('report', n), sprintId: sid(1), reportRevision: revision, contentHash: 'h', content: { summary: 's' }, submittedBy: null, createdAt: T0 }
}

function firstIssue(value: unknown): string {
  const result = runHistoryRecord.safeParse(value)
  return result.success ? 'ok' : (result.error.issues[0]?.message ?? '')
}

describe('run history consistency', () => {
  it('accepts distinct attempts and one open attempt per ticket', () => {
    const attempts = [attempt(1, 1, 'failed'), attempt(2, 1, 'running', 2), attempt(3, 2, 'submitted')]
    expect(firstIssue(runRecord(attempts, [report(1, 1), report(2, 2)]))).toBe('ok')
  })

  it('rejects duplicate ids, numbers, open attempts, and report revisions', () => {
    expect(firstIssue(runRecord([attempt(1, 1, 'failed'), attempt(1, 2, 'failed')]))).toBe(`Duplicate attempt id: ${idOf('attempt', 1)}`)
    expect(firstIssue(runRecord([attempt(1, 1, 'failed'), attempt(2, 1, 'failed')]))).toBe(`Duplicate attempt number for a ticket: ${tid(1)}#1`)
    expect(firstIssue(runRecord([attempt(1, 1, 'claimed'), attempt(2, 1, 'submitted', 2)]))).toBe(`Duplicate open attempt for a ticket: ${tid(1)}`)
    expect(firstIssue(runRecord([], [report(1, 1), report(1, 2)]))).toBe(`Duplicate report id: ${idOf('report', 1)}`)
    expect(firstIssue(runRecord([], [report(1, 1), report(2, 1)]))).toBe(`Duplicate report revision for a sprint: ${sid(1)}#1`)
  })
})

describe('a report in run history: its retro', () => {
  const RETRO = {
    delivered: [{ ticket: tid(1), demo: 'Open the board', evidence: 'shots/board.png' }],
    wentWell: ['Pairing'],
    wentPoorly: ['A flaky pipeline'],
    actions: ['Pin the runner'],
    discoveries: [{ title: 'Cache it', body: 'Reloaded on every claim', ticket: tid(2) }, { title: 'No ticket', body: '', ticket: null }],
    leftovers: [{ ticket: tid(3), reason: 'Blocked' }],
    tierFit: [{ ticket: tid(1), verdict: 'undersized', note: 'Rejected twice' }]
  }

  function contentOf(content: unknown): Record<string, unknown> | undefined {
    const record = { ...(report(1, 1) as object), content }
    const result = runHistoryRecord.safeParse(runRecord([], [record]))
    return result.success ? (result.data.reports[0]?.content as Record<string, unknown>) : undefined
  }

  it('keeps a retro, or a null one, exactly as it was written', () => {
    expect(contentOf({ summary: 's', retro: RETRO })?.['retro']).toEqual(RETRO)
    expect(contentOf({ summary: 's', retro: null })?.['retro']).toBeNull()
  })

  it('adds no retro to a report written without one, so such a record re-serializes unchanged', () => {
    const content = contentOf({ summary: 's' })
    expect(content).toBeDefined()
    expect(Object.keys(content ?? {})).not.toContain('retro')
    expect(prettyJson(content)).not.toContain('retro')
  })

  it.each([
    ['an unknown verdict', { ...RETRO, tierFit: [{ ticket: tid(1), verdict: 'huge', note: '' }] }],
    ['a ticket that is not a ticket id', { ...RETRO, leftovers: [{ ticket: 'DM-3', reason: '' }] }],
    ['a missing list', { ...RETRO, actions: undefined }],
    ['an extra key', { ...RETRO, mood: 'good' }],
    ['an extra key in a discovery', { ...RETRO, discoveries: [{ title: 't', body: '', ticket: null, extra: 1 }] }]
  ])('rejects a retro with %s', (_label, retro) => {
    expect(contentOf({ summary: 's', retro })).toBeUndefined()
  })
})

describe('tracked hashes', () => {
  it('hash the exact texts, ignoring only CRLF line endings', () => {
    const pointer = '{\n  "a": 1\n}\n'
    const state = '{\n  "b": 2\n}\n'
    const base = trackedEpicHash(pointer, state)
    expect(base).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(trackedEpicHash(pointer.replace(/\n/g, '\r\n'), state.replace(/\n/g, '\r\n'))).toBe(base)
    expect(trackedEpicHash(state, pointer)).not.toBe(base)
    expect(trackedEpicHash(pointer, `${state} `)).not.toBe(base)
    expect(trackedEpicHash(`${pointer}${state}`, '')).not.toBe(base)
    expect(trackedRunHash(pointer)).toBe(trackedRunHash(pointer.replace(/\n/g, '\r\n')))
    expect(trackedRunHash(pointer)).not.toBe(trackedRunHash(state))
  })
})

const COMMENT_ID = idOf('comment', 1)

const COMMENT = {
  format: 'darkmechanicus.comment',
  formatVersion: 1,
  id: COMMENT_ID,
  epicId: EPIC,
  ticketId: tid(1),
  body: 'Blocked on **DM-2**',
  author: { role: 'worker', label: 'worker-1' },
  createdAt: T0
}

function commentIssue(record: unknown): string {
  const result = commentRecord.safeParse(record)
  return result.success ? 'ok' : `${result.error.issues[0]?.path.join('.')}: ${result.error.issues[0]?.message}`
}

describe('comment record schema', () => {
  it('accepts ticket and epic comments of every author role', () => {
    expect(commentRecord.parse(COMMENT)).toEqual(COMMENT)
    expect(commentIssue({ ...COMMENT, ticketId: null })).toBe('ok')
    for (const role of ['desktop', 'planner', 'orchestrator', 'worker', 'reviewer']) {
      expect(commentIssue({ ...COMMENT, author: { role, label: 'x' } })).toBe('ok')
    }
    expect(commentIssue({ ...COMMENT, body: 'b'.repeat(LIMITS.comment), author: { role: 'worker', label: 'l'.repeat(LIMITS.label) } })).toBe('ok')
  })

  it('rejects blank or oversized bodies, unknown roles, and long labels', () => {
    expect(commentIssue({ ...COMMENT, body: ' \n' })).toBe('body: A comment needs some text')
    expect(commentIssue({ ...COMMENT, body: 'b'.repeat(LIMITS.comment + 1) })).toBe('body: A comment is at most 20000 characters')
    expect(commentIssue({ ...COMMENT, author: { role: 'admin', label: 'x' } })).toMatch(/^author\.role: /)
    expect(commentIssue({ ...COMMENT, author: { role: 'worker', label: 'l'.repeat(LIMITS.label + 1) } })).toMatch(/^author\.label: /)
  })

  it('rejects wrong-kind ids, unknown keys, other formats and versions, and bad times', () => {
    expect(commentIssue({ ...COMMENT, id: idOf('ticket', 1) })).toBe('id: Expected a comment id')
    expect(commentIssue({ ...COMMENT, epicId: COMMENT_ID })).toBe('epicId: Expected a epic id')
    expect(commentIssue({ ...COMMENT, ticketId: 'DM-1' })).toMatch(/^ticketId: /)
    expect(commentIssue({ ...COMMENT, ticketId: `zz_${'0'.repeat(26)}` })).toBe('ok')
    expect(commentIssue({ ...COMMENT, editedAt: T0 })).toMatch(/^: Unrecognized key/)
    expect(commentIssue({ ...COMMENT, author: { role: 'worker', label: 'x', sessionId: 'ss_1' } })).toMatch(/^author: Unrecognized key/)
    expect(commentIssue({ ...COMMENT, formatVersion: 2 })).toMatch(/^formatVersion: /)
    expect(commentIssue({ ...COMMENT, format: 'darkmechanicus.run' })).toMatch(/^format: /)
    expect(commentIssue({ ...COMMENT, createdAt: 'yesterday' })).toMatch(/^createdAt: /)
  })
})

describe('buildCommentRecord attachments', () => {
  it('carries the image references of a comment, omits the key when it has none, and round-trips through the schema', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC })
    insertComment(db, { id: COMMENT_ID, epicId: EPIC, ticketId: tid(1), body: 'Blocked on **DM-2**' })
    const before = JSON.stringify(buildCommentRecord(db, COMMENT_ID))
    expect(before).not.toContain('attachments')
    const ref = {
      id: idOf('attachment', 1),
      sha256: 'c'.repeat(64),
      mime: 'image/png' as const,
      bytes: 120,
      width: 40,
      height: 30,
      label: 'mockup',
      purpose: 'reference' as const
    }
    db.run(
      `INSERT INTO attachments (id, sha256, mime, bytes, width, height, label, purpose, owner_kind, owner_id, missing, data,
         created_by_role, created_by_label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'comment', ?, 0, NULL, 'worker', 'w', ?)`,
      ref.id, ref.sha256, ref.mime, ref.bytes, ref.width, ref.height, ref.label, ref.purpose, COMMENT_ID, '2026-01-01T00:00:00.000Z'
    )
    const record = buildCommentRecord(db, COMMENT_ID)
    expect(record).toEqual({ ...COMMENT, attachments: [ref] })
    expect(commentRecord.parse(JSON.parse(JSON.stringify(record)))).toEqual(record)
    expect(JSON.stringify(record).startsWith(before.slice(0, -1))).toBe(true)
  })
})

describe('buildCommentRecord', () => {
  it('builds the record of a ticket comment and of an epic comment from their rows', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC })
    insertComment(db, { id: COMMENT_ID, epicId: EPIC, ticketId: tid(1), body: 'Blocked on **DM-2**' })
    insertComment(db, { id: idOf('comment', 2), epicId: EPIC, role: 'desktop', label: 'Ada', createdAt: '2026-02-03T04:05:06.007Z' })
    expect(buildCommentRecord(db, COMMENT_ID)).toEqual(COMMENT)
    expect(buildCommentRecord(db, idOf('comment', 2))).toEqual({
      ...COMMENT,
      id: idOf('comment', 2),
      ticketId: null,
      body: 'A **comment**',
      author: { role: 'desktop', label: 'Ada' },
      createdAt: '2026-02-03T04:05:06.007Z'
    })
  })

  it('exports and reopens a comment with an Artis author', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC })
    insertComment(db, { id: COMMENT_ID, epicId: EPIC, role: 'artist', label: 'Artis' })
    const bytes = JSON.stringify(buildCommentRecord(db, COMMENT_ID))
    expect(commentRecord.parse(JSON.parse(bytes)).author).toEqual({ role: 'artist', label: 'Artis' })
  })

  it('reads a comment row in record shape without validating it', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC })
    insertComment(db, { id: COMMENT_ID, epicId: EPIC, ticketId: tid(1), body: '   ', label: 'l'.repeat(LIMITS.label + 1) })
    expect(readCommentRecord(db, COMMENT_ID)).toEqual({ ...COMMENT, body: '   ', author: { role: 'worker', label: 'l'.repeat(LIMITS.label + 1) } })
    expect(readCommentRecord(db, idOf('comment', 9))).toBeNull()
  })

  it('refuses a missing comment and one the importer would reject', () => {
    const db = createTestDb()
    insertEpic(db, { id: EPIC })
    insertComment(db, { id: COMMENT_ID, epicId: EPIC, body: '   ' })
    expect(rejection(() => buildCommentRecord(db, idOf('comment', 9)))).toEqual({
      code: 'not_found',
      message: `Comment ${idOf('comment', 9)} does not exist.`
    })
    expect(rejection(() => buildCommentRecord(db, COMMENT_ID))).toEqual({
      code: 'internal',
      message: `Cannot export comment ${COMMENT_ID}: body: A comment needs some text`
    })
  })

  it('hashes comment text for change detection, ignoring only CRLF line endings', () => {
    const text = prettyJson(COMMENT)
    expect(trackedCommentHash(text)).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(trackedCommentHash(text.replace(/\n/g, '\r\n'))).toBe(trackedCommentHash(text))
    expect(trackedCommentHash(`${text} `)).not.toBe(trackedCommentHash(text))
    expect(trackedCommentHash(text)).not.toBe(trackedRunHash(text))
  })
})

const LAYOUT = resolveLayout(resolve('/repo'))

describe('reading owned record files', () => {
  it('returns null for a missing file and the parsed record for a valid one', () => {
    const fs = createMemoryFs()
    fs.mkdirp(LAYOUT.dmDir)
    expect(readOwnedText({ layout: LAYOUT, fs }, LAYOUT.projectFile)).toBeNull()
    expect(readOwnedRecord({ layout: LAYOUT, fs }, projectRecord, LAYOUT.projectFile)).toBeNull()
    fs.put(LAYOUT.projectFile, prettyJson(PROJECT))
    expect(readOwnedRecord({ layout: LAYOUT, fs }, projectRecord, LAYOUT.projectFile)).toEqual(PROJECT)
  })

  it('rejects empty and oversized files without reading them', () => {
    const fs = createMemoryFs()
    fs.put(LAYOUT.projectFile, '')
    fs.failOn({ op: 'readFile' })
    expect(rejection(() => readOwnedText({ layout: LAYOUT, fs }, LAYOUT.projectFile))).toEqual({
      code: 'import_rejected',
      message: `${PATH} is empty.`
    })
    fs.put(LAYOUT.projectFile, 'x'.repeat(MAX_RECORD_BYTES + 1))
    expect(rejection(() => readOwnedText({ layout: LAYOUT, fs }, LAYOUT.projectFile)).message).toBe(`${PATH} is larger than the 8 MiB record limit.`)
    fs.put(LAYOUT.projectFile, 'x'.repeat(MAX_RECORD_BYTES))
    expect(() => readOwnedText({ layout: LAYOUT, fs }, LAYOUT.projectFile)).toThrow(/Injected readFile fault/)
  })

  it('refuses a linked record file with unsafe_path', () => {
    const fs = createMemoryFs()
    fs.mkdirp(LAYOUT.dmDir)
    fs.put(resolve('/outside/project.json'), prettyJson(PROJECT))
    fs.symlink(LAYOUT.projectFile, resolve('/outside/project.json'))
    expect(rejection(() => readOwnedRecord({ layout: LAYOUT, fs }, projectRecord, LAYOUT.projectFile)).code).toBe('unsafe_path')
    expect(fs.reads).not.toContain(resolve('/outside/project.json'))
  })

  it('names files by their repository-relative path', () => {
    const fs = createMemoryFs()
    fs.put(join(LAYOUT.dmDir, 'project.json'), '{')
    expect(rejection(() => readOwnedRecord({ layout: LAYOUT, fs }, projectRecord, LAYOUT.projectFile)).message).toBe(`${PATH} is not valid JSON.`)
  })
})

const REVIEW = { ...defaultCapabilityProfile(), workType: 'review', reasoning: { level: 'deep', rationale: 'Careful' } }

const PROFILE = {
  format: 'darkmechanicus.profile',
  formatVersion: 1,
  name: 'deep-review',
  description: 'Careful review',
  capability: REVIEW,
  createdAt: T0,
  updatedAt: '2026-01-02T00:00:00.000Z'
}

function profileIssue(record: unknown): string {
  const result = profileRecord.safeParse(record)
  return result.success ? 'ok' : `${result.error.issues[0]?.path.join('.')}: ${result.error.issues[0]?.message}`
}

describe('profile record schema', () => {
  it('accepts a complete profile record', () => {
    expect(parseRecord(profileRecord, prettyJson(PROFILE), 'p')).toEqual(PROFILE)
    expect(profileIssue({ ...PROFILE, description: 'x'.repeat(LIMITS.profileDescription) })).toBe('ok')
  })

  it('rejects wrong formats, unknown keys, unsafe names, long descriptions, and invalid capabilities', () => {
    expect(profileIssue({ ...PROFILE, format: 'darkmechanicus.run' })).toBe('format: Invalid input: expected "darkmechanicus.profile"')
    expect(profileIssue({ ...PROFILE, formatVersion: 2 })).toBe('formatVersion: Invalid input: expected 1')
    expect(profileIssue({ ...PROFILE, revision: 3 })).toBe(': Unrecognized key: "revision"')
    expect(profileIssue({ ...PROFILE, name: 'con' })).toMatch(/^name: Use 1-64 lowercase letters/)
    expect(profileIssue({ ...PROFILE, name: '../x' })).toMatch(/^name: Use 1-64 lowercase letters/)
    expect(profileIssue({ ...PROFILE, description: 'x'.repeat(LIMITS.profileDescription + 1) })).toMatch(/^description: Too big/)
    expect(profileIssue({ ...PROFILE, capability: { ...REVIEW, workType: 'vendor-x' } })).toMatch(/^capability.workType: Invalid option/)
    expect(profileIssue({ ...PROFILE, capability: { ...REVIEW, extra: true } })).toBe('capability: Unrecognized key: "extra"')
    expect(profileIssue({ ...PROFILE, updatedAt: 'yesterday' })).toMatch(/^updatedAt: Invalid ISO datetime/)
  })
})

describe('buildProfileRecord', () => {
  it('builds the tracked record from the stored profile, without its local revision', () => {
    const db = createTestDb()
    insertProfile(db, { name: 'deep-review', description: 'Careful review', capability: REVIEW, revision: 4, updatedAt: '2026-01-02T00:00:00.000Z' })
    expect(buildProfileRecord(db, 'deep-review')).toEqual(PROFILE)
  })

  it('refuses a missing profile or one whose stored capability is invalid', () => {
    const db = createTestDb()
    expect(rejection(() => buildProfileRecord(db, 'ghost'))).toEqual({ code: 'not_found', message: 'Profile ghost does not exist.' })
    insertProfile(db, { name: 'broken', capability: { workType: 'nope' } })
    expect(rejection(() => buildProfileRecord(db, 'broken'))).toEqual({
      code: 'internal',
      message: 'Cannot export profile broken: capability.workType: Invalid option: expected one of "implementation"|"architecture"|"investigation"|"testing"|"review"|"documentation"'
    })
  })

  it('hashes profile text for change detection, ignoring only CRLF line endings', () => {
    const text = prettyJson(PROFILE)
    expect(trackedProfileHash(text)).toBe(contentHash([text]))
    expect(trackedProfileHash(text.replace(/\n/g, '\r\n'))).toBe(trackedProfileHash(text))
    expect(trackedProfileHash(`${text} `)).not.toBe(trackedProfileHash(text))
  })
})

describe('run history worker efforts', () => {
  function runWith(worker: Record<string, unknown>): Db {
    const db = seededDb()
    insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
    insertAttempt(db, { id: idOf('attempt', 1), runId: RUN, ticketId: tid(1), revisionId: REV, worker })
    return db
  }

  it('exports the effort a worker ran at and parses it back', () => {
    const record = buildRunHistoryRecord(runWith({ label: 'w', modelId: 'm', effort: 'low' }), RUN)
    expect(record.attempts[0]?.worker.effort).toBe('low')
    expect(parseRecord(runHistoryRecord, prettyJson(record), 'run.json')).toEqual(record)
  })

  it('exports a claim that recorded no effort as null', () => {
    const record = buildRunHistoryRecord(runWith({ label: 'w', effort: null }), RUN)
    expect(record.attempts[0]?.worker.effort).toBeNull()
  })

  it('leaves a worker stored before efforts existed without an effort, so its bytes do not change', () => {
    const record = buildRunHistoryRecord(runWith({ label: 'w', modelId: 'm' }), RUN)
    expect(Object.keys(record.attempts[0]?.worker ?? {})).not.toContain('effort')
    expect(prettyJson(record)).not.toContain('effort')
  })

  it('refuses to export, and refuses to import, an effort that is not low, medium or high', () => {
    expect(domainErrorOf(() => buildRunHistoryRecord(runWith({ label: 'w', effort: 'extreme' }), RUN)).code).toBe('internal')
    const text = prettyJson(runRecord([{ ...(attempt(1, 1, 'accepted') as object), worker: { label: 'w', effort: 'extreme' } }]))
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, text, 'run.json')).code).toBe('import_rejected')
  })
})

describe('run history attachments', () => {
  const REF = {
    id: idOf('attachment', 1),
    sha256: 'a'.repeat(64),
    mime: 'image/png',
    bytes: 10,
    width: 4,
    height: 3,
    label: 'shot',
    purpose: 'evidence'
  }

  it('parses evidence that names no attachments, with no attachments key', () => {
    const text = prettyJson(runRecord([{ ...(attempt(1, 1, 'accepted') as object), evidence: { checks: [], criteria: [], notes: 'ok' } }]))
    const record = parseRecord(runHistoryRecord, text, 'run.json')
    expect(record.attempts[0]?.evidence).toEqual({ checks: [], criteria: [], notes: 'ok' })
  })

  it('round-trips the references an attempt carries', () => {
    const text = prettyJson(runRecord([{ ...(attempt(1, 1, 'accepted') as object), evidence: { checks: [], criteria: [], notes: '', attachments: [REF] } }]))
    const record = parseRecord(runHistoryRecord, text, 'run.json')
    expect(record.attempts[0]?.evidence?.attachments).toEqual([REF])
    expect(parseRecord(runHistoryRecord, prettyJson(record), 'run.json')).toEqual(record)
  })

  it('refuses a reference with bytes stored in the record', () => {
    const text = prettyJson(
      runRecord([{ ...(attempt(1, 1, 'accepted') as object), evidence: { checks: [], criteria: [], notes: '', attachments: [{ ...REF, data: 'AAAA' }] } }])
    )
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, text, 'run.json')).code).toBe('import_rejected')
  })
})

const RK1 = idOf('rowCheck', 1)
const RK2 = idOf('rowCheck', 2)
const ROW_COMMIT = 'abcdef0123456789abcdef0123456789abcdef01'

function rowCheckEntry(id: string, number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    number,
    sprintId: sid(1),
    row: 1,
    commit: ROW_COMMIT,
    checks: [{ name: 'combined tests', status: 'failed', detail: '2 failed' }],
    recordedBy: 'orchestrator',
    createdAt: T0,
    ...overrides
  }
}

function withRowChecks(entries: unknown[]): unknown {
  return { ...(runRecord([]) as object), rowChecks: entries }
}

function runWithChecks(): Db {
  const db = seededDb()
  insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
  insertRowCheck(db, { id: RK2, runId: RUN, sprintId: sid(1), number: 2, row: 2, checks: [{ name: 'tests', status: 'passed', detail: '' }] })
  insertRowCheck(db, { id: RK1, runId: RUN, sprintId: sid(1), number: 1, checks: [{ name: 'combined tests', status: 'failed', detail: '2 failed' }] })
  return db
}

describe('run history row checks', () => {
  it("exports a run's row checks in the order they were recorded and parses them back", () => {
    const record = buildRunHistoryRecord(runWithChecks(), RUN)
    expect(record.rowChecks).toEqual([
      rowCheckEntry(RK1, 1),
      rowCheckEntry(RK2, 2, { row: 2, checks: [{ name: 'tests', status: 'passed', detail: '' }] })
    ])
    expect(parseRecord(runHistoryRecord, prettyJson(record), 'run.json')).toEqual(record)
  })

  it('leaves the key out for a run without row checks, so a run recorded before them keeps its bytes', () => {
    const db = seededDb()
    insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
    const record = buildRunHistoryRecord(db, RUN)
    expect(Object.keys(record)).not.toContain('rowChecks')
    expect(prettyJson(record)).not.toContain('rowChecks')
  })

  it('accepts a run history that has none, and one that lists them', () => {
    expect(firstIssue(runRecord([]))).toBe('ok')
    expect(firstIssue(withRowChecks([rowCheckEntry(RK1, 1), rowCheckEntry(RK2, 2)]))).toBe('ok')
  })
})

describe('run history row check validation', () => {
  it.each([
    ['a commit that is not a hash', { commit: 'main' }],
    ['a commit that is too short', { commit: 'abc12' }],
    ['no check entries', { checks: [] }],
    ['an entry with an unknown status', { checks: [{ name: 'x', status: 'maybe', detail: '' }] }],
    ['row 0', { row: 0 }],
    ['number 0', { number: 0 }],
    ['an id of another kind', { id: idOf('attempt', 1) }],
    ['an unknown key', { passed: true }]
  ])('refuses to import a row check with %s', (_label, overrides) => {
    const text = prettyJson(withRowChecks([rowCheckEntry(RK1, 1, overrides)]))
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, text, 'run.json')).code).toBe('import_rejected')
  })

  it('rejects a repeated row check id or number', () => {
    expect(firstIssue(withRowChecks([rowCheckEntry(RK1, 1), rowCheckEntry(RK1, 2)]))).toBe(`Duplicate row check id: ${RK1}`)
    expect(firstIssue(withRowChecks([rowCheckEntry(RK1, 1), rowCheckEntry(RK2, 1)]))).toBe('Duplicate row check number: 1')
  })
})

const DV1 = idOf('deliveryCheck', 1)
const DV2 = idOf('deliveryCheck', 2)

const CHECK_VERDICT = {
  checks: [
    { name: 'on target branch', status: 'passed', detail: '' },
    { name: 'installed', status: 'failed', detail: 'installed 1.1.0' }
  ],
  reasons: ['The installed app runs 1.1.0, older than release 1.2.0.'],
  releaseVersion: '1.2.0',
  installedVersion: '1.1.0'
}

function deliveryCheckEntry(id: string, number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    number,
    sprintId: sid(1),
    kind: 'check',
    commit: ROW_COMMIT,
    releaseTag: 'v1.2.0',
    verdict: CHECK_VERDICT,
    recordedBy: 'server',
    createdAt: T0,
    ...overrides
  }
}

function waiverEntry(id: string, number: number): Record<string, unknown> {
  return deliveryCheckEntry(id, number, {
    kind: 'waiver',
    commit: null,
    releaseTag: null,
    verdict: { reason: 'Released by hand.' },
    recordedBy: 'desktop'
  })
}

function withDeliveryChecks(entries: unknown[]): unknown {
  return { ...(runRecord([]) as object), deliveryChecks: entries }
}

describe('run history delivery checks', () => {
  it("exports a run's check and waiver in the order they were recorded and parses them back", () => {
    const db = seededDb()
    insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
    insertDeliveryCheck(db, { id: DV2, runId: RUN, sprintId: sid(1), number: 2, kind: 'waiver' })
    insertDeliveryCheck(db, { id: DV1, runId: RUN, sprintId: sid(1), number: 1, verdict: CHECK_VERDICT })
    const record = buildRunHistoryRecord(db, RUN)
    expect(record.deliveryChecks).toEqual([deliveryCheckEntry(DV1, 1), waiverEntry(DV2, 2)])
    expect(parseRecord(runHistoryRecord, prettyJson(record), 'run.json')).toEqual(record)
  })

  it('leaves the key out for a run without delivery checks, so a run recorded before them exports byte-identically', () => {
    const db = seededDb()
    insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
    const record = buildRunHistoryRecord(db, RUN)
    expect(Object.keys(record)).not.toContain('deliveryChecks')
    const text = prettyJson(record)
    expect(text).not.toContain('deliveryChecks')
    expect(prettyJson(parseRecord(runHistoryRecord, text, 'run.json'))).toBe(text)
    expect(prettyJson(buildRunHistoryRecord(db, RUN))).toBe(text)
  })

  it('accepts a run history that has none, and one that lists a check and a waiver', () => {
    expect(firstIssue(runRecord([]))).toBe('ok')
    expect(firstIssue(withDeliveryChecks([deliveryCheckEntry(DV1, 1), waiverEntry(DV2, 2)]))).toBe('ok')
    expect(firstIssue(withDeliveryChecks([deliveryCheckEntry(DV1, 1, { verdict: { ...CHECK_VERDICT, checks: [] }, commit: null })]))).toBe('ok')
  })
})

describe('run history delivery check validation', () => {
  it.each([
    ['a kind other than check or waiver', { kind: 'other' }],
    ['a commit that is not a hash', { commit: 'main' }],
    ['number 0', { number: 0 }],
    ['an id of another kind', { id: idOf('rowCheck', 1) }],
    ['an unknown key', { passed: true }],
    ['a check verdict holding a waiver reason', { verdict: { reason: 'skip' } }],
    ['a check verdict with an unknown key', { verdict: { ...CHECK_VERDICT, passed: true } }],
    ['an entry with an unknown status', { verdict: { ...CHECK_VERDICT, checks: [{ name: 'x', status: 'maybe', detail: '' }] } }],
    ['a waiver with a check verdict', { kind: 'waiver' }],
    ['a waiver without a reason', { kind: 'waiver', verdict: {} }]
  ])('refuses to import a delivery check with %s', (_label, overrides) => {
    const text = prettyJson(withDeliveryChecks([deliveryCheckEntry(DV1, 1, overrides)]))
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, text, 'run.json')).code).toBe('import_rejected')
  })

  it('rejects a repeated delivery check id or number', () => {
    expect(firstIssue(withDeliveryChecks([deliveryCheckEntry(DV1, 1), waiverEntry(DV1, 2)]))).toBe(`Duplicate delivery check id: ${DV1}`)
    expect(firstIssue(withDeliveryChecks([deliveryCheckEntry(DV1, 1), waiverEntry(DV2, 1)]))).toBe('Duplicate delivery check number: 1')
  })
})

const INCREMENT_COMMIT = 'c'.repeat(40)

const INCREMENT = {
  branch: 'epic/seeded',
  commit: INCREMENT_COMMIT,
  parent: 'b'.repeat(40),
  base: { kind: 'epic_start', commit: 'a'.repeat(40) },
  passed: false,
  reasons: ['Commit ccccccc has 2 parents (a merge commit).'],
  checks: [
    { name: 'One parent', status: 'failed', detail: 'Commit ccccccc has 2 parents (a merge commit).' },
    { name: 'After the base commit', status: 'skipped', detail: 'no start commit' }
  ],
  verifiedAt: T0
}

function runWithIncrement(increment?: unknown): Db {
  const db = seededDb()
  insertRun(db, { id: RUN, epicId: EPIC, revisionId: REV })
  insertAttempt(db, { id: idOf('attempt', 1), runId: RUN, ticketId: tid(1), revisionId: REV, state: 'submitted', increment })
  insertAttempt(db, { id: idOf('attempt', 2), runId: RUN, ticketId: tid(2), revisionId: REV, state: 'accepted' })
  return db
}

function withIncrement(overrides: Record<string, unknown>): unknown {
  return runRecord([{ ...(attempt(1, 1, 'submitted') as object), increment: { ...INCREMENT, ...overrides } }])
}

describe('run history sprint increments', () => {
  it('exports the verdict on the attempt that named the increment and parses it back', () => {
    const record = buildRunHistoryRecord(runWithIncrement(INCREMENT), RUN)
    expect(record.attempts.find((item) => item.id === idOf('attempt', 1))?.increment).toEqual(INCREMENT)
    expect(parseRecord(runHistoryRecord, prettyJson(record), 'run.json')).toEqual(record)
  })

  it('leaves the key out of every attempt that named none, so history recorded before increments keeps its bytes', () => {
    const record = buildRunHistoryRecord(runWithIncrement(), RUN)
    for (const item of record.attempts) {
      expect(Object.keys(item)).not.toContain('increment')
    }
    expect(prettyJson(record)).not.toContain('increment')
  })

  it('accepts a verdict that passed, one without a parent, and one measured against nothing', () => {
    const passed = { passed: true, reasons: [], checks: [{ name: 'Squashed, not merged', status: 'passed', detail: '' }] }
    expect(firstIssue(withIncrement(passed))).toBe('ok')
    expect(firstIssue(withIncrement({ parent: null, base: { kind: 'none', commit: null } }))).toBe('ok')
    expect(firstIssue(withIncrement({ base: { kind: 'previous_increment', commit: 'd'.repeat(40) } }))).toBe('ok')
  })

  it.each([
    ['a commit that is not a hash', { commit: 'main' }],
    ['a parent that is not a hash', { parent: 'HEAD~1' }],
    ['an unknown base kind', { base: { kind: 'tag', commit: null } }],
    ['a base commit that is not a hash', { base: { kind: 'epic_start', commit: 'start' } }],
    ['no verdict', { passed: undefined }],
    ['a verdict that is not a boolean', { passed: 'yes' }],
    ['reasons that are not a list', { reasons: 'because' }],
    ['a check with an unknown status', { checks: [{ name: 'x', status: 'maybe', detail: '' }] }],
    ['a verification time that is not a date', { verifiedAt: 'yesterday' }],
    ['an unknown key', { merged: true }]
  ])('refuses to import a verdict with %s', (_label, overrides) => {
    const text = prettyJson(withIncrement(overrides))
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, text, 'run.json')).code).toBe('import_rejected')
  })

  it('refuses to export a stored verdict that the record format would not import', () => {
    expect(domainErrorOf(() => buildRunHistoryRecord(runWithIncrement({ ...INCREMENT, commit: 'main' }), RUN)).code).toBe('internal')
  })
})

describe('plan snapshots with acceptance nodes', () => {
  function acceptanceBundle(): ReturnType<typeof makeBundle> {
    const bundle = makeBundle([[1, 2]])
    bundle.tickets[1] = makeTicket(2, {
      kind: 'acceptance',
      title: 'Sprint 1 acceptance',
      acceptanceCriteria: [{ id: 'c1', text: 'DM-1 verified', covers: tid(1) }]
    })
    return bundle
  }

  function dbWith(bundle: ReturnType<typeof makeBundle>): Db {
    const db = createTestDb()
    insertEpic(db, { id: EPIC, title: 'Seeded epic', status: 'in_progress', currentRevisionId: REV })
    insertRevision(db, { id: REV, epicId: EPIC, number: 1, bundle })
    return db
  }

  it('exports the kind and the covered ticket, and parses them back to the same bytes', () => {
    const record = buildSnapshotRecord(dbWith(acceptanceBundle()), REV)
    expect(record.bundle.tickets[1]).toMatchObject({
      kind: 'acceptance',
      acceptanceCriteria: [{ id: 'c1', text: 'DM-1 verified', covers: tid(1) }]
    })
    const text = prettyJson(record)
    expect(prettyJson(parseRecord(snapshotRecord, text, 'snapshot.json'))).toBe(text)
    expect(record.contentHash).toBe(contentHash(acceptanceBundle()))
  })

  it('leaves a snapshot of work tickets without a kind or covers key', () => {
    const text = prettyJson(buildSnapshotRecord(dbWith(makeBundle([[1, 2]])), REV))
    expect(text).not.toContain('"kind"')
    expect(text).not.toContain('"covers"')
  })

  it('refuses to import a snapshot whose covers is not a stable ticket id', () => {
    const record = buildSnapshotRecord(dbWith(acceptanceBundle()), REV)
    const text = prettyJson(record).replace(`"covers": "${tid(1)}"`, '"covers": "DM-1"')
    expect(text).toContain('"covers": "DM-1"')
    expect(domainErrorOf(() => parseRecord(snapshotRecord, text, 'snapshot.json')).code).toBe('import_rejected')
  })
})

describe('the project record and the repository it belongs to', () => {
  it('accepts a recorded repository folder, which a database-only project needs', () => {
    const record = { ...PROJECT, repoRoot: '/work/api' }
    expect(parseRecord(projectRecord, prettyJson(record), PATH)).toEqual(record)
  })

  it('accepts a record without one, so an existing project parses and re-serializes unchanged', () => {
    expect(parseRecord(projectRecord, prettyJson(PROJECT), PATH).repoRoot).toBeUndefined()
  })

  it.each([
    ['an empty path', ''],
    ['a path longer than the limit', 'x'.repeat(4097)]
  ])('rejects %s', (_label, repoRoot) => {
    expect(rejection(() => parseRecord(projectRecord, prettyJson({ ...PROJECT, repoRoot }), PATH)).code).toBe(
      'import_rejected'
    )
  })
})

describe('run history per-repository increments', () => {
  const INCREMENTS = [
    { repo: 'alpha', ...INCREMENT },
    { repo: 'beta', ...INCREMENT, commit: 'd'.repeat(40), passed: true, reasons: [], checks: [] }
  ]

  it('exports a folder of repositories\' verdicts under increments and parses them back', () => {
    const record = buildRunHistoryRecord(runWithIncrement(INCREMENTS), RUN)
    const named = record.attempts.find((item) => item.id === idOf('attempt', 1))
    expect(named?.increments).toEqual(INCREMENTS)
    expect(named).not.toHaveProperty('increment')
    const text = prettyJson(record)
    expect(prettyJson(parseRecord(runHistoryRecord, text, 'run.json'))).toBe(text)
  })

  it('re-serializes a single repository\'s record byte for byte, without an increments key', () => {
    const text = prettyJson(buildRunHistoryRecord(runWithIncrement(INCREMENT), RUN))
    expect(text).not.toContain('"increments"')
    expect(text).not.toContain('"repo"')
    expect(prettyJson(parseRecord(runHistoryRecord, text, 'run.json'))).toBe(text)
  })

  it('refuses a verdict without its repository, and an attempt that names both shapes', () => {
    const withoutRepo = runRecord([{ ...(attempt(1, 1, 'submitted') as object), increments: [INCREMENT] }])
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, prettyJson(withoutRepo), 'run.json')).code).toBe('import_rejected')
    const both = runRecord([{ ...(attempt(1, 1, 'submitted') as object), increment: INCREMENT, increments: INCREMENTS }])
    expect(domainErrorOf(() => parseRecord(runHistoryRecord, prettyJson(both), 'run.json')).code).toBe('import_rejected')
  })
})
