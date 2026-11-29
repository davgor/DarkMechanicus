import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

interface GamedevPackOptions {
  packaged: boolean
  appPath: string
  resourcesPath?: string
}

const packSource = z.object({
  repository: z.url({ protocol: /^https$/ }),
  tag: z.string().min(1),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  syncedAt: z.iso.datetime()
})

/** External agent processes need a real directory, not a path inside app.asar. */
export function gamedevPackRoot({ packaged, appPath, resourcesPath }: GamedevPackOptions): string {
  if (!packaged) return join(appPath, 'resources', 'gamedev-skills')
  if (!resourcesPath) throw new Error('The packaged gamedev skills pack requires resourcesPath')
  return join(resourcesPath, 'gamedev-skills')
}

export function readPackSource(root: string): z.infer<typeof packSource> | null {
  try {
    return packSource.safeParse(JSON.parse(readFileSync(join(root, 'SOURCE.json'), 'utf8'))).data ?? null
  } catch {
    return null
  }
}
