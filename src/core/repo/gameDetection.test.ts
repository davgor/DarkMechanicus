import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMemoryFs } from '../../test/memoryFs'
import { detectGameEngine } from './gameDetection'

const ROOT = resolve('game-detector-fixture')

function fixture(files: Record<string, string> = {}) {
  const fs = createMemoryFs()
  fs.mkdirp(ROOT)
  for (const [file, content] of Object.entries(files)) fs.put(join(ROOT, file), content)
  return fs
}

const unity = 'm_EditorVersion: 6000.3.2f1\nm_EditorVersionWithRevision: 6000.3.2f1 (e1b3)\n'
const godot = '[application]\nconfig/features=PackedStringArray("C#", "4.7", "Forward Plus")\n'

for (const directory of ['', 'Nested/']) {
  describe(directory === '' ? 'at the root' : 'one folder down', () => {
    it('detects Unity and takes its version from ProjectVersion.txt', () => {
      const fs = fixture({ [`${directory}ProjectSettings/ProjectVersion.txt`]: unity })
      fs.mkdirp(join(ROOT, directory, 'Assets'))
      expect(detectGameEngine(fs, ROOT)).toEqual({
        engine: 'unity', version: '6000.3.2f1', signal: `${directory}Assets/ + ProjectSettings/ProjectVersion.txt`, confidence: 'high'
      })
    })

    it('detects Unreal and reads its EngineAssociation', () => {
      const signal = `${directory}Fixture.uproject`
      expect(detectGameEngine(fixture({ [signal]: '{"EngineAssociation":"5.8"}' }), ROOT)).toEqual({
        engine: 'unreal', version: '5.8', signal, confidence: 'high'
      })
    })

    it('detects Godot C# as Godot and extracts the numeric feature tag', () => {
      const signal = `${directory}project.godot`
      expect(detectGameEngine(fixture({ [signal]: godot, [`${directory}Fixture.csproj`]: '' }), ROOT)).toEqual({
        engine: 'godot', version: '4.7', signal, confidence: 'high'
      })
    })
  })
}

it.each(['', '{68F8EDEC-2AAA-205C-3305-8008F7208017}', 'custom'])('reports the Unreal source-build label for association %j', (EngineAssociation) => {
  const signal = 'Game/Fixture.uproject'
  expect(detectGameEngine(fixture({ [signal]: JSON.stringify({ EngineAssociation }) }), ROOT)).toEqual({
    engine: 'unreal', version: null, signal, confidence: 'high'
  })
})

it('requires both Unity markers; a csproj or generic manifests are not game signals', () => {
  const fs = fixture({ 'Tools.csproj': '', 'Cargo.toml': '[dependencies]\nserde = "1"', 'go.mod': 'module example.test/utils\n// require github.com/hajimehoshi/ebiten/v2 v2.9.0', 'main.lua': '-- love.draw()' })
  fs.mkdirp(join(ROOT, 'Assets'))
  expect(detectGameEngine(fs, ROOT)).toBeNull()
  expect(detectGameEngine(fixture({ 'ProjectSettings/ProjectVersion.txt': unity, Assets: '' }), ROOT)).toBeNull()
  expect(detectGameEngine(fixture(), ROOT)).toBeNull()
})

it('uses upstream engine precedence across folders, not alphabetical filesystem order', () => {
  const fs = fixture({ 'Alpha/Fixture.uproject': '{"EngineAssociation":"5.8"}', 'ProjectSettings/ProjectVersion.txt': unity, 'Zeta/project.godot': godot })
  fs.mkdirp(join(ROOT, 'Assets'))
  expect(detectGameEngine(fs, ROOT)?.engine).toBe('godot')
  fs.removeTree(join(ROOT, 'Zeta'))
  expect(detectGameEngine(fs, ROOT)?.engine).toBe('unreal')
})

it('tolerates a missing root and unreadable or invalid files without reading links or directories as markers', () => {
  const fs = fixture({ 'B/Game.uproject': 'not JSON', 'C/project.godot': godot })
  fs.mkdirp(join(ROOT, 'project.godot'))
  fs.symlink(join(ROOT, 'A.uproject'), join(ROOT, 'B', 'Game.uproject'))
  fs.failOn({ op: 'readdir', match: (path) => path === join(ROOT, 'C') })
  expect(detectGameEngine(fs, join(ROOT, 'missing'))).toBeNull()
  expect(detectGameEngine(fs, ROOT)).toEqual({ engine: 'unreal', version: null, signal: 'B/Game.uproject', confidence: 'high' })
})

