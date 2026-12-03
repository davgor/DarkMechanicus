import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import type { TerminalPortGrant } from '../../shared/agents/terminalApi'
import type { ForgeSetupConversationStatus } from '../../shared/desktop/forgeSetup'
import { GIT_PROGRESS_CHANNEL } from '../../shared/git/api'
import { seedForgeFixture } from '../../test/forgeFixture'
import { gitIn, put } from '../../test/gitScratch'
import type * as ProcessTreeModule from '../agents/processTree'
import { createChatStore } from '../agents/chatStore'
import type * as GhCli from '../github/ghCli'
import { FakePtyHost } from '../terminals/__mocks__/fakePtyHost'
import { bridgeFixture, cleanup, desktop, desktopLogger, track, type BridgeFixture, type TestMessagePort } from './__mocks__/desktopBridgeFixture'
import { createAgentRegistry } from './agentRegistry'
import { openAppDatabase } from './appDatabase'
import type * as AgentProbeNode from './agentProbeNode'

const gh = vi.hoisted(() => ({
  exists: vi.fn<(path: string) => boolean>(() => false),
  run: vi.fn<(request: GhCli.GhRunRequest) => Promise<GhCli.GhRunResult>>(async () => {
    throw new Error('Unexpected GitHub CLI process')
  })
}))

vi.mock('../github/ghCli', async original => ({
  ...await original<typeof GhCli>(),
  isExecutableFile: gh.exists,
  runGhProcess: gh.run
}))

function repository(path: string): void {
  gitIn(path, 'init', '-b', 'main')
  put(path, 'kept.txt', 'kept\n')
  gitIn(path, 'add', '.')
  gitIn(path, 'commit', '-m', 'Initial')
}

it('moves a discarded untracked file to the trash, and answers git_failed with a logged cause when the trash refuses', async () => {
  const f = await bridgeFixture()
  const { path } = await track(f, 'discard-project')
  repository(path)
  put(path, 'scratch.txt', 'throwaway\n')
  desktop.trashItem.mockImplementationOnce(async file => { rmSync(file) })
  const discard = () => f.invoke<{ ok: boolean }>('git:discardChanges', path, { files: [{ path: 'scratch.txt', oldPath: null, kind: 'untracked' }] })

  expect(await discard()).toMatchObject({ ok: true, data: { kind: 'repository' } })
  expect(existsSync(join(path, 'scratch.txt'))).toBe(false)

  put(path, 'scratch.txt', 'kept this time\n')
  const refusal = new Error('Trash is unavailable')
  desktop.trashItem.mockRejectedValueOnce(refusal)
  expect(await discard()).toEqual({ ok: false, error: { code: 'git_failed', message: 'Git failed unexpectedly.' } })
  expect(readFileSync(join(path, 'scratch.txt'), 'utf8')).toBe('kept this time\n')
  expect(desktopLogger.error).toHaveBeenCalledWith('Git request failed:', refusal)
})

it('broadcasts fetch progress from a local file-path remote to the live window', async () => {
  const f = await bridgeFixture()
  const { path } = await track(f, 'fetch-project')
  const source = join(f.root, 'source')
  put(source, 'README.md', 'source\n')
  repository(source)
  for (let index = 0; index < 20; index++) put(source, `files/${index}.txt`, `content ${index}\n`)
  gitIn(source, 'add', '.')
  gitIn(source, 'commit', '-m', 'More')
  repository(path)
  gitIn(path, 'remote', 'add', 'origin', source)

  expect(await f.invoke('git:fetch', path, { operationId: 'fetch-1' })).toMatchObject({ ok: true })
  expect(gitIn(path, 'rev-parse', 'origin/main')).toBe(gitIn(source, 'rev-parse', 'HEAD'))
  const progress = desktop.send.mock.calls.filter(([channel]) => channel === GIT_PROGRESS_CHANNEL).map(([, event]) => event)
  expect(progress).toContainEqual(expect.objectContaining({ folder: path, operationId: 'fetch-1', operation: 'fetch' }))
})

