import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { AttachmentRef } from '../../shared/domain/views'
import { createSavedEpic } from '../../test/authoring'
import { makeBundle, tid } from '../../test/bundles'
import { pdfBytes, pngBytes } from '../../test/images'
import { copyTracked, createRepoEnv, createStubGit, flush, importerDeps, initProject, type RepoEnv, saveRevision } from '../../test/repoEnv'
import { idOf } from '../../test/repoFixtures'
import { createTestCtx, type TestCtx, withRole } from '../../test/testContext'
import { claimAttachments, createStagedAttachment, getAttachment, listAttachmentRefs } from '../services/attachments'
import { claimTicket } from '../services/attempts'
import { startRun } from '../services/runs'
import { registerEvidenceAttachments, registerTicketAttachments } from './attachmentImport'
import { reconcileRepository } from './importer'
import { ownedPaths } from './paths'

const NOW = '2026-11-06T00:00:00.000Z'

/** A valid ref whose row is gone, so registering it would insert a row. */
function unregisteredRef(ctx: TestCtx): AttachmentRef {
  const view = getAttachment(ctx, createStagedAttachment(ctx, { bytes: pngBytes(5, 4), label: 'mockup', purpose: 'reference' }).id)
  ctx.db.run('DELETE FROM attachments WHERE id = ?', view.id)
  const { id, sha256, mime, bytes, width, height, label, purpose } = view
  return { id, sha256, mime, bytes, width, height, label, purpose }
}

function setSavedBundle(ctx: TestCtx, revisionId: string, bundle: unknown, savedAt: string | null = NOW): void {
  ctx.db.run('UPDATE plan_revisions SET bundle_json = ?, saved_at = ? WHERE id = ?', JSON.stringify(bundle), savedAt, revisionId)
}

function rows(ctx: TestCtx): { id: string; owner_id: string; created_at: string }[] {
  return ctx.db.all('SELECT id, owner_id, created_at FROM attachments ORDER BY id')
}

describe('registering ticket images from saved revisions', () => {
  it('skips a bundle without a ticket list and tickets that are malformed or name no valid image', () => {
    const ctx = createTestCtx()
    const { revisionId, refMap } = createSavedEpic(ctx)
    const ref = unregisteredRef(ctx)
    setSavedBundle(ctx, revisionId, { tickets: 'none', attachments: [ref] })
    registerTicketAttachments(ctx.db, NOW)
    expect(rows(ctx)).toEqual([])
    setSavedBundle(ctx, revisionId, {
      tickets: [null, { id: 7, attachments: [ref] }, { id: refMap.a, attachments: 'none' }, { id: refMap.b, attachments: [{ id: 'bad' }] }]
    })
    registerTicketAttachments(ctx.db, NOW)
    expect(rows(ctx)).toEqual([])
  })

  it('skips a ticket the database does not track', () => {
    const ctx = createTestCtx()
    const { revisionId } = createSavedEpic(ctx)
    setSavedBundle(ctx, revisionId, { tickets: [{ id: 'tk_untracked', attachments: [unregisteredRef(ctx)] }] })
    registerTicketAttachments(ctx.db, NOW)
    expect(rows(ctx)).toEqual([])
  })

  it('registers a valid image once, dated by the import when the revision has no save time', () => {
    const ctx = createTestCtx()
    const { revisionId, refMap } = createSavedEpic(ctx)
    const ref = unregisteredRef(ctx)
    setSavedBundle(ctx, revisionId, { tickets: [{ id: refMap.a, attachments: [{ id: 'bad' }, ref] }] }, null)
    registerTicketAttachments(ctx.db, NOW)
    registerTicketAttachments(ctx.db, '2027-01-01T00:00:00.000Z')
    expect(rows(ctx)).toEqual([{ id: ref.id, owner_id: refMap.a, created_at: NOW }])
  })
})

