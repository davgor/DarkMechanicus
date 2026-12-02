import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { AttachmentRef } from '../../shared/domain/views'
import { captureError, createSavedEpic, draftRevisionOf, saveNow } from '../../test/authoring'
import { pdfBytes, pngBytes } from '../../test/images'
import { createMemoryFs } from '../../test/memoryFs'
import { createTestCtx, type TestCtx, withRole } from '../../test/testContext'
import { contentHash } from '../canonical'
import { planBundle } from '../schemas'
import { flushOutbox } from '../repo/finalizer'
import { resolveLayout } from '../repo/layout'
import { parseRecord, snapshotRecord } from '../repo/portable'
import { attachmentRefOf, claimAttachments, createStagedAttachment, getAttachment, pruneStagedAttachments } from './attachments'
import { claimTicket } from './attempts'
import { updatePlanDraft } from './drafts'
import { createEpic } from './epics'
import { completeSavedRevision, getPlan, requestSave } from './plans'
import { startRun } from './runs'
import { checkSavedTicketAttachments } from './ticketAttachments'

const FIXTURE_ROOT = fileURLToPath(new URL('../../test/fixtures/portable-history', import.meta.url))

/** Snapshots committed before the image-attachments epic: their tickets carry no `attachments` key. */
const PRE_EPIC_SNAPSHOTS = [
  'epics/ep_01m3txy30qavmd5wewct90804g/snapshots/rv_01m3txzpv9ws6fbj6p211ghkn9.json',
  'epics/ep_01m418epbg8qkqa2e2krvdkqk5/snapshots/rv_01m464qr300pd5y24xgjt2qy14.json'
]

function stage(ctx: TestCtx, purpose: 'reference' | 'evidence' = 'reference'): string {
  return createStagedAttachment(ctx, { bytes: pngBytes(4, 3), label: 'mockup', purpose }).id
}

function stageMany(ctx: TestCtx, count: number): string[] {
  return Array.from({ length: count }, () => stage(ctx))
}

function setImages(ctx: TestCtx, epicId: string, ticket: string, attachments: string[]): void {
  updatePlanDraft(ctx, { epicId, ops: [{ op: 'update_ticket', ticket, patch: { attachments } }] })
}

function draftImages(ctx: TestCtx, epicId: string, ticketId: string): AttachmentRef[] | undefined {
  return getPlan(ctx, { epicId, view: 'draft' }).bundle.tickets.find((ticket) => ticket.id === ticketId)?.attachments
}

function ownerOf(ctx: TestCtx, id: string): string | null {
  return getAttachment(ctx, id).owner?.id ?? null
}

function editRefusal(ctx: TestCtx, epicId: string, ticket: string, attachments: string[]): string | undefined {
  return captureError(() => setImages(ctx, epicId, ticket, attachments)).code
}

describe('saved plan hashes', () => {
  it('recomputes a pre-epic snapshot to its stored content hash', () => {
    for (const path of PRE_EPIC_SNAPSHOTS) {
      const record = parseRecord(snapshotRecord, readFileSync(resolve(FIXTURE_ROOT, path), 'utf8'), path)
      expect(record.bundle.tickets.length).toBeGreaterThan(0)
      expect(record.bundle.tickets.some((ticket) => Object.hasOwn(ticket, 'attachments'))).toBe(false)
      expect(contentHash(record.bundle)).toBe(record.contentHash)
    }
  })

  // DM-1137: a plan saved with image refs before documents existed keeps its content hash. The fixture was generated
  // from the pre-change code (two image refs on one ticket) and its stored hash never changes.
  it('recomputes a saved image-ticket bundle to its stored hash, before and after the bundle schema parses it', () => {
    const path = fileURLToPath(new URL('../../test/fixtures/image-ticket-bundle.json', import.meta.url))
    const saved = JSON.parse(readFileSync(path, 'utf8')) as { bundle: unknown; contentHash: string }
    expect(saved.contentHash).toBe('sha256:54168e5b51f9d0b982c8d34669c4fc4e4d19a79945a8cdfaba0e545af971159a')
    expect(contentHash(saved.bundle)).toBe(saved.contentHash)
    const parsed = planBundle.parse(saved.bundle)
    expect(parsed.tickets[0]?.attachments).toEqual([
      expect.objectContaining({ mime: 'image/png', width: 640, height: 480 }),
      expect.objectContaining({ mime: 'image/jpeg', width: 1024, height: 768 })
    ])
    expect(contentHash(parsed)).toBe(saved.contentHash)
  })
})

