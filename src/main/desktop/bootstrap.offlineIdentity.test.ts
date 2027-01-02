import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { GITHUB_ACCOUNT_CHANGED_CHANNEL } from '../../shared/github/api'
import type * as GhCli from '../github/ghCli'
import { bridgeFixture, desktop, logged } from './__mocks__/desktopBridgeFixture'
import type * as AgentProbeNode from './agentProbeNode'
import type { ProcessRunner } from './agentProbe'
import type * as CodexLocator from './codexLocator'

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

// Always reach the picker, even with Codex installed on the host. Inspect the selected path for real.
vi.mock('./codexLocator', async original => ({
  ...await original<typeof CodexLocator>(),
  locateCodex: async () => null,
  locateAgent: async () => null
}))

const agentCli = vi.hoisted(() => ({
  run: vi.fn<ProcessRunner>(async () => {
    throw new Error('Unexpected agent process')
  })
}))

vi.mock('./agentProbeNode', async original => ({
  ...await original<typeof AgentProbeNode>(),
  runProcess: agentCli.run
}))

const accountFile = 'github-account.json'
const account = { login: 'fixture-owner', name: 'Fixture Owner' }
const token = 'fixture-original-not-a-credential'
const replacementToken = 'fixture-replacement-not-a-credential'
const signedOut = { ok: true, data: null }

// The fixture codec returns UTF-8 bytes in place of invoking the real OS keyring.
const storedAccount = { version: 1, ...account, scopes: 'repo', token: Buffer.from(token).toString('base64') }

function accountChanges() {
  return desktop.send.mock.calls.filter(([channel]) => channel === GITHUB_ACCOUNT_CHANGED_CHANNEL)
}

/** Install fixture-only routes before startup. The seed locates a virtual CLI inside the fresh home. */
function offlineSignIn(expectedToken: string, profile = account) {
  let executable: string | undefined
  gh.exists.mockImplementation(path => path === executable)
  gh.run.mockImplementation(async ({ file, args }) => {
    if (file !== executable || args.length !== 4 || args[0] !== 'auth' || args[1] !== 'token' ||
        args[2] !== '--hostname' || args[3] !== 'github.com') {
      throw new Error('Unexpected GitHub CLI process')
    }
    return { kind: 'exited', exitCode: 0, stdout: `${expectedToken}\n`, stderr: '' }
  })
  desktop.fetch.mockImplementation(async (url, request) => {
    if (url !== 'https://api.github.com/user' || request?.method !== 'GET' || request.redirect !== 'error' || request.body != null ||
        new Headers(request.headers).get('authorization') !== `Bearer ${expectedToken}`) {
      throw new Error('Unexpected GitHub request')
    }
    return Response.json(profile, { headers: { 'X-OAuth-Scopes': 'repo' } })
  })
  return (userData: string) => {
    const bin = join(userData, 'fixture-bin')
    executable = join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh')
    vi.stubEnv('PATH', bin)
    vi.stubEnv('GH_CONFIG_DIR', join(userData, 'fixture-gh-config'))
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) vi.stubEnv(key, undefined)
  }
}

it('publishes the canonical GitHub account on first sign-in, restores it, and removes it on sign-out', async () => {
  desktop.encryption.mockReturnValue(true)
  const first = await bridgeFixture({ seed: offlineSignIn(token) })
  const file = join(first.userData, accountFile)
  expect(await first.invoke('github:getAccount')).toEqual(signedOut)
  expect(existsSync(file)).toBe(false)

  const signedIn = { ok: true, data: account }
  expect(await first.invoke('github:signIn')).toEqual(signedIn)
  expect(await first.invoke('github:getAccount')).toEqual(signedIn)
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(storedAccount)
  expect(accountChanges()).toEqual([[GITHUB_ACCOUNT_CHANGED_CHANNEL, account]])

  await first.finish()
  const restarted = await bridgeFixture({ home: first.root })
  expect(await restarted.invoke('github:getAccount')).toEqual(signedIn)
  expect(await restarted.invoke('github:signOut')).toEqual(signedOut)
  expect(await restarted.invoke('github:getAccount')).toEqual(signedOut)
  expect(await restarted.invoke('github:listRepositories')).toMatchObject({ ok: false, error: { code: 'auth_required' } })
  expect(existsSync(file)).toBe(false)
  expect(accountChanges()).toEqual([[GITHUB_ACCOUNT_CHANGED_CHANNEL, account], [GITHUB_ACCOUNT_CHANGED_CHANNEL, null]])
})

