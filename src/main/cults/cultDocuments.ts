/**
 * A cult's founding documents and portfolio folders (DM-1124). Only main ever names a file: the person picks them in a
 * native dialog here, and the renderer gets back a staged id with the name, type and size, never a path.
 *
 * Each picked file is read once (no symlink, a regular file, at most 10 MiB), its type sniffed from its bytes (a PDF, a
 * DOCX, a PNG, a JPEG, or UTF-8 text without NUL bytes, Markdown for `.md`/`.markdown`) and checked against its
 * extension, then staged under `realpath(userData)/cult-documents/staging`. Founding or editing the cult claims it: after
 * the store's transaction commits, the staged file moves to `cult-documents/<cultId>/<sha256>.<ext>` (directory 0700, file
 * 0600, content-addressed, never rewritten). That lies outside the cult's sanctum (`userData/cults/<cultId>`), so no member
 * can overwrite it. Staged files nobody claimed are pruned when main starts.
 *
 * A portfolio folder is an existing directory, kept as its realpath; anything inside user data is refused.
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { constants, lstat, open } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { fail } from '../../core/errors'
import { type CultDocumentMime, MAX_CULT_DOCUMENTS, MAX_PORTFOLIO_FOLDERS } from '../../shared/cults/cult'
import { newCultId } from './cultRecords'

/** At most 10 MiB per document. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
const MAX_NAME_CHARS = 255

/** What a document is, as its row keeps it. */
export interface DocumentMeta {
  name: string
  mime: CultDocumentMime
  bytes: number
  sha256: string
}

/** What the renderer learns of a staged document: never its path. */
export interface StagedDocument {
  stagedId: string
  name: string
  mime: CultDocumentMime
  bytes: number
}

/** The native open dialog (`dialog.showOpenDialog` in main); a test passes its own. */
type OpenDialog = (options: {
  title: string
  properties: Array<'openFile' | 'openDirectory' | 'multiSelections'>
  filters?: Array<{ name: string; extensions: string[] }>
}) => Promise<{ canceled: boolean; filePaths: readonly string[] }>

export interface CultDocuments {
  /** Opens the multi-select file dialog and stages what was picked; `held` documents already count toward the limit. */
  pickDocuments(held: number): Promise<StagedDocument[]>
  /** Opens the folder dialog; the picked folder's realpath, or null when cancelled. */
  pickPortfolioFolder(held: number): Promise<string | null>
  /** Reads, validates and stages files main chose; all or nothing. */
  stage(paths: readonly string[], held?: number): Promise<StagedDocument[]>
  /** A staged, not yet claimed document. */
  staged(stagedId: string): DocumentMeta | undefined
  /** An existing directory outside user data, as its realpath; `portfolio_refused` otherwise. */
  portfolioFolder(path: string): string
  /** Moves the staged documents into the cult's directory; called after the store's transaction commits. */
  claim(cultId: string, stagedIds: readonly string[]): void
  /** Removes the cult's files no longer listed in `keep` (sha256 values). */
  retain(cultId: string, keep: ReadonlySet<string>): void
  /** Removes the cult's whole document directory. */
  removeCult(cultId: string): void
  /** The absolute path of the cult's stored file for a document; null when the file is missing. */
  storedFile(cultId: string, meta: Pick<DocumentMeta, 'mime' | 'sha256'>): string | null
  /**
   * Keeps a targeted resume's bytes as `<cultId>/runs/<runId>/resumes/<sha256>.md` (directories 0700, file 0600),
   * content-addressed and never rewritten; returns its sha256 and path.
   */
  storeResume(cultId: string, runId: string, bytes: Uint8Array): { sha256: string; path: string }
  /** Where an ended run's handoff file is kept: `<cultId>/runs/<runId>/handoff.md`. */
  handoffPath(cultId: string, runId: string): string
  /** Writes (or overwrites) an ended run's handoff file (directories 0700, file 0600); returns its path. */
  storeHandoff(cultId: string, runId: string, text: string): string
}

