import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pdfBytes, pngBytes } from '../../test/images'
import { createAttachmentOpenHandlers, registerAttachmentOpenIpc } from './attachmentOpenIpc'
import type { AttachmentLookup } from './attachmentProtocol'

const FOLDER_KEY = '0123456789abcdef0123456789abcdef'
const PNG_ID = 'im_00000000000000000000000001'
const PDF_ID = 'im_00000000000000000000000002'
const PDF = pdfBytes()

const lookup: AttachmentLookup = (key, id) => {
  if (key !== FOLDER_KEY) return null
  if (id === PNG_ID) return { bytes: pngBytes(4, 4, 1), mime: 'image/png' }
  return id === PDF_ID ? { bytes: PDF, mime: 'application/pdf' } : null
}

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function handlers(answer = '') {
  const tempDir = mkdtempSync(join(tmpdir(), 'dm-open-'))
  dirs.push(tempDir)
  const opened: string[] = []
  const open = createAttachmentOpenHandlers({ lookup, tempDir, openPath: async (path) => { opened.push(path); return answer } })
  return { open, opened, tempDir }
}

describe('attachments:openExternal', () => {
  it('refuses an image mime and opens nothing', async () => {
    const { open, opened } = handlers()
    const result = await open.openExternal(FOLDER_KEY, PNG_ID)
    expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(opened).toEqual([])
  })

  it('writes a .pdf temp file with the stored bytes and opens it', async () => {
    const { open, opened, tempDir } = handlers()
    expect(await open.openExternal(FOLDER_KEY, PDF_ID)).toEqual({ ok: true, data: null })
    expect(opened).toHaveLength(1)
    expect(opened[0]?.startsWith(tempDir)).toBe(true)
    expect(opened[0]?.endsWith('.pdf')).toBe(true)
    expect(readFileSync(opened[0] as string)).toEqual(PDF)
  })

  it('refuses malformed and unknown ids, and reports a viewer failure', async () => {
    const { open } = handlers()
    expect(await open.openExternal('nope', PDF_ID)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(await open.openExternal(FOLDER_KEY, 42)).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    expect(await open.openExternal(FOLDER_KEY, 'im_00000000000000000000000009')).toMatchObject({ ok: false, error: { code: 'not_found' } })
    const failing = handlers('No application').open
    expect(await failing.openExternal(FOLDER_KEY, PDF_ID)).toMatchObject({ ok: false, error: { code: 'invalid_state', message: 'No application' } })
  })

  it('registers the one channel and forwards its two arguments', async () => {
    const routes = new Map<string, (...args: unknown[]) => unknown>()
    const calls: unknown[][] = []
    registerAttachmentOpenIpc({ handle: (channel, fn) => { routes.set(channel, fn as (...args: unknown[]) => unknown) } },
      { openExternal: async (...args) => { calls.push(args); return { ok: true, data: null } } })
    expect([...routes.keys()]).toEqual(['attachments:openExternal'])
    await routes.get('attachments:openExternal')?.({}, FOLDER_KEY, PDF_ID)
    expect(calls).toEqual([[FOLDER_KEY, PDF_ID]])
  })
})
