/**
 * The main-only intake of founding documents (DM-1124): types sniffed from the bytes, typed refusals, the per-cult
 * limit, symlinks refused, the private content-addressed store outside the sanctum, and startup pruning of staged files.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DomainError } from '../../core/errors'
import { createCultDocuments, type CultDocuments, MAX_DOCUMENT_BYTES, sniffDocument } from './cultDocuments'

const CULT = 'ct_01j0000000000000000000000a'

/** A ZIP with stored (uncompressed) entries of the given names: local headers, central directory and end record. */
function zipOf(names: readonly string[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const name of names) {
    const nameBytes = Buffer.from(name, 'utf8')
    const body = Buffer.from('<x/>')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(body.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(body.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, body)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + body.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 8)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const SAMPLES = {
  pdf: Buffer.from('%PDF-1.7\n%resume\n'),
  docx: zipOf(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']),
  txt: Buffer.from('Ten years of brass polishing, café-grade.'),
  md: Buffer.from('# Résumé\n\n- polished brass\n'),
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
  jpg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46])
}

let root: string
let userData: string
let docs: CultDocuments

const codeOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
    return 'none'
  } catch (error: unknown) {
    return error instanceof DomainError ? error.code : `raw:${String(error)}`
  }
}

function file(name: string, bytes: Buffer): string {
  const path = join(root, name)
  writeFileSync(path, bytes)
  return path
}

const stagingDir = (): string => join(realpathSync.native(userData), 'cult-documents', 'staging')
const stagedFiles = (): string[] => (existsSync(stagingDir()) ? readdirSync(stagingDir()) : [])

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'dm-cult-docs-')))
  userData = join(root, 'userData')
  docs = createCultDocuments({ userData })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('sniffing (c2)', () => {
  it.each([
    ['resume.pdf', SAMPLES.pdf, 'application/pdf'],
    ['resume.docx', SAMPLES.docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['notes.txt', SAMPLES.txt, 'text/plain'],
    ['about.md', SAMPLES.md, 'text/markdown'],
    ['about.markdown', SAMPLES.md, 'text/markdown'],
    ['headshot.png', SAMPLES.png, 'image/png'],
    ['headshot.jpg', SAMPLES.jpg, 'image/jpeg'],
    ['headshot.JPEG', SAMPLES.jpg, 'image/jpeg']
  ])('accepts %s and stages it as %s', async (name, bytes, mime) => {
    const [staged] = await docs.stage([file(name, bytes)])
    expect(staged).toEqual({ stagedId: expect.stringMatching(/^cd_[0-9a-z]{26}$/), name, mime, bytes: bytes.length })
    expect(docs.staged(staged!.stagedId)).toMatchObject({ name, mime, bytes: bytes.length, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    expect(stagedFiles()).toEqual([staged!.stagedId])
  })

  it.each([
    ['an executable renamed to .pdf', 'setup.pdf', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0x90)])],
    ['a ZIP without word/document.xml', 'resume.docx', zipOf(['[Content_Types].xml', 'xl/workbook.xml'])],
    ['a ZIP without [Content_Types].xml', 'resume.docx', zipOf(['word/document.xml'])],
    ['a truncated ZIP', 'resume.docx', zipOf(['[Content_Types].xml', 'word/document.xml']).subarray(0, 60)],
    ['invalid UTF-8', 'notes.txt', Buffer.from([0x48, 0x69, 0xc3, 0x28])],
    ['text with a NUL byte', 'notes.txt', Buffer.from('Hi\u0000there')],
    ['a PDF named .png', 'image.png', SAMPLES.pdf],
    ['text named .pdf', 'resume.pdf', SAMPLES.txt],
    ['an empty file', 'empty.txt', Buffer.alloc(0)]
  ])('refuses %s with document_type and stages nothing', async (_label, name, bytes) => {
    expect(await codeOf(docs.stage([file(name, bytes)]))).toBe('document_type')
    expect(stagedFiles()).toEqual([])
  })

  it('sniffs by content, never by extension alone', () => {
    expect(sniffDocument(SAMPLES.docx, 'resume.pdf')).toBeNull()
    expect(sniffDocument(SAMPLES.pdf, 'resume.pdf')).toBe('application/pdf')
  })

  it('refuses a malformed ZIP: no end record, a directory past it, a bad entry signature, an entry overrunning it', () => {
    const docx = SAMPLES.docx
    const endAt = docx.length - 22
    const directoryAt = docx.readUInt32LE(endAt + 16)
    const patched = (edit: (copy: Buffer) => void): Buffer => {
      const copy = Buffer.from(docx)
      edit(copy)
      return copy
    }
    expect(sniffDocument(docx.subarray(0, endAt), 'r.docx')).toBeNull()
    expect(sniffDocument(patched((copy) => copy.writeUInt32LE(endAt, endAt + 16)), 'r.docx')).toBeNull()
    expect(sniffDocument(patched((copy) => copy.writeUInt32LE(0, directoryAt)), 'r.docx')).toBeNull()
    expect(sniffDocument(patched((copy) => copy.writeUInt16LE(0xffff, directoryAt + 28)), 'r.docx')).toBeNull()
    expect(sniffDocument(patched((copy) => copy.writeUInt16LE(99, endAt + 10)), 'r.docx')).toBeNull()
  })
})