const EXTENSIONS: Readonly<Record<CultDocumentMime, readonly string[]>> = {
  'application/pdf': ['.pdf'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
  'text/plain': ['.txt', '.text'],
  'text/markdown': ['.md', '.markdown'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg']
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG = Buffer.from([0xff, 0xd8, 0xff])
const PDF = Buffer.from('%PDF-', 'latin1')
const ZIP_LOCAL = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const ZIP_END = 0x06054b50
const ZIP_CENTRAL = 0x02014b50
const ZIP_END_SIZE = 22
const ZIP_CENTRAL_SIZE = 46
const MAX_ZIP_COMMENT = 0xffff

/** The names a ZIP's central directory lists; null when it has none that parses. */
function zipEntryNames(bytes: Buffer): string[] | null {
  const floor = Math.max(0, bytes.length - ZIP_END_SIZE - MAX_ZIP_COMMENT)
  for (let end = bytes.length - ZIP_END_SIZE; end >= floor; end -= 1) {
    if (bytes.readUInt32LE(end) !== ZIP_END) continue
    const count = bytes.readUInt16LE(end + 10)
    const size = bytes.readUInt32LE(end + 12)
    const start = bytes.readUInt32LE(end + 16)
    if (start + size > end) continue
    const names: string[] = []
    let at = start
    for (let index = 0; index < count; index += 1) {
      if (at + ZIP_CENTRAL_SIZE > start + size || bytes.readUInt32LE(at) !== ZIP_CENTRAL) return null
      const nameLength = bytes.readUInt16LE(at + 28)
      const next = at + ZIP_CENTRAL_SIZE + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
      if (next > start + size) return null
      names.push(bytes.toString('utf8', at + ZIP_CENTRAL_SIZE, at + ZIP_CENTRAL_SIZE + nameLength))
      at = next
    }
    return names
  }
  return null
}

function isDocx(bytes: Buffer): boolean {
  if (!bytes.subarray(0, ZIP_LOCAL.length).equals(ZIP_LOCAL)) return false
  const names = zipEntryNames(bytes)
  return names !== null && names.includes('word/document.xml') && names.includes('[Content_Types].xml')
}

function isText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

const startsWith = (bytes: Buffer, signature: Buffer): boolean => bytes.subarray(0, signature.length).equals(signature)

/** The type a file's bytes show, never its extension alone; null when it is none of the six. */
export function sniffDocument(bytes: Buffer, name: string): CultDocumentMime | null {
  const ext = extname(name).toLowerCase()
  const sniffed: CultDocumentMime | null = startsWith(bytes, PDF)
    ? 'application/pdf'
    : startsWith(bytes, PNG)
      ? 'image/png'
      : startsWith(bytes, JPEG)
        ? 'image/jpeg'
        : startsWith(bytes, ZIP_LOCAL)
          ? (isDocx(bytes) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : null)
          : isText(bytes)
            ? (EXTENSIONS['text/markdown'].includes(ext) ? 'text/markdown' : 'text/plain')
            : null
  return sniffed !== null && EXTENSIONS[sniffed].includes(ext) ? sniffed : null
}

/** Reads one picked file: refused unless it is a regular file (never a symlink) of 1 byte to 10 MiB with a known type. */
async function readDocument(path: string): Promise<{ meta: DocumentMeta; bytes: Buffer }> {
  const name = basename(path).slice(0, MAX_NAME_CHARS)
  const link = await lstat(path).catch(() => fail('document_unreadable', `${name} cannot be read.`))
  if (!link.isFile()) fail('document_unreadable', `${name} is not a regular file.`)
  if (link.size > MAX_DOCUMENT_BYTES) fail('document_too_large', `${name} is over 10 MiB.`)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => fail('document_unreadable', `${name} cannot be read.`))
  try {
    const info = await handle.stat()
    if (!info.isFile()) fail('document_unreadable', `${name} is not a regular file.`)
    const buffer = Buffer.alloc(MAX_DOCUMENT_BYTES + 1)
    let length = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null)
      if (bytesRead === 0) break
      length += bytesRead
      if (length > MAX_DOCUMENT_BYTES) fail('document_too_large', `${name} is over 10 MiB.`)
    }
    const bytes = buffer.subarray(0, length)
    const mime = (length === 0 ? null : sniffDocument(bytes, name)) ?? fail('document_type', `${name} is not a PDF, DOCX, text, Markdown, PNG or JPEG file.`)
    return { meta: { name, mime, bytes: length, sha256: createHash('sha256').update(bytes).digest('hex') }, bytes: Buffer.from(bytes) }
  } finally {
    await handle.close()
  }
}

