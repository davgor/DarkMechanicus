/**
 * Antigravity's models as entries of the host catalog a Skitarii (OMP) Magos registers, so it can claim them and start
 * those workers with `summon_agent` (`host: 'antigravity'`). Pure: `workerCatalog.ts` lists Antigravity's catalog.
 *
 * - `id` is `agy/<base model>`, which marks it as a model OMP's own task tool cannot run; `label` is its name;
 * - `efforts` are the model's thinking levels DM also names (`low`, `medium`, `high`); `xhigh` and the like are
 *   not offered. A model with none declares none, so any effort is accepted;
 * - `reasoningLevels` follow the rule `omp.ts` uses; Antigravity prices nothing, so the cost tier is null and a
 *   reasoning model takes all three;
 * - `antigravityHostCatalog` is the whole `register_host` input of an Antigravity Magos: its models, then `others`
 *   (OMP's, as OMP registers them) when Skitarii is connected and signed in;
 * - `modalities` are text and images; `contextWindowTokens` is Antigravity's, null when it states none;
 *   `costTier` and `latencyTier` are null: Antigravity publishes neither, so matching ranks these without a tier.
 */
import type { ChatModelOption } from '../../shared/agents/models'
import type { HostCatalog, HostModel } from '../../shared/domain/views'
import { digest, dmEfforts, reasoningLevels } from './omp'

/** The id prefix of an Antigravity model in a worker catalog; the model given to `summon_agent` is the id without it. */
export const ANTIGRAVITY_MODEL_PREFIX = 'agy/'

export function antigravityHostModels(options: readonly ChatModelOption[]): HostModel[] {
  return options.map((option) => {
    const efforts = dmEfforts(option)
    return {
      id: `${ANTIGRAVITY_MODEL_PREFIX}${option.id}`,
      label: option.name,
      reasoningLevels: reasoningLevels(option, null),
      ...(efforts.length === 0 ? {} : { efforts }),
      modalities: ['text', 'images'],
      contextWindowTokens: option.contextWindow,
      skills: [],
      costTier: null,
      latencyTier: null
    }
  })
}

/** The host DM registers Antigravity as; one Magos host per app. */
const ANTIGRAVITY_HOST_ID = 'antigravity'
/** What an Antigravity session can do on its own: read and edit files, run commands (tests included), browse and fetch. */
const ANTIGRAVITY_TOOLS: HostCatalog['tools'] = ['repo_read', 'repo_write', 'shell', 'browser', 'test_execution', 'network']

/**
 * The whole `register_host` input of an Antigravity Magos: its own models, then `others` (OMP's). Its native subagents
 * cannot take a model, but it starts every claimed worker with `summon_agent` on any host, so `canSelectWorkerModel`
 * is true. `catalogRevision` changes exactly when the listed models do.
 */
export function antigravityHostCatalog(options: readonly ChatModelOption[], others: readonly HostModel[] = []): HostCatalog {
  const models = [...antigravityHostModels(options), ...others]
  return {
    hostId: ANTIGRAVITY_HOST_ID,
    hostType: 'antigravity',
    catalogRevision: `antigravity-${digest(JSON.stringify(models))}`,
    tools: [...ANTIGRAVITY_TOOLS],
    canSelectWorkerModel: true,
    models
  }
}