describe('registering evidence images from submissions', () => {
  function attemptWithEvidence(ctx: TestCtx, evidence: unknown): string {
    const { epicId, refMap } = createSavedEpic(ctx)
    const run = startRun(withRole(ctx, 'orchestrator'), { epicId })
    const attemptId = claimTicket(ctx, { runId: run.id, ticketId: refMap.a, worker: { label: 'worker-1' } }).attempt.id
    ctx.db.run('UPDATE attempts SET evidence_json = ?, submitted_at = NULL WHERE id = ?', JSON.stringify(evidence), attemptId)
    return attemptId
  }

  it('skips an evidence record whose attachments are not a list', () => {
    const ctx = createTestCtx()
    attemptWithEvidence(ctx, { attachments: 'none' })
    registerEvidenceAttachments(ctx.db, NOW)
    expect(rows(ctx)).toEqual([])
  })

  it('registers the valid images only, dated by the import when the attempt has no submit time', () => {
    const ctx = createTestCtx()
    const ref = unregisteredRef(ctx)
    const attemptId = attemptWithEvidence(ctx, { attachments: [{ id: 'bad' }, ref] })
    registerEvidenceAttachments(ctx.db, NOW)
    expect(rows(ctx)).toEqual([{ id: ref.id, owner_id: attemptId, created_at: NOW }])
  })
})

// ─── DM-1137: a document ref imports with NULL dimensions ───
describe('registering document references', () => {
  it('inserts a saved PDF ref on its ticket with NULL width and height', () => {
    const ctx = createTestCtx()
    const { revisionId, refMap } = createSavedEpic(ctx)
    const view = getAttachment(ctx, createStagedAttachment(ctx, { bytes: pdfBytes(), label: 'resume', purpose: 'reference' }).id)
    ctx.db.run('DELETE FROM attachments WHERE id = ?', view.id)
    const { id, sha256, mime, bytes, label, purpose } = view
    setSavedBundle(ctx, revisionId, { tickets: [{ id: refMap.a, attachments: [{ id, sha256, mime, bytes, label, purpose }] }] })
    registerTicketAttachments(ctx.db, NOW)
    expect(ctx.db.all('SELECT id, mime, width, height, owner_id FROM attachments')).toEqual([
      { id, mime: 'application/pdf', width: null, height: null, owner_id: refMap.a }
    ])
  })
})
// ─── End DM-1137 ───

// ─── DM-1138: documents export to and import from repo-mode attachment folders ───
const DOC_EPIC = idOf('epic', 1)

interface DocumentFixture {
  source: RepoEnv
  ids: { pdf: string; md: string }
  bytes: { pdf: Buffer; md: Buffer }
}

/** A repo-mode source whose saved plan names a PDF and a Markdown attachment on its first ticket, flushed to files. */
function documentSource(): DocumentFixture {
  const source = createRepoEnv({ root: '/source', mode: 'repo' })
  initProject(source)
  const ctx = createTestCtx({ db: source.db, clock: source.clock })
  saveRevision(source, { epicId: DOC_EPIC, revisionId: idOf('revision', 1), number: 1, bundle: makeBundle([[1, 2]], [[1, 2]]) })
  const bytes = { pdf: pdfBytes('cv'), md: Buffer.from('# Cover letter\n\nHello.\n') }
  const pdf = createStagedAttachment(ctx, { bytes: bytes.pdf, label: 'resume', purpose: 'reference' }).id
  const md = createStagedAttachment(ctx, { bytes: bytes.md, label: 'letter', purpose: 'reference', declaredMime: 'text/markdown' }).id
  claimAttachments(ctx, [pdf, md], { kind: 'ticket', id: tid(1) })
  const bundle = makeBundle([[1, 2]], [[1, 2]])
  const refs = listAttachmentRefs(source.db, { kind: 'ticket', id: tid(1) })
  bundle.tickets = bundle.tickets.map((ticket) => (ticket.id === tid(1) ? { ...ticket, attachments: refs } : ticket))
  saveRevision(source, { epicId: DOC_EPIC, revisionId: idOf('revision', 2), number: 2, bundle, baseRevisionId: idOf('revision', 1) })
  source.db.run("INSERT INTO outbox (kind, epic_id, state, created_at) VALUES ('epic_state', ?, 'pending', ?)", DOC_EPIC, NOW)
  expect(flush(source)).toMatchObject({ failed: 0 })
  return { source, ids: { pdf, md }, bytes }
}

