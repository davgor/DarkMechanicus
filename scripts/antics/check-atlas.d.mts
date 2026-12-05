import type { AnticsAction, AnticsRole } from '../../src/renderer/src/antics/engine/types'

/** The action table: the atlases each role's folder must hold (docs/antics/art-bible.md). */
export const ROLE_ACTIONS: Readonly<Record<AnticsRole, readonly AnticsAction[]>>

/** Checks the atlas folder `dir` against its atlas.json; with `role`, also requires that role's actions. */
export function checkAtlasDir(dir: string, options?: { role?: AnticsRole }): { errors: string[]; actions: string[] }

/** The smallest scene unit the stage draws (sceneMap.ts `MIN_SCENE_UNIT`). */
export const MIN_SCENE_UNIT: number

/**
 * The whole Antics contrast set by the blurred-display rule (contrast.mjs `blurredDisplay`): every scene layer, every
 * actor sheet any role's atlas names, and the bubble fill, judged at `theme`'s pane alpha under a `scrim` (default 0),
 * the props and actor sheets drawn `scale` times their largest size (default 1).
 */
export function contrastSet(options?: {
  root?: string
  theme?: ReturnType<typeof import("./contrast.mjs").paneTheme>
  scrim?: number
  scale?: number
}): import('./contrast.mjs').BlurredDisplayResult
