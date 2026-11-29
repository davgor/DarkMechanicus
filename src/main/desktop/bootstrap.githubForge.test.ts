import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { ForgeProvisionRequest, ForgeSetupProjectView } from '../../shared/desktop/forgeSetup'
import { GITHUB_ACCOUNT_CHANGED_CHANNEL } from '../../shared/github/api'
import { seedForgeFixture } from '../../test/forgeFixture'
import { gitIn, put } from '../../test/gitScratch'
import { bridgeFixture, desktop } from './__mocks__/desktopBridgeFixture'

const api = 'https://api.github.com'
const account = { login: 'fixture-owner', name: 'Fixture Owner' }
const token = 'fixture-only-not-a-credential'
const signedOut = { ok: true, data: null }
const authRequired = { ok: false, error: { code: 'auth_required' } }

function seedAccount(userData: string) {
  // Match the fixture's safeStorage codec, not any OS keyring or GitHub CLI login.
  put(userData, 'github-account.json', JSON.stringify({
    version: 1, ...account, scopes: 'repo', token: Buffer.from(token).toString('base64')
  }))
}

async function signedInBridge() {
  desktop.encryption.mockReturnValue(true)
  return bridgeFixture({ seed: seedAccount })
}

function githubFixture(routes: (url: URL) => Response) {
  desktop.fetch.mockImplementation(async (input, request) => {
    const url = new URL(String(input))
    if (url.origin !== api || request?.method !== 'GET' || new Headers(request.headers).get('Authorization') !== `Bearer ${token}`) {
      throw new Error('Unexpected GitHub fixture request')
    }
    return routes(url)
  })
}

function repo(name: string) {
  return {
    id: 27, name, full_name: `${account.login}/${name}`, owner: { login: account.login, id: 42 },
    private: true, fork: false, description: null, clone_url: `https://github.com/${account.login}/${name}.git`, pushed_at: null
  }
}

it('keeps the displayed GitHub list cached until refresh and clears the persisted session on a 401', async () => {
  const f = await signedInBridge()
  let remote = Response.json([repo('first')])
  githubFixture(url => {
    if (url.pathname === '/user/repos') return remote
    throw new Error('Unexpected repository listing endpoint')
  })
  const list = (request?: unknown) => f.invoke('github:listRepositories', request)
  const listing = (name: string) => ({ ok: true, data: [{
    name, owner: account.login, fullName: `${account.login}/${name}`, cloneUrl: repo(name).clone_url,
    private: true, fork: false, description: null, pushedAt: null
  }] })

  expect(await f.invoke('github:getAccount')).toEqual({ ok: true, data: account })
  expect(await list()).toEqual(listing('first'))
  remote = Response.json([repo('second')])
  expect(await list()).toEqual(listing('first'))
  expect(await list({ refresh: 'true' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  expect(await list({ refresh: true })).toEqual(listing('second'))
  expect(await list()).toEqual(listing('second'))

  remote = new Response(null, { status: 401 })
  expect(await list({ refresh: true })).toMatchObject(authRequired)
  expect(await f.invoke('github:getAccount')).toEqual(signedOut)
  expect(await list()).toMatchObject(authRequired)
  expect(desktop.send.mock.calls.filter(([channel]) => channel === GITHUB_ACCOUNT_CHANGED_CHANNEL)).toEqual([
    [GITHUB_ACCOUNT_CHANGED_CHANNEL, null]
  ])
  expect(desktop.closedWindowSend).not.toHaveBeenCalledWith(GITHUB_ACCOUNT_CHANGED_CHANNEL, null)

  await f.finish()
  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('github:getAccount')).toEqual(signedOut)
  expect(await restarted.invoke('github:listRepositories')).toMatchObject(authRequired)
})

async function discoverForgeFixture() {
  const f = await signedInBridge()
  const world = join(f.root, 'tickets')
  const member = join(world, 'Software')
  const repository = repo('software').clone_url
  put(member, '.darkmechanicus/project.json', JSON.stringify({
    format: 'darkmechanicus.project', formatVersion: 1, projectId: 'pj_00000000000000000000000001',
    name: 'Software', keyPrefix: 'DM', createdAt: '2026-01-01T00:00:00.000Z'
  }))
  gitIn(world, 'init', '-b', 'main')
  gitIn(world, 'remote', 'add', 'origin', repo('tickets').clone_url)
  seedForgeFixture(world, account.login, [{ folder: 'Software', repository }])

  const packageJson = '{"name":"software","engines":{"node":">=24"},"scripts":{"build":"vite build"}}'
  const size = Buffer.byteLength(packageJson)
  const commit = 'a'.repeat(40)
  const tree = 'b'.repeat(40)
  const blob = createHash('sha1').update(`blob ${size}\0`).update(packageJson).digest('hex')
  const base = `/repos/${account.login}/software`
  githubFixture(url => {
    switch (url.pathname + url.search) {
      case `${base}/commits?per_page=1`: return Response.json([{ sha: commit, commit: { tree: { sha: tree } } }])
      case `${base}/git/trees/${tree}`: return Response.json({ truncated: false, tree: [
        { path: 'package.json', type: 'blob', mode: '100644', size, sha: blob }
      ] })
      case `${base}/git/blobs/${blob}`: return new Response(packageJson)
      default: throw new Error('Unexpected Forge descriptor endpoint')
    }
  })
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [world] })
  expect(await f.invoke('dm:pickFolder', 'forge-world')).toMatchObject({ added: true, folder: { path: world } })
  return { f, world, member, repository, commit }
}