// ─── DM-1137: document references on tickets ───
describe('document references on tickets', () => {
  function stageDocuments(ctx: TestCtx): { pdf: string; markdown: string } {
    const pdf = createStagedAttachment(ctx, { bytes: pdfBytes(), label: 'Resume', purpose: 'reference' }).id
    const markdown = createStagedAttachment(ctx, {
      bytes: Buffer.from('# Charter\n', 'utf8'),
      label: 'Charter',
      purpose: 'reference',
      declaredMime: 'text/markdown'
    }).id
    return { pdf, markdown }
  }

  it('saves a draft ticket naming a PDF and a Markdown reference and claims both for the ticket', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const { pdf, markdown } = stageDocuments(ctx)
    setImages(ctx, epicId, refMap.a, [pdf, markdown])
    const refs = draftImages(ctx, epicId, refMap.a)
    expect(refs).toEqual([
      { id: pdf, sha256: expect.any(String), mime: 'application/pdf', bytes: pdfBytes().length, label: 'Resume', purpose: 'reference' },
      { id: markdown, sha256: expect.any(String), mime: 'text/markdown', bytes: 10, label: 'Charter', purpose: 'reference' }
    ])
    for (const ref of refs ?? []) expect(Object.keys(ref)).not.toContain('width')

    saveNow(ctx, epicId)
    for (const id of [pdf, markdown]) expect(getAttachment(ctx, id).owner).toEqual({ kind: 'ticket', id: refMap.a })
    expect(ctx.db.all("SELECT id, owner_kind, width, height FROM attachments WHERE owner_kind = 'ticket' ORDER BY id")).toEqual(
      [pdf, markdown].sort().map((id) => ({ id, owner_kind: 'ticket', width: null, height: null }))
    )
    const saved = getPlan(ctx, { epicId, view: 'saved' })
    expect(saved.bundle.tickets.find((ticket) => ticket.id === refMap.a)?.attachments?.map((ref) => ref.mime)).toEqual([
      'application/pdf',
      'text/markdown'
    ])
    expect(contentHash(saved.bundle)).toBe(saved.contentHash)
  })

  it('refuses a document staged as evidence, like an image', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const evidence = createStagedAttachment(ctx, { bytes: pdfBytes(), label: 'Proof', purpose: 'evidence' }).id
    expect(editRefusal(ctx, epicId, refMap.a, [evidence])).toBe('invalid_input')
  })

  it('keeps an image ref and a document ref apart by shape: dimensions only on the image', () => {
    const ctx = createTestCtx()
    const image = createStagedAttachment(ctx, { bytes: pngBytes(4, 3), label: 'mockup', purpose: 'reference' })
    const document = createStagedAttachment(ctx, { bytes: pdfBytes(), label: 'spec', purpose: 'reference' })
    expect(Object.keys(attachmentRefOf(image))).toEqual(['id', 'sha256', 'mime', 'bytes', 'width', 'height', 'label', 'purpose'])
    expect(Object.keys(attachmentRefOf(document))).toEqual(['id', 'sha256', 'mime', 'bytes', 'label', 'purpose'])
  })
})
// ─── End DM-1137 ───

