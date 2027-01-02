/**
 * The fake Skitarii's `[mcp <tool>] <arguments JSON>` turn (`fakeAgentCli.mjs`), as OMP runs one of its five summon
 * tools: the Skitarii extension's own `summonTools` (`agentSummon.ts` beside the `-e` extension the fake was launched
 * with), over the descriptor and the grant of this launch. The keyword is the fake Antigravity's (`fakeAgyHost.mjs`).
 */
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resultText } from './fakeAgyHost.mjs'
import { typeScriptSiblings } from './nativeBrowser.mjs'

/** The schema builders the tools are declared with; nothing here reads a schema. */
const NO_SCHEMA = new Proxy({}, { get: () => () => ({}) })

/** A `registerHooks` load hook: the extension's TypeScript transformed whole, as OMP's loader does; Node alone only strips types. */
function transformed(url, context, next) {
  if (!url.startsWith('file:') || !url.endsWith('.ts')) return next(url, context)
  return { format: 'module', source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' }), shortCircuit: true }
}

/** The turn's reply: `<tool> ok: <text>` or `<tool> failed: <text>`. */
export async function nativeSummon({ tool, args }, extensionPath) {
  registerHooks({ resolve: typeScriptSiblings, load: transformed })
  const load = (name) => import(pathToFileURL(join(dirname(extensionPath), name)).href)
  const [{ summonTools }, { nodeDmClientDeps }] = [await load('agentSummon.ts'), await load('dmClient.ts')]
  const found = summonTools(nodeDmClientDeps(), NO_SCHEMA).find(({ name }) => name === tool)
  if (found === undefined) return `${tool} failed: the extension has no such summon tool`
  const result = await found.execute('fake', args)
  return `${tool} ${result.isError ? 'failed' : 'ok'}: ${resultText(result)}`
}
