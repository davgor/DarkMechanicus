/**
 * The usage summary of a period: tokens and dollars together, by local day, folder and epic, and model. It reads the
 * ledger's sums one day at a time, keeps them until that day gets another row, and adds the same groups to the total and to each breakdown, so they cannot disagree.
 */
import type { AgentView, TrackedFolderView } from '../../shared/desktop/api'
import {
  USAGE_TOKEN_CATEGORIES, type UsageAmount, type UsageDay, type UsageEpic, type UsageFolder, type UsageModel, type UsageSummary,
  type UsageSummaryRequest, type UsageUnavailableHost
} from '../../shared/desktop/usage'
import type { EpicSummaryView } from '../../shared/domain/views'
import { daysUntil, type LocalDay } from './localDays'
import type { UsageGroup, UsageLedger } from './usageLedger'

/** How long one folder may take to list its epics before its epics are shown by id. */
const TITLES_LIMIT_MS = 2_000
const NO_FOLDER = 'No folder'
const NO_EPIC = 'Chats and cards'

const PERIOD_DAYS = { '7d': 7, '30d': 30, month: 'month' } as const

/** The agents whose usage is not read, in the order they are listed. Codex GUI chats are recorded; its terminal is not. */
const UNREAD_AGENTS: readonly (readonly [AgentView['kind'], UsageUnavailableHost])[] = [
  ['cursor', 'cursor'], ['autonomous', 'autonomous'], ['antigravity', 'antigravity'], ['codex', 'codex_terminal']
]

type EpicTitle = Pick<EpicSummaryView, 'id' | 'title'>

export interface UsageReportDeps {
  ledger: Pick<UsageLedger, 'groups' | 'onRecorded'>
  agents: { list(): Pick<AgentView, 'kind'>[] }
  /** `resolve` answers the canonical path of a known folder; `list` names the tracked ones. */
  folders: { resolve(path: string): string | null; list(): Pick<TrackedFolderView, 'path' | 'name'>[] }
  /** The epics of a folder's workspace. May refuse or never answer: the epics are then shown by id. */
  listEpics: (folder: string) => Promise<EpicTitle[]>
  now?: () => number
  /** An IANA zone. Default: the system's, read at each summary. */
  timeZone?: string
}

export interface UsageReport {
  summary(request: UsageSummaryRequest): Promise<UsageSummary>
}

function emptyAmount(): UsageAmount {
  const none = () => ({ value: null, reported: 0 })
  return {
    tokens: { input: none(), cachedInput: none(), cacheWrite: none(), output: none(), reasoning: none(), total: none() },
    records: 0, estimateUsd: null, pricedRecords: 0, priceSources: []
  }
}

/** The sum of what was reported; null only while nothing was. */
function plus(sum: number | null, value: number | null): number | null {
  return value === null ? sum : (sum ?? 0) + value
}

function add(amount: UsageAmount, group: UsageGroup): void {
  for (const category of USAGE_TOKEN_CATEGORIES) {
    const count = amount.tokens[category]
    count.value = plus(count.value, group[category])
    count.reported += group[`${category}Reported`]
  }
  amount.records += group.records
  amount.estimateUsd = plus(amount.estimateUsd, group.costUsd)
  amount.pricedRecords += group.pricedRecords
  if (group.costSource !== null && !amount.priceSources.includes(group.costSource)) {
    amount.priceSources.push(group.costSource)
    amount.priceSources.sort()
  }
}

/** The value held under `key`, made on first use. */
function held<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const found = map.get(key)
  if (found !== undefined) return found
  const made = make()
  map.set(key, made)
  return made
}

/**
 * The ledger's groups of a day, kept until a row of that day is recorded: after the first summary of a period, only the
 * days that changed are read again. The one app instance is the ledger's only writer, so no other change is missed.
 */
function createDayGroups(ledger: UsageReportDeps['ledger']): (day: LocalDay) => UsageGroup[] {
  const kept = new Map<string, UsageGroup[]>()
  const keyOf = ({ since, until }: LocalDay): string => `${since}/${until}`
  ledger.onRecorded(({ at }) => {
    for (const key of kept.keys()) {
      const [since, until] = key.split('/') as [string, string]
      if (since <= at && at < until) kept.delete(key)
    }
  })
  return day => held(kept, keyOf(day), () => ledger.groups({ since: day.since, until: day.until }))
}

interface FolderSums {
  amount: UsageAmount
  epics: Map<string | null, UsageAmount>
}

