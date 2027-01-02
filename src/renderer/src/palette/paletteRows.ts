/**
 * The command palette's rows: every place the shell can open and every catalog command, as plain data built from the
 * `ShellModel`, and the matching, ranking and recent-first order over them. Nothing here touches the DOM.
 */
import type { AgentView, TrackedFolderView } from '../../../shared/desktop/api'
import type { ChatRecord } from '../../../shared/agents/chat'
import { KEYBOARD_COMMANDS, type KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { agentName } from '../agents/agentText'
import { FOLDER_TABS, type FolderTab } from '../app/folderTabs'
import { readStored, writeStored, type KeyValueStore } from '../app/storage'
import { listFor } from '../app/useEpicLists'
import type { ShellModel } from '../app/useShell'
import type { CultEntry } from '../cults/useCults'
import type { CommandHandlers } from '../keyboard/KeyboardProvider'

type PaletteKind = 'Folder' | 'Epic' | 'Chat' | 'Agent' | 'Cult' | 'Settings' | 'Command'

export interface PaletteRow {
  /** Stable across openings: the recent rows are remembered by it. */
  id: string
  kind: PaletteKind
  label: string
  /** The name of the folder the row belongs to, or null for a row that belongs to none. */
  folder: string | null
  /** More words the row is found by. */
  words: readonly string[]
  /** The command whose installed keys the row shows. */
  command?: KeyboardCommandId
  /** Why the row cannot run now; null when it can. */
  refusal: string | null
  run(): void
}

/** What the rows are built from besides the shell. */
export interface PaletteSources {
  cults: readonly CultEntry[]
  settingsSections: readonly { id: string; title: string }[]
  handlers: CommandHandlers
}

type PaletteShell = Pick<ShellModel, 'folders' | 'selection' | 'lists' | 'allChats' | 'agents' | 'actions' | 'setFolderTab'>

const TABS: Readonly<Record<FolderTab, { label: string; words: readonly string[] }>> = {
  epics: { label: 'Epics', words: ['folder', 'plans'] },
  source: { label: 'Source control', words: ['folder', 'git', 'changes', 'history', 'branches'] },
  tickets: { label: 'Tickets', words: ['folder', 'ticket source control', 'linear'] },
  standards: { label: 'Standards', words: ['folder', 'delivery standards'] }
}

/** The row's text: its label, and its folder when it has one. */
export function rowTitle(row: Pick<PaletteRow, 'label' | 'folder'>): string {
  return row.folder === null ? row.label : `${row.label} — ${row.folder}`
}

/** Why a folder has no board, dashboard or learnings to open; null when it has. */
function screenRefusal(folder: TrackedFolderView): string | null {
  if (!folder.available) return 'This folder is not available.'
  if (folder.forgeWorld) return 'A Forge World has no such screen; open one of its projects.'
  return folder.initialized ? null : 'Initialize this folder first.'
}

function folderRows(shell: PaletteShell, folder: TrackedFolderView): PaletteRow[] {
  const { actions } = shell
  const { path } = folder
  const base = { kind: 'Folder' as const, folder: folder.name }
  const refusal = screenRefusal(folder)
  return [
    ...FOLDER_TABS.map((tab): PaletteRow => ({
      ...base, ...TABS[tab], id: `tab:${tab}:${path}`, refusal: folder.available ? null : refusal,
      run: () => {
        shell.setFolderTab(path, tab)
        actions.selectFolder(path)
      }
    })),
    { ...base, id: `kanban:${path}`, label: 'Kanban', words: ['board', 'cards'], refusal, run: () => actions.selectKanban(path) },
    { ...base, id: `metrics:${path}`, label: 'Metrics', words: ['dashboard', 'grades', 'scorecard'], refusal, run: () => actions.selectMetrics(path) },
    { ...base, id: `learnings:${path}`, label: 'Learnings', words: ['knowledge', 'lessons'], refusal, run: () => actions.selectLearnings(path) }
  ]
}

function epicRows(shell: PaletteShell, folder: TrackedFolderView): PaletteRow[] {
  return listFor(shell.lists, folder.path).epics.map((epic) => ({
    id: `epic:${folder.path}:${epic.id}`, kind: 'Epic', label: epic.title, folder: folder.name, words: ['epic'], refusal: null,
    run: () => shell.actions.selectEpic(folder.path, epic.id)
  }))
}

function chatRow(shell: PaletteShell, chat: ChatRecord, agents: readonly AgentView[]): PaletteRow {
  const folder = shell.folders.find((candidate) => candidate.path === chat.folder)
  return {
    id: `chat:${chat.id}`, kind: 'Chat', label: chat.title, folder: folder?.name ?? null,
    words: ['chat', chat.role, agentName(chat.agent, agents)], refusal: null, run: () => shell.actions.openChat(chat)
  }
}

function agentRows({ agents: { agents }, actions }: PaletteShell): PaletteRow[] {
  return [
    ...agents.map((agent): PaletteRow => ({
      id: `agent:${agent.id}`, kind: 'Agent', label: agent.displayName, folder: null, words: ['agent', agent.kind], refusal: null,
      run: () => actions.openAgent(agent.id)
    })),
    { id: 'agent-add', kind: 'Agent', label: 'Add agent', folder: null, words: ['connect', 'download', 'cli'], refusal: null, run: actions.openAddAgent }
  ]
}

function settingsRows({ actions }: PaletteShell, sections: PaletteSources['settingsSections']): PaletteRow[] {
  return [
    { id: 'settings', kind: 'Settings', label: 'Settings', folder: null, words: ['preferences', 'options'], command: 'settings.open', refusal: null, run: actions.openSettings },
    ...sections.map(({ id, title }): PaletteRow => ({
      id: `settings:${id}`, kind: 'Settings', label: title, folder: null, words: ['settings', 'preferences'], refusal: null,
      run: () => actions.openSettingsSection(id)
    }))
  ]
}

/** Every catalog command; one nothing on this screen handles is listed, refused, until something registers it. */
function commandRows(handlers: CommandHandlers): PaletteRow[] {
  return KEYBOARD_COMMANDS.map(({ id, label, words }) => {
    const handler = handlers.get(id)
    return {
      id: `command:${id}`, kind: 'Command', label, folder: null, words, command: id,
      refusal: handler === undefined ? 'Not available on this screen.' : handler.refusal,
      run: () => handler?.run()
    }
  })
}

/** Every row, in the order an empty search lists them: the selected folder's screens before the other folders'. */
export function paletteRows(shell: PaletteShell, sources: PaletteSources): PaletteRow[] {
  const selected = shell.folders.filter((folder) => folder.path === shell.selection.folderPath)
  const folders = [...selected, ...shell.folders.filter((folder) => folder.path !== shell.selection.folderPath)]
  return [
    ...folders.flatMap((folder) => folderRows(shell, folder)),
    ...folders.flatMap((folder) => epicRows(shell, folder)),
    ...shell.allChats.chats.map((chat) => chatRow(shell, chat, shell.agents.agents)),
    ...agentRows(shell),
    ...sources.cults.map(({ cult }): PaletteRow => ({
      id: `cult:${cult.id}`, kind: 'Cult', label: cult.name, folder: null, words: ['cult', cult.magosName], refusal: null,
      run: () => shell.actions.openCult(cult.id)
    })),
    ...settingsRows(shell, sources.settingsSections),
    ...commandRows(sources.handlers)
  ]
}

const WORD_START = 8
/** A little above `WORD_START`, so "set" ranks Settings over Foundry settings. */
const TEXT_START = 9
/** Above both, so "set" ranks Settings over three words that start with s, e and t. */
const RUN = 10
const WORD_CHARACTER = /[\p{L}\p{N}]/u

/** What matching a character at `index` is worth for its place in `text`. */
function startBonus(text: string, index: number): number {
  if (index === 0) return TEXT_START
  return WORD_CHARACTER.test(text.charAt(index - 1)) ? 0 : WORD_START
}

/**
 * One more query character: the best score with it matched at each index of `text` (-Infinity where it is not that
 * character), given `best`, the same for the query before it, or null for the query's first character.
 */
function extendMatch(character: string, text: string, best: readonly number[] | null): number[] {
  const next: number[] = []
  // The best score of the earlier characters, all matched before the current index.
  let before = best === null ? 0 : -Infinity
  let previous = -Infinity
  for (let index = 0; index < text.length; index += 1) {
    const matched = Math.max(before + startBonus(text, index), previous + RUN)
    next.push(text[index] === character ? 1 + matched : -Infinity)
    previous = best?.[index] ?? -Infinity
    before = Math.max(before, previous)
  }
  return next
}

/**
 * How well `query` matches `text` as a subsequence, -Infinity when it does not; both are lower case. Every matched
 * character counts 1, more at a word's start or right after the previous match; the best alignment counts.
 */
function subsequenceScore(query: string, text: string): number {
  let best: number[] | null = null
  for (const character of query.split('')) best = extendMatch(character, text, best)
  return Math.max(-Infinity, ...(best ?? []))
}

/** How much a match in the folder's name or the search words counts, against one in the label. */
const SECONDARY = 0.6

/** The row's score for one term, -Infinity when it matches nothing of the row. */
function termScore(term: string, row: PaletteRow): number {
  const secondary = row.folder === null ? row.words : [row.folder, ...row.words]
  return Math.max(
    subsequenceScore(term, row.label.toLowerCase()),
    ...secondary.map((text) => subsequenceScore(term, text.toLowerCase()) * SECONDARY)
  )
}

/** The rows matching every term of `query`, best first; equal matches, and every row of an empty query, most recently opened first. */
export function rankRows(rows: readonly PaletteRow[], query: string, recent: readonly string[]): PaletteRow[] {
  const terms = query.toLowerCase().split(/\s+/).filter((term) => term !== '')
  const recency = new Map(recent.map((id, index) => [id, index]))
  return rows
    .map((row) => ({
      row,
      score: terms.reduce((total, term) => total + termScore(term, row), 0),
      age: recency.get(row.id) ?? recent.length
    }))
    .filter(({ score }) => score > -Infinity)
    .sort((a, b) => b.score - a.score || a.age - b.age)
    .map(({ row }) => row)
}

const RECENT_KEY = 'dm.palette.recent'
const RECENT_LIMIT = 20

const isRowIds = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === 'string')

/** The ids of the rows opened last, newest first. */
export function recentRows(store?: KeyValueStore): string[] {
  return readStored(RECENT_KEY, [], isRowIds, store)
}

export function rememberRow(id: string, store?: KeyValueStore): void {
  writeStored(RECENT_KEY, [id, ...recentRows(store).filter((other) => other !== id)].slice(0, RECENT_LIMIT), store)
}