describe('size and access refusals (c2)', () => {
  it('refuses a file over 10 MiB with document_too_large, and accepts exactly 10 MiB', async () => {
    const big = Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 0x61)
    expect(await codeOf(docs.stage([file('big.txt', big)]))).toBe('document_too_large')
    expect(stagedFiles()).toEqual([])
    const [staged] = await docs.stage([file('max.txt', big.subarray(0, MAX_DOCUMENT_BYTES))])
    expect(staged?.bytes).toBe(MAX_DOCUMENT_BYTES)
  })

  it('refuses a regular file it cannot open with document_unreadable', async () => {
    const locked = file('locked.pdf', SAMPLES.pdf)
    chmodSync(locked, 0o000)
    // Windows has no unreadable mode bit: the file opens there, so only the POSIX hosts see the refusal.
    const expected = process.platform === 'win32' ? 'none' : 'document_unreadable'
    expect(await codeOf(docs.stage([locked]))).toBe(expected)
    chmodSync(locked, 0o600)
  })
})

describe('intake refusals', () => {
  it('refuses the 21st document with document_limit, counting the ones already held', async () => {
    const paths = Array.from({ length: 21 }, (_, index) => file(`n${index}.txt`, Buffer.from(`note ${index}`)))
    expect(await codeOf(docs.stage(paths))).toBe('document_limit')
    expect(await codeOf(docs.stage(paths.slice(0, 1), 20))).toBe('document_limit')
    expect(stagedFiles()).toEqual([])
    expect(await docs.stage(paths.slice(0, 20))).toHaveLength(20)
  })

  it('refuses a symlink, a directory and a missing file with document_unreadable', async () => {
    const target = file('real.pdf', SAMPLES.pdf)
    symlinkSync(target, join(root, 'link.pdf'))
    mkdirSync(join(root, 'folder.pdf'))
    expect(await codeOf(docs.stage([join(root, 'link.pdf')]))).toBe('document_unreadable')
    expect(await codeOf(docs.stage([join(root, 'folder.pdf')]))).toBe('document_unreadable')
    expect(await codeOf(docs.stage([join(root, 'missing.pdf')]))).toBe('document_unreadable')
    expect(stagedFiles()).toEqual([])
  })

  it('stages all or nothing: one bad file refuses the whole pick', async () => {
    expect(await codeOf(docs.stage([file('a.pdf', SAMPLES.pdf), file('b.pdf', SAMPLES.txt)]))).toBe('document_type')
    expect(stagedFiles()).toEqual([])
  })
})

describe('storage', () => {
  it('moves a claimed file to cult-documents/<cultId>/<sha256>.<ext>, private and outside the sanctum', async () => {
    const [staged] = await docs.stage([file('resume.pdf', SAMPLES.pdf)])
    const meta = docs.staged(staged!.stagedId)!
    docs.claim(CULT, [staged!.stagedId])
    const dir = join(realpathSync.native(userData), 'cult-documents', CULT)
    const stored = join(dir, `${meta.sha256}.pdf`)
    expect(readFileSync(stored)).toEqual(SAMPLES.pdf)
    expect(dir.startsWith(join(realpathSync.native(userData), 'cults'))).toBe(false)
    if (process.platform !== 'win32') {
      expect(statSync(dir).mode & 0o777).toBe(0o700)
      expect(statSync(stored).mode & 0o777).toBe(0o600)
    }
    expect(stagedFiles()).toEqual([])
    expect(docs.staged(staged!.stagedId)).toBeUndefined()
    // Claiming the same content again keeps the one file; retaining nothing removes it; removing the cult removes its dir.
    const [again] = await docs.stage([file('copy.pdf', SAMPLES.pdf)])
    docs.claim(CULT, [again!.stagedId, 'cd_unknown'])
    expect(readdirSync(dir)).toEqual([`${meta.sha256}.pdf`])
    docs.retain(CULT, new Set())
    expect(readdirSync(dir)).toEqual([])
    docs.removeCult(CULT)
    expect(existsSync(dir)).toBe(false)
    docs.retain(CULT, new Set())
    expect(() => docs.claim('../escape', [])).toThrow(/not a cult id/)
  })
})

