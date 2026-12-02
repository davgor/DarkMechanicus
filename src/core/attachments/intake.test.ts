import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { jpegBytes, pdfBytes, pngBytes, webpBytes } from '../../test/images'
import { DomainError } from '../errors'
import {
  inspectAttachmentBytes,
  inspectImageBytes,
  inspectToolImageBytes,
  readAttachmentFile,
  readImageFile,
  resolveAllowedRoots,
  type ImageFs
} from './intake'

function refusal(run: () => unknown): DomainError {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(DomainError)
    expect((error as DomainError).code).toBe('invalid_input')
    return error as DomainError
  }
  throw new Error('expected a refusal')
}

// eslint-disable-next-line max-lines-per-function -- one shared temp tree for the file cases
describe('image intake', () => {
  let base: string
  let project: string
  let outside: string
  let temp: string
  let roots: string[]

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'dm-intake-')))
    project = join(base, 'project')
    outside = join(base, 'outside')
    temp = join(base, 'temp')
    for (const dir of [project, outside, temp]) mkdirSync(dir)
    roots = [project, temp]
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  it('accepts a PNG and a JPEG from the project root and the temp folder', () => {
    for (const dir of [project, temp]) {
      writeFileSync(join(dir, 'a.png'), pngBytes(3, 2))
      writeFileSync(join(dir, 'b.jpg'), jpegBytes(5, 4))
      const a = readImageFile(join(dir, 'a.png'), roots)
      expect(a).toMatchObject({ mime: 'image/png', width: 3, height: 2 })
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(a.bytes.equals(pngBytes(3, 2))).toBe(true)
      expect(readImageFile(join(dir, 'b.jpg'), roots)).toMatchObject({ mime: 'image/jpeg', width: 5, height: 4 })
    }
  })

  it('refuses a file outside every root', () => {
    writeFileSync(join(outside, 'x.png'), pngBytes(3, 2))
    expect(refusal(() => readImageFile(join(outside, 'x.png'), roots)).message).toMatch(/outside the allowed folders/)
  })

  it('refuses a path that escapes a root through ..', () => {
    writeFileSync(join(outside, 'y.png'), pngBytes(3, 2))
    expect(refusal(() => readImageFile(join(project, '..', 'outside', 'y.png'), roots)).message).toMatch(/outside/)
  })

  it('refuses a symlink into a root', (context) => {
    writeFileSync(join(project, 'real.png'), pngBytes(3, 2))
    try {
      symlinkSync(join(project, 'real.png'), join(project, 'link.png'), 'file')
    } catch {
      context.skip('creating a symlink needs privileges on this machine')
      return
    }
    expect(refusal(() => readImageFile(join(project, 'link.png'), roots)).message).toMatch(/symbolic link/)
  })

  it('refuses a link reported by the file system (injected, so it runs without symlink privileges)', () => {
    const fs: ImageFs = {
      exists: () => true,
      realpath: (p) => p,
      lstat: () => ({ isSymbolicLink: true, isFile: false, size: 10 }),
      readFile: () => pngBytes(3, 2)
    }
    expect(refusal(() => readImageFile(join(project, 'l.png'), roots, fs)).message).toMatch(/symbolic link/)
  })

  it('refuses a directory', () => {
    mkdirSync(join(project, 'dir.png'))
    expect(refusal(() => readImageFile(join(project, 'dir.png'), roots)).message).toMatch(/regular file/)
  })

  it('refuses an SVG and a text file renamed .png', () => {
    writeFileSync(join(project, 'v.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(join(project, 't.png'), 'just some text, not an image')
    expect(refusal(() => readImageFile(join(project, 'v.svg'), roots)).message).toMatch(/Unsupported image type/)
    expect(refusal(() => readImageFile(join(project, 't.png'), roots)).message).toMatch(/Unsupported image type/)
  })

  it('refuses an over-size file and an over-dimension header', () => {
    const big = Buffer.concat([pngBytes(3, 2), Buffer.alloc(10 * 1024 * 1024)])
    writeFileSync(join(project, 'big.png'), big)
    expect(refusal(() => readImageFile(join(project, 'big.png'), roots)).message).toMatch(/too large/)
    expect(refusal(() => inspectImageBytes(big)).message).toMatch(/too large/)
    writeFileSync(join(project, 'wide.png'), pngBytes(8001, 10))
    expect(refusal(() => readImageFile(join(project, 'wide.png'), roots)).message).toMatch(/too many pixels/)
    expect(refusal(() => inspectImageBytes(jpegBytes(10, 8001))).message).toMatch(/too many pixels/)
    expect(inspectImageBytes(pngBytes(8000, 8000))).toMatchObject({ width: 8000, height: 8000 })
  })

  it('decides the type by magic bytes: a PNG renamed .jpg is a PNG', () => {
    writeFileSync(join(project, 'p.jpg'), pngBytes(7, 9))
    expect(readImageFile(join(project, 'p.jpg'), roots)).toMatchObject({ mime: 'image/png', width: 7, height: 9 })
  })

  it('refuses a truncated PNG and a JPEG with no frame header', () => {
    expect(refusal(() => inspectImageBytes(pngBytes(3, 2).subarray(0, 14))).message).toMatch(/PNG/)
    expect(refusal(() => inspectImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0]))).message).toMatch(/JPEG/)
  })

  it('reports a missing file as invalid_input and checks size before reading', () => {
    expect(refusal(() => readImageFile(join(project, 'nope.png'), roots)).message).toMatch(/cannot be read/)
    const fs: ImageFs = {
      exists: () => true,
      realpath: (p) => p,
      lstat: () => ({ isSymbolicLink: false, isFile: true, size: 10 * 1024 * 1024 + 1 }),
      readFile: () => {
        throw new Error('must not read')
      }
    }
    expect(refusal(() => readImageFile(join(project, 'huge.png'), roots, fs)).message).toMatch(/too large/)
  })
})