it('preserves an otherwise valid fingerprint when the version cannot be read', () => {
  const fs = fixture({ 'project.godot': '[application]' })
  fs.failOn({ op: 'readFile' })
  expect(detectGameEngine(fs, ROOT)).toEqual({ engine: 'godot', version: null, signal: 'project.godot', confidence: 'high' })
})

it('requires its own Unity markers and leaves a missing editor version unknown', () => {
  const fs = fixture({ 'ProjectSettings/ProjectVersion.txt': 'not a version', 'Copied/settings/ProjectVersion.txt': unity })
  fs.mkdirp(join(ROOT, 'Assets'))
  fs.symlink(join(ROOT, 'Copied', 'Assets'), join(ROOT, 'Assets'))
  fs.junction(join(ROOT, 'Copied', 'ProjectSettings'), join(ROOT, 'Copied', 'settings'))
  expect(detectGameEngine(fs, ROOT)).toMatchObject({ engine: 'unity', version: null })
  fs.removeTree(join(ROOT, 'ProjectSettings'))
  fs.mkdirp(join(ROOT, 'ProjectSettings'))
  expect(detectGameEngine(fs, ROOT)).toBeNull()
})

it('ignores a false go.mod requirement, a dev tool named like a Python file, and unsafe listing entries', () => {
  const fs = fixture({ 'go.mod': 'require (\n  golang.org/x/image v1.2.0\n)', 'Cargo.toml': '[package.metadata]\nbevy = true' })
  fs.mkdirp(join(ROOT, 'fake.py'))
  fs.setReaddir(ROOT, ['fake.py', 'go.mod', 'Cargo.toml', '..', 'sub/fake', '..\\fake'])
  expect(detectGameEngine(fs, ROOT)).toBeNull()
})

it('ignores the contents of a fingerprint file removed before its size can be read', () => {
  const fs = fixture({ 'Game.uproject': '{"EngineAssociation":"5.8"}' })
  vi.spyOn(fs, 'fileSize').mockReturnValue(-1)
  expect(detectGameEngine(fs, ROOT)?.version).toBeNull()
})

it('lists no skipped folder, follows no redirects, and does not scan a second level', () => {
  const skipped = ['.git', 'node_modules', 'Library', 'Temp', 'Obj', 'Logs', 'Intermediate', 'Saved', 'DerivedDataCache', 'Binaries', 'Content', 'Assets', 'reference_corpus', 'qa-evidence']
  const fs = fixture({ 'open/sub/project.godot': godot })
  for (const name of skipped) fs.put(join(ROOT, name, 'project.godot'), godot)
  fs.symlink(join(ROOT, 'link'), join(ROOT, 'Library'))
  fs.junction(join(ROOT, 'redirect'), join(ROOT, 'Saved'))
  fs.junction(join(ROOT, 'open', 'project.godot'), join(ROOT, 'Content', 'project.godot'))
  expect(detectGameEngine(fs, ROOT)).toBeNull()
  expect(fs.reads).toContain(join(ROOT, 'open'))
  expect(fs.reads.every((path) => path === ROOT || path === join(ROOT, 'open'))).toBe(true)
})

it('caps content reads and will not read oversized files', () => {
  const fs = fixture({ '00.py': 'import pygame' })
  fs.setSize(join(ROOT, '00.py'), 5_000_000)
  for (let index = 10; index < 100; index++) fs.put(join(ROOT, `${index}.py`), 'print("not a game")')
  const readFile = vi.spyOn(fs, 'readFile')
  expect(detectGameEngine(fs, ROOT)).toBeNull()
  expect(readFile).not.toHaveBeenCalledWith(join(ROOT, '00.py'))
  expect(readFile.mock.calls.length).toBeGreaterThan(0)
  expect(readFile.mock.calls.length).toBeLessThanOrEqual(16)
})