/** One period's sums while its groups are read. */
function createSums() {
  const total = emptyAmount()
  const byDay: UsageDay[] = []
  const folders = new Map<string | null, FolderSums>()
  const models = new Map<string, UsageModel>()
  return {
    total, byDay, folders, models,
    addDay(day: string, groups: readonly UsageGroup[]): void {
      if (groups.length === 0) return
      const amount = emptyAmount()
      byDay.push({ day, amount })
      for (const group of groups) {
        const { host, model } = group
        const folder = held(folders, group.folder, () => ({ amount: emptyAmount(), epics: new Map() }))
        add(total, group)
        add(amount, group)
        add(folder.amount, group)
        add(held(folder.epics, group.epicId, emptyAmount), group)
        add(held(models, JSON.stringify([host, model]), () => ({ host, model, amount: emptyAmount() })).amount, group)
      }
    }
  }
}

/** In the order of their text, then key; the entries without a key (no folder, no epic, no model) last. */
function ordered<T>(items: readonly T[], entryOf: (item: T) => { key: string | null; text: string }): T[] {
  return items
    .map((item) => {
      const { key, text } = entryOf(item)
      return { item, last: Number(key === null), text, key: String(key) }
    })
    .sort((a, b) => a.last - b.last || a.text.localeCompare(b.text) || a.key.localeCompare(b.key))
    .map(({ item }) => item)
}

/** The titles of a folder's epics by id; empty when it refuses or takes longer than the limit. */
async function titlesOf(folder: string, listEpics: UsageReportDeps['listEpics']): Promise<ReadonlyMap<string, string>> {
  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<EpicTitle[]>((resolve) => { timer = setTimeout(() => resolve([]), TITLES_LIMIT_MS) })
  try {
    const epics = await Promise.race([listEpics(folder), limit])
    return new Map(epics.map(({ id, title }) => [id, title]))
  } catch {
    return new Map()
  } finally {
    clearTimeout(timer)
  }
}

async function epicsOf(folder: string | null, epics: FolderSums['epics'], listEpics: UsageReportDeps['listEpics']): Promise<UsageEpic[]> {
  const named = [...epics.keys()].some(epicId => epicId !== null)
  const titles = folder !== null && named ? await titlesOf(folder, listEpics) : new Map<string, string>()
  const entries = [...epics].map(([epicId, amount]) => ({ epicId, title: epicId === null ? NO_EPIC : titles.get(epicId) ?? epicId, amount }))
  return ordered(entries, ({ epicId, title }) => ({ key: epicId, text: title }))
}

function foldersOf(folders: ReadonlyMap<string | null, FolderSums>, deps: UsageReportDeps): Promise<UsageFolder[]> {
  const names = new Map(deps.folders.list().map(({ path, name }) => [path, name]))
  const entries = [...folders].map(([folder, sums]) => ({ folder, name: folder === null ? NO_FOLDER : names.get(folder) ?? folder, sums }))
  return Promise.all(ordered(entries, ({ folder, name }) => ({ key: folder, text: name })).map(async ({ folder, name, sums }) =>
    ({ folder, name, amount: sums.amount, byEpic: await epicsOf(folder, sums.epics, deps.listEpics) })))
}

function modelsOf(models: ReadonlyMap<string, UsageModel>): UsageModel[] {
  return ordered([...models.values()], ({ host, model }) => ({ key: model, text: `${host} ${model}` })).sort((a, b) => a.host.localeCompare(b.host))
}

function unavailableHosts(agents: UsageReportDeps['agents']): UsageUnavailableHost[] {
  const connected = new Set(agents.list().map(({ kind }) => kind))
  return UNREAD_AGENTS.filter(([kind]) => connected.has(kind)).map(([, host]) => host)
}

export function createUsageReport(deps: UsageReportDeps): UsageReport {
  const { now = Date.now } = deps
  const groupsOf = createDayGroups(deps.ledger)
  return {
    async summary({ period, folder }) {
      const days = daysUntil(now(), PERIOD_DAYS[period], deps.timeZone)
      // A folder no longer tracked keeps its history under the path it was recorded with.
      const only = folder === undefined ? undefined : deps.folders.resolve(folder) ?? folder
      const sums = createSums()
      for (const day of days) {
        const groups = groupsOf(day)
        sums.addDay(day.day, only === undefined ? groups : groups.filter(group => group.folder === only))
      }
      return {
        period,
        firstDay: days[0].day,
        lastDay: days.at(-1)!.day,
        total: sums.total,
        byDay: sums.byDay,
        byFolder: await foldersOf(sums.folders, deps),
        byModel: modelsOf(sums.models),
        unavailableHosts: unavailableHosts(deps.agents)
      }
    }
  }
}