describe('inspectToolImageBytes', () => {
  it('measures every WebP flavour and still refuses WebP for person-sent images', () => {
    expect(inspectToolImageBytes(webpBytes(64, 32))).toEqual({ mime: 'image/webp', width: 64, height: 32 })
    expect(inspectToolImageBytes(webpBytes(8000, 1, 'VP8X'))).toEqual({ mime: 'image/webp', width: 8000, height: 1 })
    expect(inspectToolImageBytes(webpBytes(200, 100, 'VP8 '))).toEqual({ mime: 'image/webp', width: 200, height: 100 })
    expect(inspectToolImageBytes(pngBytes(7, 9))).toEqual({ mime: 'image/png', width: 7, height: 9 })
    expect(refusal(() => inspectImageBytes(webpBytes(64, 64))).message).toMatch(/Unsupported image type/)
  })

  it('refuses a truncated, unknown-flavour, over-dimension or over-size WebP', () => {
    expect(refusal(() => inspectToolImageBytes(webpBytes(64, 64).subarray(0, 20))).message).toMatch(/WebP/)
    const unknown = webpBytes(64, 64)
    unknown.write('ALPH', 12, 'latin1')
    expect(refusal(() => inspectToolImageBytes(unknown)).message).toMatch(/WebP/)
    expect(refusal(() => inspectToolImageBytes(webpBytes(8001, 10, 'VP8X'))).message).toMatch(/too many pixels/)
    expect(refusal(() => inspectToolImageBytes(Buffer.concat([webpBytes(3, 2), Buffer.alloc(10 * 1024 * 1024)]))).message).toMatch(/too large/)
  })
})