it.each([
  ['require github.com/hajimehoshi/ebiten/v2 v2.9.0', 'go.mod', 'ebitengine'],
  ['require (\n github.com/hajimehoshi/ebiten/v2 v2.9.0\n)', 'go.mod', 'ebitengine'],
  ['[dependencies]\nbevy = { version = "0.18", default-features = false }', 'Cargo.toml', 'bevy'],
  ['[target.\'cfg(windows)\'.dependencies.bevy]\nversion = "0.18"', 'Cargo.toml', 'bevy'],
  ['[application]\ntitle = demo', 'game.project', 'defold'],
  ['', 'conf.lua', 'love'],
  ['function love.draw() end', 'main.lua', 'love'],
  ['import os, pygame as pg', 'main.py', 'pygame'],
  ['', 'Game.rbxl', 'roblox'],
  ['', 'Game.rbxlx', 'roblox'],
  ['{}', 'default.project.json', 'roblox']
])('detects fixture %s in %s as %s', (content, filename, engine) => {
  expect(detectGameEngine(fixture({ [filename]: content }), ROOT)?.engine).toBe(engine)
})

it('gives Defold precedence over LÖVE, but ignores unmarked Lua and pygame-like names', () => {
  expect(detectGameEngine(fixture({ 'game.project': '', 'main.lua': 'love.draw()' }), ROOT)?.engine).toBe('defold')
  expect(detectGameEngine(fixture({ 'main.lua': 'local s = "love.draw()"', 'main.py': 'import pygame_extra' }), ROOT)).toBeNull()
})

it.each([
  ['phaser', 'phaser', 'dependencies', '^2.0.0'],
  ['pixi.js', 'pixijs', 'dependencies', '^2.0.0'],
  ['three', 'threejs', 'dependencies', '^2.0.0'],
  // Game manifest linked from Babylon's Create a Game guide:
  // https://github.com/BabylonJS/SummerFestival/blob/acc98972d01549b581baabde0234d12003c0356a/package.json
  ['@babylonjs/core', 'babylonjs', 'devDependencies', '^8.56.2'],
  // https://doc.babylonjs.com/setup/frameworkPackages/npmSupport#installing-babylonjs
  ['babylonjs', 'babylonjs', 'dependencies', '^2.0.0'],
  // https://github.com/playcanvas/create-playcanvas/blob/ced72c276fe94cb215e002ddcec81147a5b4d36d/templates/engine/base/package.json
  ['playcanvas', 'playcanvas', 'dependencies', '^2.24.1']
])('reports the declared package version and low confidence for %s', (dependency, engine, section, version) => {
  const fs = fixture({ 'package.json': JSON.stringify({ [section]: { [dependency]: version } }) })
  expect(detectGameEngine(fs, ROOT)).toEqual({ engine, version, signal: `package.json (${dependency})`, confidence: 'low' })
})

it('uses upstream package precedence when a task file is not available to disambiguate', () => {
  const fs = fixture({ 'package.json': '{"dependencies":{"three":"1.0.0","phaser":"2.0.0"}}' })
  expect(detectGameEngine(fs, ROOT)?.engine).toBe('phaser')
})

it('skips unusable package manifests and prefers the same package at the root', () => {
  const manifest = { optionalDependencies: { 'pixi.js': ' ' }, dependencies: { three: 3 }, devDependencies: [] }
  const fs = fixture({
    'package.json': `\uFEFF${JSON.stringify(manifest)}`,
    'A/package.json': 'not JSON',
    'B/package.json': '{"dependencies":{"pixi.js":"9.0.0"}}',
    'C/package.json': '{"peerDependencies":{"phaser":"4.0.0"}}'
  })
  expect(detectGameEngine(fs, ROOT)).toMatchObject({ engine: 'phaser', version: '4.0.0', signal: 'C/package.json (phaser)' })
  fs.removeTree(join(ROOT, 'C'))
  expect(detectGameEngine(fs, ROOT)).toMatchObject({ engine: 'pixijs', version: null, signal: 'package.json (pixi.js)' })
})

it('reports the root YYP project file described in the official GameMaker project-format manual', () => {
  // First-party demo: https://github.com/YoYoGames/GM-RedditDemo/blob/827b08c7ffb8f207914f6a5f75bf32ddc4d7f543/source/Reddit_gml/Reddit.yyp
  const yyp = '{"$GMProject":"v1","%Name":"Reddit",}'
  expect(detectGameEngine(fixture({ 'Reddit.yyp': yyp, 'package.json': '{"dependencies":{"three":"1.0.0"}}' }), ROOT)).toEqual({
    engine: 'gamemaker', version: null, signal: 'Reddit.yyp', confidence: 'medium'
  })
  expect(detectGameEngine(fixture({ 'Sub/Reddit.yyp': yyp }), ROOT)).toBeNull()
})