it('keeps the clone parent chosen in the native dialog and leaves it unchanged when the dialog is dismissed', async () => {
  const f = await bridgeFixture()
  const parent = join(f.root, 'clones')
  put(parent, '.keep', '')
  expect(await f.invoke('git:getCloneParent')).toEqual({ ok: true, data: null })
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [parent] })
  expect(await f.invoke('git:chooseCloneParent')).toEqual({ ok: true, data: parent })
  expect(JSON.parse(readFileSync(join(f.userData, 'clone.json'), 'utf8'))).toEqual({ version: 1, parent })
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await f.invoke('git:chooseCloneParent')).toEqual({ ok: true, data: null })
  expect(await f.invoke('git:getCloneParent')).toEqual({ ok: true, data: parent })
})

it('refuses a learning approval for an untracked folder before opening any project owner', async () => {
  const f = await bridgeFixture()
  const request = { cardId: 'kc_' + '0'.repeat(26), attemptId: 'ka_' + '0'.repeat(26), draftsHash: 'sha256:' + '0'.repeat(64) }
  expect(await f.invoke('dm:approveLearningCard', join(f.root, 'untracked'), request)).toMatchObject({
    ok: false, error: { code: 'unauthorized' }
  })
  expect(f.owners).toHaveLength(0)
})

it('signs in with the GitHub CLI token after reading the account through the offline API', async () => {
  desktop.encryption.mockReturnValue(true)
  const token = 'fixture-forge-git-not-a-credential'
  const account = { login: 'fixture-owner', name: 'Fixture Owner' }
  let executable: string | undefined
  gh.exists.mockImplementation(path => path === executable)
  gh.run.mockImplementation(async ({ file, args }) => {
    if (file !== executable || args.join(' ') !== 'auth token --hostname github.com') throw new Error('Unexpected GitHub CLI process')
    return { kind: 'exited', exitCode: 0, stdout: `${token}\n`, stderr: '' }
  })
  desktop.fetch.mockImplementation(async (url, request) => {
    if (url !== 'https://api.github.com/user' || new Headers(request?.headers).get('authorization') !== `Bearer ${token}`) {
      throw new Error('Unexpected GitHub request')
    }
    return Response.json(account, { headers: { 'X-OAuth-Scopes': 'repo' } })
  })
  const f = await bridgeFixture({ seed: userData => {
    const bin = join(userData, 'fixture-bin')
    executable = join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh')
    vi.stubEnv('PATH', bin)
    vi.stubEnv('GH_CONFIG_DIR', join(userData, 'fixture-gh-config'))
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) vi.stubEnv(key, undefined)
  } })
  expect(await f.invoke('github:signIn')).toEqual({ ok: true, data: account })
  expect(f.bridge.github.getToken()).toBe(token)
  expect(existsSync(join(f.userData, 'github-account.json'))).toBe(true)
})

it('refuses a GitHub CLI token that the offline API answers 401 and stores no account', async () => {
  desktop.encryption.mockReturnValue(true)
  const token = 'fixture-revoked-not-a-credential'
  let executable: string | undefined
  gh.exists.mockImplementation(path => path === executable)
  gh.run.mockImplementation(async ({ file }) => {
    if (file !== executable) throw new Error('Unexpected GitHub CLI process')
    return { kind: 'exited', exitCode: 0, stdout: `${token}\n`, stderr: '' }
  })
  desktop.fetch.mockImplementation(async url => {
    if (url !== 'https://api.github.com/user') throw new Error('Unexpected GitHub request')
    return new Response(null, { status: 401 })
  })
  const f = await bridgeFixture({ seed: userData => {
    const bin = join(userData, 'fixture-bin')
    executable = join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh')
    vi.stubEnv('PATH', bin)
    vi.stubEnv('GH_CONFIG_DIR', join(userData, 'fixture-gh-config'))
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) vi.stubEnv(key, undefined)
  } })
  expect(await f.invoke('github:signIn')).toMatchObject({ ok: false, error: { code: 'auth_failed' } })
  expect(await f.invoke('github:getAccount')).toEqual({ ok: true, data: null })
  expect(existsSync(join(f.userData, 'github-account.json'))).toBe(false)
})