function documentRows(env: RepoEnv): unknown[] {
  return env.db.all('SELECT id, sha256, mime, bytes, width, height, label, purpose, owner_kind, owner_id, missing, data FROM attachments ORDER BY id')
}

function sha256Of(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function cloneOf(source: RepoEnv): { target: RepoEnv; reconcile: () => ReturnType<typeof reconcileRepository> } {
  const target = createRepoEnv({ root: '/clone' })
  copyTracked(source, target)
  const deps = importerDeps(target, createStubGit('main'))
  return { target, reconcile: () => reconcileRepository(deps) }
}

describe('document attachments in repo-mode folders', () => {
  it('exports a PDF and a Markdown file with sidecars under the epic, and re-import restores identical rows', () => {
    const { source, ids, bytes } = documentSource()
    const paths = ownedPaths(source.layout)
    const folder = { kind: 'epic', id: DOC_EPIC } as const
    const pdfFile = paths.attachmentFile(folder, sha256Of(bytes.pdf), 'application/pdf')
    const mdFile = paths.attachmentFile(folder, sha256Of(bytes.md), 'text/markdown')
    expect([pdfFile.endsWith('.pdf'), mdFile.endsWith('.md')]).toEqual([true, true])
    expect(Buffer.from(source.fs.getBytes(pdfFile) ?? []).equals(bytes.pdf)).toBe(true)
    expect(Buffer.from(source.fs.getBytes(mdFile) ?? []).equals(bytes.md)).toBe(true)
    const sidecar = JSON.parse(source.fs.readFile(paths.attachmentSidecarFile(folder, ids.pdf))) as Record<string, unknown>
    expect(Object.keys(sidecar).sort()).toEqual(['createdAt', 'createdBy', 'id', 'sha256'])
    expect(source.fs.exists(paths.attachmentSidecarFile(folder, ids.md))).toBe(true)
    const { target, reconcile } = cloneOf(source)
    expect(reconcile().rejected).toEqual([])
    expect(documentRows(target)).toEqual(documentRows(source))
    expect(listAttachmentRefs(target.db, { kind: 'ticket', id: tid(1) })).toEqual(listAttachmentRefs(source.db, { kind: 'ticket', id: tid(1) }))
  })

  it('refuses a .pdf file whose bytes are not a PDF, and flags the row missing', () => {
    const { source, ids } = documentSource()
    const fake = Buffer.from('not a pdf at all\n')
    const folder = { kind: 'epic', id: DOC_EPIC } as const
    const paths = ownedPaths(source.layout)
    source.fs.putBytes(paths.attachmentFile(folder, sha256Of(fake), 'application/pdf'), fake)
    const { target, reconcile } = cloneOf(source)
    reconcile()
    target.db.run('UPDATE attachments SET sha256 = ?, bytes = ?, data = NULL, missing = 0 WHERE id = ?', sha256Of(fake), fake.length, ids.pdf)
    const result = reconcile()
    expect(result.rejected).toEqual([expect.objectContaining({ message: expect.stringContaining('Unsupported attachment type') })])
    expect(target.db.get('SELECT missing, data FROM attachments WHERE id = ?', ids.pdf)).toEqual({ missing: 1, data: null })
  })

  it('refuses a .md file that holds a PDF as a mismatched type', () => {
    const { source, ids } = documentSource()
    const pdf = pdfBytes('posing')
    const paths = ownedPaths(source.layout)
    source.fs.putBytes(paths.attachmentFile({ kind: 'epic', id: DOC_EPIC }, sha256Of(pdf), 'text/markdown'), pdf)
    const { target, reconcile } = cloneOf(source)
    reconcile()
    target.db.run('UPDATE attachments SET sha256 = ?, bytes = ?, data = NULL, missing = 0 WHERE id = ?', sha256Of(pdf), pdf.length, ids.md)
    expect(reconcile().rejected).toEqual([expect.objectContaining({ message: expect.stringContaining('application/pdf file named as text/markdown') })])
  })
})
// ─── End DM-1138 ───