it('discovers a tracked Forge member’s pinned setup descriptors and persists the no-agent onboarding state', async () => {
  const { f, world, member, repository, commit } = await discoverForgeFixture()
  const project = () => f.invoke<ForgeSetupProjectView>('forgeSetup:project', member)
  expect(await project()).toMatchObject({ state: 'missing', value: null, onboarding: null })
  expect(await f.invoke('forgeSetup:prepare', member)).toMatchObject({
    state: 'needs-attention', chatId: null, message: expect.stringContaining('connected agent')
  })
  const detected = {
    member, repository, state: 'needs-discovery', onboarding: { state: 'needs-attention', chatId: null },
    value: { value: { revision: 1, detection: { status: 'detected', source: { repository, commit }, facts: [
      { kind: 'node', source: 'package.json', value: '>=24' },
      { kind: 'script', source: 'package.json', value: 'build' }
    ] } } }
  }
  expect(await project()).toMatchObject(detected)
  await f.finish()

  const reopened = await bridgeFixture({ home: f.root })
  await reopened.ready
  desktop.fetch.mockClear()
  expect(await reopened.invoke<ForgeSetupProjectView>('forgeSetup:project', member)).toMatchObject(detected)
  expect(desktop.fetch).not.toHaveBeenCalled()
  await reopened.invoke('dm:untrackFolder', world)
  await expect(reopened.invoke('forgeSetup:project', member)).rejects.toThrow()
})

it('records a provisioning conflict for the owning GitHub account and refuses to resume under a different account identity', async () => {
  const f = await signedInBridge()
  const name = 'taken-world'
  const request: ForgeProvisionRequest = { world: { kind: 'new', name } }
  const operation = randomUUID()
  let accountId = 42
  githubFixture(url => {
    if (url.pathname === '/user') return Response.json({ login: account.login, id: accountId })
    if (url.pathname === `/repos/${account.login}/${name}`) return Response.json(repo(name))
    throw new Error('Unexpected Forge provisioning endpoint')
  })

  expect(await f.invoke('forgeSetup:provisioning')).toEqual([])
  const conflict = { id: operation, request, phase: 'world-remote', state: 'needs-attention',
    message: 'That GitHub repository already exists. Choose a new repository name.' }
  expect(await f.invoke('forgeSetup:provision', request, operation)).toMatchObject(conflict)
  expect(await f.invoke('forgeSetup:provisioning')).toMatchObject([conflict])
  expect(existsSync(join(f.root, 'state', 'forge-worlds', account.login, name))).toBe(false)

  await f.finish()
  const restarted = await bridgeFixture({ home: f.root })
  expect(await restarted.invoke('forgeSetup:provisioning')).toMatchObject([conflict])
  accountId = 99
  expect(await restarted.invoke('forgeSetup:resumeProvision', operation)).toMatchObject({
    ...conflict, message: 'Sign back into the GitHub account that started this operation.'
  })
  expect(await restarted.invoke('forgeSetup:provisioning')).toMatchObject([conflict])
  expect(await restarted.invoke('github:signOut')).toEqual(signedOut)
  expect(await restarted.invoke('forgeSetup:provisioning')).toEqual([])
  expect(await restarted.invoke('forgeSetup:provision', request, randomUUID())).toMatchObject({
    state: 'refused', message: expect.stringContaining('Sign into GitHub')
  })
})
