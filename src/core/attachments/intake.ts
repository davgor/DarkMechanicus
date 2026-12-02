import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import * as nodePath from 'node:path'
import { fail } from '../errors'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_IMAGE_SIDE = 8000
/** A PDF's `%%EOF` marker must lie within this many bytes of its end, or the file is treated as truncated. */
const PDF_EOF_WINDOW = 1024

type ImageMime = 'image/png' | 'image/jpeg'
type DocumentMime = 'application/pdf' | 'text/markdown'

interface ImageInspection {
  mime: ImageMime
  width: number
  height: number
}

/** A document has no pixels, so it has no width or height. */
interface DocumentInspection {
  mime: DocumentMime
}

type AttachmentInspection = ImageInspection | DocumentInspection

interface ImageFile extends ImageInspection {
  bytes: Buffer
  sha256: string
}

type AttachmentFile = AttachmentInspection & { bytes: Buffer; sha256: string }

/** The file system calls intake needs, injectable so tests do not depend on the machine. */
export interface ImageFs {
  exists(path: string): boolean
  realpath(path: string): string
  /** Stats the path itself (a link is not followed). */
  lstat(path: string): { isSymbolicLink: boolean; isFile: boolean; size: number }
  readFile(path: string): Buffer
}

const nodeImageFs: ImageFs = {
  exists: (path) => existsSync(path),
  realpath: (path) => realpathSync(path),
  lstat: (path) => {
    const stats = lstatSync(path)
    return { isSymbolicLink: stats.isSymbolicLink(), isFile: stats.isFile(), size: stats.size }
  },
  readFile: (path) => readFileSync(path)
}

interface AllowedRootsInput {
  repoRoot: string
  worktrees: readonly string[]
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  homeDir: string
  /** Defaults to `os.tmpdir()`. */
  tmpDir?: string
  /** macOS only: the `com.apple.screencapture location` default when readable, else null. */
  screencaptureLocation?: string | null
  fs?: Pick<ImageFs, 'exists' | 'realpath'>
}

function screenshotCandidates(input: AllowedRootsInput, path: typeof nodePath.posix): string[] {
  const { env, platform, homeDir } = input
  if (platform === 'win32') {
    const found = [path.join(env.USERPROFILE ?? homeDir, 'Pictures', 'Screenshots')]
    if (env.OneDrive) found.push(path.join(env.OneDrive, 'Pictures', 'Screenshots'))
    return found
  }
  if (platform === 'darwin') {
    const location = input.screencaptureLocation
    return [location && location.length > 0 ? location : path.join(homeDir, 'Desktop')]
  }
  const pictures = env.XDG_PICTURES_DIR
  return [pictures ? path.join(pictures, 'Screenshots') : path.join(homeDir, 'Pictures', 'Screenshots')]
}

/**
 * The folders an agent-supplied image path may live in: the project root, its worktrees, the
 * system temp folder and the OS screenshot folder. Folders that do not exist are skipped and the
 * rest are returned as real paths, de-duplicated. Path rules follow the injected platform.
 */
export function resolveAllowedRoots(input: AllowedRootsInput): string[] {
  const fs = input.fs ?? nodeImageFs
  const path = input.platform === 'win32' ? nodePath.win32 : nodePath.posix
  const candidates = [
    input.repoRoot,
    ...input.worktrees,
    input.tmpDir ?? tmpdir(),
    ...screenshotCandidates(input, path)
  ]
  const roots: string[] = []
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate) || !fs.exists(candidate)) continue
    let real: string
    try {
      real = fs.realpath(candidate)
    } catch {
      continue
    }
    if (!roots.includes(real)) roots.push(real)
  }
  return roots
}

