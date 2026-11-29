import type { AnticsAction, AnticsRole } from '../../src/renderer/src/antics/engine/types'

/** The action table: the atlases each role's folder must hold (docs/antics/art-bible.md). */
export const ROLE_ACTIONS: Readonly<Record<AnticsRole, readonly AnticsAction[]>>

/** Checks the atlas folder `dir` against its atlas.json; with `role`, also requires that role's actions. */
export function checkAtlasDir(dir: string, options?: { role?: AnticsRole }): { errors: string[]; actions: string[] }
