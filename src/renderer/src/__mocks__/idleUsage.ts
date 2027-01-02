import { USAGE_TOKEN_CATEGORIES, type UsageAmount, type UsageApi, type UsageTokenCategory } from '../../../shared/desktop/usage'

interface AmountFields extends Partial<Pick<UsageAmount, 'records' | 'estimateUsd' | 'pricedRecords'>> {
  /** Each category's sum; one left out was reported by no record. */
  tokens?: Partial<Record<UsageTokenCategory, number>>
  /** How many records reported a category, when not all of them did. */
  reported?: Partial<Record<UsageTokenCategory, number>>
}

/** One amount of `window.dm.usage`. Every record reported each category given and, with an estimate, was priced, unless said otherwise. */
export function usageAmount({ records = 1, estimateUsd = null, pricedRecords = estimateUsd === null ? 0 : records, tokens = {}, reported = {} }: AmountFields): UsageAmount {
  const count = (category: UsageTokenCategory): UsageAmount['tokens'][UsageTokenCategory] => {
    const value = tokens[category] ?? null
    return { value, reported: value === null ? 0 : reported[category] ?? records }
  }
  return {
    tokens: Object.fromEntries(USAGE_TOKEN_CATEGORIES.map((category) => [category, count(category)])) as UsageAmount['tokens'],
    records, estimateUsd, pricedRecords, priceSources: estimateUsd === null ? [] : ['price_table']
  }
}

/** `window.dm.usage` with nothing recorded: an empty period, no allowance reading and no change push. */
export function idleUsage(): UsageApi {
  return {
    summary: async ({ period }) => ({
      ok: true,
      data: { period, firstDay: '2027-01-01', lastDay: '2027-01-01', total: usageAmount({ records: 0 }), byDay: [], byFolder: [], byModel: [], unavailableHosts: [] }
    }),
    allowances: async () => ({ ok: true, data: [] }),
    refreshAllowances: async () => ({ ok: true, data: [] }),
    onChanged: () => () => {}
  }
}
