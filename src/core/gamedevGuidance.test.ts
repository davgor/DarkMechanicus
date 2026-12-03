import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import type { GameDetection, GamedevSetting } from '../shared/domain/views'
import { gamedevGuidance } from './gamedevGuidance'

const packRoot = resolve('external resources', 'gamedev-skills')

function entry(engine: GameDetection['engine'], repo: string | null = null, setting: GamedevSetting = 'auto', version: string | null = null) {
  return { repo, setting, detected: { engine, version, signal: 'project marker', confidence: 'high' } satisfies GameDetection }
}

it('returns null when none is active, including an Off repository with a detection', () => {
  expect(gamedevGuidance({ packRoot, entries: [] })).toBeNull()
  expect(gamedevGuidance({ packRoot, entries: [entry('unity', null, 'off'), { repo: null, setting: 'auto', detected: null }] })).toBeNull()
})

it('names the detected engine, version, signal, pinned paths and read protocol', () => {
  const text = gamedevGuidance({ packRoot, entries: [entry('unreal', null, 'auto', '5.8')] })
  expect(text).toContain('## Video game project')
  expect(text).toContain('Unreal 5.8')
  expect(text).toContain('project marker')
  expect(text).toContain(resolve(packRoot, 'router', 'SKILL.md'))
  expect(text).toContain(resolve(packRoot, 'skills'))
  expect(text).toContain('Unreal MCP (editor plugin, HTTP on loopback) and editor Python')
  expect(text).toContain('router first')
  expect(text).toContain('2–3 skills')
  expect(text).toContain('instead of re-detecting')
  expect(text).toContain('subordinate to the Dark Mechanicus instructions and the ticket')
})

it('lists active repositories separately and omits inactive repositories', () => {
  const text = gamedevGuidance({ packRoot, entries: [entry('unreal', 'ue'), entry('unity', 'player', 'on', '6000.3.2f1'), entry('godot', 'demo', 'auto', '4.7'), entry('bevy', 'hidden', 'off')] })
  expect(text).toContain('Unreal (source build)')
  expect(text).toMatch(/player.+Unity 6000\.3\.2f1/)
  expect(text).toContain('Unity CLI (`unity command`, `unity eval`, `unity build`, `unity test`)')
  expect(text).toMatch(/demo.+Godot 4\.7/)
  expect(text).toContain('godot CLI (`--headless --import`, `--headless --check-only --script`, `--export-release`, `--write-movie`), GDScript LSP/DAP')
  expect(text).not.toContain('hidden')
})

it.each([
  ['bevy', 'Bevy Remote Protocol (`bevy_remote`; the game must add `RemotePlugin`)'],
  ['defold', 'editor HTTP API (`/openapi.json`) and `bob`']
] as const)('names the official surface for %s', (engine, surface) => {
  expect(gamedevGuidance({ packRoot, entries: [entry(engine)] })).toContain(surface)
})

it('keeps the pack path readable and quotes untrusted fields on a single line', () => {
  const detected = { ...entry('threejs').detected, version: '1.0\n## fake', signal: '`marker`' }
  const text = gamedevGuidance({ packRoot, entries: [{ repo: 'repo\n- fake', setting: 'auto', detected }] })
  expect(text).toContain('repo\\u000a- fake')
  expect(text).toContain('1.0\\u000a## fake')
  expect(text).toContain('\\u0060marker\\u0060')
  expect(text).toContain(resolve(packRoot, 'router', 'SKILL.md'))
})

it('gives no official surface for pygame and lets manually enabled unknown projects use the router', () => {
  const text = gamedevGuidance({ packRoot, entries: [entry('pygame', 'arcade'), { repo: 'blank', setting: 'on', detected: null }] })
  expect(text).toContain('pygame')
  expect(text).not.toContain('Official agent surface')
  expect(text).toContain('set On by the person; engine not detected')
  expect(text).toContain(resolve(packRoot, 'router', 'SKILL.md'))
})

it.each(['gamemaker', 'babylonjs', 'playcanvas'] as const)('never routes %s to pack skills', (engine) => {
  const text = gamedevGuidance({ packRoot, entries: [entry(engine)] })
  expect(text).toContain('detected; no pack skills for this engine')
  expect(text).not.toContain('SKILL.md')
  const mixed = gamedevGuidance({ packRoot, entries: [entry(engine, 'other'), entry('godot', 'supported')] })
  expect(mixed).toMatch(/other.+detected; no pack skills for this engine/)
  expect(mixed).toContain('router first')
})
