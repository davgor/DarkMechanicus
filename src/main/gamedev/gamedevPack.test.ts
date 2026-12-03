import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { gamedevPackRoot, headlessGamedevPackRoot, readPackSource } from './gamedevPack'

const source = {
  repository: 'https://github.com/gamedev-skills/awesome-gamedev-agent-skills',
  tag: 'v2.0.0',
  commit: '2ee85183666929223cc8b1bdb53da5e7d3fb4804',
  syncedAt: '2026-11-28T00:00:00.000Z'
}

let root: string

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'dm-gamedev-pack-test-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('resolves the packaged pack next to app.asar', () => {
  expect(gamedevPackRoot({ packaged: true, appPath: join(root, 'app.asar'), resourcesPath: root }))
    .toBe(join(root, 'gamedev-skills'))
})

test('resolves the development pack under appPath without resourcesPath', () => {
  expect(gamedevPackRoot({ packaged: false, appPath: root })).toBe(join(root, 'resources', 'gamedev-skills'))
})

test('does not fall back to a checkout path in packaged mode', () => {
  expect(() => gamedevPackRoot({ packaged: true, appPath: join(root, 'app.asar') }))
    .toThrow('requires resourcesPath')
})

test('resolves Electron-as-Node CLI and development MCP to their own runtime roots', () => {
  const resourcesPath = join(root, 'Dark Mechanicus.app', 'Contents', 'Resources')
  const cli = join(resourcesPath, 'app.asar', 'out', 'main', 'cli.js')
  const checkout = join(root, 'development checkout')
  const mcp = join(checkout, 'out', 'main', 'mcp.js')
  expect(headlessGamedevPackRoot(cli, resourcesPath)).toBe(join(resourcesPath, 'gamedev-skills'))
  expect(headlessGamedevPackRoot(mcp)).toBe(join(checkout, 'resources', 'gamedev-skills'))
  expect(headlessGamedevPackRoot(cli)).toBe(join(resourcesPath, 'gamedev-skills'))
})

test('reads valid source metadata', () => {
  writeFileSync(join(root, 'SOURCE.json'), JSON.stringify(source))
  expect(readPackSource(root)).toEqual(source)
})

test('returns null when source metadata is missing', () => {
  expect(readPackSource(root)).toBeNull()
})

test.each(['{', JSON.stringify({ ...source, commit: 'not-a-commit' })])('returns null for invalid source metadata %s', (text) => {
  writeFileSync(join(root, 'SOURCE.json'), text)
  expect(readPackSource(root)).toBeNull()
})
