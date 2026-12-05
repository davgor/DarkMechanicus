/**
 * The worker-model catalog Start run hands a Skitarii (OMP) Magos: main lists the agent's OMP catalog without a
 * session (`ompModels.ts`), maps it to a `register_host` input (`core/hostCatalogs/omp.ts`) and writes it to a private
 * file in the chat's own OMP folder (removed with the chat). The kickoff names the file in one fixed line; the Magos
 * still registers it itself, so its authority is unchanged and the payload is never a value a model wrote. It is
 * written before the Magos starts, and every start's overlay grants its task tool exactly the OMP models the file lists
 * (`ompSession.ts`, `OMP_WORKER_MODELS_ROLE`). When Antigravity is connected and signed in, its models are listed too,
 * as `agy/<model>` (`hostCatalogs/antigravity.ts`); the Magos starts those with `summon_agent`, so the grants skip them.
 */
import { antigravityHostModels } from '../../core/hostCatalogs/antigravity'
import { ompHostCatalog } from '../../core/hostCatalogs/omp'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentId, AgentView } from '../../shared/desktop/api'
import type { HostModel } from '../../shared/domain/views'
import type { OmpModels } from '../agentChat/ompModels'
import { ompWorkerCatalogPath } from '../terminals/ompSession'
import { writePrivateFile } from '../terminals/privateFile'

/** Antigravity, as far as a Magos's worker catalog is concerned. */
export interface AntigravityWorkers {
  /** The connected Antigravity agent; null when none is. */
  agent(): AgentView | null
  /** Whether that agent is signed in (a check that cannot tell counts as not signed in). */
  signedIn(agent: AgentView): Promise<boolean>
  models: Pick<OmpModels, 'catalogModels'>
}

interface WorkerCatalogDeps {
  userData: string
  models: Pick<OmpModels, 'catalogModels'>
  antigravity?: AntigravityWorkers
  agentFor(id: AgentId): AgentView | null
  write?: (path: string, text: string) => Promise<void>
}

/** A written catalog file; `note` says why Antigravity's models are missing from it when they should have been listed. */
export interface WrittenCatalog {
  path: string
  note: string | null
}

/** Writes the chat's catalog file and answers it; null for a chat whose agent is not OMP. */
export type WorkerCatalog = (chat: Pick<ChatRecord, 'id' | 'agent' | 'model'>) => Promise<WrittenCatalog | null>

/** Antigravity's models as catalog entries: none when it is absent or signed out, a note when its catalog could not be read. */
async function antigravityEntries(deps: AntigravityWorkers | undefined): Promise<{ models: HostModel[]; note: string | null }> {
  const agent = deps?.agent() ?? null
  if (deps === undefined || agent === null || !(await deps.signedIn(agent))) return { models: [], note: null }
  try {
    return { models: antigravityHostModels(await deps.models.catalogModels(agent.id)), note: null }
  } catch (error) {
    return { models: [], note: error instanceof Error ? error.message : String(error) }
  }
}

export function createWorkerCatalog(deps: WorkerCatalogDeps): WorkerCatalog {
  const write = deps.write ?? ((path: string, text: string) => writePrivateFile(path, text, 0o600))
  return async (chat) => {
    if (deps.agentFor(chat.agent)?.kind !== 'omp') return null
    const options = await deps.models.catalogModels(chat.agent)
    const antigravity = await antigravityEntries(deps.antigravity)
    const catalog = ompHostCatalog(options, chat.model, antigravity.models)
    const path = ompWorkerCatalogPath(deps.userData, chat.id)
    await write(path, `${JSON.stringify(catalog, null, 2)}\n`)
    return { path, note: antigravity.note }
  }
}

/** The fixed kickoff line naming the file, with the note when Antigravity's models could not be listed. */
export function workerCatalogLine(path: string, note: string | null = null): string {
  const unlisted = note === null ? '' : ` Antigravity's models could not be listed (${note}), so start every worker with your task tool.`
  return `Worker models: this app wrote this host's register_host input to ${JSON.stringify(path)}. Register it with register_host as written, with canSelectWorkerModel true, before start_run; then start each worker with your task tool's model set to the claimed modelId and the claimed effort as its thinking level (get_context topic host-catalog).${unlisted}`
}
