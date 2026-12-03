import type { GameDetection, GamedevSetting } from './views'

type Engine = GameDetection['engine']

interface GameAgentSurface {
  name: string
  details: string
  connection?: true
}

/** Official surfaces are shared by the folder card and launch guidance. */
export const GAME_AGENT_SURFACES: Partial<Record<Engine, GameAgentSurface>> = {
  unreal: { name: 'Unreal MCP', details: ' (editor plugin, HTTP on loopback) and editor Python', connection: true },
  unity: { name: 'Unity CLI', details: ' (`unity command`, `unity eval`, `unity build`, `unity test`)', connection: true },
  godot: { name: 'godot CLI', details: ' (`--headless --import`, `--headless --check-only --script`, `--export-release`, `--write-movie`), GDScript LSP/DAP' },
  bevy: { name: 'Bevy Remote Protocol', details: ' (`bevy_remote`; the game must add `RemotePlugin`)' },
  defold: { name: 'editor HTTP API', details: ' (`/openapi.json`) and `bob`' }
}

export function hasGamedevPackSkills(engine: Engine): boolean {
  return engine !== 'gamemaker' && engine !== 'babylonjs' && engine !== 'playcanvas'
}

const LABELS: Record<Engine, string> = {
  godot: 'Godot', unreal: 'Unreal', unity: 'Unity', ebitengine: 'Ebitengine', bevy: 'Bevy', phaser: 'Phaser',
  pixijs: 'PixiJS', threejs: 'three.js', defold: 'Defold', love: 'LÖVE', pygame: 'pygame', roblox: 'Roblox',
  gamemaker: 'GameMaker', babylonjs: 'Babylon.js', playcanvas: 'PlayCanvas'
}

export function gameEngineName(engine: Engine): string {
  return LABELS[engine]
}

/** A detected engine's display label, including its version when known. */
export function gameEngineLabel({ engine, version }: GameDetection): string {
  if (engine === 'unreal' && version === null) return 'Unreal (source build)'
  return version === null ? gameEngineName(engine) : `${gameEngineName(engine)} ${version}`
}

export function isGamedevActive(setting: GamedevSetting, detected: GameDetection | null): boolean {
  return setting === 'on' || (setting === 'auto' && detected !== null)
}
