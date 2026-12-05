/**
 * Antigravity's models as entries of the host catalog a Skitarii (OMP) Magos registers, so it can claim them and start
 * those workers with `summon_agent` (`host: 'antigravity'`). Pure: `workerCatalog.ts` lists Antigravity's catalog.
 *
 * - `id` is `agy/<base model>`, which marks it as a model OMP's own task tool cannot run; `label` is its name;
 * - `efforts` are the model's thinking levels DM also names (`low`, `medium`, `high`); `xhigh` and the like are
 *   not offered. A model with none declares none, so any effort is accepted;
 * - `reasoningLevels` follow the rule `omp.ts` uses; Antigravity prices nothing, so the cost tier is null and a
 *   reasoning model takes all three;
 * - `modalities` are text and images; `contextWindowTokens` is Antigravity's, null when it states none;
 *   `costTier` and `latencyTier` are null: Antigravity publishes neither, so matching ranks these without a tier.
 */
import type { ChatModelOption } from '../../shared/agents/models'
import type { HostModel } from '../../shared/domain/views'
import { dmEfforts, reasoningLevels } from './omp'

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