it('leaves the previous GitHub sign-in usable when saving refreshed account details fails', async () => {
  desktop.encryption.mockReturnValue(true)
  const allowSignIn = offlineSignIn(replacementToken, { ...account, name: 'Refreshed Fixture Owner' })
  const previous = JSON.stringify(storedAccount)
  const f = await bridgeFixture({ seed: userData => {
    allowSignIn(userData)
    const file = join(userData, accountFile)
    writeFileSync(file, previous)
    mkdirSync(`${file}.tmp`) // Block only the atomic write; the existing account remains readable.
  } })
  const signedIn = { ok: true, data: account }
  expect(await f.invoke('github:getAccount')).toEqual(signedIn)
  expect(await f.invoke('github:signIn')).toEqual({
    ok: false, error: { code: 'github_failed', message: 'GitHub sign-in failed unexpectedly.' }
  })
  expect(await f.invoke('github:getAccount')).toEqual(signedIn)
  expect(f.bridge.github.getToken()).toBe(token)
  const file = join(f.userData, accountFile)
  expect(readFileSync(file, 'utf8')).toBe(previous)
  expect(logged.error).toContainEqual(['GitHub request failed:', expect.objectContaining({
    message: expect.stringContaining(`${file}.tmp`)
  })])
  expect(accountChanges()).toEqual([])
})

it.each(['unavailable', 'basic_text'] as const)('fails closed with %s credential storage', async backend => {
  desktop.encryption.mockReturnValue(backend !== 'unavailable')
  desktop.storageBackend.mockReturnValue(backend)
  const previous = JSON.stringify(storedAccount)
  const f = await bridgeFixture({ seed: userData => {
    writeFileSync(join(userData, accountFile), previous)
  } })

  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  if (platform === undefined) throw new Error('Missing process.platform')
  try {
    // Exercise Linux's plaintext fallback on any host, without starting the app under a fake platform.
    if (backend === 'basic_text') Object.defineProperty(process, 'platform', { value: 'linux' })
    expect(await f.invoke('github:getAccount')).toEqual(signedOut)
    expect(await f.invoke('github:signIn')).toMatchObject({ ok: false, error: { code: 'secure_storage_unavailable' } })
  } finally {
    Object.defineProperty(process, 'platform', platform)
  }
  const file = join(f.userData, accountFile)
  expect(readFileSync(file, 'utf8')).toBe(previous)
  expect(existsSync(`${file}.tmp`)).toBe(false)
  expect(accountChanges()).toEqual([])
})

it('leaves built-in agents disconnected after cancelling the picker or selecting a missing program', async () => {
  const f = await bridgeFixture()
  const missing = join(f.root, 'missing-cli', process.platform === 'win32' ? 'codex.exe' : 'codex')
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await f.invoke('agents:find', 'codex')).toEqual({ outcome: 'cancelled' })
  expect(await f.invoke('agents:list')).toEqual([])

  desktop.getFocusedWindow.mockReturnValue({})
  desktop.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [missing] })
  expect(await f.invoke('agents:find', 'codex')).toEqual({
    outcome: 'refused', code: 'not_a_file', reason: 'That is not a file.'
  })
  expect(await f.invoke('agents:list')).toEqual([])
})

it('detects the agent CLIs on PATH, each with the version it reports', async () => {
  const f = await bridgeFixture()
  const bin = join(f.root, 'cli-bin')
  mkdirSync(bin)
  const suffix = process.platform === 'win32' ? '.exe' : ''
  for (const name of ['claude', 'codex']) writeFileSync(join(bin, `${name}${suffix}`), '', { mode: 0o755 })
  // Only the scratch folders are searched, so CLIs installed on this machine stay out.
  vi.stubEnv('PATH', bin)
  for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA']) vi.stubEnv(key, f.root)
  agentCli.run.mockImplementation(async ({ file }) => ({
    kind: 'exited', exitCode: 0, output: file.startsWith(join(bin, 'claude')) ? '2.1.0 (Claude Code)' : 'codex-cli 0.46.0'
  }))

  expect(await f.invoke('agents:detect')).toEqual([
    { kind: 'claude', version: '2.1.0', source: 'path' },
    { kind: 'codex', version: '0.46.0', source: 'path' }
  ])
})
