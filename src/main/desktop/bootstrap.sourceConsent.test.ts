import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { seedForgeFixture } from '../../test/forgeFixture'
import { gitIn, put } from '../../test/gitScratch'
import { bridgeFixture, cleanup, desktop, track, type BridgeFixture } from './__mocks__/desktopBridgeFixture'
import type * as InstallerNodeModule from './agentInstallerNode'

const SOURCE_REMOTE = 'https://github.com/example/DarkMechanicus.git'
const WORLD_REMOTE = 'https://github.com/example/Forge-World.git'
const PROJECT_ID = 'pj_00000000000000000000000001'

function initScratchRepo(path: string, origin: string): void {
  gitIn(path, 'init', '--initial-branch=main')
  gitIn(path, 'config', 'user.name', 'Scratch Fixture')
  gitIn(path, 'config', 'user.email', 'scratch@example.test')
  gitIn(path, 'config', 'core.hooksPath', join(path, '.git', 'disabled-hooks'))
  gitIn(path, 'config', 'core.autocrlf', 'false')
  gitIn(path, 'config', 'commit.gpgsign', 'false')
  gitIn(path, 'remote', 'add', 'origin', origin)
  gitIn(path, 'add', '.')
  gitIn(path, 'commit', '-m', 'Fixture baseline')
}

async function seedSourceHandoff(f: BridgeFixture): Promise<{ world: string; member: string; code: string }> {
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(f.root, 'unused-gitconfig'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_ALLOW_PROTOCOL', 'file')
  const { path: world } = await track(f, 'ticket-world')
  const member = join(world, 'DarkMechanicus')
  const code = join(f.root, 'local-code')
  seedForgeFixture(world, 'example', [{ folder: 'DarkMechanicus', repository: SOURCE_REMOTE }])
  put(world, '.gitignore', '**/.darkmechanicus/local/\n')
  put(member, '.darkmechanicus/project.json', JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: PROJECT_ID,
    name: 'Dark Mechanicus', keyPrefix: 'DM', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  put(member, '.darkmechanicus/local/source-checkout.json', JSON.stringify({ checkout: code }))
  put(member, 'ticket.txt', 'Ticket baseline\n')
  put(code, '.forge-world.json', JSON.stringify({ version: 1, worldRepository: WORLD_REMOTE, projectFolder: 'DarkMechanicus' }))
  for (const path of ['src/core/workspace.ts', 'src/main/index.ts', 'src/preload/index.ts', 'src/mcp/server.ts', 'electron.vite.config.ts']) {
    put(code, path, '// Local source fixture\n')
  }
  put(code, 'package.json', JSON.stringify({ name: 'dark-mechanicus' }))
  initScratchRepo(world, WORLD_REMOTE)
  initScratchRepo(code, SOURCE_REMOTE)
  return { world, member, code }
}

function chooseCheckout(f: BridgeFixture, path: string, suggested: string): Promise<unknown> {
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [path] })
  return f.invoke('sourceCheckout:pick', suggested)
}

it('refuses a ticket folder as source but persists an explicit handoff to its matching checkout', async () => {
  const f = await bridgeFixture()
  const { world, member, code } = await seedSourceHandoff(f)
  const association = join(f.userData, 'source-checkout.json')
  expect(await chooseCheckout(f, member, code)).toMatchObject({
    outcome: 'refused', problem: 'not_dm_source', recovery: expect.stringMatching(/~[/\\]local-code/)
  })
  expect(existsSync(association)).toBe(false)
  await expect(f.invoke('sourceCheckout:associate', code)).rejects.toMatchObject({ code: 'unauthorized' })
  expect(existsSync(association)).toBe(false)

  expect(await chooseCheckout(f, code, member)).toMatchObject({
    outcome: 'associated', added: false, folder: { path: member, initialized: true },
    checkout: { status: 'available', target: { projectId: PROJECT_ID }, local: { path: code, projectPath: member } }
  })
  expect(existsSync(join(code, '.darkmechanicus', 'project.json'))).toBe(false)
  await f.finish()

  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('sourceCheckout:get')).toMatchObject({ status: 'available', local: { path: code, projectPath: member } })
  const tracked = await restarted.invoke<{ path: string }[]>('dm:listFolders')
  expect(tracked.map(folder => folder.path).sort()).toEqual([world, member].sort())
  expect([...f.owners, ...restarted.owners]).toHaveLength(0)
})

