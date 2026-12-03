import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { runSyncCli } from './sync-gamedev-skills.mjs'

const repository = 'https://github.com/gamedev-skills/awesome-gamedev-agent-skills'
const api = 'https://api.github.com/repos/gamedev-skills/awesome-gamedev-agent-skills'
const commit = '2ee85183666929223cc8b1bdb53da5e7d3fb4804'
const archiveUrl = `https://codeload.github.com/gamedev-skills/awesome-gamedev-agent-skills/tar.gz/${commit}`
const argv = ['--source', 'gamedev', '--tag', 'v2.0.0', '--commit', commit]
const tagResponse = (sha, type = 'commit') => Response.json({ object: { sha, type } })

let root
let destination

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dm-gamedev-sync-test-'))
  destination = join(root, 'resources', 'gamedev-skills')
  mkdirSync(destination, { recursive: true })
  writeFileSync(join(destination, 'old.txt'), 'previous pack')
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

function fixtureArchive() {
  const name = `awesome-gamedev-agent-skills-${commit}`
  const tree = join(root, name)
  for (const folder of ['router', 'skills/demo', '.github', 'docs']) {
    mkdirSync(join(tree, folder), { recursive: true })
  }
  for (const file of ['router/SKILL.md', 'skills/demo/demo.py', 'skills/demo/demo.go', 'LICENSE', 'NOTICE', 'README.md', '.github/ci.yml', 'docs/readme.md']) {
    writeFileSync(join(tree, file), file)
  }
  const archive = join(root, 'fixture.tar.gz')
  const tar = spawnSync('tar', ['-czf', archive, '-C', root, name], { encoding: 'utf8' })
  if (tar.status !== 0) throw tar.error ?? new Error(tar.stderr)
  return readFileSync(archive)
}

const options = (fetch) => ({ root, fetch, log: vi.fn(), error: vi.fn() })

test('verifies the tag and syncs exactly the allowlisted data from the commit tarball', async () => {
  const archive = fixtureArchive()
  const io = options(vi.fn()
    .mockResolvedValueOnce(tagResponse(commit))
    .mockResolvedValueOnce(new Response(archive)))
  expect(await runSyncCli(argv, io)).toBe(0)
  expect(io.fetch.mock.calls.map(([url]) => url)).toEqual([`${api}/git/ref/tags/v2.0.0`, archiveUrl])
  expect(io.log).toHaveBeenCalledWith(expect.stringContaining(commit))
  expect(io.error).not.toHaveBeenCalled()
  expect(readdirSync(destination).sort()).toEqual(['LICENSE', 'NOTICE', 'SOURCE.json', 'router', 'skills'])
  for (const file of ['router/SKILL.md', 'skills/demo/demo.py', 'skills/demo/demo.go', 'LICENSE', 'NOTICE']) {
    expect(readFileSync(join(destination, file), 'utf8')).toBe(file)
  }
  const source = JSON.parse(readFileSync(join(destination, 'SOURCE.json'), 'utf8'))
  expect(source).toEqual({ repository, tag: 'v2.0.0', commit, syncedAt: expect.any(String) })
  expect(new Date(source.syncedAt).toISOString()).toBe(source.syncedAt)
})

test('refuses a mismatched tag before downloading or replacing the pack', async () => {
  const actual = 'a'.repeat(40)
  const io = options(vi.fn().mockResolvedValueOnce(tagResponse(actual)))
  expect(await runSyncCli(argv, io)).toBe(1)
  expect(io.fetch).toHaveBeenCalledTimes(1)
  expect(io.error.mock.calls[0][0]).toContain(actual)
  expect(io.error.mock.calls[0][0]).toContain(commit)
  expect(readdirSync(destination)).toEqual(['old.txt'])
  expect(readFileSync(join(destination, 'old.txt'), 'utf8')).toBe('previous pack')
})

test('peels an annotated tag before requesting the commit archive', async () => {
  const tagObject = 'b'.repeat(40)
  const io = options(vi.fn()
    .mockResolvedValueOnce(tagResponse(tagObject, 'tag'))
    .mockResolvedValueOnce(tagResponse(commit))
    .mockResolvedValueOnce(new Response(fixtureArchive())))
  expect(await runSyncCli(argv, io)).toBe(0)
  expect(io.fetch.mock.calls.map(([url]) => url)).toEqual([
    `${api}/git/ref/tags/v2.0.0`, `${api}/git/tags/${tagObject}`, archiveUrl
  ])
})

const readTree = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .sort()
  .map((path) => [path, readFileSync(path, 'base64')]))

const syncOnce = (archive) => runSyncCli(argv, options(vi.fn()
  .mockResolvedValueOnce(tagResponse(commit))
  .mockResolvedValueOnce(new Response(archive))))

test('a second refresh of the same pin leaves every tracked byte, including SOURCE.json, unchanged', async () => {
  const archive = fixtureArchive()
  expect(await syncOnce(archive)).toBe(0)
  const first = readTree(destination)
  vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00.000Z'), toFake: ['Date'] })
  try {
    expect(await syncOnce(archive)).toBe(0)
  } finally {
    vi.useRealTimers()
  }
  expect(readTree(destination)).toEqual(first)
})

test('records a new timestamp when the prior SOURCE.json is invalid', async () => {
  writeFileSync(join(destination, 'SOURCE.json'), JSON.stringify({ repository, tag: 'v2.0.0', commit, syncedAt: 'yesterday' }))
  vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00.000Z'), toFake: ['Date'] })
  try {
    expect(await syncOnce(fixtureArchive())).toBe(0)
  } finally {
    vi.useRealTimers()
  }
  expect(JSON.parse(readFileSync(join(destination, 'SOURCE.json'), 'utf8')).syncedAt).toBe('2030-01-01T00:00:00.000Z')
})

test('a changed pin records the new commit and a new timestamp; a mismatched pin leaves the old pack untouched', async () => {
  const prior = { repository, tag: 'v1.0.0', commit: 'c'.repeat(40), syncedAt: '2026-01-01T00:00:00.000Z' }
  writeFileSync(join(destination, 'SOURCE.json'), `${JSON.stringify(prior, null, 2)}\n`)
  const before = readTree(destination)
  expect(await runSyncCli(argv, options(vi.fn().mockResolvedValueOnce(tagResponse('d'.repeat(40)))))).toBe(1)
  expect(readTree(destination)).toEqual(before)

  vi.useFakeTimers({ now: new Date('2030-01-01T00:00:00.000Z'), toFake: ['Date'] })
  try {
    expect(await syncOnce(fixtureArchive())).toBe(0)
  } finally {
    vi.useRealTimers()
  }
  expect(JSON.parse(readFileSync(join(destination, 'SOURCE.json'), 'utf8')))
    .toEqual({ repository, tag: 'v2.0.0', commit, syncedAt: '2030-01-01T00:00:00.000Z' })
  expect(readdirSync(destination)).not.toContain('old.txt')
})