/** Whether `path` is `root` or lies inside it (both real paths); a path on another drive is outside. */
function within(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

const CULT_ID = /^ct_[0-9a-z]{26}$/
const RUN_ID = /^cr_[0-9a-z]{26}$/
/**
 * Under a cult's directory, what its runs keep (targeted resumes, handoff files); never a founding document, so `retain`
 * leaves it.
 */
const RUNS_DIR = 'runs'
const STAGED_ID = /^cd_[0-9a-z]{26}$/
/** An ended run's handoff file, under its run directory (`cultHandoff.ts`). */
const HANDOFF_FILE = 'handoff.md'

function cultDir(root: string, cultId: string): string {
  if (!CULT_ID.test(cultId)) throw new Error(`${JSON.stringify(cultId)} is not a cult id.`)
  return join(root, cultId)
}

/** An existing directory outside user data, as its realpath; `portfolio_refused` otherwise. */
function portfolioFolderOutside(userData: string): CultDocuments['portfolioFolder'] {
  return (path) => {
    let real: string
    try {
      real = realpathSync.native(path)
    } catch {
      return fail('portfolio_refused', `The folder ${path} does not exist.`)
    }
    if (!statSync(real).isDirectory()) fail('portfolio_refused', `${path} is not a folder.`)
    if (within(userData, real) || within(real, userData)) fail('portfolio_refused', 'A portfolio folder cannot hold or lie inside Dark Mechanicus user data.')
    return real
  }
}

/** The cult directories' files: claiming staged documents, pruning, removing, and locating one. */
function storedFiles(
  root: string,
  pending: Map<string, DocumentMeta>,
  stagedFile: (stagedId: string) => string,
  privateDir: (path: string) => void
): Pick<CultDocuments, 'claim' | 'retain' | 'removeCult' | 'storedFile' | 'storeResume' | 'handoffPath' | 'storeHandoff'> {
  const fileOf = (dir: string, meta: Pick<DocumentMeta, 'mime' | 'sha256'>): string => join(dir, `${meta.sha256}${EXTENSIONS[meta.mime][0]}`)
  return {
    ...runFiles(root, privateDir),
    claim(cultId, stagedIds) {
      const dir = cultDir(root, cultId)
      privateDir(root)
      privateDir(dir)
      for (const stagedId of stagedIds) {
        const meta = pending.get(stagedId)
        if (!STAGED_ID.test(stagedId) || meta === undefined) continue
        pending.delete(stagedId)
        const target = fileOf(dir, meta)
        if (existsSync(target)) rmSync(stagedFile(stagedId), { force: true })
        else {
          renameSync(stagedFile(stagedId), target)
          chmodSync(target, 0o600)
        }
      }
    },
    retain(cultId, keep) {
      const dir = cultDir(root, cultId)
      if (!existsSync(dir)) return
      for (const file of readdirSync(dir)) {
        if (file !== RUNS_DIR && !keep.has(file.split('.')[0]!)) rmSync(join(dir, file), { force: true })
      }
    },
    removeCult: (cultId) => rmSync(cultDir(root, cultId), { recursive: true, force: true }),
    storedFile(cultId, meta) {
      const path = fileOf(cultDir(root, cultId), meta)
      return existsSync(path) ? path : null
    }
  }
}

/** What a cult's runs keep under `<cultId>/runs/<runId>`: targeted resumes and the handoff file. */
function runFiles(root: string, privateDir: (path: string) => void): Pick<CultDocuments, 'storeResume' | 'handoffPath' | 'storeHandoff'> {
  /** A run's own directory under its cult's; `create` makes it private (0700) with every directory above it. */
  const runDirOf = (cultId: string, runId: string, create: boolean): string => {
    if (!RUN_ID.test(runId)) throw new Error(`${JSON.stringify(runId)} is not a run id.`)
    const cult = cultDir(root, cultId)
    const runDir = join(cult, RUNS_DIR, runId)
    if (create) for (const path of [root, cult, join(cult, RUNS_DIR), runDir]) privateDir(path)
    return runDir
  }
  return {
    storeResume(cultId, runId, bytes) {
      const dir = join(runDirOf(cultId, runId, true), 'resumes')
      privateDir(dir)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      const path = join(dir, `${sha256}.md`)
      if (!existsSync(path)) writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' })
      return { sha256, path }
    },
    handoffPath: (cultId, runId) => join(runDirOf(cultId, runId, false), HANDOFF_FILE),
    storeHandoff(cultId, runId, text) {
      const path = join(runDirOf(cultId, runId, true), HANDOFF_FILE)
      writeFileSync(path, text, { mode: 0o600 })
      chmodSync(path, 0o600)
      return path
    }
  }
}

export function createCultDocuments(options: { userData: string; dialog?: OpenDialog }): CultDocuments {
  mkdirSync(options.userData, { recursive: true })
  const userData = realpathSync.native(options.userData)
  const root = join(userData, 'cult-documents')
  const staging = join(root, 'staging')
  // Nothing is staged yet in this process: whatever an earlier one left unclaimed goes.
  rmSync(staging, { recursive: true, force: true })
  const pending = new Map<string, DocumentMeta>()
  const stagedFile = (stagedId: string): string => join(staging, stagedId)
  const privateDir = (path: string): void => {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    chmodSync(path, 0o700)
  }
  const dialog = (): OpenDialog => options.dialog ?? fail('internal', 'No native dialog is available.')

  const stage: CultDocuments['stage'] = async (paths, held = 0) => {
    if (held + paths.length > MAX_CULT_DOCUMENTS) fail('document_limit', `A cult keeps at most ${MAX_CULT_DOCUMENTS} documents.`)
    const read = []
    for (const path of paths) read.push(await readDocument(path))
    privateDir(root)
    privateDir(staging)
    return read.map(({ meta, bytes }) => {
      const stagedId = newCultId('cd')
      writeFileSync(stagedFile(stagedId), bytes, { mode: 0o600, flag: 'wx' })
      pending.set(stagedId, meta)
      return { stagedId, name: meta.name, mime: meta.mime, bytes: meta.bytes }
    })
  }

  const portfolioFolder = portfolioFolderOutside(userData)

  return {
    stage,
    portfolioFolder,
    staged: (stagedId) => pending.get(stagedId),
    async pickDocuments(held) {
      const picked = await dialog()({
        title: 'Choose founding documents',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Documents', extensions: ['pdf', 'docx', 'txt', 'md', 'markdown', 'png', 'jpg', 'jpeg'] }]
      })
      return picked.canceled ? [] : stage(picked.filePaths, held)
    },
    async pickPortfolioFolder(held) {
      if (held >= MAX_PORTFOLIO_FOLDERS) fail('portfolio_refused', `A cult keeps at most ${MAX_PORTFOLIO_FOLDERS} portfolio folders.`)
      const picked = await dialog()({ title: 'Choose a portfolio folder', properties: ['openDirectory'] })
      const path = picked.canceled ? undefined : picked.filePaths[0]
      return path === undefined ? null : portfolioFolder(path)
    },
    ...storedFiles(root, pending, stagedFile, privateDir)
  }
}
