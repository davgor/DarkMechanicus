import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { SKILLS } from '../../mcp/skills'
import type { ConversationStateResult } from '../../shared/agents/chatApi'
import type { CommandResult, FolderPickResult } from '../../shared/desktop/api'
import type { KanbanCardView } from '../../shared/domain/kanban'
import { put } from '../../test/gitScratch'
import { createChatStore } from '../agents/chatStore'
import type { SpawnFn } from '../git/runner'
import { guardIpc } from '../ipcGuard'
import { bridgeFixture, cleanup, data, desktop } from './__mocks__/desktopBridgeFixture'
import type * as BootstrapModule from './bootstrap'

const APP_URL = 'http://desktop.test:5173/'
const REFUSED = { ok: false, error: { code: 'unauthorized' } }

type GitReply = { stdout: string; stderr?: string; code?: number }
type GitRead = (args: readonly string[]) => GitReply | undefined

/** Keep the real Git runner and parsers, but serve only named read commands in the scenario's scratch folders. */
function serveGit(repositories: ReadonlyMap<string, GitRead>): SpawnFn {
  return (command, args, options) => {
    const cwd = options.cwd
    let first = 0
    while (args[first] === '-c') first += 2
    const argv = args.slice(first)
    const response = command === 'git' && typeof cwd === 'string' ? repositories.get(cwd)?.(argv) : undefined
    if (response === undefined) throw new Error(`Unexpected offline process: ${command} ${argv.join(' ')} (${String(cwd)})`)
    const stdout = Object.assign(new EventEmitter(), { destroy: () => undefined })
    const stderr = Object.assign(new EventEmitter(), { destroy: () => undefined })
    const child = Object.assign(new EventEmitter(), { stdout, stderr, stdin: null, kill: () => false })
    queueMicrotask(() => {
      stdout.emit('data', response.stdout)
      if (response.stderr !== undefined) stderr.emit('data', response.stderr)
      child.emit('close', response.code ?? 0)
    })
    return child
  }
}

function repositoryReads(root: string, status: string, unmerged?: string): GitRead {
  return (args) => {
    switch (args.join(' ')) {
      case 'rev-parse --is-inside-work-tree': return { stdout: 'true\n' }
      case 'rev-parse --show-toplevel': return { stdout: `${root}\n` }
      case 'status --porcelain=v2 --branch -z --untracked-files=all --find-renames': return { stdout: status }
      case 'status --porcelain=v2 -z --untracked-files=no': return unmerged === undefined ? undefined : { stdout: unmerged }
      case 'remote -v': return { stdout: '' }
      case 'for-each-ref --format=%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename) -- refs/heads/main': return { stdout: '\0\0\n' }
      case 'rev-parse --git-path rebase-merge --git-path rebase-apply/applying --git-path rebase-apply --git-path MERGE_HEAD --git-path CHERRY_PICK_HEAD --git-path REVERT_HEAD --git-path FETCH_HEAD':
        return { stdout: args.filter((_, index) => index % 2 === 0 && index > 0).map(name => `.git/${name}\n`).join('') }
      default: return undefined
    }
  }
}

function frame(url: string): Electron.WebFrameMain {
  return { url, parent: null, detached: false, isDestroyed: () => false } as Electron.WebFrameMain
}