it('logs an unexpected cross-repository correction failure and answers it as internal', async () => {
  const f = await bridgeFixture()
  const { path } = await track(f, 'correction-source')
  const failure = new Error('Project utility is unavailable')
  desktop.fork.mockImplementationOnce(() => { throw failure })
  expect(await f.invoke('corrections:listCrossRepo', path, {})).toMatchObject({ ok: false, error: { code: 'internal' } })
  expect(desktopLogger.error).toHaveBeenCalledWith('Cross-repository correction failed:', failure)
})

it('refuses to publish a Forge World when GitHub rejects the repository, cloning nothing', async () => {
  desktop.encryption.mockReturnValue(true)
  const token = 'fixture-publish-not-a-credential'
  const f = await bridgeFixture({ seed: userData => put(userData, 'github-account.json', JSON.stringify({
    version: 1, login: 'fixture-owner', name: 'Fixture Owner', scopes: 'repo', token: Buffer.from(token).toString('base64')
  })) })
  const { path } = await track(f, 'publish-anchor')
  desktop.fetch.mockImplementation(async (url, request) => {
    if (url !== 'https://api.github.com/user/repos' || request?.method !== 'POST' ||
        new Headers(request.headers).get('authorization') !== `Bearer ${token}`) throw new Error('Unexpected GitHub request')
    expect(JSON.parse(String(request.body))).toEqual({ name: 'new-world', private: true, auto_init: true })
    return new Response(null, { status: 422 })
  })
  await expect(f.invoke('forge:connect', path, 'fixture-owner/new-world', true)).rejects.toThrow('could not create this private repository (422)')
  expect(existsSync(join(f.root, 'state', 'forge-worlds', 'fixture-owner'))).toBe(false)
  await expect(f.invoke('forge:connect', path, 'someone-else/new-world', true)).rejects.toThrow('Publish under the signed-in account.')
})

const SETUP_AGENT = 'cu_01m65kwqqeyajbj5bnq81gngrd'

interface ForgeWorldPaths { world: string; member: string }

