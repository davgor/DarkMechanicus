import type { GameDetection, GamedevSetting } from './views'

const LABELS: Record<GameDetection['engine'], string> = {
  godot: 'Godot', unreal: 'Unreal', unity: 'Unity', ebitengine: 'Ebitengine', bevy: 'Bevy', phaser: 'Phaser',
  pixijs: 'PixiJS', threejs: 'three.js', defold: 'Defold', love: 'LÖVE', pygame: 'pygame', roblox: 'Roblox',
  gamemaker: 'GameMaker', babylonjs: 'Babylon.js', playcanvas: 'PlayCanvas'
}

/** A detected engine's display label, including its version when known. */
export function gameEngineLabel({ engine, version }: GameDetection): string {
  if (engine === 'unreal' && version === null) return 'Unreal (source build)'
  return version === null ? LABELS[engine] : `${LABELS[engine]} ${version}`
}

export function isGamedevActive(setting: GamedevSetting, detected: GameDetection | null): boolean {
  return setting === 'on' || (setting === 'auto' && detected !== null)
}
