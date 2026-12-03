import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GIT_PROGRESS_CHANNEL } from '../../shared/git/api'
import { gitIn, put } from '../../test/gitScratch'
import type * as GhCli from '../github/ghCli'
import { bridgeFixture, desktop, desktopLogger, track } from './__mocks__/desktopBridgeFixture'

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
