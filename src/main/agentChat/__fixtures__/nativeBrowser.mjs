/**
 * The fake agent's `[browser-native …]` turn (`fakeAgentCli.mjs`), as OMP's `dm_call` runs `browser_status`: through
 * the Skitarii extension's own client (`createDmClient` in the `dmClient.ts` beside the `-e` extension the fake was
 * launched with), over the descriptor its launch named in `DM_SKITARII_CLIENT_DESCRIPTOR`, never the instructions'
 * `dm` line. Kept apart from the fake so its checks are unit-tested (`nativeBrowser.test.ts`).
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * A `registerHooks` resolve hook: the extension's TypeScript imports its siblings with no extension, as OMP's own
 * loader resolves them, so a relative specifier Node cannot find is tried again with `.ts`.
 */
export function typeScriptSiblings(specifier, context, next) {
  try {
    return next(specifier, context)
  } catch (error) {
    if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(`${specifier}.ts`, context)
    throw error
  }
}

/**
 * The launch's descriptor at `path`: whether it exists, and whether it names this chat (the OMP folder of its
 * `--config`, `configPath`) and the launch generation its file is named after, inside that chat's `dm-client` folder.
 */
export function descriptorFacts(path, configPath) {
  const chatId = configPath === undefined ? null : basename(dirname(configPath))
  const exists = path !== undefined && existsSync(path)
  if (!exists) return { descriptor: path ?? null, exists, chatId, names: false }
  const written = JSON.parse(readFileSync(path, 'utf8'))
  const generation = basename(path, '.json')
  const names = written.chatId === chatId && written.generation === generation && basename(dirname(dirname(path))) === chatId
  return { descriptor: path, exists, chatId, generation, names }
}

/**
 * The turn's outcome: the descriptor facts with the client's `browser_status` reply; with `error` when the descriptor
 * is missing or not this launch's; with `loadError`, the exact error, when this runtime cannot load the client.
 * `load` imports a module URL (Node's `import`; a test's stand-in).
 */
export async function nativeBrowserStatus({ env, configPath, extensionPath, load = (url) => import(url) }) {
  const facts = descriptorFacts(env.DM_SKITARII_CLIENT_DESCRIPTOR, configPath)
  if (!facts.names) return { ...facts, error: facts.exists ? 'the descriptor names another chat or launch' : 'no descriptor file' }
  let client
  try {
    const module = await load(pathToFileURL(join(dirname(extensionPath), 'dmClient.ts')).href)
    client = module.createDmClient(module.nodeDmClientDeps())
  } catch (error) {
    return { ...facts, loadError: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
  }
  return { ...facts, reply: await client.run('browser_status', {}) }
}