describe('resolveAllowedRoots', () => {
  const known = (paths: string[]) => ({
    exists: (p: string) => paths.includes(p),
    realpath: (p: string) => p
  })

  it('win32: project, worktrees, temp, Screenshots and OneDrive Screenshots; skips missing', () => {
    const repo = 'C:\\proj'
    const wt = 'C:\\wt\\a'
    const tmp = 'C:\\Temp'
    const shots = 'C:\\Users\\me\\Pictures\\Screenshots'
    const od = 'D:\\OD\\Pictures\\Screenshots'
    const input = {
      repoRoot: repo,
      worktrees: [wt, 'C:\\wt\\gone'],
      env: { USERPROFILE: 'C:\\Users\\me', OneDrive: 'D:\\OD' },
      platform: 'win32' as const,
      homeDir: 'C:\\Users\\other',
      tmpDir: tmp
    }
    expect(resolveAllowedRoots({ ...input, fs: known([repo, wt, tmp, shots, od]) })).toEqual([repo, wt, tmp, shots, od])
    expect(resolveAllowedRoots({ ...input, env: { USERPROFILE: 'C:\\Users\\me' }, fs: known([repo, tmp, shots, od]) })).toEqual([
      repo,
      tmp,
      shots
    ])
  })

  it('darwin: the screencapture location when set, else ~/Desktop', () => {
    const base = { repoRoot: '/r', worktrees: [], env: {}, platform: 'darwin' as const, homeDir: '/Users/me', tmpDir: '/tmp' }
    const all = ['/r', '/tmp', '/Users/me/Shots', '/Users/me/Desktop']
    expect(resolveAllowedRoots({ ...base, screencaptureLocation: '/Users/me/Shots', fs: known(all) })).toEqual([
      '/r',
      '/tmp',
      '/Users/me/Shots'
    ])
    expect(resolveAllowedRoots({ ...base, screencaptureLocation: null, fs: known(all) })).toEqual(['/r', '/tmp', '/Users/me/Desktop'])
  })

  it('linux: XDG_PICTURES_DIR/Screenshots, else ~/Pictures/Screenshots', () => {
    const base = { repoRoot: '/r', worktrees: [], platform: 'linux' as const, homeDir: '/home/me', tmpDir: '/tmp' }
    const all = ['/r', '/tmp', '/data/pics/Screenshots', '/home/me/Pictures/Screenshots']
    expect(resolveAllowedRoots({ ...base, env: { XDG_PICTURES_DIR: '/data/pics' }, fs: known(all) })).toEqual([
      '/r',
      '/tmp',
      '/data/pics/Screenshots'
    ])
    expect(resolveAllowedRoots({ ...base, env: {}, fs: known(all) })).toEqual(['/r', '/tmp', '/home/me/Pictures/Screenshots'])
  })
})

// ─── DM-1137: PDF and Markdown documents ───
describe('inspectAttachmentBytes', () => {
  it('accepts a PDF by its magic bytes, with no dimensions', () => {
    expect(inspectAttachmentBytes(pdfBytes())).toEqual({ mime: 'application/pdf' })
    // %%EOF anywhere in the last 1 KiB, after trailing junk too.
    expect(inspectAttachmentBytes(Buffer.concat([pdfBytes(), Buffer.alloc(1000, 0x20)]))).toEqual({ mime: 'application/pdf' })
  })

  it('refuses a truncated PDF: no %%EOF, or %%EOF only before the last 1 KiB', () => {
    const truncated = pdfBytes().subarray(0, 20)
    expect(refusal(() => inspectAttachmentBytes(truncated)).message).toMatch(/PDF is incomplete: no %%EOF/)
    const early = Buffer.concat([pdfBytes(), Buffer.alloc(1024, 0x20)])
    expect(refusal(() => inspectAttachmentBytes(early)).message).toMatch(/PDF is incomplete/)
  })

  it('accepts Markdown only when declared, as UTF-8 text', () => {
    const markdown = Buffer.from('# Resume\n\nZoë — engineer ✓\n', 'utf8')
    expect(inspectAttachmentBytes(markdown, 'text/markdown')).toEqual({ mime: 'text/markdown' })
    expect(refusal(() => inspectAttachmentBytes(markdown)).message).toMatch(/Unsupported attachment type/)
  })

  it('refuses Markdown holding a NUL byte, invalid UTF-8, or nothing', () => {
    expect(refusal(() => inspectAttachmentBytes(Buffer.from('# a\0b', 'latin1'), 'text/markdown')).message).toMatch(/NUL byte/)
    expect(refusal(() => inspectAttachmentBytes(Buffer.from([0x23, 0x20, 0xc3, 0x28]), 'text/markdown')).message).toMatch(/not valid UTF-8/)
    expect(refusal(() => inspectAttachmentBytes(Buffer.alloc(0), 'text/markdown')).message).toMatch(/empty/)
  })

  it('types images and PDFs from their bytes even when Markdown is declared, and measures images as before', () => {
    expect(inspectAttachmentBytes(pngBytes(3, 2), 'text/markdown')).toEqual({ mime: 'image/png', width: 3, height: 2 })
    expect(inspectAttachmentBytes(jpegBytes(5, 4))).toEqual({ mime: 'image/jpeg', width: 5, height: 4 })
    expect(inspectAttachmentBytes(pdfBytes(), 'text/markdown')).toEqual({ mime: 'application/pdf' })
  })

  it('keeps the 10 MiB limit for documents', () => {
    const big = Buffer.concat([pdfBytes(), Buffer.alloc(10 * 1024 * 1024)])
    expect(refusal(() => inspectAttachmentBytes(big)).message).toMatch(/Attachment is too large/)
  })
})