/** For production callers: the real machine's environment. */
export function resolveAllowedRootsForMachine(repoRoot: string, worktrees: readonly string[]): string[] {
  return resolveAllowedRoots({ repoRoot, worktrees, env: process.env, platform: process.platform, homeDir: homedir() })
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function pngSize(bytes: Buffer): { width: number; height: number } {
  // Signature (8) + IHDR length (4) + "IHDR" (4) + width (4) + height (4).
  if (bytes.length < 24 || bytes.toString('latin1', 12, 16) !== 'IHDR') {
    fail('invalid_input', 'Image is not a valid PNG: the IHDR header is missing or truncated.')
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

const JPEG_NON_FRAME_C = new Set([0xc4, 0xc8, 0xcc])

function isJpegFrame(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && !JPEG_NON_FRAME_C.has(marker)
}

/** Standalone markers carry no length. */
function isJpegStandalone(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)
}

function jpegSize(bytes: Buffer): { width: number; height: number } {
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      fail('invalid_input', 'Image is not a valid JPEG: a marker is malformed.')
    }
    const marker = bytes[offset + 1] as number
    if (marker === 0xff || isJpegStandalone(marker)) {
      offset += marker === 0xff ? 1 : 2
    } else if (isJpegFrame(marker) && offset + 9 <= bytes.length) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) }
    } else {
      offset += 2 + bytes.readUInt16BE(offset + 2)
    }
  }
  return fail('invalid_input', 'Image is not a valid JPEG: no frame header with dimensions was found.')
}

function tooLarge(size: number, noun: Noun = 'Image'): never {
  return fail('invalid_input', `${noun} is too large: ${size} bytes exceeds the ${MAX_IMAGE_BYTES} byte (10 MiB) limit.`)
}

/** What a refusal calls the file: an image on the image-only paths, an attachment where documents are accepted too. */
type Noun = 'Image' | 'Attachment'

const PDF_SIGNATURE = Buffer.from('%PDF-', 'latin1')
const PDF_EOF = Buffer.from('%%EOF', 'latin1')
const UTF8 = new TextDecoder('utf-8', { fatal: true })

/** The type the magic bytes name, or null when they name none this store accepts. Markdown has no magic bytes. */
function sniffMime(buffer: Buffer): ImageMime | 'application/pdf' | null {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png'
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg'
  if (buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE)) return 'application/pdf'
  return null
}

function detectMime(buffer: Buffer): ImageMime {
  const mime = sniffMime(buffer)
  if (mime === 'image/png' || mime === 'image/jpeg') return mime
  return fail('invalid_input', 'Unsupported image type: only PNG and JPEG are accepted (SVG and other files are refused).')
}

function checkDimensions(width: number, height: number): void {
  if (width < 1 || height < 1) {
    fail('invalid_input', 'Image has no pixels: width and height must be at least 1.')
  }
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) {
    fail('invalid_input', `Image has too many pixels: ${width}x${height} exceeds ${MAX_IMAGE_SIDE} px on a side.`)
  }
}

/**
 * Decides the type by magic bytes (never the extension), parses width and height without a
 * dependency, and enforces the size and pixel limits. SVG and everything else is refused.
 */
export function inspectImageBytes(bytes: Uint8Array): ImageInspection {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length > MAX_IMAGE_BYTES) tooLarge(buffer.length)
  const mime = detectMime(buffer)
  const { width, height } = mime === 'image/png' ? pngSize(buffer) : jpegSize(buffer)
  checkDimensions(width, height)
  return { mime, width, height }
}

function checkPdf(buffer: Buffer): void {
  if (!buffer.subarray(Math.max(0, buffer.length - PDF_EOF_WINDOW)).includes(PDF_EOF)) {
    fail('invalid_input', `PDF is incomplete: no %%EOF marker in its last ${PDF_EOF_WINDOW} bytes, so it looks truncated.`)
  }
}

function checkMarkdown(buffer: Buffer): void {
  if (buffer.length === 0) {
    fail('invalid_input', 'Markdown document is empty.')
  }
  if (buffer.includes(0)) {
    fail('invalid_input', 'Markdown document contains a NUL byte; it is not a text file.')
  }
  try {
    UTF8.decode(buffer)
  } catch {
    fail('invalid_input', 'Markdown document is not valid UTF-8 text.')
  }
}

/**
 * `inspectImageBytes` widened to documents. PNG, JPEG and PDF are decided by magic bytes; a PDF must start with
 * `%PDF-` and hold `%%EOF` in its last 1 KiB. Markdown has no magic bytes, so it is accepted only when the caller
 * declares `text/markdown` (a `.md`/`.markdown` path, or the app's upload hint), and then only as UTF-8 with no NUL.
 * The 10 MiB limit applies to every type.
 */
