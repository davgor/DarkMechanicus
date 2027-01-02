import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { build } from 'esbuild'

/** Bundles the chat bridge where a rig's launches look for it (`<root>/out/main/chatBridge.js`); answers that folder. */
export async function buildChatBridge(root: string): Promise<string> {
  const out = join(root, 'out', 'main')
  mkdirSync(out, { recursive: true })
  await build({ entryPoints: [join(import.meta.dirname, '..', '..', '..', 'mcp', 'chatBridge.ts')], outfile: join(out, 'chatBridge.js'), bundle: true, platform: 'node', format: 'cjs', logLevel: 'silent' })
  return out
}