describe('storage of run resumes and startup pruning', () => {
  it('keeps a run resume as runs/<runId>/resumes/<sha256>.md, written once, private, and spared by retain (DM-1131)', () => {
    const run = 'cr_01j0000000000000000000000b'
    const bytes = Buffer.from('# Me\n')
    const first = docs.storeResume(CULT, run, bytes)
    const dir = join(realpathSync.native(userData), 'cult-documents', CULT, 'runs', run, 'resumes')
    expect(first.path).toBe(join(dir, `${first.sha256}.md`))
    expect(readFileSync(first.path)).toEqual(bytes)
    expect(docs.storeResume(CULT, run, bytes)).toEqual(first)
    if (process.platform !== 'win32') {
      expect(statSync(first.path).mode & 0o777).toBe(0o600)
      for (const path of [dir, join(dir, '..'), join(dir, '..', '..')]) expect(statSync(path).mode & 0o777, path).toBe(0o700)
    }
    docs.retain(CULT, new Set())
    expect(readFileSync(first.path)).toEqual(bytes)
    expect(() => docs.storeResume(CULT, '../escape', bytes)).toThrow(/not a run id/)
  })

  it('prunes staged, unclaimed files at startup', async () => {
    await docs.stage([file('resume.pdf', SAMPLES.pdf)])
    expect(stagedFiles()).toHaveLength(1)
    const restarted = createCultDocuments({ userData })
    expect(stagedFiles()).toEqual([])
    expect(existsSync(stagingDir())).toBe(false)
    expect(await restarted.stage([file('again.pdf', SAMPLES.pdf)])).toHaveLength(1)
  })
})

describe('portfolio folders and dialogs', () => {
  it('keeps an existing folder as its realpath and refuses user data, a file and a missing path', () => {
    const portfolio = join(root, 'portfolio')
    mkdirSync(portfolio)
    symlinkSync(portfolio, join(root, 'portfolio-link'))
    expect(docs.portfolioFolder(join(root, 'portfolio-link'))).toBe(portfolio)
    const codes = [userData, join(userData, 'cults'), root, file('plain.txt', SAMPLES.txt), join(root, 'missing')].map((path) => {
      try {
        docs.portfolioFolder(path)
        return 'none'
      } catch (error: unknown) {
        return (error as DomainError).code
      }
    })
    expect(codes).toEqual(['portfolio_refused', 'portfolio_refused', 'portfolio_refused', 'portfolio_refused', 'portfolio_refused'])
  })

  it('stages what the native dialog picked, answers nothing when cancelled, and refuses a 21st folder', async () => {
    const picks = { next: { canceled: false, filePaths: [file('resume.pdf', SAMPLES.pdf)] } }
    const shown: string[] = []
    const picking = createCultDocuments({ userData, dialog: async (options) => (shown.push(options.title), picks.next) })
    expect(await picking.pickDocuments(0)).toMatchObject([{ name: 'resume.pdf', mime: 'application/pdf' }])
    const portfolio = join(root, 'portfolio')
    mkdirSync(portfolio)
    picks.next = { canceled: false, filePaths: [portfolio] }
    expect(await picking.pickPortfolioFolder(0)).toBe(portfolio)
    picks.next = { canceled: true, filePaths: [] }
    expect(await picking.pickDocuments(0)).toEqual([])
    expect(await picking.pickPortfolioFolder(0)).toBeNull()
    expect(await codeOf(picking.pickPortfolioFolder(20))).toBe('portfolio_refused')
    expect(shown).toEqual(['Choose founding documents', 'Choose a portfolio folder', 'Choose founding documents', 'Choose a portfolio folder'])
    expect(await codeOf(docs.pickDocuments(0))).toBe('internal')
  })
})