describe('draft ops name reference images on tickets', () => {
  it('turns staged ids into refs on the ticket and leaves the images staged', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const ids = stageMany(ctx, 2)
    setImages(ctx, epicId, refMap.a, ids)
    expect(draftImages(ctx, epicId, refMap.a)?.map((ref) => ref.id)).toEqual(ids)
    expect(draftImages(ctx, epicId, refMap.a)?.[0]).toMatchObject({ mime: 'image/png', width: 4, height: 3, purpose: 'reference' })
    expect(ids.map((id) => ownerOf(ctx, id))).toEqual([null, null])
    setImages(ctx, epicId, refMap.a, [])
    expect(draftImages(ctx, epicId, refMap.a)).toBeUndefined()
  })

  it('refuses unknown, evidence, repeated and too many ids', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    expect(editRefusal(ctx, epicId, refMap.a, ['im_00000000000000000000000zzz'])).toBe('not_found')
    expect(editRefusal(ctx, epicId, refMap.a, [stage(ctx, 'evidence')])).toBe('invalid_input')
    const id = stage(ctx)
    expect(editRefusal(ctx, epicId, refMap.a, [id, id])).toBe('invalid_input')
    expect(editRefusal(ctx, epicId, refMap.a, stageMany(ctx, 21))).toBe('capacity_exceeded')
    expect(draftRevisionOf(ctx, epicId)).toBeNull()
  })

  it('refuses an image owned by another record, or shown on a ticket of another draft', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const owned = stage(ctx)
    claimAttachments(ctx, [owned], { kind: 'ticket', id: refMap.b })
    expect(editRefusal(ctx, epicId, refMap.a, [owned])).toBe('conflict')
    setImages(ctx, epicId, refMap.b, [owned])
    expect(draftImages(ctx, epicId, refMap.b)?.map((ref) => ref.id)).toEqual([owned])
    const shared = stage(ctx)
    const other = createEpic(ctx, { title: 'Other' })
    updatePlanDraft(ctx, { epicId: other.id, ops: [{ op: 'add_ticket', sprint: '1', ticket: { title: 'Elsewhere', attachments: [shared] } }] })
    expect(editRefusal(ctx, epicId, refMap.a, [shared])).toBe('conflict')
  })
})

describe('the prune keeps planned images', () => {
  it('keeps an old staged image a draft names and deletes an old one nobody names', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    ctx.clock.set('2026-03-01T00:00:00.000Z')
    const planned = stage(ctx)
    const loose = stage(ctx)
    setImages(ctx, epicId, refMap.a, [planned])
    ctx.clock.set('2026-03-20T00:00:00.000Z')
    expect(pruneStagedAttachments(ctx)).toBe(1)
    expect(getAttachment(ctx, planned).owner).toBeNull()
    expect(captureError(() => getAttachment(ctx, loose)).code).toBe('not_found')
  })
})

describe('saving a plan claims its ticket images', () => {
  it('claims the refs for their ticket when the save completes', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const ids = stageMany(ctx, 2)
    setImages(ctx, epicId, refMap.a, ids)
    saveNow(ctx, epicId)
    expect(ids.map((id) => getAttachment(ctx, id).owner)).toEqual(ids.map(() => ({ kind: 'ticket', id: refMap.a })))
  })

  it('refuses a save naming an image that vanished, before any revision is pending', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const id = stage(ctx)
    setImages(ctx, epicId, refMap.a, [id])
    ctx.db.run('DELETE FROM attachments WHERE id = ?', id)
    const error = captureError(() => requestSave(ctx, { epicId, expectedDraftRevision: draftRevisionOf(ctx, epicId) ?? 0 }))
    expect(error.code).toBe('not_found')
    expect(ctx.db.get("SELECT id FROM plan_revisions WHERE state = 'pending'")).toBeUndefined()
  })

  it('replaces 15 saved images with 10 new ones and saves', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const first = stageMany(ctx, 15)
    setImages(ctx, epicId, refMap.a, first)
    saveNow(ctx, epicId)
    const second = stageMany(ctx, 10)
    setImages(ctx, epicId, refMap.a, second)
    saveNow(ctx, epicId)
    expect(second.map((id) => ownerOf(ctx, id))).toEqual(second.map(() => refMap.a))
    expect(getPlan(ctx, { epicId, view: 'saved' }).bundle.tickets.find((ticket) => ticket.id === refMap.a)?.attachments).toHaveLength(10)
  })
})

describe('images a later revision dropped', () => {
  it('stay owned by their ticket, survive the prune, keep revision 1 intact, and return only to that ticket', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const x = stage(ctx)
    setImages(ctx, epicId, refMap.a, [x])
    const first = saveNow(ctx, epicId)
    setImages(ctx, epicId, refMap.a, [])
    saveNow(ctx, epicId)
    expect(ownerOf(ctx, x)).toBe(refMap.a)
    expect(pruneStagedAttachments(ctx, '9999-01-01T00:00:00.000Z')).toBe(0)
    expect(getAttachment(ctx, x).id).toBe(x)
    const view = getPlan(ctx, { epicId, view: 'saved', revisionId: first })
    expect(view.bundle.tickets.find((ticket) => ticket.id === refMap.a)?.attachments?.map((ref) => ref.id)).toEqual([x])
    expect(contentHash(view.bundle)).toBe(view.contentHash)
    setImages(ctx, epicId, refMap.a, [x])
    expect(draftImages(ctx, epicId, refMap.a)?.map((ref) => ref.id)).toEqual([x])
    expect(editRefusal(ctx, epicId, refMap.b, [x])).toBe('conflict')
  })
})

