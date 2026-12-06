/** How an OMP chat's session id is read from its own session folder, and the overlay that skips the Setup wizard. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OMP_CONFIG_OVERLAY, OMP_MAGOS_OVERLAY, ompFilePaths, ompSessionId, removeOmpFolder, writeOmpFiles } from './ompSession'

const A = '01a19f51-856e-7612-8d38-0de416901104'
const B = '01a19f99-0000-7000-8000-00000000abcd'
const CHAT = 'ch_01hzzzzzzzzzzzzzzzzzzzzzzz'
const WORKER_START = { fresh: false, role: 'worker' } as const

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'omp-session-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function session(dir: string, stamp: string, id: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${stamp}_${id}.jsonl`), '{}\n')
}

describe('ompSessionId', () => {
  it('is null for a missing or empty folder', () => {
    expect(ompSessionId(join(root, 'none'))).toBeNull()
    mkdirSync(join(root, 'empty'))
    expect(ompSessionId(join(root, 'empty'))).toBeNull()
  })

  it('reads the id from <timestamp>_<uuid>.jsonl, ignoring other files', () => {
    session(root, '2026-11-03T02-51-22-350Z', A)
    writeFileSync(join(root, 'draft.txt'), 'say hi')
    writeFileSync(join(root, '2026-11-03T02-51-22-350Z_not-a-uuid.jsonl'), '')

    expect(ompSessionId(root)).toBe(A)
  })

  it('takes the newest when there are several', () => {
    session(root, '2026-11-03T02-51-22-350Z', A)
    session(root, '2026-11-04T01-00-00-000Z', B)

    expect(ompSessionId(root)).toBe(B)
  })
})

describe('writeOmpFiles', () => {
  it('rejects a name that is not a chat id', () => {
    expect(() => ompFilePaths(root, '../x')).toThrow(/not a chat id/)
  })

  it("makes the chat session folder and writes its own overlay without changing the user's config", async () => {
    const userConfig = join(root, 'config.yml')
    writeFileSync(userConfig, 'user-owned config\n')
    const files = await writeOmpFiles(root, CHAT, WORKER_START)

    expect(readdirSync(files.sessionDir)).toEqual([])
    expect(readFileSync(files.config, 'utf8')).toBe(OMP_CONFIG_OVERLAY)
    expect(readFileSync(userConfig, 'utf8')).toBe('user-owned config\n')
  })

  it("hides OMP's logo and drops the π brand segment from an otherwise default status line", () => {
    expect(OMP_CONFIG_OVERLAY).toContain('startup:\n  quiet: true\n')
    expect(OMP_CONFIG_OVERLAY).toContain('statusLine:\n  preset: custom\n')
    const segments = (key: string) => new RegExp(`\\n {2}${key}: \\[(.*)\\]\\n`).exec(OMP_CONFIG_OVERLAY)?.[1]?.split(', ')
    expect(segments('leftSegments')).toEqual(['vim', 'model', 'mode', 'collab', 'stream', 'path', 'git', 'pr', 'context_pct', 'cost'])
    expect(segments('rightSegments')).toEqual(['session_name'])
    expect(OMP_CONFIG_OVERLAY.endsWith('\n')).toBe(true)
  })

  it("lets only an orchestrator chat's task tool pick each subagent's model (task.perCallModel on)", async () => {
    const magos = await writeOmpFiles(root, CHAT, { fresh: false, role: 'orchestrator' })
    expect(readFileSync(magos.config, 'utf8')).toBe(`${OMP_CONFIG_OVERLAY}task:\n  perCallModel: "on"\n`)
    expect(OMP_MAGOS_OVERLAY).toBe('task:\n  perCallModel: "on"\n')
    for (const role of ['planner', 'worker', 'reviewer'] as const) {
      const other = await writeOmpFiles(root, CHAT, { fresh: false, role })
      expect(readFileSync(other.config, 'utf8'), role).toBe(OMP_CONFIG_OVERLAY)
      expect(readFileSync(other.config, 'utf8'), role).not.toContain('perCallModel')
    }
  })

  it('isolates Artis descriptors from the shared MCP daemon without changing another role on the same chat path', async () => {
    const artist = await writeOmpFiles(root, CHAT, { fresh: false, role: 'artist' })
    expect(readFileSync(artist.config, 'utf8')).toContain('mcp:\n  shared: false\n')
    await writeOmpFiles(root, CHAT, WORKER_START)
    expect(readFileSync(artist.config, 'utf8')).not.toContain('shared:')
  })

  it('keeps the session folder on an ordinary start', async () => {
    const files = ompFilePaths(root, CHAT)
    session(files.sessionDir, '2026-11-03T02-51-22-350Z', A)
    await writeOmpFiles(root, CHAT, WORKER_START)

    expect(ompSessionId(files.sessionDir)).toBe(A)
  })

  it('moves the old session aside on a fresh start, so it is not resumed', async () => {
    const files = ompFilePaths(root, CHAT)
    session(files.sessionDir, '2026-11-03T02-51-22-350Z', A)
    await writeOmpFiles(root, CHAT, { fresh: true, role: 'worker' }, () => 5)

    expect(ompSessionId(files.sessionDir)).toBeNull()
    expect(ompSessionId(`${files.sessionDir}.old-5`)).toBe(A)
  })
})

describe('removeOmpFolder', () => {
  const OTHER = 'ch_01hyyyyyyyyyyyyyyyyyyyyyyy'

  it('removes a deleted chat\'s folder, sessions included, and leaves another chat\'s folder untouched', async () => {
    const doomed = await writeOmpFiles(root, CHAT, WORKER_START)
    session(doomed.sessionDir, '2026-11-03T02-51-22-350Z', A)
    const kept = await writeOmpFiles(root, OTHER, WORKER_START)
    session(kept.sessionDir, '2026-11-04T01-00-00-000Z', B)

    await removeOmpFolder(root, CHAT)

    expect(existsSync(join(root, 'agents', 'omp', CHAT))).toBe(false)
    expect(ompSessionId(kept.sessionDir)).toBe(B)
    expect(readFileSync(kept.config, 'utf8')).toBe(OMP_CONFIG_OVERLAY)
  })

  it('succeeds when the chat has no folder', async () => {
    await expect(removeOmpFolder(root, CHAT)).resolves.toBeUndefined()
  })

  it('deletes nothing for a name that is not a chat id', async () => {
    const kept = await writeOmpFiles(root, OTHER, WORKER_START)

    await expect(removeOmpFolder(root, '../omp')).rejects.toThrow(/not a chat id/)

    expect(existsSync(kept.sessionDir)).toBe(true)
    expect(existsSync(join(root, 'agents', 'omp'))).toBe(true)
  })
})