describe('readAttachmentFile', () => {
  let base: string
  let project: string
  let outside: string

  beforeAll(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), 'dm-intake-docs-')))
    project = join(base, 'project')
    outside = join(base, 'outside')
    for (const dir of [project, outside]) mkdirSync(dir)
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  it('reads a PDF, a .md and a .markdown file from an allowed root, and still reads images', () => {
    writeFileSync(join(project, 'resume.pdf'), pdfBytes())
    writeFileSync(join(project, 'charter.md'), '# Charter\n')
    writeFileSync(join(project, 'NOTES.MARKDOWN'), 'notes')
    writeFileSync(join(project, 'a.png'), pngBytes(3, 2))
    const pdf = readAttachmentFile(join(project, 'resume.pdf'), [project])
    expect(pdf).toMatchObject({ mime: 'application/pdf' })
    expect(pdf).not.toHaveProperty('width')
    expect(pdf.bytes.equals(pdfBytes())).toBe(true)
    expect(pdf.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(readAttachmentFile(join(project, 'charter.md'), [project])).toMatchObject({ mime: 'text/markdown' })
    expect(readAttachmentFile(join(project, 'NOTES.MARKDOWN'), [project])).toMatchObject({ mime: 'text/markdown' })
    expect(readAttachmentFile(join(project, 'a.png'), [project])).toMatchObject({ mime: 'image/png', width: 3, height: 2 })
  })

  it('refuses text without a Markdown extension, a NUL in a .md, a truncated PDF, and a file outside the roots', () => {
    writeFileSync(join(project, 'notes.txt'), '# not declared')
    writeFileSync(join(project, 'nul.md'), Buffer.from('# a\0b', 'latin1'))
    writeFileSync(join(project, 'cut.pdf'), pdfBytes().subarray(0, 20))
    writeFileSync(join(outside, 'resume.pdf'), pdfBytes())
    expect(refusal(() => readAttachmentFile(join(project, 'notes.txt'), [project])).message).toMatch(/Unsupported attachment type/)
    expect(refusal(() => readAttachmentFile(join(project, 'nul.md'), [project])).message).toMatch(/NUL byte/)
    expect(refusal(() => readAttachmentFile(join(project, 'cut.pdf'), [project])).message).toMatch(/%%EOF/)
    expect(refusal(() => readAttachmentFile(join(outside, 'resume.pdf'), [project])).message).toMatch(/Attachment path is outside/)
  })

  it('leaves readImageFile image-only: a PDF or Markdown file is refused there', () => {
    expect(refusal(() => readImageFile(join(project, 'resume.pdf'), [project])).message).toMatch(/Unsupported image type/)
    expect(refusal(() => readImageFile(join(project, 'charter.md'), [project])).message).toMatch(/Unsupported image type/)
  })
})
// ─── End DM-1137 ───