function forgeWorld(root: string): ForgeWorldPaths {
  const world = join(root, 'world')
  const member = join(world, 'Software')
  mkdirSync(join(member, '.darkmechanicus'), { recursive: true })
  gitIn(world, 'init', '-b', 'main')
  gitIn(world, 'remote', 'add', 'origin', 'https://github.com/example/tickets.git')
  seedForgeFixture(world, 'example', [{ folder: 'Software', repository: 'https://github.com/example/software.git' }])
  writeFileSync(join(member, '.darkmechanicus', 'project.json'), JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: 'pj_00000000000000000000000001',
    name: 'Software', keyPrefix: 'DM', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  return { world, member }
}

function reviewAgent(f: BridgeFixture, needsReview: boolean) {
  const db = openAppDatabase(f.userData)
  try { db.run('UPDATE agents SET needs_review = ? WHERE id = ?', needsReview ? 1 : 0, SETUP_AGENT) }
  finally { db.close() }
}

it('withholds setup from an agent awaiting review and finds only its own tagged onboarding chat after restart', async () => {
  let paths: ForgeWorldPaths | undefined
  const f = await bridgeFixture({ seed: userData => {
    paths = forgeWorld(join(userData, '..'))
    const db = openAppDatabase(userData)
    try { createAgentRegistry({ db }).addCustom({ id: SETUP_AGENT, displayName: 'Setup agent', executablePath: process.execPath, args: [] }) }
    finally { db.close() }
  } })
  const { world, member } = paths!
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true })
  expect(await f.invoke('agents:setFolderDefault', { folder: member, agentId: SETUP_AGENT })).toBe(SETUP_AGENT)
  reviewAgent(f, true)
  expect(await f.invoke<ForgeSetupConversationStatus>('forgeSetup:prepare', member)).toMatchObject({
    state: 'needs-attention', chatId: null, message: expect.stringContaining('connected agent')
  })
  // Reviewed again, the agent has a signature, but not the one the receipt holds: still nothing launches.
  reviewAgent(f, false)
  expect(await f.invoke('forgeSetup:project', member)).toMatchObject({ onboarding: { state: 'needs-attention', chatId: null } })
  expect(desktop.startPty).not.toHaveBeenCalled()
  await f.finish()

  const journal = JSON.parse(readFileSync(join(f.userData, 'forge', 'onboarding.json'), 'utf8')) as
    { records: { id: string; member: string; onboarding: { id: string; agentSignature: string | null } }[] }
  const intent = journal.records.find(record => record.member === member)!
  expect(intent.onboarding.agentSignature).toBeNull()
  const store = createChatStore({ root: join(f.userData, 'agents', 'chats') })
  const chat = (title: string, stepId: string, mode: 'onboarding' | 'execution') => store.createChat({
    folder: member, agent: SETUP_AGENT, model: null, role: 'planner', allowSave: true, title,
    forgeSetup: { intentId: intent.id, stepId, mode }
  })
  chat('Other step', '00000000-0000-4000-8000-000000000001', 'onboarding')
  chat('Execution of this step', intent.onboarding.id, 'execution')
  const own = chat('This onboarding', intent.onboarding.id, 'onboarding')

  // Reviewed now: the restarted setup reuses the tagged onboarding chat rather than creating one, and launches it.
  const host = new FakePtyHost()
  desktop.keepAwake.mockReturnValue(21)
  desktop.startPty.mockResolvedValue(host)
  const restarted = await bridgeFixture({ home: f.root })
  // Registered after the bridge, so it runs before the bridge's finish: the program ends, then the chats dispose.
  cleanup(() => { for (const session of host.spawns) if (!session.exited) session.exit() })
  expect(await restarted.invoke<ForgeSetupConversationStatus>('forgeSetup:prepare', member)).toMatchObject({ chatId: own.id })
  expect(host.spawns).toHaveLength(1)
  expect(host.last().spec.cwd).toBe(join(f.userData, 'forge', 'onboarding', intent.id))
  expect(createChatStore({ root: join(f.userData, 'agents', 'chats') }).listChats(member)).toHaveLength(3)
})

/**
 * Origins are stored in GitHub's scp form, which `git remote get-url` reports unchanged; the https URL the Forge derives
 * from it is rewritten here to a scratch bare repository. The fixture's GIT_ALLOW_PROTOCOL=file refuses every other transport.
 */
function localGithub(root: string, repositories: Record<string, string>): void {
  const lines = ['[user]', '\tname = Fixture', '\temail = fixture@example.test']
  for (const [url, bare] of Object.entries(repositories)) lines.push(`[url "${pathToFileURL(bare).href}"]`, `\tinsteadOf = ${url}`)
  writeFileSync(join(root, 'fixture-gitconfig'), lines.join('\n') + '\n', { flag: 'a' })
}

it('publishes a Forge World sync to its local stand-in remote and archives its settled resolver chat', async () => {
  let world = '', bare = '', resolverId = ''
  const f = await bridgeFixture({ seed: userData => {
    const root = join(userData, '..')
    world = join(root, 'world'); bare = join(root, 'tickets.git')
    gitIn(root, 'init', '--bare', '-b', 'main', bare)
    localGithub(root, { 'https://github.com/example/tickets.git': bare })
    mkdirSync(world)
    gitIn(world, 'init', '-b', 'main')
    gitIn(world, 'remote', 'add', 'origin', 'git@github.com:example/tickets.git')
    seedForgeFixture(world, 'example', [])
    const store = createChatStore({ root: join(userData, 'agents', 'chats') })
    const chat = store.createChat({ folder: world, agent: SETUP_AGENT, model: null, role: 'worker', allowSave: false, title: 'Resolve Forge World merge' })
    resolverId = store.updateChat(chat, { forgeResolver: world }).id
  } })
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true })

  await f.invoke('forge:sync', world)
  expect(gitIn(bare, 'rev-parse', 'main')).toBe(gitIn(world, 'rev-parse', 'HEAD'))
  expect(await f.invoke('forge:status', world)).toMatchObject({ error: null })
  expect(createChatStore({ root: join(f.userData, 'agents', 'chats') }).getChat({ folder: world, id: resolverId })).toMatchObject({ archived: true })
})

