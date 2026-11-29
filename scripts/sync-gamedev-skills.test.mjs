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
