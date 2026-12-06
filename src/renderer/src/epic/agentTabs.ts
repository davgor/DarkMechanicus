/**
 * The epic's top-level agents as browser-style tabs over the Agent stage. Pure: the strip renders what this derives.
 * The run's Magos is always a tab while the run exists; any other chat of the epic is a tab while it is live (a
 * stopped chat that mail wakes comes back) or while it is selected. Workers stay in the rail tree. An open tooling
 * repair that the epic's Magos escalated is a Techmarine tab right after its caller until the incident closes; its
 * chat lives in the Dark Mechanicus source folder, so every tab carries the folder its chat is read and sent in.
 */
import { rootCallsignOf } from '../../../shared/agents/callsign'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import type { RunView } from '../../../shared/domain/views'

/** What the page knows of a chat now: whether its process runs, whether it is mid-turn, and the mail the person has not seen. */
export interface AgentTabSignals {
  live: boolean
  busy: boolean
  unread: number
}

/** Where an open repair stands: the Techmarine works, its fix is in this app (verify it), or a newer app has it. */
type RepairState = 'repairing' | 'available' | 'restart_pending'

export const REPAIR_STATE_TEXT: Readonly<Record<RepairState, string>> = {
  repairing: 'Repairing',
  available: 'Fix available — verify',
  restart_pending: 'Restart pending'
}

/** One open repair of the epic's Magos, with its repair chat as stored in its own folder. */
export interface RepairTabInput {
  incidentId: string
  callerChatId: string
  /** The Techmarine chat, read from `folder`. */
  chat: ChatRecord
  /** The repair chat's folder: the Dark Mechanicus source project, not the epic's. */
  folder: string
  /** The repair card's key, else the failing command until the key is read. */
  label: string
  cardTitle: string
  state: RepairState
}

export interface AgentTabsInput {
  /** The epic's chats (`epicChats`). */
  chats: readonly ChatRecord[]
  run: RunView | null
  /** The epic's folder, where its own chats live. */
  folder: string
  /** The epic Magos's open repairs (`epicRepairs`), each a Techmarine tab. */
  repairs: readonly RepairTabInput[]
  /** The selected root chat; a selected worker thread selects its owner here. */
  selectedId: string | null
  /** Each root's name in the rail tree (Magos, Lexmechanic, Lexmechanic-2, or the chat's title). */
  names: ReadonlyMap<string, string>
  signals: ReadonlyMap<string, AgentTabSignals>
  /** Roots with a prompt waiting on the person, their own or a worker's. */
  needsYou: ReadonlySet<string>
  /** Whether the chat's agent is a Skitarii (OMP) agent, the only kind that coordinates over Skitarii mail. */
  coordinates(chat: ChatRecord): boolean
}

export interface AgentTab {
  chatId: string
  name: string
  /** The role art the tab shows; null for a chat without a root callsign. */
  callsign: 'Magos' | 'Lexmechanic' | 'Techmarine' | 'Artis' | null
  /** The run's Magos: always a tab and never closed from the strip. */
  magos: boolean
  live: boolean
  busy: boolean
  unread: number
  needsYou: boolean
  coordinates: boolean
  /** Whether the tab offers ✕: a live GUI chat other than the Magos, which the strip can stop. */
  closable: boolean
  /** The chat's agent, for the tooltip. */
  agentId: string
  /** The folder the chat lives in: the epic's, or the source folder for a Techmarine repair. */
  folder: string
  /** The incident a Techmarine tab repairs; null for the epic's own chats. */
  repair: { incidentId: string; cardTitle: string; state: RepairState } | null
}

/** A Techmarine tab's name: the callsign and the card (or command) it repairs. */
export function repairTabName(label: string): string {
  return `Techmarine · ${label}`
}

type EpicRepair = OpenRepair & { repair: NonNullable<OpenRepair['repair']> }

/**
 * The open repairs an epic shows: escalated by an orchestrator (a Magos) whose recorded binding is this epic, with a
 * repair chat to open. A planner's (Lexmechanic's) or any other chat's repair never shows in an epic.
 */
export function epicRepairs(open: readonly OpenRepair[], epicId: string): EpicRepair[] {
  return open.filter((item): item is EpicRepair =>
    item.repair !== null && item.callerBinding?.role === 'orchestrator' && item.callerBinding.epicId === epicId)
}