/** A signed-in built-in agent answered offline, and a fake terminal host whose process tree the session can stop. */
function offlineResolverTerminal(): FakePtyHost {
  vi.doMock('./agentProbeNode', async original => ({
    ...await original<typeof AgentProbeNode>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'auth status') throw new Error('Unexpected agent probe')
      return { kind: 'exited', exitCode: 0, output: '{"loggedIn":true}' }
    }) satisfies typeof AgentProbeNode.runProcess
  }))
  const host = new FakePtyHost()
  vi.doMock('../agents/processTree', async original => ({
    ...await original<typeof ProcessTreeModule>(),
    killPtyTree: async ({ pid }: { pid: number }) => {
      const pty = host.spawns.find(candidate => candidate.pid === pid)
      if (pty === undefined) throw new Error('Cannot stop an unrelated process')
      if (!pty.exited) { pty.kill(); pty.exit() }
      return true
    }
  }))
  cleanup(() => { vi.doUnmock('./agentProbeNode'); vi.doUnmock('../agents/processTree') })
  desktop.startPty.mockResolvedValue(host)
  desktop.keepAwake.mockReturnValue(33)
  return host
}

/** A world whose local README edit conflicts with a remote edit already published to its stand-in bare repository. */
function conflictedWorld(root: string): { world: string; bare: string } {
  const world = join(root, 'world'), bare = join(root, 'tickets.git'), peer = join(root, 'peer')
  gitIn(root, 'init', '--bare', '-b', 'main', bare)
  localGithub(root, { 'https://github.com/example/tickets.git': bare })
  mkdirSync(world)
  gitIn(world, 'init', '-b', 'main')
  gitIn(world, 'remote', 'add', 'origin', 'git@github.com:example/tickets.git')
  seedForgeFixture(world, 'example', [{ folder: 'Software', repository: 'https://github.com/example/software.git' }])
  put(world, 'Software/.darkmechanicus/project.json', JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: 'pj_00000000000000000000000001',
    name: 'Software', keyPrefix: 'DM', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  put(world, 'README.md', 'original\n')
  gitIn(world, 'add', '-A')
  gitIn(world, 'commit', '-m', 'Initial world')
  gitIn(world, 'push', pathToFileURL(bare).href, 'main')
  gitIn(root, 'clone', pathToFileURL(bare).href, peer)
  put(peer, 'README.md', 'remote edit\n')
  gitIn(peer, 'commit', '-am', 'Remote edit')
  gitIn(peer, 'push', 'origin', 'main')
  put(world, 'README.md', 'local edit\n')
  return { world, bare }
}

it('starts a conflicted Forge World merge resolver on the signed-in built-in agent, skipping custom and unreviewed ones', async () => {
  const host = offlineResolverTerminal()
  let paths: { world: string; bare: string } | undefined
  const f = await bridgeFixture({ seed: userData => {
    paths = conflictedWorld(join(userData, '..'))
    const db = openAppDatabase(userData)
    try {
      const agents = createAgentRegistry({ db })
      agents.addCustom({ id: SETUP_AGENT, displayName: 'Custom agent', executablePath: process.execPath, args: [] })
      agents.upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' })
      db.run("UPDATE agents SET needs_review = 1 WHERE id = 'omp'")
      agents.upsert({ kind: 'claude', executablePath: process.execPath, version: null, connectedVia: 'found' })
    } finally { db.close() }
  } })
  const { world, bare } = paths!
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true })
  cleanup(() => { for (const session of host.spawns) if (!session.exited) session.exit() })

  await expect(f.invoke('forge:sync', world)).rejects.toThrow()
  expect(host.spawns).toHaveLength(1)
  expect(host.last().spec.cwd).toBe(world)
  const chats = createChatStore({ root: join(f.userData, 'agents', 'chats') }).listChats(world)
  expect(chats).toEqual([expect.objectContaining({ agent: 'claude', forgeResolver: world, surface: 'terminal' })])
  expect(gitIn(world, 'rev-parse', '--verify', 'MERGE_HEAD').trim()).toBe(gitIn(bare, 'rev-parse', 'main').trim())
})

