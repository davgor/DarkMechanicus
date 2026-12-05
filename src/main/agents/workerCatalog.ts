/**
 * The worker-model catalog Start run hands a Skitarii (OMP) Magos: main lists the agent's OMP catalog without a
 * session (`ompModels.ts`), maps it to a `register_host` input (`core/hostCatalogs/omp.ts`) and writes it to a private
 * file in the chat's own OMP folder (removed with the chat). The kickoff names the file in one fixed line; the Magos
 * still registers it itself, so its authority is unchanged and the payload is never a value a model wrote. It is
 * written before the Magos starts, and every start's overlay grants its task tool exactly the OMP models the file lists
 * (`ompSession.ts`, `OMP_WORKER_MODELS_ROLE`). When Antigravity is connected and signed in, its models are listed too,
 * as `agy/<model>` (`hostCatalogs/antigravity.ts`); the Magos starts those with `summon_agent`, so the grants skip them.
 * An Antigravity Magos gets the same file under its own chat folder (`agents/antigravity/<chat id>`): its models, then
 * OMP's when Skitarii is connected and signed in; it starts every claimed worker with `summon_agent`.
 */
import { antigravityHostCatalog, antigravityHostModels } from '../../core/hostCatalogs/antigravity'
import { ompHostCatalog, ompHostModels } from '../../core/hostCatalogs/omp'
import type { ChatRecord } from '../../shared/agents/chat'
import type { ChatModelOption } from '../../shared/agents/models'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { HostModel } from '../../shared/domain/views'
import type { OmpModels } from '../agentChat/ompModels'
import { ompWorkerCatalogPath } from '../terminals/ompSession'
import { antigravityWorkerCatalogPath } from '../terminals/terminalFiles'
import { writePrivateFile } from '../terminals/privateFile'

/** Another host, as far as a Magos's worker catalog is concerned. */
export interface HostWorkers {
  /** The connected agent of that host; null when none is. */
  agent(): AgentView | null
  /** Whether that agent is signed in (a check that cannot tell counts as not signed in). */
  signedIn(agent: AgentView): Promise<boolean>
  models: Pick<OmpModels, 'catalogModels'>
}

interface WorkerCatalogDeps {
  userData: string
  models: Pick<OmpModels, 'catalogModels'>
  /** Antigravity: a Skitarii Magos lists its models; an Antigravity Magos lists its own from `antigravity.models`. */
  antigravity?: HostWorkers
  /** Skitarii, as an Antigravity Magos lists it. */
  skitarii?: HostWorkers
  agentFor(id: AgentId): AgentView | null
  write?: (path: string, text: string) => Promise<void>
}

/** The host a catalog was written for, which decides the kickoff line. */
export type CatalogHost = 'omp' | 'antigravity'

/** A written catalog file; `note` says why the other host's models are missing from it when they should have been listed. */
export interface WrittenCatalog {
  host: CatalogHost
  path: string
  note: string | null
}

/** Writes the chat's catalog file and answers it; null for a chat whose agent is neither OMP nor Antigravity. */
export type WorkerCatalog = (chat: Pick<ChatRecord, 'id' | 'agent' | 'model'>) => Promise<WrittenCatalog | null>

/** A host's models as catalog entries: none when it is absent or signed out, a note when its catalog could not be read. */
async function otherEntries(
  deps: HostWorkers | undefined,
  entries: (options: ChatModelOption[]) => HostModel[]
): Promise<{ models: HostModel[]; note: string | null }> {
  const agent = deps?.agent() ?? null
  if (deps === undefined || agent === null || !(await deps.signedIn(agent))) return { models: [], note: null }
  try {
    return { models: entries(await deps.models.catalogModels(agent.id)), note: null }
  } catch (error) {
    return { models: [], note: error instanceof Error ? error.message : String(error) }
  }
}

type Chat = Pick<ChatRecord, 'id' | 'agent' | 'model'>

async function ompMagosCatalog(deps: WorkerCatalogDeps, chat: Chat): Promise<{ text: string; path: string; note: string | null }> {
  const options = await deps.models.catalogModels(chat.agent)
  const antigravity = await otherEntries(deps.antigravity, antigravityHostModels)
  return { text: JSON.stringify(ompHostCatalog(options, chat.model, antigravity.models), null, 2), path: ompWorkerCatalogPath(deps.userData, chat.id), note: antigravity.note }
}

async function antigravityMagosCatalog(deps: WorkerCatalogDeps, chat: Chat): Promise<{ text: string; path: string; note: string | null }> {
  const own = deps.antigravity ?? { models: deps.models }
  const skitarii = await otherEntries(deps.skitarii, (options) => ompHostModels(options, null))
  const catalog = antigravityHostCatalog(await own.models.catalogModels(chat.agent), skitarii.models)
  return { text: JSON.stringify(catalog, null, 2), path: antigravityWorkerCatalogPath(deps.userData, chat.id), note: skitarii.note }
}

export function createWorkerCatalog(deps: WorkerCatalogDeps): WorkerCatalog {
  const write = deps.write ?? ((path: string, text: string) => writePrivateFile(path, text, 0o600))
  return async (chat) => {
    const host = deps.agentFor(chat.agent)?.kind
    if (host !== 'omp' && host !== 'antigravity') return null
    const { text, path, note } = await (host === 'omp' ? ompMagosCatalog : antigravityMagosCatalog)(deps, chat)
    await write(path, `${text}\n`)
    return { host, path, note }
  }
}

/**
 * The fixed kickoff line naming the file, with the note when the other host's models could not be listed. A Skitarii
 * Magos starts workers with its task tool (Antigravity's models with `summon_agent`); an Antigravity Magos starts every
 * claimed worker with `summon_agent`, because its native subagents cannot take a model.
 */
export function workerCatalogLine(path: string, note: string | null = null, host: CatalogHost = 'omp'): string {
  if (host === 'antigravity') {
    const unlisted = note === null ? '' : ` Skitarii's models could not be listed (${note}), so every claimed model is an agy/ one.`
    return `Worker models: this app wrote this host's register_host input to ${JSON.stringify(path)}. Register it with register_host through dm_call as written, with canSelectWorkerModel true, before start_run; then start each claimed worker with summon_agent on the claimed model's host (agy/ ids on antigravity, the others on omp), never with a native subagent (get_context topic host-catalog).${unlisted}`
  }
  const unlisted = note === null ? '' : ` Antigravity's models could not be listed (${note}), so start every worker with your task tool.`
  return `Worker models: this app wrote this host's register_host input to ${JSON.stringify(path)}. Register it with register_host as written, with canSelectWorkerModel true, before start_run; then start each worker with your task tool's model set to the claimed modelId and the claimed effort as its thinking level (get_context topic host-catalog).${unlisted}`
}
