import { existsSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTempRepo, linkDirectory, type TempRepo } from '../../test/tempRepo'
import { nodeFs } from './nodeFs'

let repo: TempRepo

beforeEach(() => {
  repo = createTempRepo()
})

afterEach(() => {
  repo.cleanup()
})

describe('nodeFs files', () => {
  it('writes, reads, sizes, and fsyncs files', () => {
    const file = join(repo.root, 'note.txt')
    nodeFs.writeFile(file, 'héllo')
    nodeFs.fsyncFile(file)
    expect(nodeFs.readFile(file)).toBe('héllo')
    expect(nodeFs.fileSize(file)).toBe(6)
    expect(nodeFs.exists(file)).toBe(true)
    expect(nodeFs.isDirectory(file)).toBe(false)
  })

  it('writes and reads bytes exactly, including ones that are not valid UTF-8', () => {
    const file = join(repo.root, 'image.png')
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80])
    nodeFs.writeFileBytes(file, bytes)
    expect(nodeFs.fileSize(file)).toBe(bytes.length)
    expect(Array.from(nodeFs.readFileBytes(file))).toEqual(Array.from(bytes))
  })

  it('reports -1 for the size of a missing file and false for missing paths', () => {
    const missing = join(repo.root, 'missing.txt')
    expect(nodeFs.fileSize(missing)).toBe(-1)
    expect(nodeFs.exists(missing)).toBe(false)
    expect(nodeFs.isSymlink(missing)).toBe(false)
    expect(nodeFs.isDirectory(missing)).toBe(false)
    expect(() => nodeFs.fsyncFile(missing)).toThrow()
  })

  it('treats a path below a regular file as missing', () => {
    const file = join(repo.root, 'plain.txt')
    writeFileSync(file, 'x')
    const below = join(file, 'child')
    expect(nodeFs.fileSize(below)).toBe(-1)
    expect(nodeFs.isSymlink(below)).toBe(false)
    expect(nodeFs.isDirectory(below)).toBe(false)
  })

  it('renames over an existing file atomically', () => {
    const target = join(repo.root, 'target.json')
    const temp = join(repo.root, 'target.json.tmp-1')
    writeFileSync(target, 'old')
    writeFileSync(temp, 'new')
    nodeFs.rename(temp, target)
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(existsSync(temp)).toBe(false)
  })

  it('removes files and ignores missing ones', () => {
    const file = join(repo.root, 'gone.txt')
    writeFileSync(file, 'x')
    nodeFs.remove(file)
    nodeFs.remove(file)
    expect(existsSync(file)).toBe(false)
  })
})

describe('nodeFs file stamps', () => {
  it('stamps a regular file the same until its size, times, or file identity change', () => {
    const file = join(repo.root, 'record.json')
    writeFileSync(file, 'one')
    const stamp = nodeFs.fileStamp(file)
    expect(stamp).toMatch(/^3:\d+:\d+:\d+:\d+$/)
    expect(nodeFs.fileStamp(file)).toBe(stamp)
    utimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    const touched = nodeFs.fileStamp(file)
    expect(touched).not.toBe(stamp)
    writeFileSync(`${file}.tmp`, 'two')
    renameSync(`${file}.tmp`, file)
    utimesSync(file, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    expect(nodeFs.fileStamp(file)).not.toBe(touched)
    writeFileSync(file, 'three')
    expect(nodeFs.fileStamp(file)).toMatch(/^5:/)
  })

  it('has no stamp for a missing path, a directory, a link, or a path below a regular file', () => {
    const file = join(repo.root, 'plain.txt')
    writeFileSync(file, 'x')
    const link = join(repo.root, 'escape')
    linkDirectory(repo.outside, link)
    const paths = [join(repo.root, 'missing.json'), repo.outside, link, join(file, 'child')]
    expect(paths.map((path) => nodeFs.fileStamp(path))).toEqual([null, null, null, null])
  })
})

describe('nodeFs directories and links', () => {
  it('creates nested directories and lists entries', () => {
    const nested = join(repo.root, 'a', 'b', 'c')
    nodeFs.mkdirp(nested)
    nodeFs.mkdirp(nested)
    writeFileSync(join(repo.root, 'a', 'file.json'), '{}')
    expect(nodeFs.isDirectory(nested)).toBe(true)
    expect(nodeFs.readdir(join(repo.root, 'a')).sort()).toEqual(['b', 'file.json'])
  })

  it('removes only an empty directory', () => {
    const parent = join(repo.root, 'parent')
    const child = join(parent, 'child')
    nodeFs.mkdirp(child)
    expect(() => nodeFs.removeDir(parent)).toThrow()
    nodeFs.removeDir(child)
    expect(existsSync(child)).toBe(false)
    nodeFs.removeDir(parent)
    expect(existsSync(parent)).toBe(false)
  })

  it('detects linked directories and resolves real paths', () => {
    const link = join(repo.root, 'escape')
    linkDirectory(repo.outside, link)
    expect(nodeFs.isSymlink(link)).toBe(true)
    expect(nodeFs.isSymlink(repo.outside)).toBe(false)
    expect(nodeFs.realpath(link)).toBe(repo.outside)
  })

  it('removes a directory link itself and leaves its target untouched', () => {
    writeFileSync(join(repo.outside, 'keep.txt'), 'kept')
    const link = join(repo.root, 'escape')
    linkDirectory(repo.outside, link)
    nodeFs.remove(link)
    expect(existsSync(link)).toBe(false)
    expect(readFileSync(join(repo.outside, 'keep.txt'), 'utf8')).toBe('kept')
  })
})