export function inspectAttachmentBytes(bytes: Uint8Array, declaredMime?: 'text/markdown'): AttachmentInspection {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length > MAX_IMAGE_BYTES) tooLarge(buffer.length, 'Attachment')
  const sniffed = sniffMime(buffer)
  if (sniffed === 'image/png' || sniffed === 'image/jpeg') return inspectImageBytes(buffer)
  if (sniffed === 'application/pdf') {
    checkPdf(buffer)
    return { mime: 'application/pdf' }
  }
  if (declaredMime === 'text/markdown') {
    checkMarkdown(buffer)
    return { mime: 'text/markdown' }
  }
  return fail(
    'invalid_input',
    'Unsupported attachment type: only PNG and JPEG images, PDF documents and Markdown (.md) documents are accepted.'
  )
}

/** A path naming a Markdown document by its extension (`.md` or `.markdown`, any case). */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path)
}

/** The first chunk after the RIFF header names the WebP flavour: extended (VP8X), lossless (VP8L) or lossy (VP8). */
function webpSize(bytes: Buffer): { width: number; height: number } {
  const chunk = bytes.length >= 30 ? bytes.toString('latin1', 12, 16) : ''
  if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) }
  if (chunk === 'VP8L' && bytes[20] === 0x2f) {
    const bits = bytes.readUInt32LE(21)
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
  }
  if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff }
  }
  return fail('invalid_input', 'Image is not a valid WebP: no VP8X, VP8L or VP8 header with dimensions was found.')
}

/**
 * `inspectImageBytes` for an image a tool returned, which may also be WebP (OMP's `read` returns it). Images the
 * person sends stay PNG/JPEG only and go through `inspectImageBytes`.
 */
export function inspectToolImageBytes(bytes: Uint8Array): { mime: ImageMime | 'image/webp'; width: number; height: number } {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const webp = buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP'
  if (!webp) return inspectImageBytes(buffer)
  if (buffer.length > MAX_IMAGE_BYTES) tooLarge(buffer.length)
  const { width, height } = webpSize(buffer)
  checkDimensions(width, height)
  return { mime: 'image/webp', width, height }
}

/**
 * The bytes of an agent-supplied path. Refuses (invalid_input) a path outside every allowed root, a symbolic link, a
 * non-regular file and one over the size limit; `noun` names the file in each refusal.
 */
function readAllowedFile(path: string, roots: readonly string[], fs: ImageFs, noun: Noun): Buffer {
  const absolute = resolve(path)
  let linkInfo: ReturnType<ImageFs['lstat']>
  let real: string
  try {
    linkInfo = fs.lstat(absolute)
    real = fs.realpath(absolute)
  } catch {
    return fail('invalid_input', `${noun} file cannot be read: it does not exist or is not accessible.`)
  }
  if (linkInfo.isSymbolicLink) {
    fail('invalid_input', `${noun} path is a symbolic link; attach the real file instead.`)
  }
  if (!linkInfo.isFile) {
    fail('invalid_input', `${noun} path is not a regular file.`)
  }
  const realRoots = roots.map((root) => {
    try {
      return fs.realpath(root)
    } catch {
      return resolve(root)
    }
  })
  if (!realRoots.some((root) => isInside(root, real))) {
    fail('invalid_input', `${noun} path is outside the allowed folders (project root, worktrees, temp folder, screenshot folder).`)
  }
  if (linkInfo.size > MAX_IMAGE_BYTES) tooLarge(linkInfo.size, noun)
  return fs.readFile(real)
}

/**
 * Reads an agent-supplied image path (the browser screenshot path). Refuses everything `readAllowedFile` refuses and
 * anything `inspectImageBytes` refuses, documents included.
 */
export function readImageFile(path: string, roots: readonly string[], fs: ImageFs = nodeImageFs): ImageFile {
  const bytes = readAllowedFile(path, roots, fs, 'Image')
  const inspection = inspectImageBytes(bytes)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), ...inspection }
}

/**
 * Reads an agent-supplied image or document path (`add_attachment`). A `.md`/`.markdown` path declares Markdown;
 * every other type comes from the bytes. Refuses everything `readAllowedFile` and `inspectAttachmentBytes` refuse.
 */
export function readAttachmentFile(path: string, roots: readonly string[], fs: ImageFs = nodeImageFs): AttachmentFile {
  const bytes = readAllowedFile(path, roots, fs, 'Attachment')
  const inspection = inspectAttachmentBytes(bytes, isMarkdownPath(path) ? 'text/markdown' : undefined)
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex'), ...inspection }
}