describe('the snapshot entry claims what it still can', () => {
  it('skips an image claimed elsewhere between the save request and the flush, and still completes', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const [taken, kept] = stageMany(ctx, 2)
    setImages(ctx, epicId, refMap.a, [taken, kept])
    const save = requestSave(ctx, { epicId, expectedDraftRevision: draftRevisionOf(ctx, epicId) ?? 0 })
    claimAttachments(ctx, [taken], { kind: 'ticket', id: refMap.b })
    const root = resolve('/repo')
    const layout = resolveLayout(root)
    const fs = createMemoryFs()
    fs.mkdirp(layout.dmDir)
    const deps = { db: ctx.db, layout, fs, clock: ctx.clock }
    const outcome = flushOutbox(deps, { onSnapshotSaved: (revisionId) => completeSavedRevision(ctx, revisionId) })
    expect(outcome.failed).toBe(0)
    expect(outcome.savedRevisionIds).toContain(save.revisionId)
    expect(ownerOf(ctx, taken)).toBe(refMap.b)
    expect(ownerOf(ctx, kept)).toBe(refMap.a)
  })
})

describe('execution packets carry ticket images', () => {
  it('lists the ticket refs in the claimed packet', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const ids = stageMany(ctx, 2)
    setImages(ctx, epicId, refMap.a, ids)
    saveNow(ctx, epicId)
    const run = startRun(withRole(ctx, 'orchestrator'), { epicId })
    const claimed = claimTicket(ctx, { runId: run.id, ticketId: refMap.a, worker: { label: 'worker-1' } })
    expect(claimed.packet.ticket.attachments?.map((ref) => ref.id)).toEqual(ids)
    expect(claimed.packet.ticket.attachments?.[0]).toMatchObject({ purpose: 'reference', mime: 'image/png' })
  })
})

describe('a save refuses ticket images that cannot be theirs', () => {
  function bundleWith(ctx: TestCtx, epicId: string, images: Record<string, string[]>): ReturnType<typeof getPlan>['bundle'] {
    const bundle = getPlan(ctx, { epicId, view: 'saved' }).bundle
    const tickets = bundle.tickets.map((ticket) => {
      const ids = images[ticket.id]
      return ids === undefined ? ticket : { ...ticket, attachments: ids.map((id) => attachmentRefOf(getAttachment(ctx, id))) }
    })
    return { ...bundle, tickets }
  }

  it('refuses one image named on two tickets', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const id = stage(ctx)
    const error = captureError(() => checkSavedTicketAttachments(ctx.db, bundleWith(ctx, epicId, { [refMap.a]: [id], [refMap.b]: [id] })))
    expect(error.message).toMatch(/is shown on both/)
    expect(error.code).toBe('conflict')
  })

  it('refuses an image another record claimed after the draft named it', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const id = stage(ctx)
    setImages(ctx, epicId, refMap.a, [id])
    claimAttachments(ctx, [id], { kind: 'ticket', id: refMap.b })
    const error = captureError(() => requestSave(ctx, { epicId, expectedDraftRevision: draftRevisionOf(ctx, epicId) ?? 0 }))
    expect(error.code).toBe('conflict')
    expect(error.message).toMatch(/now belongs to a ticket/)
    expect(ctx.db.get("SELECT id FROM plan_revisions WHERE state = 'pending'")).toBeUndefined()
  })

  it('names the kind of record that holds the image', () => {
    const ctx = createTestCtx()
    const { epicId, refMap } = createSavedEpic(ctx)
    const id = stage(ctx)
    ctx.db.run("UPDATE attachments SET owner_kind = 'comment', owner_id = 'elsewhere' WHERE id = ?", id)
    const held = captureError(() => checkSavedTicketAttachments(ctx.db, bundleWith(ctx, epicId, { [refMap.a]: [id] })))
    expect(held.message).toMatch(/now belongs to a comment/)
    expect(editRefusal(ctx, epicId, refMap.a, [id])).toBe('conflict')
  })
})
