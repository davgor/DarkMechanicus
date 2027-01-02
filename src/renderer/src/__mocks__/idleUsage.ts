import type { UsageAmount, UsageApi } from '../../../shared/desktop/usage'

/** `window.dm.usage` with nothing recorded: an empty period, no allowance reading and no change push. */
export function idleUsage(): UsageApi {
  const none = { value: null, reported: 0 }
  const total: UsageAmount = {
    tokens: { input: none, cachedInput: none, cacheWrite: none, output: none, reasoning: none, total: none },
    records: 0, estimateUsd: null, pricedRecords: 0, priceSources: []
  }
  return {
    summary: async ({ period }) => ({
      ok: true,
      data: { period, firstDay: '2027-01-01', lastDay: '2027-01-01', total, byDay: [], byFolder: [], byModel: [], unavailableHosts: [] }
    }),
    allowances: async () => ({ ok: true, data: [] }),
    refreshAllowances: async () => ({ ok: true, data: [] }),
    onChanged: () => () => {}
  }
}
