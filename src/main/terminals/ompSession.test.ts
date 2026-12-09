/** How an OMP chat's session id is read from its own session folder, and the overlay that skips the Setup wizard. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import type { ChatRole } from '../../shared/agents/chat'
import { OMP_CONFIG_OVERLAY, OMP_WORKER_MODELS_ROLE, ompFilePaths, ompSessionId, ompWorkerCatalogPath, removeOmpFolder, writeOmpFiles } from './ompSession'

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
    const text = readFileSync(magos.config, 'utf8')
    expect(text).toBe(`${OMP_CONFIG_OVERLAY}task:\n  perCallModel: "on"\n`)
    expect(parse(text)).toMatchObject({ task: { perCallModel: 'on' } })
    for (const role of ['planner', 'worker', 'reviewer'] as const) {
      const other = await writeOmpFiles(root, CHAT, { fresh: false, role })
      expect(readFileSync(other.config, 'utf8'), role).toBe(OMP_CONFIG_OVERLAY)
      expect(readFileSync(other.config, 'utf8'), role).not.toContain('perCallModel')
    }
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

describe('writeOmpFiles: the desktop-control computer overlay', () => {
  const COMPUTER_BLOCK = 'computer:\n  enabled: true\n  display: all\n'

  it.each(['worker', 'orchestrator'] as const)('appends exactly the computer block for a %s desktop-control launch, never tools.approval, and makes its temp folder', async (role) => {
    const tempDir = join(root, 'agents', 'omp', CHAT, 'computer')
    const plain = readFileSync((await writeOmpFiles(root, CHAT, { fresh: false, role })).config, 'utf8')
    const files = await writeOmpFiles(root, CHAT, { fresh: false, role, computer: { tempDir } })
    const text = readFileSync(files.config, 'utf8')

    expect(text).toBe(plain + COMPUTER_BLOCK)
    // The fake persona's config reader matches the bare `enabled: true` line under `computer:`.
    expect(text).toMatch(/^computer:\n {2}enabled: true$/m)
    expect(parse(text)).toMatchObject({ computer: { enabled: true, display: 'all' } })
    expect(text).not.toMatch(/approval/)
    expect(parse(text).tools).toBeUndefined()
    expect(readdirSync(tempDir)).toEqual([])
  })

  it('writes no computer key on a start without it, even when the previous overlay had one (resume after control ends)', async () => {
    const tempDir = join(root, 'agents', 'omp', CHAT, 'computer')
    const files = await writeOmpFiles(root, CHAT, { fresh: false, role: 'worker', computer: { tempDir } })
    expect(readFileSync(files.config, 'utf8')).toContain('computer:')

    await writeOmpFiles(root, CHAT, { fresh: false, role: 'worker' })
    const text = readFileSync(files.config, 'utf8')
    expect(text).toBe(OMP_CONFIG_OVERLAY)
    expect(text).not.toMatch(/^computer:/m)
    expect(parse(text).computer).toBeUndefined()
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

const MODELS = ['anthropic/claude-haiku-5-5', 'openai-codex/gpt-6.2-sol', 'apple/on-device']
/** OMP 19.2's built-in roles and those it never takes grants from: the grant role is none of them. */
const OMP_ROLES = ['default', 'smol', 'slow', 'vision', 'plan', 'commit', 'tiny', 'memory', 'task', 'advisor', 'widget', 'image', 'web', 'speech', 'dictation', 'judge']

/** Writes a `register_host` input listing `models` where Start run writes the chat's catalog. */
function catalog(models: readonly string[], chatId = CHAT): void {
  const path = ompWorkerCatalogPath(root, chatId)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify({
    hostId: 'omp', hostType: 'omp', catalogRevision: 'omp-1', tools: ['shell'], canSelectWorkerModel: true,
    models: models.map((id) => ({ id, label: id, reasoningLevels: ['routine'], modalities: ['text'], contextWindowTokens: 1000, skills: [], costTier: null, latencyTier: null }))
  }))
}

/** The overlay a start of the chat in `role` writes, parsed as YAML. */
async function overlay(role: ChatRole, fresh = false): Promise<Record<string, unknown>> {
  const files = await writeOmpFiles(root, CHAT, { fresh, role })
  return parse(readFileSync(files.config, 'utf8')) as Record<string, unknown>
}

/**
 * OMP 19.2 approves a per-call model only when a chat role configured outside project settings names it
 * (`task/model-approval.ts`); `task.perCallModel: on` alone approves nothing but the parent's own model. So an
 * orchestrator's overlay names every model of its `host-catalog.json` in one role of its own.
 */
describe('writeOmpFiles: worker-model grants', () => {
  it("grants every model of an orchestrator's catalog through one role of its own, beside perCallModel on", async () => {
    catalog(MODELS)

    const parsed = await overlay('orchestrator')

    expect(parsed.task).toEqual({ perCallModel: 'on' })
    expect(parsed.modelRoles).toEqual({ [OMP_WORKER_MODELS_ROLE]: MODELS })
    expect(OMP_ROLES).not.toContain(OMP_WORKER_MODELS_ROLE)
    expect(parsed).toMatchObject(parse(OMP_CONFIG_OVERLAY) as Record<string, unknown>)
  })

  it('grants the catalog again on every start, a resume and a fresh start alike', async () => {
    catalog(MODELS)
    session(ompFilePaths(root, CHAT).sessionDir, '2026-11-03T02-51-22-350Z', A)

    expect((await overlay('orchestrator', false)).modelRoles).toEqual({ [OMP_WORKER_MODELS_ROLE]: MODELS })
    expect((await overlay('orchestrator', true)).modelRoles).toEqual({ [OMP_WORKER_MODELS_ROLE]: MODELS })
  })

  it('grants no model to an orchestrator with no catalog, or with one that is not a register_host input or lists none', async () => {
    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')

    const path = ompWorkerCatalogPath(root, CHAT)
    writeFileSync(path, '{"models": "not a list"}')
    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')
    writeFileSync(path, 'not json')
    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')
    catalog([])
    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')
  })

  it('fails the start when the catalog is there but cannot be read, rather than leaving the Magos a catalog it may not use', async () => {
    mkdirSync(ompWorkerCatalogPath(root, CHAT), { recursive: true })

    await expect(writeOmpFiles(root, CHAT, { fresh: false, role: 'orchestrator' })).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('never grants an agy/ model to the task tool, which cannot run it, and grants nothing when only those are listed', async () => {
    catalog([...MODELS, 'agy/gemini-4-neon'])
    expect((await overlay('orchestrator')).modelRoles).toEqual({ [OMP_WORKER_MODELS_ROLE]: MODELS })

    catalog(['agy/gemini-4-neon'])
    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')
  })

  it('grants no model to a planner, worker or reviewer chat, even beside a catalog', async () => {
    catalog(MODELS)
    for (const role of ['planner', 'worker', 'reviewer'] as const) {
      const parsed = await overlay(role)
      expect(parsed, role).not.toHaveProperty('modelRoles')
      expect(parsed, role).not.toHaveProperty('task')
    }
  })

  it("reads only the chat's own catalog", async () => {
    catalog(MODELS, 'ch_01hyyyyyyyyyyyyyyyyyyyyyyy')

    expect(await overlay('orchestrator')).not.toHaveProperty('modelRoles')
  })
})
