import { realpathSync } from 'node:fs'
import { boundForgeRoot } from '../../core/repo/forgeBinding'
import { resolveLayout } from '../../core/repo/layout'
import { nodeFs } from '../../core/repo/nodeFs'
import { resolveStorageMode } from '../../core/repo/storageMode'
import type { RepoLayout } from '../../core/repo/types'

/**
 * Where a tracked folder's project is stored, resolved as the workspace pool's open resolves it, for a main-process
 * read that must not start a workspace owner. Throws when the folder or its Forge binding cannot be read.
 */
export function projectStoreLayout(folder: string, home: string): RepoLayout {
  const root = boundForgeRoot(nodeFs, home, realpathSync.native(folder))
  return resolveLayout(root, { mode: resolveStorageMode({ repoRoot: root, homeDir: home, fs: nodeFs }), homeDir: home })
}