it('reads a Forge member’s mail snapshot through its world’s chats, and a plain folder’s through its own alone', async () => {
  let paths: ForgeWorldPaths | undefined
  const f = await bridgeFixture({ seed: userData => {
    paths = forgeWorld(join(userData, '..'))
    createChatStore({ root: join(userData, 'agents', 'chats') }).createChat({
      folder: paths.world, agent: 'omp', model: null, role: 'worker', allowSave: false, title: 'World chat', surface: 'terminal'
    })
  } })
  const { world, member } = paths!
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true })
  const plain = await track(f, 'plain-project')
  await f.command(plain.path, 'initializeRepository', { name: 'Plain' })

  // The world chat has no mailbox route recorded in the member, so the member's inbox lists nothing of it.
  expect(await f.invoke('chatMail:snapshot', member)).toEqual({ ok: true, data: { folder: member, chats: [] } })
  expect(await f.invoke('chatMail:snapshot', plain.path)).toEqual({ ok: true, data: { folder: plain.path, chats: [] } })
  await expect(f.invoke('chatMail:snapshot', join(f.root, 'untracked'))).resolves.toMatchObject({ ok: false, error: { code: 'unauthorized' } })
})

it('routes a live world chat’s mailbox into its set-up member, where the member’s mail snapshot shows it', async () => {
  const host = offlineResolverTerminal()
  vi.doMock('./agentProbeNode', async original => ({
    ...await original<typeof AgentProbeNode>(),
    runProcess: (async ({ file, args }) => {
      if (file !== process.execPath || args.join(' ') !== 'usage --json') throw new Error('Unexpected agent probe')
      return { kind: 'exited', exitCode: 0, output: JSON.stringify({ reports: [{ provider: 'fixture', accounts: 1 }], accountsWithoutUsage: [], disabledCredentials: [] }) }
    }) satisfies typeof AgentProbeNode.runProcess
  }))
  let paths: ForgeWorldPaths | undefined
  let chatId = ''
  const f = await bridgeFixture({ seed: userData => {
    paths = forgeWorld(join(userData, '..'))
    const db = openAppDatabase(userData)
    try { createAgentRegistry({ db }).upsert({ kind: 'omp', executablePath: process.execPath, version: null, connectedVia: 'found' }) }
    finally { db.close() }
    chatId = createChatStore({ root: join(userData, 'agents', 'chats') }).createChat({
      folder: paths.world, agent: 'omp', model: null, role: 'worker', allowSave: false, title: 'World chat', surface: 'terminal'
    }).id
  } })
  const { world, member } = paths!
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true })
  const postMessage = vi.fn<(name: string, grant: TerminalPortGrant, ports: TestMessagePort[]) => void>()
  const started = await f.invokeFrom<{ ok: boolean }>({ senderFrame: { postMessage } as unknown as Electron.WebFrameMain }, 'terminals:attach', { folder: world, chatId })
  cleanup(() => { postMessage.mock.lastCall?.[2][0]?.close() })
  cleanup(() => { for (const session of host.spawns) if (!session.exited) session.exit() })
  expect(started).toMatchObject({ ok: true, data: { state: 'running' } })

  const snapshot = await f.invoke<{ ok: true; data: { folder: string; chats: { chatId: string }[] } }>('chatMail:snapshot', member)
  expect(snapshot).toMatchObject({ ok: true, data: { folder: member, chats: [expect.objectContaining({ folder: member, chatId })] } })
  expect(JSON.parse(readFileSync(join(f.userData, 'agents', 'mailboxes.jsonl'), 'utf8').trim().split('\n').at(-1)!)).toMatchObject({ chatId })
})