async function localBridge(repositories = new Map<string, GitRead>(), home?: string) {
  const offline = (): never => { throw new Error('Unexpected native operation in offline desktop scenario') }
  const processBoundary = { spawn: serveGit(repositories), spawnSync: offline, exec: offline, execSync: offline, execFile: offline, execFileSync: offline, fork: offline }
  vi.doMock('node:child_process', () => ({ ...processBoundary, default: processBoundary }))
  vi.stubGlobal('fetch', offline)
  desktop.fetch.mockImplementation(offline)
  desktop.trashItem.mockImplementation(offline)
  desktop.openExternal.mockImplementation(offline)
  desktop.openPath.mockImplementation(offline)
  // The common fixture runs the actual bootstrap; supply the same skill manifest and sender guard as main/index.
  vi.doMock('./bootstrap', async (importOriginal) => {
    const real = await importOriginal<typeof BootstrapModule>()
    return { ...real, startDesktopBridge: ((_, ipc) => real.startDesktopBridge(SKILLS, guardIpc(ipc, { appUrl: APP_URL }))) satisfies typeof real.startDesktopBridge }
  })
  cleanup(() => { vi.doUnmock('./bootstrap'); vi.doUnmock('node:child_process') })
  const fixture = await bridgeFixture({ ...(home === undefined ? {} : { home }), seed: (userData) => {
    const home = dirname(userData)
    for (const key of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME']) vi.stubEnv(key, home)
    vi.stubEnv('PI_CODING_AGENT_DIR', join(home, 'offline-omp'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'offline-claude'))
  } })
  const senderFrame = frame(APP_URL)
  const invoke = <T>(channel: string, ...args: unknown[]) => fixture.invokeFrom<T>({ senderFrame }, channel, ...args)
  const track = async (name: string): Promise<string> => {
    const path = join(fixture.root, name)
    mkdirSync(path)
    desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
    expect(await invoke<FolderPickResult>('dm:pickFolder')).toMatchObject({ added: true, folder: { path } })
    return path
  }
  return { root: fixture.root, userData: fixture.userData, finish: fixture.finish, invokeFrom: fixture.invokeFrom, invoke, track }
}

function choose(path: string): void {
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
}

it('keeps the overall knowledge choice private to the native picker and reports the local knowledge layer until cleared', async () => {
  const repositories = new Map<string, GitRead>()
  const f = await localBridge(repositories)
  const project = await f.track('project')
  const overall = join(f.root, 'shared-knowledge')
  put(overall, 'knowledge/preview-layout.md', '---\nid: preview-layout\ntype: convention\ntitle: Preview layout\n---\n\nKeep preview labels visible.\n')
  put(overall, 'knowledge/broken.md', 'No frontmatter here.\n')
  repositories.set(overall, repositoryReads(overall, '# branch.head main\0? knowledge/broken.md\0'))
  const plain = join(f.root, 'plain-folder')
  mkdirSync(plain)
  repositories.set(plain, args => args.join(' ') === 'rev-parse --is-inside-work-tree'
    ? { stdout: '', stderr: 'fatal: not a git repository', code: 128 }
    : undefined)
  const pointer = join(f.root, 'state', 'knowledge.json')
  const status = () => f.invoke('knowledge:status', project)

  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await f.invoke('knowledge:choose-repository', overall)).toEqual({ outcome: 'cancelled' })
  choose(plain)
  expect(await f.invoke('knowledge:choose-repository', overall)).toMatchObject({ outcome: 'refused', reason: expect.stringContaining('not a Git work tree') })
  expect(existsSync(pointer)).toBe(false)
  expect(await status()).toMatchObject({ layers: { overall: { configured: false, path: null, count: 0 } }, git: null })

  choose(overall)
  expect(await f.invoke('knowledge:choose-repository', plain)).toEqual({ outcome: 'set', repository: overall })
  expect(JSON.parse(readFileSync(pointer, 'utf8'))).toEqual({ repository: overall })
  expect(await status()).toMatchObject({
    layers: { overall: { configured: true, path: overall, count: 1 } },
    git: { state: 'ok', branch: 'main', upstream: null, ahead: 0, behind: 0, dirty: true },
    diagnostics: expect.arrayContaining([expect.objectContaining({ layer: 'overall', path: join(overall, 'knowledge', 'broken.md') })])
  })
  await f.invoke('knowledge:clear-repository')
  expect(existsSync(pointer)).toBe(false)
  expect(existsSync(join(overall, 'knowledge', 'preview-layout.md'))).toBe(true)
  expect(await status()).toMatchObject({ layers: { overall: { configured: false, path: null, count: 0 } }, git: null })
})

it('writes shipped skill files only on explicit consent from the trusted renderer to a tracked project', async () => {
  const f = await localBridge()
  const project = await f.track('skill-project')
  const untracked = join(f.root, 'untracked-project')
  mkdirSync(untracked)
  const relativePaths = SKILLS.map(skill => `.claude/skills/darkmechanicus-${skill.name}/SKILL.md`)

  expect(existsSync(join(project, '.claude'))).toBe(false)
  expect(await f.invokeFrom({ senderFrame: frame('http://off-origin.test/') }, 'dm:installSkills', project)).toMatchObject(REFUSED)
  expect(existsSync(join(project, '.claude'))).toBe(false)
  await expect(f.invoke('dm:installSkills', untracked)).rejects.toMatchObject({ code: 'unauthorized' })
  expect(existsSync(join(untracked, '.claude'))).toBe(false)

  expect(await f.invoke('dm:installSkills', project)).toEqual({ written: relativePaths })
  for (const [index, skill] of SKILLS.entries()) {
    const installed = readFileSync(join(project, relativePaths[index]), 'utf8')
    expect(installed).toMatch(new RegExp(`^---\\nname: darkmechanicus-${skill.name}\\ndescription: [^\\n]+\\n---\\n\\n`))
    expect(installed.endsWith(`\n---\n\n${skill.body}`)).toBe(true)
  }
})

