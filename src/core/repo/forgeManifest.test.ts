import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scratchDir } from '../../test/gitScratch'
import { forgeWorldAt, RENAME_PAUSES_MS, replaceForgeFile, type RenameRetryNote } from './forgeManifest'

/** Each busy rename `replaceForgeFile` told `onRetry` it asks again: its code and the file it replaces. */
const notes: Array<[string, string]> = []
const onRetry: RenameRetryNote = (code, noted) => { notes.push([code, noted]) }

let scratch: ReturnType<typeof scratchDir>
let file: string
let temp: string

beforeEach(() => {
  notes.length = 0
  scratch = scratchDir('forge-manifest-')
  file = join(scratch.path, 'forge-world.json')
  temp = file + '.next'
  writeFileSync(file, 'before\n')
  writeFileSync(temp, 'after\n')
})

afterEach(() => {
  scratch.cleanup()
})

const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: rename refused`), { code })

/** A rename that refuses with `codes` in turn, then renames for real. */
function refusing(...codes: string[]): { rename: (from: string, to: string) => void; calls: number } {
  const state = {
    calls: 0,
    rename: (from: string, to: string): void => {
      const code = codes[state.calls++]
      if (code !== undefined) throw failure(code)
      renameSync(from, to)
    }
  }
  return state
}

describe('replaceForgeFile', () => {
  it('replaces the manifest after Windows refuses the rename once as busy', () => {
    const rename = refusing('EPERM')
    replaceForgeFile(temp, file, onRetry, { rename: rename.rename })
    expect(rename.calls).toBe(2)
    expect(readFileSync(file, 'utf8')).toBe('after\n')
    expect(existsSync(temp)).toBe(false)
    expect(notes).toEqual([['EPERM', file]])
  })

  // DM-1065: on Windows a replacing rename is refused (EPERM) while any other handle is open on the manifest, even a
  // reader that shares delete access, as a git child's read does. The backoff must outlast such a reader.
  it.runIf(process.platform === 'win32')('waits for a reader holding the manifest open and replaces it once the reader closes', () => {
    let reader: number | undefined = openSync(file, 'r')
    const pauses: number[] = []
    try {
      replaceForgeFile(temp, file, onRetry, {
        pause: ms => {
          pauses.push(ms)
          if (reader !== undefined) closeSync(reader)
          reader = undefined
        }
      })
    } finally {
      if (reader !== undefined) closeSync(reader)
    }
    expect(pauses).toEqual([50])
    expect(notes).toEqual([['EPERM', file]])
    expect(readFileSync(file, 'utf8')).toBe('after\n')
    expect(existsSync(temp)).toBe(false)
  })
})

describe('replaceForgeFile pausing between busy refusals', () => {
  it('waits out a busy rename on the doubling schedule and replaces the manifest on the attempt that succeeds', () => {
    const pauses: number[] = []
    const rename = refusing('EPERM', 'EACCES', 'EBUSY', 'EPERM')
    replaceForgeFile(temp, file, onRetry, { rename: rename.rename, pause: ms => { pauses.push(ms) } })
    expect(rename.calls).toBe(5)
    expect(pauses).toEqual([50, 100, 200, 400])
    expect(readFileSync(file, 'utf8')).toBe('after\n')
    expect(notes.map(([code]) => code)).toEqual(['EPERM', 'EACCES', 'EBUSY', 'EPERM'])
  })

  it('throws that the manifest stayed locked after 2,550 ms of waits, keeping the busy code, and leaves it untouched', () => {
    const pauses: number[] = []
    const rename = refusing(...Array.from({ length: RENAME_PAUSES_MS.length + 1 }, () => 'EPERM'))
    let thrown: unknown
    try { replaceForgeFile(temp, file, onRetry, { rename: rename.rename, pause: ms => { pauses.push(ms) } }) } catch (error) { thrown = error }
    expect(pauses).toEqual([50, 100, 200, 400, 800, 1_000])
    expect(rename.calls).toBe(7)
    expect(thrown).toMatchObject({ code: 'EPERM', message: `${file} stayed locked for 2550 ms (EPERM: rename refused)` })
    expect((thrown as Error).cause).toMatchObject({ code: 'EPERM' })
    expect(notes).toHaveLength(6)
    expect(readFileSync(file, 'utf8')).toBe('before\n')
    expect(readFileSync(temp, 'utf8')).toBe('after\n')
  })
})

describe('replaceForgeFile with other errors and notes', () => {
  it('throws any other error at once without asking again', () => {
    const rename = refusing('ENOENT')
    expect(() => replaceForgeFile(temp, file, onRetry, { rename: rename.rename })).toThrow('ENOENT: rename refused')
    expect(rename.calls).toBe(1)
    expect(readFileSync(file, 'utf8')).toBe('before\n')
    expect(notes).toEqual([])
  })

  it('throws an error without a code at once, as a refusal it does not know', () => {
    const unknown = new Error('rename failed')
    let calls = 0
    expect(() => replaceForgeFile(temp, file, onRetry, { rename: () => { calls++; throw unknown } })).toThrow(unknown)
    expect(calls).toBe(1)
    expect(notes).toEqual([])
    expect(readFileSync(file, 'utf8')).toBe('before\n')
  })

  it('still renames when the retry note throws, and works with no note at all', () => {
    const throwing: RenameRetryNote = () => { throw new Error('log closed') }
    const noted = refusing('EBUSY')
    replaceForgeFile(temp, file, throwing, { rename: noted.rename })
    expect(noted.calls).toBe(2)
    expect(readFileSync(file, 'utf8')).toBe('after\n')
    writeFileSync(temp, 'again\n')
    const silent = refusing('EACCES')
    replaceForgeFile(temp, file, undefined, { rename: silent.rename })
    expect(silent.calls).toBe(2)
    expect(readFileSync(file, 'utf8')).toBe('again\n')
  })
})

describe('forgeWorldAt', () => {
  it('refuses a folder at the manifest name instead of reading it', () => {
    const root = join(scratch.path, 'world')
    mkdirSync(join(root, 'forge-world.json'), { recursive: true })
    expect(() => forgeWorldAt(root)).toThrow('Invalid Forge World manifest.')
  })

  it.each(['aux', 'COM1.json', 'trailing.', '-dash'])('refuses a manifest whose project folder %j is not a portable name', folder => {
    writeFileSync(file, JSON.stringify({ version: 1, owner: 'o', projects: [{ folder, repository: 'o/r' }], syncMinutes: 5 }))
    expect(() => forgeWorldAt(scratch.path)).toThrow('Choose a portable project folder name.')
  })
})