/** Whether version `a` is at or above `b`, comparing dotted numeric parts (0.100.0 is above 0.98.0); a pre-release tag is ignored. */
function atLeast(a: string, b: string): boolean {
  const parts = (version: string): number[] => version.split(/[-+]/)[0].split('.').map((part) => Number.parseInt(part, 10) || 0)
  const [left, right] = [parts(a), parts(b)]
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

/** A repair's state: repairing until available, then verify once this app is at or above the fixed version, else restart. */
export function repairState(available: OpenRepair['available'], appVersion: string | null): RepairState {
  if (available === null) return 'repairing'
  return appVersion !== null && atLeast(appVersion, available.version) ? 'available' : 'restart_pending'
}

const NO_SIGNALS: AgentTabSignals = { live: false, busy: false, unread: 0 }

/** The run's orchestrator chat, whatever the run's state; null without a run or chat. */
export function runMagosId(chats: readonly ChatRecord[], run: RunView | null): string | null {
  if (run === null) return null
  return chats.find((chat) => chat.runId === run.id && chat.role === 'orchestrator')?.id ?? null
}

function byCreation(a: ChatRecord, b: ChatRecord): number {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** A Techmarine tab: always shown while its incident is open and never closed from the strip. */
function repairTab(repair: RepairTabInput, { signals, needsYou, coordinates }: AgentTabsInput): AgentTab {
  const { live, busy, unread } = signals.get(repair.chat.id) ?? NO_SIGNALS
  return {
    chatId: repair.chat.id,
    name: repairTabName(repair.label),
    callsign: 'Techmarine',
    magos: false,
    live,
    busy,
    unread,
    needsYou: needsYou.has(repair.chat.id),
    coordinates: coordinates(repair.chat),
    closable: false,
    agentId: repair.chat.agent,
    folder: repair.folder,
    repair: { incidentId: repair.incidentId, cardTitle: repair.cardTitle, state: repair.state }
  }
}

/** The epic's own tabs: the Magos first, then the others by creation. */
function chatTabs(input: AgentTabsInput, repairIds: ReadonlySet<string>): AgentTab[] {
  const { chats, run, selectedId, names, signals, needsYou, coordinates, folder } = input
  const magosId = runMagosId(chats, run)
  const shown = chats.filter((chat) => !repairIds.has(chat.id) &&
    (chat.id === magosId || chat.id === selectedId || (signals.get(chat.id) ?? NO_SIGNALS).live))
  const ordered = [
    ...shown.filter((chat) => chat.id === magosId),
    ...shown.filter((chat) => chat.id !== magosId).sort(byCreation)
  ]
  return ordered.map((chat) => {
    const { live, busy, unread } = signals.get(chat.id) ?? NO_SIGNALS
    const magos = chat.id === magosId
    const gui = chat.surface === 'gui'
    const role = rootCallsignOf(chat)?.role
    return {
      chatId: chat.id,
      name: names.get(chat.id) ?? chat.title,
      callsign: role === 'Magos' || role === 'Lexmechanic' || role === 'Techmarine' || role === 'Artis' ? role : null,
      magos,
      live,
      busy,
      unread,
      needsYou: needsYou.has(chat.id),
      coordinates: coordinates(chat),
      closable: !magos && live && gui,
      agentId: chat.agent,
      folder,
      repair: null
    }
  })
}

/**
 * The tabs in strip order: the Magos first, then the others by creation, each followed by the Techmarine tabs of the
 * repairs it escalated. A repair whose caller has no tab (an earlier run's Magos) follows the Magos, else leads.
 */
export function agentTabs(input: AgentTabsInput): AgentTab[] {
  const tabs = chatTabs(input, new Set(input.repairs.map((repair) => repair.chat.id)))
  const callers = new Set(tabs.map((tab) => tab.chatId))
  const host = tabs.find((tab) => tab.magos)?.chatId ?? null
  const after = (chatId: string | null): AgentTab[] => input.repairs
    .filter((repair) => (callers.has(repair.callerChatId) ? repair.callerChatId : host) === chatId)
    .map((repair) => repairTab(repair, input))
  return [...after(null), ...tabs.flatMap((tab) => [tab, ...after(tab.chatId)])]
}

/** The epic's chats the strip does not show, newest first: what "+" offers to reopen. */
export function reopenableChats(chats: readonly ChatRecord[], tabs: readonly AgentTab[]): ChatRecord[] {
  const shown = new Set(tabs.map((tab) => tab.chatId))
  return chats.filter((chat) => !shown.has(chat.id)).sort((a, b) => byCreation(b, a))
}

/** The tab `step` places from the current one, wrapping around; the first tab when none is current. */
export function cycleTab(tabs: readonly AgentTab[], currentId: string | null, step: number): string | null {
  if (tabs.length === 0) return null
  const index = tabs.findIndex((tab) => tab.chatId === currentId)
  if (index < 0) return tabs[0].chatId
  return tabs[(((index + step) % tabs.length) + tabs.length) % tabs.length].chatId
}

/** Where the selection goes when the selected tab closes: the Magos, else the next tab, else the one before. */
export function tabAfterClose(tabs: readonly AgentTab[], closingId: string): string | null {
  const rest = tabs.filter((tab) => tab.chatId !== closingId)
  const magos = rest.find((tab) => tab.magos)
  if (magos !== undefined) return magos.chatId
  const index = tabs.findIndex((tab) => tab.chatId === closingId)
  return rest[Math.min(Math.max(index, 0), rest.length - 1)]?.chatId ?? null
}