it('opens only the conflicted scratch file whose real path stays in the tracked repository', async () => {
  const repositories = new Map<string, GitRead>()
  const f = await localBridge(repositories)
  const project = await f.track('conflicted-repo')
  const outside = join(f.root, 'outside')
  const safe = 'notes/preview.txt'
  const escaped = 'linked/preview.txt'
  put(project, safe, 'Draft preview notes\n')
  put(outside, 'preview.txt', 'Sibling preview notes\n')
  symlinkSync(outside, join(project, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const stages = ['1', '2', '3'].map(digit => digit.repeat(40)).join(' ')
  const unmerged = [safe, escaped].map(path => `u UU N... 100644 100644 100644 100644 ${stages} ${path}\0`).join('')
  repositories.set(project, repositoryReads(project, `# branch.head main\0${unmerged}`, unmerged))
  const realSafe = realpathSync.native(join(project, safe))
  desktop.openPath.mockImplementation(async path => path === realSafe ? '' : 'Refused unexpected file in offline editor')
  const open = (path: string) => f.invoke<CommandResult<null>>('git:openInEditor', project, path)

  for (const [path, reason] of [
    ['../outside/preview.txt', /stay inside the repository/],
    [escaped, /outside the repository's working files/],
    ['notes/not-conflicted.txt', /not a conflicted file/]
  ] as const) {
    expect(await open(path)).toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringMatching(reason) } })
  }
  expect(desktop.openPath).not.toHaveBeenCalled()
  expect(await open(safe)).toEqual({ ok: true, data: null })
  expect(desktop.openPath).toHaveBeenLastCalledWith(realSafe)
  expect(readFileSync(join(outside, 'preview.txt'), 'utf8')).toBe('Sibling preview notes\n')
})

it('restores each card’s own conversation without substituting a newer sibling card chat', async () => {
  const f = await localBridge()
  const folder = await f.track('card-project')
  const command = <T>(name: string, input: unknown) => data(f.invoke<CommandResult<T>>('dm:command', folder, name, input))
  await command('initializeRepository', { name: 'Card project' })
  const first = await command<KanbanCardView>('createKanbanCard', { title: 'Adjust preview spacing' })
  const second = await command<KanbanCardView>('createKanbanCard', { title: 'Reference the new artwork' })
  const untouched = await command<KanbanCardView>('createKanbanCard', { title: 'Proofread the labels' })
  await f.finish()

  let minute = 0
  const chats = createChatStore({
    root: join(f.userData, 'agents', 'chats'),
    now: () => new Date(Date.UTC(2026, 0, 1, 0, minute++)).toISOString()
  })
  const base = { folder, agent: 'claude', model: null, role: 'orchestrator', allowSave: true, surface: 'terminal' } as const
  const firstPlay = chats.createChat({ ...base, cardId: first.id, title: 'Play preview spacing' })
  chats.createChat({ ...base, conversation: { cardId: first.id }, title: 'Alternate preview discussion' })
  const secondConversation = chats.createChat({ ...base, conversation: { cardId: second.id }, title: 'Artwork discussion' })
  const reopened = await localBridge(undefined, f.root)
  const state = (cardId: string) => data(reopened.invoke<CommandResult<ConversationStateResult>>(
    'chats:conversationState', { folder, target: { cardId }, messageIds: [] }
  ))

  expect(await state(first.id)).toEqual({ chat: { id: firstPlay.id, title: firstPlay.title, via: 'card_play' }, deliveries: {} })
  expect(await state(second.id)).toEqual({ chat: { id: secondConversation.id, title: secondConversation.title, via: 'conversation' }, deliveries: {} })
  expect(await state(untouched.id)).toEqual({ chat: null, deliveries: {} })
})