it('commits to the linked source through Git IPC and refuses writes after its origin changes', async () => {
  const f = await bridgeFixture()
  const { world, member, code } = await seedSourceHandoff(f)
  expect(await chooseCheckout(f, code, member)).toMatchObject({ outcome: 'associated' })
  const worldHead = gitIn(world, 'rev-parse', 'HEAD')
  const sourceFile = 'src/main/index.ts'
  const commit = { summary: 'Change local source', description: '', files: [{ path: sourceFile, oldPath: null }] }
  put(code, sourceFile, '// Approved local source edit\n')
  expect(await f.invoke('git:getTarget', member)).toMatchObject({ ok: true, data: { kind: 'available', path: code } })
  expect(await f.invoke('git:commit', code, commit)).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(gitIn(code, 'show', `HEAD:${sourceFile}`)).toBe('// Local source fixture\n')
  expect(await f.invoke('git:commit', member, commit)).toMatchObject({ ok: true })
  expect(gitIn(code, 'show', `HEAD:${sourceFile}`)).toBe('// Approved local source edit\n')

  const sourceHead = gitIn(code, 'rev-parse', 'HEAD')
  gitIn(code, 'remote', 'set-url', 'origin', 'https://github.com/example/Other.git')
  put(code, sourceFile, '// Keep this edit uncommitted\n')
  put(member, 'ticket.txt', 'Keep this ticket edit uncommitted\n')
  expect(await f.invoke('git:getTarget', member)).toMatchObject({
    ok: true, data: { kind: 'unavailable', reason: expect.stringContaining('origin does not match') }
  })
  expect(await f.invoke('git:commit', member, commit)).toMatchObject({ ok: false, error: { code: 'checkout_unavailable' } })
  expect(gitIn(code, 'rev-parse', 'HEAD')).toBe(sourceHead)
  expect(gitIn(world, 'rev-parse', 'HEAD')).toBe(worldHead)
  expect(readFileSync(join(code, sourceFile), 'utf8')).toBe('// Keep this edit uncommitted\n')
  expect(readFileSync(join(member, 'ticket.txt'), 'utf8')).toBe('Keep this ticket edit uncommitted\n')
  expect(f.owners).toHaveLength(0)
})

const supportsClaudeInstaller = ['darwin', 'win32'].includes(process.platform) && ['arm64', 'x64'].includes(process.arch)

it.skipIf(!supportsClaudeInstaller)('honors native cancellation before downloading or running an installer', async () => {
  const fetchInstaller = vi.fn<typeof fetch>(() => { throw new Error('An offline fixture cannot download a vendor installer') })
  const shellInstaller = vi.fn<typeof InstallerNodeModule.runInstallerProcess>(() => { throw new Error('An offline fixture cannot run a vendor installer') })
  vi.doMock('./agentInstallerNode', async (importOriginal) => {
    const native = await importOriginal<typeof InstallerNodeModule>()
    return { ...native, createInstallerHttp: () => native.createInstallerHttp(fetchInstaller), runInstallerProcess: shellInstaller }
  })
  cleanup(() => { vi.doUnmock('./agentInstallerNode') })
  const f = await bridgeFixture()
  const scratch = join(f.root, 'installer-temp')
  mkdirSync(scratch)
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(key, scratch)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })

  expect(await f.invoke('agents:download', 'claude')).toEqual({ outcome: 'cancelled' })
  expect(fetchInstaller).not.toHaveBeenCalled()
  expect(readdirSync(scratch)).toEqual([])
  expect(await f.invoke('agents:list')).toEqual([])
  expect(desktop.send).toHaveBeenCalledWith('agents:downloadProgress', { kind: 'claude', phase: 'cancelled', percent: null })

  const parent = { isDestroyed: () => false }
  desktop.getFocusedWindow.mockReturnValue(parent)
  desktop.showMessageBox.mockResolvedValueOnce({ response: 1 })
  expect(await f.invoke('agents:download', 'claude')).toEqual({ outcome: 'cancelled' })
  expect(fetchInstaller).not.toHaveBeenCalled()
  expect(shellInstaller).not.toHaveBeenCalled()
  expect(desktop.showMessageBox).toHaveBeenLastCalledWith(parent, expect.objectContaining({ title: expect.stringContaining('Download Claude') }))
  expect(desktop.closedWindowSend).not.toHaveBeenCalled()
  expect(readdirSync(scratch)).toEqual([])
  await f.finish()
  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('agents:list')).toEqual([])
})
