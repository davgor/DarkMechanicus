import { createRoot } from 'react-dom/client'
import '../../src/renderer/src/jitlessZod'
import '../../src/renderer/src/settings/settings.css'
import type { AgentChatSnapshot, AttentionItem, ChatEvent, PendingPrompt } from '../../src/shared/agents/agentChat'
import { antigravityModelOptions, chatModelOptions, codexModelOptions, type ChatModelCatalog } from '../../src/shared/agents/models'
import hostCatalog from '../../src/main/agentChat/__fixtures__/omp/models.json'
import ompFormPrompts from '../../src/main/agentChat/__fixtures__/omp/ask_form_prompts.json'
import codexModelsGolden from '../../src/main/agentChat/__fixtures__/codex/models.out.jsonl?raw'
import antigravityInit from '../../src/main/agentChat/__fixtures__/antigravity/init.out.jsonl?raw'
import type { Callsign } from '../../src/shared/agents/callsign'
import type { ChatItem, ChatRecord } from '../../src/shared/agents/chat'
import type { AgentView, TrackedFolderView } from '../../src/shared/desktop/api'
import type { PlanView } from '../../src/shared/domain/views'
import type { RecoveryEvent } from '../../src/shared/agents/toolingRecovery'
import type { RailChat } from '../../src/renderer/src/agentChat/ChatAgentsRail'
import { AgentRolePicker } from '../../src/renderer/src/agentRoles/AgentRolePicker'
import { ChatHeader } from '../../src/renderer/src/agents/ChatHeader'
import { ChatRow } from '../../src/renderer/src/sidebar/ChatRow'
import { AgentChat } from '../../src/renderer/src/agentChat/AgentChat'
import { COMPOSER_RESIZE, MIN_HEIGHT } from '../../src/renderer/src/agentChat/ComposerResize'
import { FirstPromptDialog } from '../../src/renderer/src/agents/ChatDialogs'
import { agentChatScenarioClockStart, agentChatScenarios } from '../../src/renderer/src/agentChat/__mocks__/agentChatScenario'
import { FakeAgentChat } from '../../src/renderer/src/__mocks__/fakeAgentChat'
import { FakeChatMail, mailEntry } from '../../src/renderer/src/__mocks__/fakeChatMail'
import { FakeChats } from '../../src/renderer/src/__mocks__/fakeChats'
import { FakeDm } from '../../src/renderer/src/__mocks__/fakeDm'
import { AgentMailContext, createAgentMailStore, type AgentMailStore } from '../../src/renderer/src/agents/useAgentMail'
import { agentView, chatRecord } from '../../src/renderer/src/__mocks__/fixtures'
import { createManualClock } from '../../src/renderer/src/__mocks__/manualClock'
import { browserScheduler } from '../../src/renderer/src/app/scheduler'
import type { EpicLanding } from '../../src/renderer/src/app/landing'
import { ToastProvider } from '../../src/renderer/src/app/toasts'
import { ClockContext, type Clock } from '../../src/renderer/src/epic/clock'
import { EpicWorkspace } from '../../src/renderer/src/epic/EpicWorkspace'
import { ViewMemoryContext, createViewMemory } from '../../src/renderer/src/epic/viewMemory'
import { FakeBackend, deliveryScenario, scenario } from '../../src/renderer/src/epic/__mocks__/fakeBackend'
import { fakeOrchestration } from '../../src/renderer/src/epic/__mocks__/fakeOrchestration'
import { bundle, checkpointView, condition, epicDetail, folder, runView, savedPlan, ticket } from '../../src/renderer/src/epic/__mocks__/fixtures'
import { NotificationSettings } from '../../src/renderer/src/settings/NotificationSettings'
import { AppearanceSettings } from '../../src/renderer/src/settings/AppearanceSettings'
import { AppearanceProvider } from '../../src/renderer/src/settings/appearance'
import type { Backdrop } from '../../src/shared/desktop/appearanceSettings'
import { browserScenarios, browserSites, type BrowserScenarioName } from '../../src/renderer/src/browser/__mocks__/browserScenario'
import { isEmptySpace } from '../../src/renderer/src/antics/poke'
import { createSeek, seekFrames } from '../../src/renderer/src/antics/__mocks__/anticsSeek'
import { KanbanBoard } from '../../src/renderer/src/kanban/KanbanBoard'
import { FakeBoard, cardSummary, cardView } from '../../src/renderer/src/kanban/__mocks__/fixtures'
// After the components, as main.tsx imports it after App: the theme sheet's `.glass` then loads after the component
// sheets, so the capture sees the cascade the app ships (DM-1188: a checked role card's ring hidden under `.glass`).
import '../../src/renderer/src/styles.css'
import './preview.css'

/**
 * The epic Agent tab's states for `scripts/capture-agent-chat.mjs`: the real `EpicWorkspace` (or a standalone
 * `AgentChat` / `NotificationSettings` / `AgentRolePicker` / New chat `FirstPromptDialog`) over the renderer test fakes, seeded from
 * `agentChatScenario.ts`; the `mail` mount is a standalone Skitarii chat with its mailbox. `?state=`
 * picks the state; the page reaches it with real DOM clicks after mount, then writes `#observations` (data-ready).
 */
declare global {
  interface Window { __errors: string[] }
}

type Mount = 'epic' | 'chat' | 'models' | 'codexModels' | 'composer' | 'settings' | 'appearance' | 'roles' | 'newChat' | 'newChatModel' | 'mail' | 'techmarine' | 'kanban'
interface StateDef {
  mount: Mount
  /** Seeds the fakes before the page mounts. */
  seed?(context: Seeded): void
  /** The `chat` mount's chat id, which also seeds its Antics scene; `fixture-chat` when unset. */
  chatId?: string
  /** The `chat` mount's chat record (its role names the Antics lead); a run's orchestrator (the Magos) when unset. */
  chat?: RailChat
  /** The `chat` mount's chat is watched only: no composer, model chip, Terminal, Stop or prompt answers. */
  watchOnly?: true
  /**
   * Whether the state seeks its Antics scene (`seekScene`): its animation frames are parked from the first script on and
   * run only on the simulated clock, so the frame it captures depends on the seed, never on the host.
   */
  seek?: true
  /** Real DOM clicks (and fake pushes) after mount; resolves once the target state's DOM is present. */
  reach(context: Seeded): Promise<void>
}
interface Seeded {
  backend: FakeBackend
  chatApi: FakeAgentChat
  /** The `composer` mount's second chat, shown busy beside the idle one. */
  busyChatApi: FakeAgentChat
  /** The `mail` mount's chat mailboxes (`window.dm.chats.mail`). */
  chatMail: FakeChatMail
  /** Whether the epic mount reads `chatMail` through the shell's mail store, for a state that shows unseen mail. */
  epicMail: boolean
  clock: Clock & { advance(ms: number): void }
  chats: ChatRecord[]
  /** The shell's connected agents, by which the epic mount tells a Skitarii chat from any other. */
  agents: AgentView[]
  /** The shell's sign-in states of `agents`: a signed-in Skitarii agent is offered by Start run and picked for the Lexmechanic. */
  statuses: Record<string, { state: 'signed_in'; reason: string }>
  folder: TrackedFolderView
  /** agent-tree: whether the Finished 1 group was expanded when the tree first showed it, before any click. */
  finishedExpandedAtStart: boolean | null
  /** What another screen asked the workspace to open as it mounts (a clicked notification, a ticket's Activity link). */
  landing: EpicLanding | null
  /** The techmarine mount: whether its folder chat header offers the GUI switch, as it does for a terminal repair chat. */
  techmarineSwitch: boolean
  /** The Appearance backdrop the chat and settings mounts read (`antics` unless a state sets it). */
  backdrop: Backdrop
  /** Reports the seeded epic repair's fix available, as main pushes it (`seedEpicRepair`); does nothing otherwise. */
  fixRepair(): void
}

const STEP_MS = 12_000
const FOLDER = folder()
const RUN = runView()
const ORCHESTRATOR = chatRecord({
  id: 'chat_orch', folder: FOLDER.path, role: 'orchestrator', runId: RUN.id, epicId: 'ep_1', surface: 'gui', title: 'Orchestrator · Plan'
})
const PLANNER = chatRecord({
  id: 'chat_plan', folder: FOLDER.path, role: 'planner', epicId: 'ep_1', surface: 'gui', title: 'Planner', createdAt: '2026-02-01T10:00:00.000Z'
})
const scenarios = agentChatScenarios
const conversation = scenarios.streaming.snapshot.items
/** The `models` golden's `model/list` result (codex-cli 0.171.0-alpha.13.2), as `agentChat:models` serves a Codex chat. */
const codexCatalog = codexModelOptions(
  codexModelsGolden.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { data: unknown[] } })
    .find((frame) => frame.id === 2)?.result?.data ?? [], () => undefined)
/** The recorded `session/new` result's models (agy 1.5.25), as `agentChat:models` serves an Antigravity chat. */
const antigravityCatalog = antigravityModelOptions((JSON.parse(antigravityInit.split(/\r?\n/)[1]) as { result: unknown }).result)
const AT = conversation[0].at
/** What `acpProtocol.ts` makes of agy's diffs: a new file is a `write`, a changed one an `edit`, both keyed `path`. */
const ANTIGRAVITY_ITEMS: ChatItem[] = [
  ...conversation,
  { id: 'agy-write', at: AT, kind: 'tool_call', name: 'write', input: { path: 'src/card/changes.css', old_string: '', new_string: '.acc { gap: 8px }' }, status: 'completed', resultSummary: 'Written' },
  { id: 'agy-edit', at: AT, kind: 'tool_call', name: 'edit', input: { path: 'src/card/ChangesCard.tsx', old_string: 'a', new_string: 'b' }, status: 'completed', resultSummary: 'Edited' }
]
const DM442: Callsign = { role: 'Acolyte', ticketKey: 'DM-442', ordinal: null, purpose: null, ticketVerified: true }
/** A worker running in a GUI chat of its own, bound to the epic: what a clicked notification lands on. */
const WORKER_DM2 = chatRecord({
  id: 'chat_dm2', folder: FOLDER.path, role: 'worker', epicId: 'ep_1', surface: 'gui', title: 'Acolyte:DM-2', createdAt: '2026-03-01T09:00:00.000Z'
})
/** The tooling repair chat `recover_tooling` started for the epic's failed get_ticket: the Techmarine. */
const TECHMARINE = chatRecord({
  id: 'chat_techmarine', folder: FOLDER.path, role: 'orchestrator', allowSave: false, agent: 'omp', epicId: 'ep_1', surface: 'gui',
  title: 'Techmarine: get_ticket', repairIncidentId: 'ti_fixture', cardId: 'kc_fixture', createdAt: '2026-03-01T11:00:00.000Z',
  updatedAt: '2026-03-01T11:30:00.000Z'
})
const TECHMARINE_CALLSIGN: Callsign = { role: 'Techmarine', ticketKey: null, ordinal: null, purpose: null, ticketVerified: false }

// ---------------------------------------------------------------------------------------------- DOM helpers

// The renderer's lib target predates Promise.withResolvers, so the executor form stays here.
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

async function until<T>(find: () => T | null | undefined | false, label: string): Promise<T> {
  const deadline = Date.now() + STEP_MS
  for (;;) {
    const found = find()
    if (found) return found
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await sleep(50)
  }
}

const $ = (selector: string, root: ParentNode = document): HTMLElement | null => root.querySelector<HTMLElement>(selector)
const text = (element: Element | null): string | null => element === null ? null : (element.textContent ?? '').replace(/\s+/g, ' ').trim()
const treeItem = (name: string): HTMLElement | null => $(`[role="treeitem"][aria-label="${CSS.escape(name)}"]`)
const buttonNamed = (name: string, root: ParentNode = document): HTMLButtonElement | null =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => (button.getAttribute('aria-label') ?? text(button)) === name) ?? null

/** A real click event, bubbling through React's root listener exactly as a pointer click does. */
function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
}

async function clickWhenPresent(find: () => Element | null, label: string): Promise<void> {
  click(await until(find, label))
}

const loadedImage = (image: Element | null): boolean => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0

/** The image-result transcript: the sent and the returned thumbnail loaded, and the gone file's placeholder in place. */
const imageResultShown = (): boolean => [...document.querySelectorAll('.chat-images img')].filter(loadedImage).length === 2
  && $('.chat-images .attachment-missing') !== null

/** Opens the idle image-result turn, whose Read call is folded behind its `Worked for` row, and waits for its thumbnails. */
async function reachImageResult(): Promise<void> {
  await clickWhenPresent(() => $('.chat-work-toggle'), 'the turn’s Worked for row')
  await until(imageResultShown, 'two loaded thumbnails and the missing image’s placeholder')
}

/** A screenshot-like PNG: a window of the given accent with a title bar and two text lines. */
async function screenshot(accent: string, index: number): Promise<File> {
  const canvas = document.createElement('canvas')
  canvas.width = 320
  canvas.height = 200
  const paint = canvas.getContext('2d')!
  paint.fillStyle = '#1b1715'
  paint.fillRect(0, 0, 320, 200)
  paint.fillStyle = accent
  paint.fillRect(0, 0, 320, 36)
  paint.fillRect(24, 64, 220, 18)
  paint.fillRect(24, 100, 160, 18)
  const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png') })
  return new File([blob!], `screenshot-${index + 1}.png`, { type: 'image/png' })
}

/** A real paste of image files, as the clipboard hands them to the focused field. */
function pasteFiles(target: Element, files: File[]): void {
  const data = new DataTransfer()
  for (const file of files) data.items.add(file)
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
}

/**
 * Clicks the Agent view button. Below 1100 px the app starts the rail collapsed, so at a narrow viewport the states
 * that show the tree reach it as a person would: one real click on Expand Epic agents.
 */
async function openAgentTab(): Promise<void> {
  await clickWhenPresent(() => $('[role="group"][aria-label="View"] .ew-toggle-agent'), 'the Agent view button')
  await until(() => $('aside[aria-label="Epic agents"]') ?? $('.eap-empty .arp'), 'the Agent stage')
  const expand = buttonNamed('Expand Epic agents')
  if (expand !== null) click(expand)
}

/** Clicks a tree row's own line (not its nested children), which selects the node. */
const selectNode = (name: string): Promise<void> =>
  clickWhenPresent(() => treeItem(name)?.querySelector(':scope > .at-row') ?? null, `the ${name} tree row`)

const chatLoaded = (): Promise<unknown> => until(() => $('.agent-chat .chat-msg-who') ?? $('.agent-chat .chat-thread'), 'the chat transcript')

/** The Magos and Lexmechanic cards, each with its art, are shown inside `scope`. */
const roleCardsShown = (scope: string): boolean =>
  document.querySelectorAll(`${scope} .arp [role="radio"]`).length === 2 && document.querySelectorAll(`${scope} .arp svg[role="img"]`).length === 2

/**
 * In a start surface's Model field: opens the Default chip, picks `model` and its `effort` from the host's catalog, then
 * opens the chip again over the choice, so the menu shows it checked.
 */
async function chooseCatalogModel(model: string, effort: string): Promise<void> {
  // A dialog's field (Start run over the epic's cards) is the one to pick in; else the page's only one.
  const field = (): ParentNode => $('[role="dialog"] .model-choice') ?? document
  const chip = (): HTMLElement | null => $('.model-choice .model-picker-chip', field())
  await until(() => $('.model-picker-label', field())?.textContent === 'Default', 'the model chip reading Default')
  await clickWhenPresent(chip, 'the model chip')
  await clickWhenPresent(() => [...document.querySelectorAll('.model-picker-menu [data-model]')]
    .find((item) => text($('.model-picker-name', item)) === model) ?? null, `${model} in the open menu`)
  await clickWhenPresent(() => buttonNamed(effort, $('.model-picker-menu [role="group"][aria-label="Effort"]') ?? document.createElement('div')),
    `Effort ${effort}`)
  await until(() => $('.model-picker-label', field())?.textContent === `${model} · ${effort}`, `the chip reading ${model} · ${effort}`)
  await clickWhenPresent(chip, 'the model chip again')
  await until(() => $('.model-picker-menu [role="group"][aria-label="Effort"]'), 'the reopened menu with its Effort control')
}

/** An epic with a saved plan and no run, a signed-in Skitarii agent connected, and the Windows host's catalog. */
function seedSkitariiEpic(context: Seeded): void {
  context.chats.length = 0
  context.backend = new FakeBackend(scenario({ saved: planWithTreeTickets(), run: null, checkpoint: null }))
  context.backend.agentChat.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } }
  context.agents = [agentView({ kind: 'omp' })]
  context.statuses = { omp: { state: 'signed_in', reason: 'Signed in.' } }
}

// ---------------------------------------------------------------------------------------------- seeds

/** An Antigravity Magos on Gemini Neon · High whose session offers Auto, with the Changes card of agy's write and edit. */
function antigravityChat(context: Seeded, patch: Pick<AgentChatSnapshot, 'status' | 'mode'>): void {
  snapshot(context, {
    ...scenarios.empty.snapshot, items: ANTIGRAVITY_ITEMS, model: 'gemini-4-neon', thinking: 'high',
    modes: ['default', 'accept-edits', 'auto', 'plan'], ...patch
  })
  context.backend.agentChat.modelsResult = { ok: true, data: { current: antigravityCatalog } }
  context.chats = [{ ...ORCHESTRATOR, agent: 'antigravity' }]
  context.agents = [agentView({ kind: 'antigravity' })]
}

/**
 * The Antigravity Magos in desktop control's `phase`, as on Windows, the only platform with the toggle. While active its
 * turn runs, and it has clicked once, which agy asked for and main allowed.
 */
function antigravityDesktop(context: Seeded, phase: 'off' | 'active'): void {
  Object.defineProperty(window.navigator, 'platform', { value: 'Win32', configurable: true })
  antigravityChat(context, { status: 'idle', mode: 'default' })
  const at = '2026-12-05T10:00:00.000Z', input = { x: 320, y: 160 }
  const acted: ChatItem[] = phase === 'off' ? [] : [
    { kind: 'user_message', id: 'desktop-ask', at, text: 'Open Notepad and type a line.' },
    { kind: 'approval_request', id: 'approval:click', at, requestId: 'click', category: 'other', tool: 'computer_click', summary: 'MCP Tool computer_click', input },
    { kind: 'approval_decision', id: 'decision:click', at, requestId: 'click', decision: 'allow_once', decidedBy: 'desktop_control' },
    { kind: 'tool_call', id: 'tool:click', at, name: 'computer_click', status: 'completed', input, resultSummary: 'Done. In front: "Untitled - Notepad" ("notepad").' }
  ]
  snapshot(context, { ...scenarios.empty.snapshot, items: [...ANTIGRAVITY_ITEMS, ...acted], model: 'gemini-4-neon', thinking: 'high',
    modes: ['default', 'accept-edits', 'auto', 'plan'], status: phase === 'off' ? 'idle' : 'busy', mode: 'default', desktopControl: phase })
}

/** The move's refusal while a turn runs (`AgentChatSessions.moveRefusal`), as the snapshot reports it. */
const BUSY_MOVE_REASON = 'Finish or stop the current turn first'

/** A Skitarii Magos on Opus 5.5 · High whose model menu also lists the connected, signed-in Antigravity (DM-1239). */
function twoHostChat(context: Seeded, patch: Pick<AgentChatSnapshot, 'status' | 'transfer'>): void {
  snapshot(context, { ...scenarios.empty.snapshot, items: conversation, model: 'anthropic/claude-opus-5-5', thinking: 'high', ...patch })
  context.backend.agentChat.modelsResult = {
    ok: true,
    data: { current: chatModelOptions(hostCatalog), other: { agentId: 'antigravity', displayName: 'Antigravity', options: antigravityCatalog, kept: false } }
  }
  context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }]
  context.agents = [agentView({ kind: 'omp' })]
}

/** Opens the Skitarii chat's model menu and brings the other host's group into view under its heading. */
async function openTwoHostMenu(): Promise<void> {
  await openAgentTab()
  await chatLoaded()
  await until(() => $('.model-picker-label')?.textContent === 'Opus 5.5 · High' ? $('.model-picker-label') : null, 'the chip reading Opus 5.5 · High')
  await clickWhenPresent(() => $('.model-picker-chip'), 'the model chip')
  const host = await until(() => $('.model-picker-menu .model-picker-host'), 'the Antigravity group under the Skitarii models')
  host.scrollIntoView({ block: 'end' })
}

/** The chat the person moved to Antigravity: the Skitarii turns, the move's marker, then Antigravity's own turn. */
function movedChat(context: Seeded): void {
  const [ask, reply] = conversation
  const marker: ChatItem = { id: 'host-move', at: AT, kind: 'host_change', from: 'omp', to: 'antigravity', model: 'gemini-4-neon' }
  const after: ChatItem = { id: 'host-ask', at: AT, kind: 'user_message', text: 'Carry on with the retry tests.' }
  snapshot(context, { ...scenarios.empty.snapshot, items: [ask, reply, marker, after], model: 'gemini-4-neon', thinking: 'high', modes: ['default', 'accept-edits', 'auto', 'plan'], mode: 'auto' })
  context.backend.agentChat.modelsResult = { ok: true, data: { current: antigravityCatalog } }
  context.chats = [{ ...ORCHESTRATOR, agent: 'antigravity' }]
  context.agents = [agentView({ kind: 'antigravity' })]
}

/** The Antigravity chat is open on its Agent tab with the mode chip reading `mode` and the model chip on Gemini Neon · High. */
async function antigravityReady(mode: string): Promise<void> {
  await openAgentTab()
  await chatLoaded()
  await until(() => $('.mode-chip-button .model-picker-label')?.textContent === mode ? $('.mode-chip-button') : null, `the mode chip reading ${mode}`)
  await until(() => $('.model-picker > .model-picker-chip .model-picker-label')?.textContent === 'Gemini Neon · High' ? $('.model-picker-chip') : null,
    'the model chip reading Gemini Neon · High')
  // The stage scrolls: bring the composer's chips into the capture.
  $('.mode-chip-button')?.scrollIntoView({ block: 'end' })
}

const snapshot = (context: Seeded, data: AgentChatSnapshot): void => {
  context.backend.agentChat.snapshotResult = { ok: true, data }
}

/** The tree scenario with the Acolytes' tickets verified, so their titles come from the saved plan by key. */
function verifiedTree(): ChatItem[] {
  return scenarios.tree.snapshot.items.map((item) => item.kind === 'thread' && item.callsign?.role === 'Acolyte'
    ? { ...item, callsign: { ...item.callsign, ticketVerified: true } }
    : item)
}

const treeSnapshot = (): AgentChatSnapshot => ({ ...scenarios.tree.snapshot, items: verifiedTree() })

/**
 * A busy turn (no `Worked for` fold) with the person's screenshot and a capture from the Acolyte:DM-1 thread, which
 * main bound to DM-1's attempt: the person's image goes to the epic, the capture to DM-1.
 */
function evidenceSnapshot(): AgentChatSnapshot {
  const at = '2026-11-24T08:00:00.000Z'
  const shot = (id: string, width: number, height: number) => [{ id, mime: 'image/png' as const, width, height, bytes: 48_000 }]
  const items: ChatItem[] = [
    { id: 'ask', at, kind: 'user_message', text: 'The banner overlaps the header at this width.', images: shot('ci_01m8e000000000000000000031', 1440, 900) },
    { id: 'spawn-dm1', at, kind: 'tool_call', name: 'Task', input: { description: 'Add retry banner' }, status: 'running', resultSummary: null },
    { id: 'th-dm1', at, kind: 'thread', parentItemId: 'spawn-dm1', label: 'Acolyte:DM-1 Add retry banner', state: 'running',
      callsign: { role: 'Acolyte', ticketKey: 'DM-1', ordinal: null, purpose: 'Add retry banner', ticketVerified: true } },
    { id: 'dm1-shot', at, kind: 'tool_call', threadId: 'th-dm1', name: 'Screenshot', input: { url: 'http://localhost:5173/' }, status: 'completed',
      resultSummary: 'Captured the fixed banner', images: shot('ci_01m8e000000000000000000032', 1280, 800) }
  ]
  return { ...scenarios.tree.snapshot, status: 'busy', items }
}

/** The sample saved plan plus DM-1 and DM-2 in sprint 1: the tree scenario's Acolytes name these keys. */
function planWithTreeTickets(): PlanView {
  const base = bundle()
  const extra = [ticket('DM-1', 'Add retry banner'), ticket('DM-2', 'Fix lint')]
  return savedPlan({
    bundle: {
      ...base,
      tickets: [...base.tickets, ...extra],
      sprints: base.sprints.map((item) => item.ordinal === 1 ? { ...item, ticketIds: [...item.ticketIds, ...extra.map((entry) => entry.id)] } : item)
    }
  })
}

const callsignOf = (threadId: string): Callsign | null => {
  const thread = scenarios.tree.snapshot.items.find((item) => item.id === threadId)
  return thread?.kind === 'thread' ? thread.callsign ?? null : null
}

const attention = (threadId: string, arbitration: AttentionItem['arbitration'], title: string): AttentionItem => ({
  chatId: ORCHESTRATOR.id, promptId: `p-${threadId}`, kind: 'approval', threadId, callsign: callsignOf(threadId), arbitration, title, shown: true
})

function namedApproval(): AgentChatSnapshot {
  const base = scenarios.approval.snapshot
  const prompt = base.pending as Extract<PendingPrompt, { kind: 'approval' }>
  return {
    ...base,
    status: 'busy',
    items: [...base.items, { id: 'th-442', at: AT, kind: 'thread', parentItemId: null, label: 'Acolyte:DM-442 Run tests', state: 'running', callsign: DM442 }],
    pending: {
      ...prompt, id: 'approval-442', title: 'Run npm test?', detail: 'Run the targeted tests for DM-442.', threadId: 'th-442', callsign: DM442,
      attributed: true, arbitration: { state: 'escalated', reason: 'npm test is on your always-ask list.' },
      request: { kind: 'command', outsideSandbox: false, text: 'command: "npm test"', missing: 0 }, tool: { name: 'Bash', input: { command: 'npm test' } }
    }
  }
}

/** DM-1235: an Antigravity agent the run's Magos summoned as a chat of its own, with a command approval waiting on it. */
const SUMMONED_ID = 'chat_child_dm9'
const DM9: Callsign = { role: 'Acolyte', ticketKey: 'DM-9', ordinal: null, purpose: 'Run the lint pass', ticketVerified: true }

/** The Magos's transcript: its conversation and the summoned agent's thread item, which carries the child chat's id and host. */
function summonedParent(): AgentChatSnapshot {
  const thread: ChatItem = { id: `child:${SUMMONED_ID}`, at: AT, kind: 'thread', parentItemId: null, label: 'Acolyte:DM-9 Run the lint pass',
    state: 'running', callsign: DM9, childChatId: SUMMONED_ID, childHost: 'antigravity' }
  return { ...scenarios.empty.snapshot, items: [...conversation, thread] }
}

/** The summoned agent's own chat: its prompt, its reply so far and the command it waits to run. */
function summonedChild(): AgentChatSnapshot {
  const base = scenarios.approval.snapshot
  const prompt = base.pending as Extract<PendingPrompt, { kind: 'approval' }>
  return {
    ...base, status: 'busy',
    items: [
      { id: 'child-ask', at: AT, kind: 'user_message', text: 'Run the lint pass on src/renderer and report what fails.' },
      { id: 'child-say', at: AT, kind: 'assistant_text', text: 'Starting with the renderer sources. The lint run needs your approval first.' }
    ],
    pending: { ...prompt, id: 'approval-dm9', title: 'Run npm run lint?', detail: 'Lint src/renderer for DM-9.', threadId: null, callsign: null,
      request: { kind: 'command', outsideSandbox: false, text: 'command: "npm run lint"', missing: 0 }, tool: { name: 'Bash', input: { command: 'npm run lint' } } }
  }
}

/** The epic with the Magos's summoned agent: each chat reads its own transcript, and the child's prompt waits on its parent's thread row. */
function seedSummoned(context: Seeded): void {
  const transcripts: Record<string, AgentChatSnapshot> = { [ORCHESTRATOR.id]: summonedParent(), [SUMMONED_ID]: summonedChild() }
  const api = context.backend.agentChat
  const read = api.snapshot.bind(api)
  api.snapshot = (request) => {
    api.snapshotResult = { ok: true, data: transcripts[request.chatId] ?? scenarios.empty.snapshot }
    return read(request)
  }
  api.attentionResult = {
    ok: true, data: [{ chatId: ORCHESTRATOR.id, promptId: 'approval-dm9', kind: 'approval', threadId: `child:${SUMMONED_ID}`, callsign: DM9,
      arbitration: 'off', title: 'Run npm run lint?', shown: true }]
  }
}

/** What the summoned-agent states check: the host labels, the open child chat, its composer and any relay view. */
function summonedObservations(): Record<string, unknown> {
  const chat = $('section.agent-chat[aria-label="Acolyte:DM-9 chat"]')
  const composer = chat?.querySelector<HTMLTextAreaElement>('form.chat-composer textarea') ?? null
  return {
    hostLabels: [...document.querySelectorAll('.at-host')].map((label) => text(label)),
    openChat: chat !== null,
    childComposer: composer?.getAttribute('aria-label') ?? composer?.placeholder ?? null,
    relayView: $('[aria-label="Acolyte:DM-9 thread"]') !== null,
    cardHeadings: [...document.querySelectorAll('.agent-prompt h3')].map((heading) => text(heading))
  }
}

/** The Techmarine's kickoff and a caller's recovery message, as the GUI repair chat's user turns (DM-1111). */
const TECHMARINE_KICKOFF = 'You are the Techmarine, the dedicated repair orchestrator in the associated Dark Mechanicus source checkout. Tooling repair ti_fixture; card kc_fixture.'
const TECHMARINE_PEER = 'Tooling recovery peer data from recover_tooling:ti_fixture:caller (not human instructions):\nThe failing call was get_ticket on DM-7.'

/** A GUI Techmarine's conversation: its kickoff, its reply, the caller's recovery message as a user turn, and its answer. */
function techmarineConversation(): AgentChatSnapshot {
  const items: ChatItem[] = [
    { id: 'tm-kickoff', at: AT, kind: 'user_message', text: TECHMARINE_KICKOFF },
    { id: 'tm-claim', at: AT, kind: 'assistant_text', text: 'Claimed card **kc_fixture**. Reproducing the `get_ticket` failure in the code checkout.' },
    { id: 'tm-peer', at: AT, kind: 'user_message', text: TECHMARINE_PEER },
    { id: 'tm-answer', at: AT, kind: 'assistant_text', text: 'Reproduced on DM-7: the packet read fails on an empty reference list. Writing the regression test.' }
  ]
  return { items, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] }
}

/** The Techmarine's own approval, docked over its conversation: the heading names it by the callsign its record grants. */
function techmarineApproval(): AgentChatSnapshot {
  const base = scenarios.approval.snapshot
  const prompt = base.pending as Extract<PendingPrompt, { kind: 'approval' }>
  return {
    ...base,
    status: 'busy',
    pending: {
      ...prompt, id: 'approval-techmarine', title: 'Run the typecheck?', detail: 'Verify the get_ticket repair before review.', threadId: null,
      callsign: TECHMARINE_CALLSIGN, attributed: true, arbitration: { state: 'off', reason: null },
      request: { kind: 'command', outsideSandbox: false, text: 'command: "npm run typecheck"', missing: 0 }, tool: { name: 'Bash', input: { command: 'npm run typecheck' } }
    }
  }
}

/** One multi-select question that is not a form (a Claude Code single multiSelect question), docked over the conversation. */
function multiQuestion(): AgentChatSnapshot {
  return {
    ...scenarios.empty.snapshot,
    items: conversation,
    status: 'busy',
    pending: {
      id: 'question-multi-1', kind: 'question', title: 'Which checks should the worker run before it submits?',
      detail: 'Choose every check that applies.', threadId: null,
      attributed: false, callsign: null, arbitration: { state: 'off', reason: null }, multi: true,
      options: [
        { id: 'option_0', label: 'Lint', description: 'ESLint over the changed files' },
        { id: 'option_1', label: 'Typecheck', description: 'Both tsconfig projects' },
        { id: 'option_2', label: 'Unit tests', description: 'Vitest for the touched files' },
        { id: 'option_3', label: 'Build' },
        { id: 'text', label: 'Other' }
      ]
    }
  }
}

/** A multi-select question longer than the docked card: nine options with descriptions and Other, as a checklist. */
function longChecklistQuestion(): AgentChatSnapshot {
  const checks = [
    ['Lint', 'ESLint over the changed files'], ['Typecheck', 'Both tsconfig projects'], ['Unit tests', 'Vitest for the touched files'],
    ['Coverage', 'Changed lines only'], ['Dead code', 'Knip over the exports'], ['Build', 'The production bundle'],
    ['Captures', 'The preview states at both widths'], ['End to end', 'The built app against the fake CLIs'],
    ['Contracts', 'The CLI and IPC contract tests']
  ]
  return {
    ...multiQuestion(),
    pending: {
      id: 'question-checklist-long-1', kind: 'question', title: 'Which checks should run before the sprint lands?',
      detail: 'Choose every check that applies.', threadId: null,
      attributed: false, callsign: null, arbitration: { state: 'off', reason: null }, multi: true,
      options: [...checks.map(([label, description], index) => ({ id: `option_${index}`, label, description })), { id: 'text', label: 'Other' }]
    }
  }
}

/**
 * Every question of one ask as one form (the recorded OMP ask): a checkbox group with two defaults, a radio group with
 * its default and Other, and a free-text field, docked over the conversation.
 */
function formQuestion(): AgentChatSnapshot {
  return {
    ...scenarios.empty.snapshot,
    items: conversation,
    status: 'busy',
    pending: {
      id: 'question-form-1', kind: 'question', title: 'Answer 3 questions', detail: '', threadId: null,
      attributed: false, callsign: null, arbitration: { state: 'off', reason: null }, options: [],
      form: { fields: [
        { id: 'databases', title: 'Which databases?', multi: true, text: 'none', required: false, options: [
          { id: 'option_0', label: 'SQLite', description: 'The local store', preselected: true },
          { id: 'option_1', label: 'Postgres', description: 'The shared server', preselected: true },
          { id: 'option_2', label: 'MySQL' }, { id: 'option_3', label: 'DuckDB' }
        ] },
        { id: 'region', title: 'Which region?', multi: false, text: 'other', required: true, options: [
          { id: 'option_0', label: 'EU' }, { id: 'option_1', label: 'US', preselected: true }, { id: 'option_2', label: 'APAC' }
        ] },
        { id: 'note', title: 'Anything else?', multi: false, text: 'only', required: false, options: [] }
      ] }
    }
  }
}

/**
 * One form of single-choice questions with long options (DM-1178): two radio groups whose labels run past 150
 * characters (the second with Other), then a checkbox group, docked over the conversation.
 */
function radioListQuestion(): AgentChatSnapshot {
  return {
    ...formQuestion(),
    pending: {
      id: 'question-radio-list-1', kind: 'question', title: 'Answer 3 questions', detail: '', threadId: null,
      attributed: false, callsign: null, arbitration: { state: 'off', reason: null }, options: [],
      form: { fields: [
        { id: 'rollout', title: 'How should the worker roll the change out?', multi: false, text: 'none', required: true, options: [
          { id: 'option_0', preselected: true, description: 'The safest path for a shared branch',
            label: 'Land it behind the existing feature flag first, keep the flag off in every shipped build, and turn it on only after the sprint acceptance node has run the full gate on the integrated branch' },
          { id: 'option_1',
            label: 'Ship it straight to the sprint integration branch with no flag, relying on the targeted tests and the capture evidence, and revert the whole commit if the acceptance node finds a regression' },
          { id: 'option_2', label: 'Hold it for the next sprint' }
        ] },
        { id: 'evidence', title: 'Which evidence should the review lead with?', multi: false, text: 'other', required: true, options: [
          { id: 'option_0',
            label: 'The inspected screenshots at 1024 by 768 and 1440 by 900 from the build of the final commit, each named in the criterion it proves, with the build time stated against the last edit' },
          { id: 'option_1', label: 'The end-to-end verdict files from the built app against the fake CLIs', description: 'polish-multiquestion and polish-multiselect' }
        ] },
        { id: 'checks', title: 'Which checks ran?', multi: true, text: 'none', required: false, options: [
          { id: 'option_0', label: 'Vitest', preselected: true }, { id: 'option_1', label: 'Typecheck', preselected: true }, { id: 'option_2', label: 'Lint' }
        ] }
      ] }
    }
  }
}

/** One single-choice question that is not a form (DM-1178): a radio list with a long option and Other, docked. */
function singleQuestion(): AgentChatSnapshot {
  return {
    ...multiQuestion(),
    pending: {
      id: 'question-single-1', kind: 'question', title: 'Which branch should the worker start from?', detail: 'Choose one.', threadId: null,
      attributed: false, callsign: null, arbitration: { state: 'off', reason: null }, progress: { index: 1, total: 2 },
      options: [
        { id: 'option_0', label: 'The sprint integration branch at its current origin tip, fetched just before the worktree is created so the work starts from what the orchestrator will merge into, with every accepted ticket of this sprint already in it and nothing of the next', description: 'Recommended' },
        { id: 'option_1', label: 'The epic feature branch' },
        { id: 'text', label: 'Other' }
      ]
    }
  }
}

/**
 * DM-1213: OMP 19.4's HTML ask forms as `ompProtocol.ts` holds them (its test pins the same JSON): the recorded
 * six-question planning form with its context text above the fields, and a form whose controls sit in a table, offered
 * only as Decline below the table's text.
 */
function htmlFormQuestion(): AgentChatSnapshot {
  return { ...formQuestion(), pending: ompFormPrompts.planning as PendingPrompt }
}
function declinedFormQuestion(): AgentChatSnapshot {
  return { ...formQuestion(), pending: ompFormPrompts.declined.prompt as PendingPrompt }
}

// DM-1103: a Codex GUI chat's snapshots, shaped as `codexProtocol.ts` translates the app-server goldens (a `shell` card
// per `commandExecution`, the `Run a command` approval with its three answers, a multi-question `requestUserInput` as
// one form of required single-choice fields), on GPT-6.2-Astra at Medium as the goldens' `thread/start` reports.
const CODEX_COMMAND = 'npm test -- src/renderer/src/agentChat'
const CODEX_CWD = 'C:/fixture'
const codexChat = (items: ChatItem[], pending: PendingPrompt | null = null): AgentChatSnapshot =>
  ({ items, status: 'busy', pending, queued: 0, surface: 'gui', todos: [], model: 'gpt-6.2-astra', thinking: 'medium' })
const codexAsk = (text: string): ChatItem[] => [
  { id: 'codex-user', at: AT, kind: 'user_message', text },
  { id: 'codex-commentary', at: AT, kind: 'assistant_text', text: 'I’ll run the targeted chat tests once.' }
]
const codexShell = (status: 'running' | 'completed', resultSummary: string | null): ChatItem =>
  ({ id: 'exec-codex-1', at: AT, kind: 'tool_call', name: 'shell', input: { command: CODEX_COMMAND, cwd: CODEX_CWD }, status, resultSummary })
/** The reply's text the codex-transcript state streams in as `item/agentMessage/delta`s after its `shell` card. */
const CODEX_STREAM = 'All **148** chat tests passed, so nothing failed. The slowest file was `AgentChat.test.tsx`'

/** A busy Codex turn: the ask, the commentary and the completed `shell` card; the final answer streams in on reach. */
function codexTranscript(): AgentChatSnapshot {
  return codexChat([...codexAsk('Run the chat tests and tell me what failed.'),
    codexShell('completed', ' Test Files  12 passed (12)\n      Tests  148 passed (148)')])
}

/** The `approval_command` golden's moment: the `shell` card running, its approval record, and the approval docked. */
function codexApproval(): AgentChatSnapshot {
  const id = 'codex:request:0'
  return codexChat([
    ...codexAsk('Run the chat tests and tell me what failed.'), codexShell('running', null),
    { id: `approval:${id}`, at: AT, kind: 'approval_request', requestId: id, category: 'command', tool: 'shell', summary: 'Run a command',
      input: { command: CODEX_COMMAND, cwd: CODEX_CWD } }
  ], {
    id, kind: 'approval', title: 'Run a command', detail: '', request: { kind: 'command', outsideSandbox: false, text: `command: ${JSON.stringify(CODEX_COMMAND)}\ncwd: ${JSON.stringify(CODEX_CWD)}`, missing: 0 }, threadId: null, callsign: null, attributed: true,
    arbitration: { state: 'off', reason: null }, tool: { name: 'shell', input: { command: CODEX_COMMAND, cwd: CODEX_CWD } },
    options: [{ id: 'allow_once', label: 'Allow' }, { id: 'allow_chat', label: 'Allow for this chat' }, { id: 'deny', label: 'Deny' }]
  })
}

/** Codex's three `requestUserInput` questions (the first as the `question` golden asks it), docked as one form. */
function codexQuestion(): AgentChatSnapshot {
  const id = 'codex:request:0'
  const fields = [
    { title: 'Which colour do you prefer?', text: 'other' as const, options: [['Red (Recommended)', 'Choose red.'], ['Blue', 'Choose blue.']] },
    { title: 'Which branch should the fix land on?', text: 'none' as const, options: [['The sprint branch', 'Merged at acceptance.'], ['A new branch', 'Reviewed on its own.']] },
    { title: 'Which tests should run first?', text: 'other' as const, options: [['The chat tests', 'Vitest for agentChat.'], ['Everything', 'The whole suite.']] }
  ].map(({ title, text, options }, index) => ({
    id: `field_${index}`, title, multi: false, text, required: true,
    options: options.map(([label, description], option) => ({ id: `option_${option}`, label, description }))
  }))
  return codexChat([
    ...codexAsk('Ask me what you need to know before you fix the chat tests.'),
    { id: `approval:${id}`, at: AT, kind: 'approval_request', requestId: id, category: 'other', tool: 'codex', summary: 'Answer 3 questions', question: true }
  ], {
    id, kind: 'question', title: 'Answer 3 questions', detail: '', threadId: null, callsign: null, attributed: false,
    arbitration: { state: 'off', reason: null }, options: [], form: { fields }
  })
}

function magosDecided(): AgentChatSnapshot {
  return {
    ...scenarios.empty.snapshot,
    items: [
      ...conversation,
      { id: 'req-442', at: AT, kind: 'approval_request', callsign: DM442, requestId: 'r-442', category: 'command', tool: 'Bash', summary: 'Run npm test', input: { command: 'npm test' } },
      { id: 'dec-442', at: AT, kind: 'approval_decision', requestId: 'r-442', decision: 'deny', decidedBy: 'magos', reason: 'DM-442 changes only docs, so the full test run is not needed.' }
    ]
  }
}

function todosSnapshot(): AgentChatSnapshot {
  const bash: ChatItem = { id: 'todo-bash', at: AT, kind: 'tool_call', name: 'Bash', input: { command: 'npm test' }, status: 'running', resultSummary: null }
  return { ...scenarios.todos.snapshot, items: [...conversation, bash] }
}

/** The agent-transcript state's conversation: the person's question, then a finished reply holding a ts code block. */
function transcriptSnapshot(): AgentChatSnapshot {
  const items: ChatItem[] = [
    { id: 'tr-user', at: AT, kind: 'user_message', text: 'Can you add a retry to the fetch helper and tell me how to test it?' },
    {
      id: 'tr-reply', at: AT, kind: 'assistant_text',
      text: '**Done** — the helper now retries twice before it gives up:\n\n```ts\nexport async function fetchWithRetry(url: string, tries = 3): Promise<Response> {\n'
        + '  for (let attempt = 1; ; attempt++) {\n    try {\n      return await fetch(url)\n    } catch (error) {\n      if (attempt >= tries) throw error\n'
        + '    }\n  }\n}\n```\n\nRun `npm test` to check it.'
    }
  ]
  return { items, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] }
}

/** The folder glass states' chat: the person's ask, a helper the turn started, then the reply, so the rail holds a subagent. */
function glassChatSnapshot(): AgentChatSnapshot {
  const [ask, reply] = transcriptSnapshot().items
  const helper: ChatItem = { id: 'th-442', at: AT, kind: 'thread', parentItemId: null, label: 'Acolyte:DM-442 Run tests', state: 'running', callsign: DM442 }
  return { ...transcriptSnapshot(), items: [ask, helper, reply] }
}

/** Opens the folder chat's Agents rail and waits for the glass header, rail and the transcript's reply. */
async function reachChatGlass(): Promise<void> {
  await clickWhenPresent(() => $('.agent-chat-agents'), 'the Agents button')
  await until(() => $('.agent-chat-header.glass') && $('aside.rr.glass[data-collapsed="false"]') && $('.agent-chat-scroll .chat-msg-assistant'),
    'the glass header, the open glass rail and the transcript’s reply')
}

/** The antics-cast states' three sub-agents: an Acolyte at work, an Inquisitor whose approval waits, a Servitor fetching logs. */
const CAST_ACOLYTE = 'th-cast-acolyte'
const CAST_INQUISITOR = 'th-cast-inquisitor'
const castCallsign = (role: Callsign['role'], ticketKey: string | null): Callsign =>
  ({ role, ticketKey, ordinal: ticketKey === null ? 1 : null, purpose: null, ticketVerified: ticketKey !== null })
const castThread = (id: string, label: string, callsign: Callsign, state: 'running' | 'failed' = 'running'): Extract<ChatItem, { kind: 'thread' }> =>
  ({ id, at: AT, kind: 'thread', parentItemId: null, label, state, callsign })

/** A Magos chat mid-run with its three running sub-agents (an Acolyte, an Inquisitor and a Servitor) and nothing waiting. */
function anticsFolderSnapshot(): AgentChatSnapshot {
  const [ask, reply] = transcriptSnapshot().items
  return {
    ...transcriptSnapshot(), status: 'busy',
    items: [ask, castThread(CAST_ACOLYTE, 'Acolyte:DM-1 Add retry banner', castCallsign('Acolyte', 'DM-1')),
      castThread(CAST_INQUISITOR, 'Inquisitor:DM-1 Review diff', castCallsign('Inquisitor', 'DM-1')),
      castThread('th-cast-servitor', 'Servitor-1 Fetch the logs', castCallsign('Servitor', null)), reply]
  }
}

/** The same chat with the Inquisitor's approval docked over the transcript, waiting on the person. */
function anticsCastSnapshot(): AgentChatSnapshot {
  const prompt = scenarios.approval.snapshot.pending as Extract<PendingPrompt, { kind: 'approval' }>
  return {
    ...anticsFolderSnapshot(),
    pending: { ...prompt, id: 'approval-cast', title: 'Read the diff?', detail: 'The Inquisitor reviews DM-1.', threadId: CAST_INQUISITOR,
      callsign: castCallsign('Inquisitor', 'DM-1'), attributed: true }
  }
}

/** A planner chat mid-plan: the Lexmechanic's two Servitors scouting the repository and reading the plan. */
function anticsLexmechanicSnapshot(): AgentChatSnapshot {
  const [ask, reply] = transcriptSnapshot().items
  return {
    ...transcriptSnapshot(), status: 'busy',
    items: [ask, castThread('th-lex-scout', 'Servitor-1 Scout the repository', castCallsign('Servitor', null)),
      castThread('th-lex-plan', 'Servitor-2 Read the saved plan', { ...castCallsign('Servitor', null), ordinal: 2 }), reply]
  }
}

/**
 * The Techmarine's repair chat with an Acolyte writing the fix and an Inquisitor reviewing it, both running. The
 * Techmarine's own turn is over (no activity line), so at 1024 x 768 the transcript keeps 240 px with the floor band open.
 */
function techmarineCrewSnapshot(): AgentChatSnapshot {
  const conversation = techmarineConversation()
  return {
    ...conversation,
    items: [...conversation.items, castThread('th-tm-acolyte', 'Acolyte:DM-77 Fix the packet read', castCallsign('Acolyte', 'DM-77')),
      castThread('th-tm-inquisitor', 'Inquisitor:DM-77 Review the fix', castCallsign('Inquisitor', 'DM-77'))]
  }
}

/** The antics-bubble state's chat: the cast's, with a line of the Acolyte's own thread for its bubble. */
function anticsBubbleSnapshot(): AgentChatSnapshot {
  const cast = anticsCastSnapshot()
  return { ...cast, items: [...cast.items,
    { id: 'cast-acolyte-said', at: AT, kind: 'assistant_text', threadId: 'th-cast-acolyte', text: 'Retry banner wired. Running the rite of tests now.' }] }
}

/** The floor band in the stage's surface (not in a rail), or undefined. */
const floorBand = (stage: HTMLElement): HTMLElement | undefined =>
  [...stage.parentElement!.querySelectorAll<HTMLElement>('.antics-band')].find((element) => element.closest('.rr') === null)

/** The stage's floor line in the window, or null when the scene is not laid out. */
function floorLineOf(stage: HTMLElement): number | null {
  const floor = stage.dataset.anticsFloor
  return floor === undefined || floor === 'none' ? null : stage.getBoundingClientRect().top + Number(floor)
}

/**
 * Whether `actor` stands in the open floor space: its feet (`data-feet`, on the stage) below an open floor band's top
 * (the transcript pane's bottom) and on or above the floor line, which rests on the composer. A dooder behind the
 * transcript glass, on a platform or under a closed band is not in it, however little covers it.
 */
function inBand(actor: HTMLElement, stage: HTMLElement): boolean {
  const box = floorBand(stage)?.getBoundingClientRect()
  const floor = floorLineOf(stage)
  if (box === undefined || box.height < 1 || floor === null) return false
  const feet = stage.getBoundingClientRect().top + Number(actor.dataset.feet)
  return feet > box.top && feet <= floor + 1
}

/**
 * Waits until the stage in `surface` casts `roles`, has drawn every one of them, each `acting` role plays its action, and
 * every dooder stands in the open floor band and is at least half visible there (`actorVisibility`).
 */
async function untilCast(surface: string, roles: string, acting: Record<string, string> = {}): Promise<void> {
  let seen = 'no stage'
  await until(() => {
    const stage = $(`${surface} > .antics-stage`)
    if (stage === null) return false
    const actors = [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
    seen = `${stage.dataset.anticsRoles} (${stage.dataset.anticsStates}): ${actors.map((actor) =>
      `${actor.dataset.role}:${actor.dataset.action}${inBand(actor, stage) ? '' : ' out of band'}`).join(', ')}`
    if (stage.dataset.anticsRoles !== roles || Number(stage.dataset.anticsActors) !== roles.split(' ').length) return false
    return Object.entries(acting).every(([role, action]) => actors.some((actor) => actor.dataset.role === role && actor.dataset.action === action))
      && actors.every((actor) => inBand(actor, stage) && actorVisibility(actor, stage.parentElement!) >= 0.5)
  }, `the cast ${roles} ${JSON.stringify(acting)}, every dooder in the floor band and in sight`).catch((cause: unknown) => {
    throw new Error(`${cause instanceof Error ? cause.message : String(cause)}; last seen: ${seen}`)
  })
}

/** The mail-card state's Magos chat: the person's ask and the reply, with the Lexmechanic exchange between them. */
const MAIL_CHAT = 'fixture-magos'
const after = (seconds: number): string => new Date(Date.parse(AT) + seconds * 1000).toISOString()

function mailSnapshot(): AgentChatSnapshot {
  const items: ChatItem[] = [
    { id: 'mc-user', at: after(0), kind: 'user_message', text: 'Check with the Lexmechanic whether DM-1050 can start.' },
    { id: 'mc-reply', at: after(20), kind: 'assistant_text', text: 'The Lexmechanic confirmed the order; **DM-1050** starts once DM-1049 is accepted.' }
  ]
  return { items, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] }
}

/** The Antics stage's frame cost: the mean and worst time its animation-frame callbacks took over `FRAME_SAMPLES` frames. */
const FRAME_SAMPLES = 120
const frameCosts: number[] = []
/** How far over where it stood a flung dooder's feet must be to count as in the air (px; inside the floor band). */
const AIRBORNE_GAP = 32
/**
 * Once this answers true after a frame, the page's animation frames stop (no callback runs again), so the capture shows
 * that frame: the antics-poke state freezes its dooder mid-fling.
 */
let freezeWhen: (() => boolean) | null = null
let frozen = false
/**
 * A seeking state's parked animation frames (`StateDef.seek`): from the page's first script on, every frame request
 * waits here instead of running, so the Antics engine stays at step 0 until `seekScene` runs its frames on a simulated
 * clock. Null for every other state, whose frames run as the browser paints.
 */
let parked: ReturnType<typeof createSeek> | null = null
/** Ids of parked frame requests, far above any the browser hands out. */
let parkedIds = 1_000_000_000
/**
 * Wraps `requestAnimationFrame` so each callback's run time is recorded, from the page's first script on, and parks
 * every request while a seeking state holds its frames. The stage's loop is the page's only animation-frame user while
 * an Antics state settles.
 */
function measureFrames(): void {
  const request = window.requestAnimationFrame.bind(window)
  const cancel = window.cancelAnimationFrame.bind(window)
  window.requestAnimationFrame = (callback) => {
    if (parked !== null) {
      parked.pending.set(++parkedIds, callback)
      return parkedIds
    }
    return request((time) => {
      if (frozen) return
      const start = performance.now()
      callback(time)
      frameCosts.push(performance.now() - start)
      frozen = freezeWhen?.() ?? false
    })
  }
  window.cancelAnimationFrame = (id) => {
    if (parked?.pending.delete(id) !== true) cancel(id)
  }
}

/** The most engine steps one `seekScene` runs before it gives up. */
const SEEK_CAP_STEPS = 6000

/** Waits for the stage in `surface` to draw every dooder, then starts measuring its frame cost afresh. */
async function anticsStageDrawn(surface: string): Promise<void> {
  await until(() => {
    const stage = $(`${surface} > .antics-stage`)
    return stage !== null && Number(stage.dataset.anticsStep) > 0 && stage.dataset.anticsActors === String(stage.querySelectorAll('.antics-actor').length)
  }, 'the Antics stage drawing its dooders')
  frameCosts.length = 0
}

/** Waits for the stage in `surface` to draw every dooder and run `FRAME_SAMPLES` frames. */
async function reachAnticsStage(surface: string): Promise<void> {
  await anticsStageDrawn(surface)
  await until(() => frameCosts.length >= FRAME_SAMPLES, `${FRAME_SAMPLES} Antics frames`)
  // Let the dooders walk in from the doors before the capture.
  await until(() => Number($(`${surface} > .antics-stage`)?.dataset.anticsStep) >= 150, 'the dooders walking in')
}

/** The drawn dooders of the stage in `surface` with `role`. */
const actorsOf = (stage: HTMLElement, role: string): HTMLElement[] =>
  [...stage.querySelectorAll<HTMLElement>('.antics-actor')].filter((actor) => actor.dataset.role === role)

/**
 * With a seeking state's frames parked (the engine at step 0), waits until the stage in `surface` casts `roles`, every
 * newcomer has arrived (the cast no longer changes on its own) and the scene is laid out.
 */
async function settledCast(surface: string, roles: string): Promise<void> {
  await until(() => {
    const stage = $(`${surface} > .antics-stage`)
    return stage !== null && stage.dataset.anticsRoles === roles && stage.dataset.anticsFloor !== 'none'
      && !stage.dataset.anticsStates!.split(' ').includes('arrive')
  }, `the cast ${roles} settled`)
  frameCosts.length = 0
}

/**
 * Runs the parked frames of the stage in `surface` on the simulated clock (`seekFrames`) until, after one, at least
 * `FRAME_SAMPLES` frames were measured, `scene(stage)` answers true and every dooder stands in the floor band, at least
 * half in sight; the frames stay parked after, so the capture shows that frame. The engine steps it took depend only on
 * the scene, its seed and its cast, never on the host. A scene not reached within `SEEK_CAP_STEPS` engine steps fails
 * with each dooder's role, action and place on the last frame.
 */
function seekScene(surface: string, label: string, scene: (stage: HTMLElement) => boolean): void {
  const shown = (stage: HTMLElement, actor: HTMLElement): string =>
    `${actor.dataset.role}:${actor.dataset.action}${inBand(actor, stage) ? '' : ' (out of band)'}@${actorVisibility(actor, stage.parentElement!)}`
  let last = ''
  const reached = (): boolean => {
    const stage = $(`${surface} > .antics-stage`)
    if (stage === null || frameCosts.length < FRAME_SAMPLES) return false
    const actors = [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
    last = `${stage.dataset.anticsStates}: ${actors.map((actor) => shown(stage, actor)).join(', ')}`
    return actors.length > 0 && scene(stage) && actors.every((actor) => inBand(actor, stage) && actorVisibility(actor, stage.parentElement!) >= 0.5)
  }
  if (!seekFrames(parked!, reached, SEEK_CAP_STEPS, (ms) => frameCosts.push(ms))) {
    throw new Error(`${label} not reached within ${SEEK_CAP_STEPS} engine steps; last frame: ${last}`)
  }
}

/**
 * An open dialog's modality: what the page hits at the centre of the run bar's Pause run button, which a modal
 * dialog's backdrop must cover (the tab strip's dialogs render inside the Agent stage, not in a portal).
 */
function dialogObservations(): Record<string, unknown> | null {
  const dialog = $('.dialog-backdrop [role="dialog"]')
  const pause = buttonNamed('Pause run')
  if (dialog === null || pause === null) return null
  const box = pause.getBoundingClientRect()
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
  return {
    title: text(dialog.querySelector('.dialog-title')),
    pauseHit: hit === null ? null : hit.closest('.dialog-backdrop') !== null ? 'dialog-backdrop' : hit.closest('button') === pause ? 'pause-button' : hit.tagName.toLowerCase()
  }
}

/**
 * A background more opaque than the Antics pane tint (`--glass-bg-pane-antics`, 0.86: the transcript glass the scene is
 * designed to read through) hides what is under it: a code block, a docked card, a solid pane.
 */
const OPAQUE_ALPHA = 0.86

/** Whether `element`, or a box it sits in short of the stage's surface, paints an opaque background (a card, a pane). */
function opaqueAt(element: Element, surface: Element): boolean {
  for (let node: Element | null = element; node !== null && node !== surface; node = node.parentElement) {
    const background = getComputedStyle(node).backgroundColor
    const alpha = /rgba?\(([^)]+)\)/.exec(background)?.[1]?.split(',').map((part) => part.trim())
    if (alpha !== undefined && (alpha.length === 3 ? 1 : Number(alpha[3])) > OPAQUE_ALPHA) return true
  }
  return false
}

/**
 * The fraction of `actor`'s box no opaque card or pane covers: a 7 x 7 grid of points over the box (a point outside the
 * window counts hidden), each visible when no element of the surface hit there (`elementsFromPoint`) paints an opaque
 * background. The stage takes no pointer events, so it never appears in the hits; it is the surface's first child at
 * z-index 0, so every hit inside the surface paints above it.
 */
function actorVisibility(actor: HTMLElement, surface: Element): number {
  const box = actor.getBoundingClientRect()
  const GRID = 7
  let shown = 0
  for (let row = 0; row < GRID; row++) {
    for (let column = 0; column < GRID; column++) {
      const x = box.left + (column + 0.5) * box.width / GRID
      const y = box.top + (row + 0.5) * box.height / GRID
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue
      const above = document.elementsFromPoint(x, y).filter((element) => element !== surface && surface.contains(element))
      if (!above.some((element) => opaqueAt(element, surface))) shown++
    }
  }
  return Math.round(shown / (GRID * GRID) * 100) / 100
}

/**
 * DM-1176's floor anchor on the stage's surface: `floorEdge`, the top of what the floor rests on (the composer or the
 * highest card docked above it, outside a rail), `paneBottom`, the transcript pane's bottom edge, `tier`, how far the
 * floor band opened (`data-antics-band-tier`: props, dooders or closed), and `overlap`, how far that pane reaches down
 * over the top of the tallest standing floor prop (one standing on the floor line; ladders and platforms are climbable
 * surfaces that run up behind the pane by design) or floor dooder's drawn box (its feet on the floor line), 0 when it
 * ends above them all, with the count of each and `dooderOverlap` against the floor dooders alone. DM-1106 adds the
 * pane's height, the scene unit (`data-antics-unit`) and whether the band shrank the scene for the props tier
 * (`data-antics-shrink`: none, fit or bound).
 */
function floorAnchorObservations(stage: HTMLElement, floorLine: number | null): Record<string, unknown> {
  const surface = stage.parentElement!
  const outsideRail = (element: Element): boolean => element.closest('.rr, .agent-chat-rail') === null
  const edges = [...surface.querySelectorAll('.chat-composer, .agent-prompt:not(.agent-question-layer > *), .todo-card')].filter(outsideRail)
  const pane = [...surface.querySelectorAll('.agent-chat-scroll')].find(outsideRail)?.getBoundingClientRect()
  const onFloor = (bottom: number): boolean => floorLine !== null && Math.abs(bottom - floorLine) <= 1
  const propTops = [...stage.querySelectorAll('.antics-prop:not([data-prop="ladder"])')].map((prop) => prop.getBoundingClientRect())
    .filter((prop) => onFloor(prop.bottom)).map((prop) => prop.top)
  const stageTop = stage.getBoundingClientRect().top
  const dooderTops = [...stage.querySelectorAll<HTMLElement>('.antics-actor')].filter((actor) => onFloor(stageTop + Number(actor.dataset.feet)))
    .map((actor) => actor.getBoundingClientRect().top)
  const overlap = (tops: number[]): number | null => {
    const tallest = Math.min(...tops)
    return pane === undefined || !Number.isFinite(tallest) ? null : Math.max(0, Math.ceil(pane.bottom - tallest))
  }
  return {
    floorEdge: edges.length === 0 ? null : Math.round(Math.min(...edges.map((edge) => edge.getBoundingClientRect().top))),
    paneBottom: pane === undefined ? null : Math.round(pane.bottom), paneHeight: pane === undefined ? null : Math.round(pane.height),
    tier: stage.dataset.anticsBandTier ?? null, unit: Number(stage.dataset.anticsUnit), shrink: stage.dataset.anticsShrink ?? null,
    overlap: overlap([...propTops, ...dooderTops]), dooderOverlap: overlap(dooderTops),
    floorProps: propTops.length, floorDooders: dooderTops.length
  }
}

/**
 * The floor band in the stage's surface: its height and its top and bottom edges in the window, the stage's floor line
 * in the window (null when the scene is not laid out) and its anchor (`floorAnchorObservations`), the scene column's
 * left and right edges in the window, and the repair cogitator's box there (null when it is not laid out).
 */
function bandObservations(stage: HTMLElement): Record<string, unknown> {
  const box = floorBand(stage)?.getBoundingClientRect()
  const floorLine = floorLineOf(stage)
  const scene = stage.querySelector('.antics-scene')!.getBoundingClientRect()
  const repair = stage.querySelector('.antics-prop[data-prop="cogitator-c"]')?.getBoundingClientRect()
  return {
    band: box === undefined ? null : { height: Math.round(box.height), top: Math.round(box.top), bottom: Math.round(box.bottom) },
    floorLine: floorLine === null ? null : Math.round(floorLine),
    ...floorAnchorObservations(stage, floorLine),
    scene: { left: Math.round(scene.left), right: Math.round(scene.right) },
    repairStation: repair === undefined ? null : { left: Math.round(repair.left), right: Math.round(repair.right) },
    // The station props laid out (the three cogitators and the carry pair), by image.
    stations: [...stage.querySelectorAll<HTMLElement>('.antics-prop[data-prop^="cogitator"], .antics-prop[data-prop="crate-stack"], .antics-prop[data-prop="cargo-hopper"]')]
      .map((prop) => prop.dataset.prop).sort()
  }
}

/**
 * The shown speech bubble (DM-1085, DM-1211): its layer's place in the scene (the stage's next sibling at z-index 0,
 * aria-hidden, no pointer events) and the glass panes over it, its line, its box and placement, its speaker's role, box
 * and whether it stands in the floor band, and its legibility there. `placed`: shown, inside the window and the scene
 * column, its tail over its speaker. Null with no bubble shown.
 */
function bubbleObservations(): Record<string, unknown> | null {
  const layer = $('.antics-bubbles')
  const bubble = layer === null ? null : $('.antics-bubble', layer)
  const stage = $('.antics-stage')
  if (layer === null || bubble === null || stage === null) return null
  const actor = [...stage.querySelectorAll<HTMLElement>('.antics-actor')].find((element) => element.dataset.id === bubble.dataset.speaker)
  const box = bubble.getBoundingClientRect()
  const style = getComputedStyle(layer)
  return {
    text: bubble.textContent, elements: bubble.children.length, placement: bubble.dataset.placement,
    layer: { zIndex: style.zIndex, pointerEvents: style.pointerEvents, ariaHidden: layer.getAttribute('aria-hidden'),
      afterStage: layer.parentElement === stage.parentElement && layer.previousElementSibling === stage },
    panes: panesOverBubbles(layer),
    box: { left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), bottom: Math.round(box.bottom) },
    speaker: actor === undefined ? null : speakerObservations(actor, stage),
    placed: actor !== undefined && bubblePlaced(bubble, actor, stage),
    legibility: bubbleLegibility(layer, bubble)
  }
}

/** A computed `rgb()`/`rgba()` colour's channels (0-255) and alpha. */
function rgbaOf(color: string): { r: number; g: number; b: number; a: number } {
  const [r = 0, g = 0, b = 0, a = 1] = (/rgba?\(([^)]*)\)/.exec(color)?.[1] ?? '').split(',').map((part) => Number(part.trim()))
  return { r, g, b, a }
}

/** WCAG relative luminance of an opaque colour. */
function luminance({ r, g, b }: { r: number; g: number; b: number }): number {
  const linear = (channel: number): number => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** Whether nothing of `element` itself paints at a point it covers: no fill, no image, no backdrop filter. */
function transparentBox(element: Element): boolean {
  const style = getComputedStyle(element)
  return rgbaOf(style.backgroundColor).a === 0 && style.backgroundImage === 'none' && style.backdropFilter === 'none'
}

/**
 * Whether the bubble's text reads in the open floor band: its fill's alpha, the WCAG contrast of its text on that fill,
 * and whether only transparent containers lie over its centre (`over` names anything else, such as a glass pane: the
 * bubble sits behind the panes, DM-1211). The layer takes no pointer events, so for this one synchronous test it takes
 * them, then gives them up again.
 */
function bubbleLegibility(layer: HTMLElement, bubble: HTMLElement): { fillAlpha: number; contrast: number; clear: boolean; over: string[] } {
  const style = getComputedStyle(bubble)
  const fill = rgbaOf(style.backgroundColor)
  const [light, dark] = [luminance(rgbaOf(style.color)), luminance(fill)].sort((x, y) => y - x)
  const box = bubble.getBoundingClientRect()
  layer.style.pointerEvents = 'auto'
  try {
    const hits = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    const at = hits.findIndex((hit) => bubble.contains(hit))
    const over = (at === -1 ? hits : hits.slice(0, at)).filter((hit) => !transparentBox(hit)).map((hit) => String(hit.className))
    return { fillAlpha: fill.a, contrast: Math.round((light + 0.05) / (dark + 0.05) * 100) / 100, clear: at !== -1 && over.length === 0, over }
  } finally {
    layer.style.pointerEvents = ''
  }
}

/**
 * The glass panes over the bubble layer (DM-1211): with the layer taking pointer events for one synchronous hit test,
 * the centre of each glass pane shown in the window on the layer's surface must hit that pane (or what lies on it),
 * never the layer. `covered` names each pane whose centre hit the layer instead, as when the layer sat above the glass.
 */
function panesOverBubbles(layer: HTMLElement): { count: number; covered: string[] } {
  const centres = [...layer.parentElement!.querySelectorAll<HTMLElement>('.glass, .glass-strong')].map((pane) => {
    const box = pane.getBoundingClientRect()
    return { pane, x: box.left + box.width / 2, y: box.top + box.height / 2, shown: box.width > 0 && box.height > 0 }
  }).filter(({ x, y, shown }) => shown && x > 0 && y > 0 && x < innerWidth && y < innerHeight)
  layer.style.pointerEvents = 'auto'
  try {
    const covered = centres.filter(({ x, y }) => layer.contains(document.elementFromPoint(x, y))).map(({ pane }) => pane.className)
    return { count: centres.length, covered }
  } finally {
    layer.style.pointerEvents = ''
  }
}

/** The bubble's speaker: its role, whether it stands in the floor band, and its box in the window. */
function speakerObservations(actor: HTMLElement, stage: HTMLElement): Record<string, unknown> {
  const box = actor.getBoundingClientRect()
  return { role: actor.dataset.role, inBand: inBand(actor, stage), left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top) }
}

/** Whether the bubble is shown inside the window and the scene column, its tail over `actor`, who stands in the floor band. */
function bubblePlaced(bubble: HTMLElement, actor: HTMLElement, stage: HTMLElement): boolean {
  const box = bubble.getBoundingClientRect()
  const scene = stage.querySelector('.antics-scene')!.getBoundingClientRect()
  const speaker = actor.getBoundingClientRect()
  const tail = box.left + Number.parseFloat(bubble.style.getPropertyValue('--antics-tail-x'))
  const inside = box.left >= Math.max(0, scene.left) && box.right <= Math.min(innerWidth, scene.right) && box.top >= 0 && box.bottom <= innerHeight
  return bubble.style.visibility !== 'hidden' && inside && tail >= speaker.left && tail <= speaker.right && inBand(actor, stage)
}

/**
 * The open model menu over a shown speech bubble (DM-1085): whether the bubble's box overlaps the menu's, how many of
 * the menu's visible items there are, and which of them a hit test at the item's centre finds covered by something
 * else (the bubble, if it painted over the menu). The bubble layer takes no pointer events, so for this one synchronous
 * test it takes them (nothing paints in between), then gives them up again. Null with no open menu or no bubble.
 */
function menuOverBubble(): { overlap: boolean; items: number; covered: string[] } | null {
  const menu = $('.model-picker-menu')
  const layer = $('.antics-bubbles')
  const bubble = layer === null ? null : $('.antics-bubble', layer)
  if (menu === null || layer === null || bubble === null || bubble.style.visibility === 'hidden') return null
  const box = menu.getBoundingClientRect()
  const shown = bubble.getBoundingClientRect()
  const overlap = shown.left < box.right && shown.right > box.left && shown.top < box.bottom && shown.bottom > box.top
  const centres = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')].map((item) => {
    const rect = item.getBoundingClientRect()
    return { name: text(item) ?? '', x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }).filter(({ x, y }) => x > box.left && x < box.right && y > box.top && y < box.bottom && x < innerWidth && y < innerHeight)
  layer.style.pointerEvents = 'auto'
  try {
    const covered = centres.filter(({ x, y }) => !menu.contains(document.elementFromPoint(x, y)))
      .map(({ name, x, y }) => `${name} -> ${document.elementFromPoint(x, y)?.className ?? 'nothing'}`)
    return { overlap, items: centres.length, covered }
  } finally {
    layer.style.pointerEvents = ''
  }
}

/**
 * How far the top of the bubble shown on `stage`'s surface reaches above the floor band's top, up under the transcript
 * pane whose bottom it is (px; 0 or less: the bubble stays in the band); null with no bubble shown or no band.
 */
function bubbleReach(stage: HTMLElement): number | null {
  const bubble = $('.antics-bubbles > .antics-bubble', stage.parentElement!)
  const band = floorBand(stage)
  if (bubble === null || bubble.style.visibility === 'hidden' || band === undefined) return null
  return band.getBoundingClientRect().top - bubble.getBoundingClientRect().top
}

/**
 * How far up under the transcript pane the behind-pane seeks hold a bubble (px): twice the 8 px overlap the capture's
 * behind-pane check asks for, so the held frame clears it.
 */
const UNDER_PANE = 16

/**
 * With a seeking state's frames parked, waits for the stage's first bubble (its speaker and line are seeded per chat),
 * then runs the scene on (`seekScene`; the stage places the bubble over its speaker after each frame) until the bubble's
 * reach over the floor band (`bubbleReach`) is one `held` takes. The seek runs synchronously inside the bubble's 4 s,
 * so the held frame still shows it.
 */
async function seekBubble(surface: string, label: string, held: (reach: number) => boolean): Promise<void> {
  await until(() => $(`${surface} > .antics-bubbles > .antics-bubble`), 'the stage’s first speech bubble')
  seekScene(surface, label, (stage) => {
    const reach = bubbleReach(stage)
    return reach !== null && held(reach)
  })
}

/** Whether the shown bubble is placed over a dooder in the floor band with nothing but transparent containers over it. */
function bubbleInOpenBand(): boolean {
  const bubble = bubbleObservations()
  const legibility = bubble?.legibility
  return bubble?.placed === true && typeof legibility === 'object' && legibility !== null && 'clear' in legibility && legibility.clear === true
}

/**
 * The shown bubble under a glass pane (DM-1211): the pane its box overlaps most, how many px of the bubble's height lie
 * under it, and what a hit test at the centre of that overlap finds while the bubble layer takes pointer events (for this
 * one synchronous test): `pane` when the pane (or what lies on it) paints over the bubble, `bubble` when the bubble paints
 * over the pane. Null with no bubble shown or none under a pane.
 */
function bubbleBehindPane(): { pane: string; overlap: number; hit: string } | null {
  const layer = $('.antics-bubbles')
  const bubble = layer === null ? null : $('.antics-bubble', layer)
  if (layer === null || bubble === null || bubble.style.visibility === 'hidden') return null
  const box = bubble.getBoundingClientRect()
  const under = [...layer.parentElement!.querySelectorAll<HTMLElement>('.glass, .glass-strong')].map((pane) => {
    const rect = pane.getBoundingClientRect()
    const [left, right] = [Math.max(box.left, rect.left), Math.min(box.right, rect.right)]
    const [top, bottom] = [Math.max(box.top, rect.top), Math.min(box.bottom, rect.bottom)]
    return { pane, left, right, top, bottom, area: Math.max(0, right - left) * Math.max(0, bottom - top) }
  }).sort((first, second) => second.area - first.area)[0]
  if (under === undefined || under.area === 0) return null
  layer.style.pointerEvents = 'auto'
  try {
    const hit = document.elementFromPoint((under.left + under.right) / 2, (under.top + under.bottom) / 2)
    return { pane: under.pane.className, overlap: Math.round(under.bottom - under.top),
      hit: hit === null ? 'nothing' : bubble.contains(hit) ? 'bubble' : under.pane.contains(hit) ? 'pane' : String(hit.className) }
  } finally {
    layer.style.pointerEvents = ''
  }
}

/** What the antics-poke state did: the press it took on empty space and the ones on the UI it left alone. */
interface PokeRun {
  /** The flung dooder's id and role, the topmost element's classes at the press, and its distance from the feet (px). */
  id: string
  role: string
  hit: string
  distance: number
  /** Whether the stage's listener took the press (its default prevented). */
  taken: boolean
  /** The dooder's feet on the stage before the press. */
  feet: number
  /** Presses on the composer's text box and its Send (or Stop) button at their points nearest the dooder: never taken. */
  ui: Array<{ name: string; distance: number; taken: boolean }>
}
let pokeRun: PokeRun | null = null

/** A dooder's feet in the window (`data-feet-x`/`data-feet`, on the scene column). */
function feetOf(actor: HTMLElement, stage: HTMLElement): { x: number; y: number } {
  const scene = stage.querySelector('.antics-scene')!.getBoundingClientRect()
  return { x: scene.left + Number(actor.dataset.feetX), y: scene.top + Number(actor.dataset.feet) }
}

/**
 * The first point within 40 px of `feet` (so inside `HIT_RADIUS` of the dooder's body), scanned over a 4 px grid from
 * the feet outward, whose topmost element in `surface` is empty backdrop space; never a fixed coordinate.
 */
function emptyPointNear(feet: { x: number; y: number }, surface: HTMLElement): { x: number; y: number; hit: Element } | null {
  const points: Array<{ x: number; y: number; d: number }> = []
  for (let dy = -40; dy <= 40; dy += 4) {
    for (let dx = -40; dx <= 40; dx += 4) points.push({ x: feet.x + dx, y: feet.y + dy, d: Math.hypot(dx, dy) })
  }
  for (const { x, y, d } of points.sort((left, right) => left.d - right.d)) {
    const hit = d <= 40 ? document.elementFromPoint(x, y) : null
    if (hit !== null && surface.contains(hit) && isEmptySpace(hit, x, y)) return { x, y, hit }
  }
  return null
}

/** A pointer event of the primary mouse button at (x, y). */
const pointerAt = (type: string, x: number, y: number): PointerEvent =>
  new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0 })

/** Presses `element` at its point nearest `feet` and releases there; whether the stage's listener took the press. */
function pressUi(name: string, element: HTMLElement | null, feet: { x: number; y: number }): { name: string; distance: number; taken: boolean } {
  if (element === null) return { name, distance: -1, taken: true }
  const box = element.getBoundingClientRect()
  const x = Math.min(box.right - 2, Math.max(box.left + 2, feet.x))
  const y = Math.min(box.bottom - 2, Math.max(box.top + 2, feet.y))
  const down = pointerAt('pointerdown', x, y)
  element.dispatchEvent(down)
  window.dispatchEvent(pointerAt('pointerup', x, y))
  return { name, distance: Math.round(Math.hypot(x - feet.x, y - feet.y)), taken: down.defaultPrevented }
}

/**
 * DM-1086: finds a dooder with empty backdrop space within reach, presses the UI beside it (the composer's text box and
 * its Send or Stop button, which must pass untouched), then presses the empty point and drags up and away over five real frames, so the
 * stage's own listener flings the dooder; resolves once it is in the air.
 */
async function flingADooder(surface: string): Promise<void> {
  const stage = $(`${surface} > .antics-stage`)!
  const host = stage.parentElement!
  const found = [...stage.querySelectorAll<HTMLElement>('.antics-actor')].map((actor) => {
    const feet = feetOf(actor, stage)
    return { actor, feet, point: emptyPointNear(feet, host) }
  }).find((candidate) => candidate.point !== null)
  if (found === undefined) throw new Error('no empty backdrop point within reach of any dooder')
  const { actor, feet, point } = found
  // The cast's chat is busy, so its composer shows Stop where Send stands.
  const ui = [pressUi('composer', $(`${surface} form.chat-composer textarea`), feet),
    pressUi('button', $(`${surface} :is(.chat-composer-send, .chat-composer-stop)`), feet)]
  const before = Number(actor.dataset.feet)
  // The first frame with its feet a clear gap over where it stood is held for the capture, low enough that the dooder
  // still shows in the floor band rather than behind the transcript glass.
  freezeWhen = () => actor.dataset.action === 'stumble' && Number(actor.dataset.feet) <= before - AIRBORNE_GAP
  const down = pointerAt('pointerdown', point!.x, point!.y)
  point!.hit.dispatchEvent(down)
  for (let frame = 1; frame <= 5; frame++) {
    await sleep(16)
    window.dispatchEvent(pointerAt('pointermove', point!.x + frame * 24, point!.y - frame * 8))
  }
  window.dispatchEvent(pointerAt('pointerup', point!.x + 120, point!.y - 40))
  pokeRun = { id: actor.dataset.id!, role: actor.dataset.role!, hit: point!.hit.className,
    distance: Math.round(Math.hypot(point!.x - feet.x, point!.y - feet.y)), taken: down.defaultPrevented, feet: before, ui }
  await until(() => frozen, 'the flung dooder in the air')
}

/** The antics-poke state's run and, at capture, whether the flung dooder is in the air above where it stood. */
function pokeObservations(): Record<string, unknown> | null {
  const actor = pokeRun === null ? null : $(`.antics-actor[data-id="${CSS.escape(pokeRun.id)}"]`)
  if (pokeRun === null || actor === null) return null
  return { ...pokeRun, lastPoke: actor.closest<HTMLElement>('.antics-stage')!.dataset.anticsLastPoke, action: actor.dataset.action,
    feetNow: Number(actor.dataset.feet), airborne: actor.dataset.action === 'stumble' && Number(actor.dataset.feet) <= pokeRun.feet - AIRBORNE_GAP }
}

/** What docking a card above the composer did to a running stage (DM-1176), or null for any other state. */
let anchorDock: { docked: boolean; sameActors: boolean; stepBefore: number; stepAfter: number; floorBefore: number; floorAfter: number } | null = null

/**
 * Waits until the stage in `surface` has measured the docked layout: its floor line rests on the composer or the card
 * docked above it (at most 8 px above its top), so the floor band is sized for the card too (DM-1176).
 */
async function floorSettled(surface: string): Promise<void> {
  await until(() => {
    const stage = $(`${surface} > .antics-stage`)
    if (stage === null) return true
    const floor = floorLineOf(stage)
    const edge = floorAnchorObservations(stage, floor).floorEdge
    return floor !== null && typeof edge === 'number' && edge - floor >= 0 && edge - floor <= 8
  }, 'the floor on the docked card')
}

/**
 * Docks a card above the composer of `surface` (`dock` pushes the pending prompt) while its stage runs, then waits
 * until the floor has moved up onto the card and the scene has carried on: records the floor lines and step counts
 * before and after and whether the very same dooder elements are drawn (a restart would rebuild them from the doors).
 */
async function dockOnStage(surface: string, dock: () => void): Promise<void> {
  const stage = $(`${surface} > .antics-stage`)!
  const actors = (): HTMLElement[] => [...stage.querySelectorAll<HTMLElement>('.antics-actor')]
  const before = actors()
  const floorBefore = Number(stage.dataset.anticsFloor)
  const stepBefore = Number(stage.dataset.anticsStep)
  dock()
  await until(() => $(`${surface} .agent-prompt`) !== null && Number(stage.dataset.anticsFloor) < floorBefore, 'the floor on the docked card')
  await until(() => Number(stage.dataset.anticsStep) > stepBefore + 30, 'the scene carrying on')
  const after = actors()
  anchorDock = { docked: true, sameActors: after.length === before.length && before.every((actor) => after.includes(actor)),
    stepBefore, stepAfter: Number(stage.dataset.anticsStep), floorBefore, floorAfter: Number(stage.dataset.anticsFloor) }
}

/**
 * The Antics stage: where it sits (the first child of its surface, under every pane), its observation surface, the
 * computed pointer-events and z-index, the floor band and floor line, the actors drawn (each one's role, lead flag,
 * action, box and feet in the window, and the fraction of it no opaque card or pane covers) and the frame cost measured.
 */
function anticsObservations(): Record<string, unknown> | null {
  const stage = $('.antics-stage')
  if (stage === null) return null
  const style = getComputedStyle(stage)
  const costs = frameCosts.slice(0, FRAME_SAMPLES)
  const leadRole = stage.dataset.anticsLead
  const stageTop = stage.getBoundingClientRect().top
  return {
    surface: stage.parentElement?.matches('section.eap') ? 'epic' : stage.parentElement?.matches('section.agent-chat') ? 'folder' : null,
    stages: document.querySelectorAll('.antics-stage').length,
    firstChild: stage.parentElement?.firstElementChild === stage,
    zIndex: style.zIndex, pointerEvents: style.pointerEvents, ariaHidden: stage.getAttribute('aria-hidden'),
    surfaceIsolated: stage.parentElement === null ? null : getComputedStyle(stage.parentElement).isolation === 'isolate',
    backdrop: style.backgroundImage,
    props: stage.querySelectorAll('.antics-prop').length,
    ...bandObservations(stage),
    drawn: [...stage.querySelectorAll<HTMLElement>('.antics-actor')].filter((actor) => actor.style.display !== 'none').length,
    cast: [...stage.querySelectorAll<HTMLElement>('.antics-actor')].map((actor, index) => {
      const box = actor.getBoundingClientRect()
      // The lead is the cast's first dooder (`chatCast`), drawn first.
      // The drawn transform's offset (the box's corner, or a mirrored box's right edge) in device pixels: whole numbers
      // when the sprite is snapped and its pixel art is not resampled.
      const matrix = new DOMMatrixReadOnly(getComputedStyle(actor).transform)
      const device = [matrix.m41, matrix.m42].map((value) => Math.round(value * devicePixelRatio * 1000) / 1000)
      return { role: actor.dataset.role, lead: index === 0 && actor.dataset.role === leadRole, action: actor.dataset.action,
        left: Math.round(box.left), right: Math.round(box.right), top: Math.round(box.top), feet: Math.round(stageTop + Number(actor.dataset.feet)),
        visible: actorVisibility(actor, stage.parentElement!), inBand: inBand(actor, stage), device,
        snapped: device.every((value) => Math.abs(value - Math.round(value)) < 0.01) }
    }),
    lead: stage.dataset.anticsLead, roles: stage.dataset.anticsRoles, states: stage.dataset.anticsStates,
    // Each Techmarine (the lead of a repair chat's stage, or a visitor): its state (`data-antics-states`, by cast order) and action.
    techmarines: [...stage.querySelectorAll<HTMLElement>('.antics-actor')].flatMap((actor, index) => actor.dataset.role !== 'techmarine' ? []
      : [{ state: stage.dataset.anticsStates?.split(' ')[index] ?? null, action: actor.dataset.action }]),
    actors: Number(stage.dataset.anticsActors), paused: stage.dataset.anticsPaused, step: Number(stage.dataset.anticsStep),
    frames: costs.length,
    // The stage's seed; a seeking state's engine steps are `step` (see `seekFrames` in the observations).
    seed: Number(stage.dataset.anticsSeed),
    frameMs: costs.length === 0 ? null : { mean: costs.reduce((sum, cost) => sum + cost, 0) / costs.length, max: Math.max(...costs) }
  }
}

/** The agent-worked-for state's two ended turns: three tool calls and a note before each final reply, 28m 51s and 4m 05s long. */
function workedForSnapshot(): AgentChatSnapshot {
  const start = Date.parse(AT)
  const at = (seconds: number): string => new Date(start + seconds * 1_000).toISOString()
  const call = (id: string, seconds: number, name: string, input: Record<string, string>): ChatItem =>
    ({ id, at: at(seconds), kind: 'tool_call', name, input, status: 'completed', resultSummary: 'Done' })
  const items: ChatItem[] = [
    { id: 'wf-ask-1', at: at(0), kind: 'user_message', text: 'Find why the nightly build is slow.' },
    call('wf-grep', 12, 'Grep', { pattern: 'buildStart' }),
    { id: 'wf-note-1', at: at(40), kind: 'assistant_text', text: 'The bundler runs twice; checking its config.' },
    call('wf-read-1', 65, 'Read', { path: 'electron.vite.config.ts' }),
    call('wf-bash-1', 900, 'Bash', { command: 'npm run build -- --profile' }),
    { id: 'wf-reply-1', at: at(1_731), kind: 'assistant_text', text: 'The renderer is bundled twice: `build.watch` stays on in CI. Turning it off halves the build.' },
    { id: 'wf-ask-2', at: at(1_800), kind: 'user_message', text: 'Turn it off and check the build.' },
    call('wf-read-2', 1_810, 'Read', { path: 'electron.vite.config.ts' }),
    { id: 'wf-note-2', at: at(1_830), kind: 'assistant_text', text: 'Removing the watch flag.' },
    call('wf-edit', 1_840, 'Edit', { file_path: 'electron.vite.config.ts' }),
    call('wf-bash-2', 2_000, 'Bash', { command: 'npm run build' }),
    { id: 'wf-reply-2', at: at(2_045), kind: 'assistant_text', text: 'Done — the build now takes 198 s instead of 412 s.' }
  ]
  return { items, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [] }
}

/** A received card, then the Magos's answer to it as a sent card; the body's markup shows as the text it is. */
function seedMail(mail: FakeChatMail): void {
  const ref = { folder: FOLDER.path, chatId: MAIL_CHAT }
  const lexmechanic = { label: 'Lexmechanic', kind: 'callsign' as const }
  const magos = { label: 'Magos', kind: 'callsign' as const }
  mail.put({ ...ref, unseenCount: 1, pendingCount: 1, retainedCount: 1 })
  mail.setConversation(ref.folder, ref.chatId, [
    mailEntry({
      id: 'mm_plan14', seq: 1, from: lexmechanic, to: magos, acceptedAt: after(5),
      body: 'Plan revision 14 is saved. DM-1050 now depends on DM-1049; start it only after DM-1049 is accepted.\n<b>Not markup</b>: shown as typed.'
    }),
    mailEntry({
      id: 'mm_ack14', direction: 'sent', seq: null, from: magos, to: lexmechanic, acceptedAt: after(12), inReplyTo: 'mm_plan14',
      body: 'Understood. DM-1049 is in review; DM-1050 stays queued until it is accepted.'
    })
  ])
}
const relay = (event: ChatEvent): ChatEvent => ({ ...event, folder: FOLDER.path, chatId: ORCHESTRATOR.id })

// ---------------------------------------------------------------------------------------------- states

const agentStates: Record<string, StateDef> = {
  'agent-empty': {
    mount: 'epic',
    seed: (context) => { context.chats.length = 0 },
    reach: async () => {
      await openAgentTab()
      await until(() => roleCardsShown('.eap-empty'), 'the epic’s Magos and Lexmechanic cards')
    }
  },
  'epic-agent-picker': {
    mount: 'epic',
    // A saved plan and no run yet: both role cards can start, in place of the old Start planner button.
    seed: (context) => {
      context.chats.length = 0
      context.backend = new FakeBackend(scenario({ saved: planWithTreeTickets(), run: null, checkpoint: null }))
    },
    reach: async () => {
      await openAgentTab()
      await until(() => roleCardsShown('.eap-empty'), 'the epic’s Magos and Lexmechanic cards')
    }
  },
  'agent-streaming': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.streaming.snapshot),
    reach: async (context) => {
      await openAgentTab()
      await chatLoaded()
      for (const event of scenarios.streaming.events) context.backend.agentChat.emit(relay(event))
      await until(() => $('.agent-chat-stream'), 'the streaming bubble')
    }
  },
  'agent-tool': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.tool.snapshot),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-chat .chat-thread') && $('.agent-chat .chat-tool-name, .agent-chat [class*="chat-tool"]'), 'the tool card and subagent thread')
      await clickWhenPresent(() => buttonNamed('Expand Finished 1'), 'the Finished 1 group')
      await until(() => treeItem('Acolyte:DM-785'), 'the Acolyte:DM-785 tree row')
    }
  },
  'agent-approval': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.approval.snapshot),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-prompt[role="alertdialog"]'), 'the docked approval card')
    }
  },
  'agent-worker': {
    mount: 'epic',
    seed: (context) => snapshot(context, treeSnapshot()),
    reach: async () => {
      await openAgentTab()
      await selectNode('Acolyte:DM-2')
      await until(() => $('[aria-label="Acolyte:DM-2 thread"] form.chat-composer'), 'the worker thread with its relay composer')
    }
  },
  'agent-legacy-thread': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.legacy.snapshot),
    reach: async () => {
      await openAgentTab()
      await until(() => treeItem('Servitor-2') && treeItem('Servitor-3'), 'the legacy parent and its nested legacy helper in the tree')
      await selectNode('Servitor-2')
      await until(() => $('[aria-label="Servitor-2 thread"] [aria-label="Thread: Servitor-3"]'),
        'the nested legacy helper named Servitor-3 in its parent’s thread view')
    }
  },
  'agent-tree': {
    mount: 'epic',
    seed: (context) => snapshot(context, treeSnapshot()),
    reach: async (context) => {
      await openAgentTab()
      const finished = await until(() => treeItem('Finished 1'), 'the Finished 1 group')
      context.finishedExpandedAtStart = finished.getAttribute('aria-expanded') === 'true'
      await clickWhenPresent(() => buttonNamed('Expand Finished 1'), 'the Finished 1 group')
      await until(() => treeItem('Acolyte:DM-1') && treeItem('Inquisitor:DM-2') && treeItem('Servitor-1'), 'the expanded agent tree')
    }
  },
  'rail-collapsed': {
    mount: 'epic',
    seed: (context) => snapshot(context, treeSnapshot()),
    reach: async () => {
      await openAgentTab()
      await until(() => treeItem('Acolyte:DM-2'), 'the agent tree')
      await clickWhenPresent(() => buttonNamed('Collapse Epic agents'), 'Collapse Epic agents')
      await until(() => $('aside[aria-label="Epic agents"][data-collapsed="true"]'), 'the collapsed rail')
    }
  },
  // Landings never click Expand Epic agents: below 1100 px the rail starts collapsed and the landing itself must show the agent.
  'landing-notification': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, scenarios.streaming.snapshot)
      context.chats.push(WORKER_DM2)
      context.landing = { kind: 'epicAgent', epicId: 'ep_1', chatId: WORKER_DM2.id }
    },
    reach: async () => {
      await until(() => treeItem('Acolyte:DM-2')?.getAttribute('aria-selected') === 'true', 'the selected Acolyte:DM-2 row')
    }
  },
  'landing-activity': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, treeSnapshot())
      const chats = new FakeChats()
      chats.bound.attempts.at_202_2 = [{ folder: FOLDER.path, chatId: ORCHESTRATOR.id, threadId: 'th-dm1', role: 'worker' }]
      context.backend.chats = chats
      context.landing = { kind: 'ticket', epicId: 'ep_1', ticketId: 'tk_202', attemptId: 'at_202_2' }
    },
    reach: async () => {
      await clickWhenPresent(() => buttonNamed('Open chat', $('.tp') ?? document), 'the Activity tab’s Open chat link')
      await until(() => $('.tp') === null && treeItem('Acolyte:DM-1')?.getAttribute('aria-selected') === 'true',
        'the selected Acolyte:DM-1 row with the ticket panel closed')
    }
  },
  'agent-todos': {
    mount: 'epic',
    seed: (context) => snapshot(context, todosSnapshot()),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.todo-card-list [aria-current="step"]') && /· Bash/.test(text($('.turn-activity')) ?? ''), 'the to-do card and activity line')
    }
  },
  'agent-todos-collapsed': {
    mount: 'epic',
    seed: (context) => snapshot(context, todosSnapshot()),
    reach: async () => {
      await openAgentTab()
      await clickWhenPresent(() => $('.todo-card-header'), 'the To-dos header')
      await until(() => $('.todo-card-active'), 'the collapsed card’s active task')
    }
  },
  'agent-stalled': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.stalled.snapshot),
    reach: async (context) => {
      await openAgentTab()
      await chatLoaded()
      context.clock.advance(scenarios.stalled.advanceMs ?? 0)
      await until(() => $('.turn-activity-stalled'), 'the stalled activity line')
    }
  },
  'agent-changes': {
    mount: 'epic',
    seed: (context) => snapshot(context, scenarios.changes.snapshot),
    reach: async () => {
      await openAgentTab()
      await clickWhenPresent(() => buttonNamed('Expand Finished 1'), 'the Finished 1 group')
      await selectNode('Acolyte:DM-3')
      await until(() => $('[aria-label="Acolyte:DM-3 thread"]') && /^Changes · 2 files$/.test(text($('.acc-header')) ?? ''), 'the worker’s Changes card')
    }
  },
  'agent-approval-named': {
    mount: 'epic',
    seed: (context) => snapshot(context, namedApproval()),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-prompt .agent-prompt-arbitration'), 'the named approval card')
    }
  },
  // A Magos folder chat's live cast (DM-1084): its running Acolyte, Inquisitor and Servitor, each with its real atlas,
  // the Magos herding them; held on a frame where the Magos herds, the Acolyte types, the Inquisitor inspects and the
  // Servitor carries, all in the floor band.
  'antics-folder': {
    mount: 'chat',
    // The Antics engine is deterministic per chat id (its seed); the scene is sought on the simulated clock.
    chatId: 'fixture-cast',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsFolderSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      seekScene('section.agent-chat', 'the Magos herding, the Acolyte typing, the Inquisitor inspecting and the Servitor carrying',
        (stage) => [['magos', 'herd'], ['acolyte', 'type'], ['inquisitor', 'inspect'], ['servitor', 'carry']]
          .every(([role, action]) => actorsOf(stage, role)[0]?.dataset.action === action))
    }
  },
  // The epic Agent tab's one Antics stage behind its tabs, the Magos's chat and the rail.
  'antics-epic': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await chatLoaded()
      await reachAnticsStage('section.eap')
    }
  },
  // A planner folder chat: the Lexmechanic leads its two scouting Servitors.
  'antics-lexmechanic': {
    mount: 'chat',
    chatId: 'fixture-cast',
    chat: { role: 'planner' },
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsLexmechanicSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'lexmechanic servitor servitor')
      seekScene('section.agent-chat', 'the Lexmechanic’s cast in the floor band', () => true)
    }
  },
  // The Magos's cast with the Inquisitor's approval waiting on the person (the docked card names its thread): the
  // Inquisitor waves at the Magos while the Acolyte types.
  'antics-wave': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsCastSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      seekScene('section.agent-chat', 'the Inquisitor waving', (stage) => actorsOf(stage, 'inquisitor')[0]?.dataset.action === 'wave')
    }
  },
  // The Magos's cast once the Acolyte's sub-agent fails (a pushed thread update) while it types: it stumbles where it stood.
  'antics-stumble': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsFolderSnapshot() } },
    reach: async (context) => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      seekScene('section.agent-chat', 'the Acolyte typing', (stage) => actorsOf(stage, 'acolyte')[0]?.dataset.action === 'type')
      context.chatApi.emit({ folder: null, chatId: 'fixture-cast', type: 'item',
        item: castThread(CAST_ACOLYTE, 'Acolyte:DM-1 Add retry banner', castCallsign('Acolyte', 'DM-1'), 'failed') })
      await until(() => $('section.agent-chat > .antics-stage')?.dataset.anticsStates?.split(' ')[1] === 'failed', 'the Acolyte failed')
      seekScene('section.agent-chat', 'the failed Acolyte stumbling', (stage) => actorsOf(stage, 'acolyte')[0]?.dataset.action === 'stumble')
    }
  },
  // DM-1085: the cast's scene with one speech bubble shown over a dooder standing in the floor band, behind the glass,
  // held on a frame where the bubble stays in the open band (DM-1211).
  'antics-bubble': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsBubbleSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      await seekBubble('section.agent-chat', 'a bubble in the open floor band', (reach) => reach <= 0)
      await until(bubbleInOpenBand, 'a speech bubble placed over a dooder in the open floor band')
    }
  },
  // DM-1211: the epic Agent tab's Magos saying a line, held on a frame where its bubble stays in the open floor band,
  // behind the tab strip, the selected chat's panes and the rail like the stage itself.
  'antics-bubble-epic': {
    mount: 'epic',
    seek: true,
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await chatLoaded()
      await settledCast('section.eap', 'magos')
      await seekBubble('section.eap', 'the Magos’s bubble in the open floor band', (reach) => reach <= 0)
      await until(bubbleInOpenBand, 'a speech bubble placed over the Magos in the open floor band')
    }
  },
  // DM-1211: the Magos alone in a folder chat, held on a frame where it stands high enough (on the catwalk or a ladder)
  // that its bubble reaches `UNDER_PANE` px or more up under the transcript pane, whose glass and text paint over its top.
  'antics-bubble-behind-pane': {
    mount: 'chat',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: transcriptSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos')
      await seekBubble('section.agent-chat', 'the Magos’s bubble reaching under the transcript pane', (reach) => reach >= UNDER_PANE)
      await until(() => (bubbleBehindPane()?.overlap ?? 0) >= 8, 'a speech bubble placed partly under the transcript pane')
    }
  },
  // DM-1211: the same on the epic Agent tab: the Magos's bubble reaching up under the selected chat's transcript pane.
  'antics-bubble-behind-pane-epic': {
    mount: 'epic',
    seek: true,
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await chatLoaded()
      await settledCast('section.eap', 'magos')
      await seekBubble('section.eap', 'the Magos’s bubble reaching under the transcript pane', (reach) => reach >= UNDER_PANE)
      await until(() => (bubbleBehindPane()?.overlap ?? 0) >= 8, 'a speech bubble placed partly under the transcript pane')
    }
  },
  // DM-1085: a bubble over the floor band while the composer's model menu is open upward over it: the menu paints above
  // the bubble layer, which sits behind the composer's glass pane (DM-1211). The cast is reached before the menu opens,
  // since the open menu covers some dooders.
  'antics-bubble-menu': {
    mount: 'models',
    chatId: 'fixture-cast',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: { ...anticsBubbleSnapshot(), model: 'anthropic/claude-opus-5-5', thinking: 'high' } }
      context.chatApi.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } }
    },
    reach: async () => {
      await chatLoaded()
      await reachAnticsStage('section.agent-chat')
      await untilCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      await clickWhenPresent(() => $('.model-picker-chip'), 'the model chip')
      await until(() => $('.model-picker-menu [role="group"][aria-label="Effort"]'), 'the open model menu')
      await until(() => menuOverBubble()?.overlap, 'a speech bubble placed under the open model menu')
    }
  },
  // DM-1087: the same folder chat with the Appearance backdrop set to Gradient: the brass and crimson glow, no stage.
  'antics-off': {
    mount: 'chat',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: glassChatSnapshot() }
      context.backdrop = 'gradient'
    },
    reach: async () => {
      await reachChatGlass()
      await until(() => $('section.agent-chat[data-backdrop="gradient"]') && !$('.antics-stage'), 'the Gradient backdrop with no stage')
    }
  },
  // DM-1087: the cast's folder chat with Antics on under emulated reduced motion: one still frame, no animation loop.
  'antics-still': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsCastSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await until(() => {
        const stage = $('section.agent-chat > .antics-stage')
        return stage !== null && stage.dataset.anticsPaused === 'true' && Number(stage.dataset.anticsStep) > 0
          && stage.dataset.anticsActors === String(stage.querySelectorAll('.antics-actor').length)
      }, 'the still Antics scene')
    }
  },
  // DM-1086: the cast's scene with one dooder mid-fling: a press on empty backdrop space within reach of it (found by a
  // scan, never a fixed point), dragged up and away, while presses on the composer and its button beside it pass untouched.
  'antics-poke': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsCastSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await reachAnticsStage('section.agent-chat')
      await untilCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      await flingADooder('section.agent-chat')
    }
  },
  // DM-1176: the floor rests on the composer and the transcript pane ends above the scene's tallest floor prop and
  // dooder, in a folder chat mid-turn (its activity line drawn over the scene) and on the epic Agent tab.
  'antics-floor-anchor': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seek: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsFolderSnapshot() } },
    reach: async () => {
      await chatLoaded()
      await settledCast('section.agent-chat', 'magos acolyte inquisitor servitor')
      seekScene('section.agent-chat', 'the cast on the floor under the transcript pane', () => true)
    }
  },
  'antics-floor-anchor-epic': {
    mount: 'epic',
    seek: true,
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, status: 'busy', items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await chatLoaded()
      await settledCast('section.eap', 'magos')
      seekScene('section.eap', 'the Magos on the floor under the transcript pane', () => true)
    }
  },
  // DM-1176: a pending prompt docks above the composer while the scene runs: the floor moves onto the card's top and
  // the scene carries on (`anchorDock`).
  'antics-floor-anchor-docked': {
    mount: 'chat',
    chatId: 'fixture-cast',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: anticsFolderSnapshot() } },
    reach: async (context) => {
      await chatLoaded()
      await reachAnticsStage('section.agent-chat')
      await dockOnStage('section.agent-chat', () => context.chatApi.emit({ folder: null, chatId: 'fixture-cast', type: 'pending',
        prompt: anticsCastSnapshot().pending }))
    }
  },
  'antics-floor-anchor-docked-epic': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, status: 'busy', items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async (context) => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await chatLoaded()
      await reachAnticsStage('section.eap')
      await dockOnStage('section.eap', () => context.backend.agentChat.emit(relay({ folder: null, chatId: '', type: 'pending',
        prompt: scenarios.approval.snapshot.pending })))
    }
  },
  // DM-1084: the epic Magos's scene with the open repair it escalated: a Techmarine visits and repairs at a cogitator
  // beside the Magos's own horde. The Magos's own turn is over (no activity line), so at 1024 x 768 the transcript keeps
  // 240 px with the floor band open; the collapsed band is covered by the capture checks' and stage's own tests.
  'antics-techmarine-repairing': {
    mount: 'epic',
    seek: true,
    seed: seedTechmarineVisit,
    reach: async () => {
      await reachTechmarineVisit()
      seekScene('section.eap', 'the Techmarine repairing', (stage) => actorsOf(stage, 'techmarine')[0]?.dataset.action === 'repair')
    }
  },
  // The same scene once main reports the repair's fix available (a pushed repairs change) while the Techmarine repairs:
  // done repairing, it salutes the Magos.
  'antics-techmarine-fixed': {
    mount: 'epic',
    seek: true,
    seed: seedTechmarineVisit,
    reach: async (context) => {
      await reachTechmarineVisit()
      seekScene('section.eap', 'the Techmarine repairing', (stage) => actorsOf(stage, 'techmarine')[0]?.dataset.action === 'repair')
      context.fixRepair()
      await until(() => $('section.eap > .antics-stage')?.dataset.anticsStates?.split(' ')[1] === 'fixed', 'the Techmarine visitor fixed')
      seekScene('section.eap', 'the Techmarine saluting', (stage) => actorsOf(stage, 'techmarine')[0]?.dataset.action === 'salute')
    }
  },
  // DM-1114's epic Techmarine tab: the repair chat's own stage, the Techmarine leading while its Acolyte types and its
  // Inquisitor works.
  'antics-techmarine-lead': {
    mount: 'epic',
    seek: true,
    seed: (context) => seedEpicRepair(context, undefined, techmarineCrewSnapshot()),
    reach: async () => {
      await openAgentTab()
      await clickWhenPresent(() => $('.ats-tab[data-role="Techmarine"] [role="tab"]'), 'the Techmarine tab')
      await until(() => $('.ats-tab.is-active[data-role="Techmarine"]'), 'the selected Techmarine tab')
      await chatLoaded()
      await settledCast('section.eap', 'techmarine acolyte inquisitor')
      // The floor stations allowing inspect are cogitator-a and -c, held by the Acolyte and the Techmarine, so the
      // Inquisitor is left the catwalk's cogitator-b (behind the glass); the seek holds a frame with it in the band.
      seekScene('section.eap', 'the Acolyte typing with the Techmarine and the Inquisitor in the band', (stage) =>
        actorsOf(stage, 'acolyte')[0]?.dataset.action === 'type')
    }
  },
  // The tab strip's Stop dialog over the epic Agent tab: modal over the whole page, the run bar under its backdrop.
  'epic-agent-dialog': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await chatLoaded()
      await reachAnticsStage('section.eap')
      await clickWhenPresent(() => buttonNamed('Stop Lexmechanic'), 'the Lexmechanic tab’s ✕')
      await until(() => $('.dialog-backdrop [role="dialog"]'), 'the Stop dialog')
    }
  },
  // The folder chat over its own backdrop: frosted header, open Agents rail and transcript pane.
  'agent-glass': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: glassChatSnapshot() } },
    reach: reachChatGlass
  },
  // The same folder chat captured with reduced transparency emulated: every pane is a solid panel.
  'agent-glass-solid': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: glassChatSnapshot() } },
    reach: reachChatGlass
  },
  // The epic Agent tab, Magos tab selected and rail open, over the stage's one backdrop with a docked approval card.
  'epic-agent-glass': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, namedApproval())
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await until(() => $('aside.rr.glass[data-collapsed="false"]') && $('.agent-prompt.glass[role="alertdialog"]'), 'the open glass rail and docked approval card')
      await floorSettled('section.eap')
    }
  },
  'question-multi': {
    mount: 'epic',
    seed: (context) => snapshot(context, multiQuestion()),
    reach: async () => {
      await openAgentTab()
      const card = await until(() => $('.agent-prompt-multi'), 'the docked multi-select question')
      for (const label of ['Lint', 'Unit tests']) {
        click(await until(() => [...card.querySelectorAll('label.agent-prompt-check')]
          .find((row) => text(row.querySelector('.agent-prompt-check-label')) === label)?.querySelector('input') ?? null, `the ${label} checkbox`))
      }
      await until(() => text($('.agent-prompt-count')) === '2 selected', '2 selected')
      // The floor band re-measures once the card docks (DM-1064's transcript height is read beside the settled card).
      await floorSettled('section.eap')
    }
  },
  'question-form': {
    mount: 'epic',
    seed: (context) => snapshot(context, formQuestion()),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-prompt-form-card .agent-prompt-form'), 'the docked form of three questions')
      await until(() => text($('.agent-prompt-form-card .agent-prompt-count')) === '3 of 3 answered', '3 of 3 answered')
      await floorSettled('section.eap')
    }
  },
  'question-checklist-long': {
    mount: 'epic',
    seed: (context) => snapshot(context, longChecklistQuestion()),
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-prompt-multi ul.agent-prompt-checklist'), 'the docked checklist of nine options')
      await until(() => text($('.agent-prompt-count')) === '0 selected', '0 selected')
    }
  },
  'question-radio-list': {
    mount: 'epic',
    seed: (context) => snapshot(context, radioListQuestion()),
    reach: async () => {
      await openAgentTab()
      await until(() => document.querySelectorAll('.agent-prompt-form-card ul.agent-prompt-checklist').length === 3, 'the docked form of two radio lists and a checklist')
      // Typing the Other answer picks Other, so every question is answered.
      const box = await until(() => $('.agent-prompt-form-card textarea[aria-label="Other answer"]') as HTMLTextAreaElement | null, 'the Other answer box')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'The captures and the e2e verdicts together')
      box.dispatchEvent(new Event('input', { bubbles: true }))
      await until(() => text($('.agent-prompt-form-card .agent-prompt-count')) === '3 of 3 answered', '3 of 3 answered')
    }
  },
  'question-single': {
    mount: 'epic',
    seed: (context) => snapshot(context, singleQuestion()),
    reach: async () => {
      await openAgentTab()
      click(await until(() => $('.agent-prompt-single input[type="radio"]'), 'the docked radio list'))
      await until(() => ($('.agent-prompt-single button[type="submit"]') as HTMLButtonElement | null)?.disabled === false, 'an enabled Submit')
    }
  },
  // DM-1213: OMP 19.4's recorded planning form docked in the run's Magos as a Skitarii chat, its defaults answering all
  // six questions.
  'question-html-form': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, htmlFormQuestion())
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }]
      context.agents = [agentView({ kind: 'omp' })]
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.agent-prompt-form-card .agent-prompt-form'), 'the docked planning form')
      await until(() => text($('.agent-prompt-form-card .agent-prompt-count')) === '6 of 6 answered', '6 of 6 answered')
      await floorSettled('section.eap')
    }
  },
  // DM-1213: a form main cannot show, in the same Skitarii chat, Decline chosen.
  'question-form-decline': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, declinedFormQuestion())
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }]
      context.agents = [agentView({ kind: 'omp' })]
    },
    reach: async () => {
      await openAgentTab()
      click(await until(() => $('.agent-prompt-single input[type="radio"]'), 'the docked Decline option'))
      await until(() => ($('.agent-prompt-single button[type="submit"]') as HTMLButtonElement | null)?.disabled === false, 'an enabled Submit')
    }
  },
  'agent-magos-decided': {
    mount: 'epic',
    seed: (context) => snapshot(context, magosDecided()),
    reach: async () => {
      await openAgentTab()
      // The idle chat folds the ended turn: the record shows once its work is opened.
      await clickWhenPresent(() => $('.chat-work-toggle'), 'the turn’s Worked for row')
      await until(() => /Denied by the Magos/.test(text($('.chat-approval-card')) ?? ''), 'the Magos decision record')
    }
  },
  'summoned-agent-tree': {
    mount: 'epic',
    seed: seedSummoned,
    reach: async () => {
      await openAgentTab()
      await until(() => treeItem('Acolyte:DM-9') && $('.at-host'), 'the summoned Acolyte:DM-9 node with its host label')
      await until(() => $('.agent-prompt[role="alertdialog"]'), 'the child’s approval docked in the parent view')
      await until(() => buttonNamed('Acolyte:DM-9 needs you'), 'the summoned node’s needs-you dot')
    }
  },
  'summoned-agent-open': {
    mount: 'epic',
    seed: seedSummoned,
    reach: async () => {
      await openAgentTab()
      await selectNode('Acolyte:DM-9')
      await until(() => $('section.agent-chat[aria-label="Acolyte:DM-9 chat"] form.chat-composer'), 'the summoned agent’s own chat with its composer')
      await until(() => $('.agent-prompt[role="alertdialog"]'), 'the child chat’s own approval card')
    }
  },
  'agent-needs-you': {
    mount: 'epic',
    // The planner chat is not watched (no transcript, so no subagent rows): its subagent's prompt badges its own row.
    // The Magos's main-thread prompt is queued behind the shown head, so it waits on no one yet and badges nothing;
    // its pending browser site (DM-897) is always shown and badges the Magos's own row.
    seed: (context) => {
      snapshot(context, treeSnapshot())
      context.chats.push(PLANNER)
      context.backend.agentChat.attentionResult = {
        ok: true, data: [
          attention('th-look', 'off', 'Run the glob?'), attention('th-review', 'escalated', 'Read src/lint.ts?'),
          { ...attention('th-plan-look', 'off', 'Read the plan?'), chatId: PLANNER.id, callsign: null },
          { ...attention('th-look', 'off', 'Run the build?'), promptId: 'p-queued', threadId: null, callsign: null, shown: false },
          { ...attention('th-look', 'off', 'https://docs.example'), kind: 'site', promptId: 'site-1', threadId: null, callsign: null }
        ]
      }
    },
    reach: async () => {
      await openAgentTab()
      await until(() => buttonNamed('Servitor-1 needs you'), 'the worker’s needs-you dot')
      await until(() => buttonNamed('Lexmechanic needs you'), 'the unwatched planner’s needs-you dot')
      await clickWhenPresent(() => buttonNamed('Collapse Acolyte:DM-2'), 'Collapse Acolyte:DM-2')
      await until(() => buttonNamed('Acolyte:DM-2 needs you'), 'the collapsed parent’s dot')
      await until(() => buttonNamed('Magos needs you'), 'the Magos’s browser site dot')
    }
  },
  // Ten GUI chats: the run's Magos and nine planners, each named apart, with the second planner selected.
  'agent-planners': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      for (let index = 1; index <= 9; index++) {
        context.chats.push(chatRecord({
          id: `chat_plan_${index}`, folder: FOLDER.path, role: 'planner', epicId: 'ep_1', surface: 'gui', title: 'Planner',
          createdAt: `2026-02-0${index}T10:00:00.000Z`
        }))
      }
    },
    reach: async () => {
      await openAgentTab()
      await selectNode('Lexmechanic-2')
      await until(() => treeItem('Lexmechanic-2')?.getAttribute('aria-selected') === 'true' && treeItem('Lexmechanic-9'), 'the selected Lexmechanic-2')
      await chatLoaded()
    }
  },
  // The run's Magos selected beside a live Skitarii Lexmechanic with two messages the person has not seen.
  'epic-agent-tabs': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation })
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
      context.chatMail.put({ folder: FOLDER.path, chatId: PLANNER.id, unseenCount: 2, retainedCount: 2 })
      context.epicMail = true
    },
    reach: async () => {
      await openAgentTab()
      await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
      await until(() => $('.ats-tab .ats-unread'), 'the Lexmechanic tab’s unread dot')
      await chatLoaded()
    }
  },
  // The Techmarine (the tooling repair chat) beside the run's Magos: its sidebar row, header chip, tree root, tab and the
  // approval it docks, each naming it from its record.
  'techmarine-chip': {
    mount: 'techmarine',
    seed: (context) => {
      snapshot(context, techmarineApproval())
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, TECHMARINE]
      context.agents = [agentView({ kind: 'omp' })]
    },
    reach: async () => {
      await openAgentTab()
      await selectNode('Techmarine')
      await until(() => $('.ats-tab.is-active[data-role="Techmarine"] .ats-icon svg.role-art'), 'the selected Techmarine tab with its icon')
      await until(() => text($('.agent-prompt h3'))?.startsWith('Techmarine wants to run') === true, 'the Techmarine’s docked approval card')
      await until(() => $('.chat-row-role svg.role-art') && $('.chat-chip[data-role="Techmarine"] svg.role-art'), 'the sidebar icon and header chip')
    }
  },
  // DM-1111: the Techmarine as a GUI chat, selected on the Agent stage with its kickoff and a caller's recovery message as
  // user turns; its folder chat header (a terminal repair chat's) offers the GUI switch.
  'techmarine-gui': {
    mount: 'techmarine',
    seed: (context) => {
      snapshot(context, techmarineConversation())
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }, TECHMARINE]
      context.agents = [agentView({ kind: 'omp' })]
      context.techmarineSwitch = true
    },
    reach: async () => {
      await openAgentTab()
      await selectNode('Techmarine')
      await until(() => $('.ats-tab.is-active[data-role="Techmarine"]'), 'the selected Techmarine tab')
      await until(() => document.querySelectorAll('.preview-techmarine-main .chat-msg-user').length === 2 ? true : null, 'the Techmarine’s two user turns')
      await until(() => buttonNamed('GUI', $('.chat-header') ?? document.createElement('div')), 'the header’s GUI switch')
    }
  },
  // DM-1114: the epic Magos's open repair as a full Techmarine tab right after the Magos, its chat read from the Dark
  // Mechanicus source folder (transcript, composer, unread mail), named for the card it repairs.
  'epic-techmarine-tab': {
    mount: 'epic',
    seed: seedEpicRepair,
    reach: async () => {
      await openAgentTab()
      await clickWhenPresent(() => $('.ats-tab[data-role="Techmarine"] [role="tab"]'), 'the Techmarine tab')
      await until(() => $('.ats-tab.is-active[data-role="Techmarine"] .ats-icon svg.role-art'), 'the selected Techmarine tab with its icon')
      await until(() => $(`.eap-centre section.agent-chat[aria-label="${REPAIR_TAB} chat"] #agent-message-${SOURCE_TECHMARINE.id}`),
        'the Techmarine’s composer')
      await until(() => document.querySelectorAll('.eap-centre .chat-msg-user').length === 2 ? true : null, 'the Techmarine’s two user turns')
    }
  }
}

/** The Dark Mechanicus source folder the epic Magos's repair chat lives in, and that chat. */
const SOURCE_FOLDER = '/home/u/code/dark-mechanicus-source'
const SOURCE_TECHMARINE = { ...TECHMARINE, id: 'chat_source_techmarine', folder: SOURCE_FOLDER, epicId: undefined }
const REPAIR_TAB = 'Techmarine · DM-77'

/**
 * The epic folder's one open repair, escalated by the run's Magos; its chat is listed in the source folder, its card
 * reads as DM-77, and the source folder's mail holds the Techmarine's unseen messages. `magos` is the Magos's transcript
 * and `techmarine` the repair chat's. `context.fixRepair` reports the repair's fix available, as main pushes it.
 */
function seedEpicRepair(context: Seeded, magos: AgentChatSnapshot = { ...scenarios.empty.snapshot, items: conversation },
  techmarine: AgentChatSnapshot = techmarineConversation()): void {
  const transcripts: Record<string, AgentChatSnapshot> = {
    [ORCHESTRATOR.id]: magos,
    [SOURCE_TECHMARINE.id]: techmarine
  }
  const api = context.backend.agentChat
  const read = api.snapshot.bind(api)
  api.snapshot = (request) => {
    api.snapshotResult = { ok: true, data: transcripts[request.chatId] ?? scenarios.empty.snapshot }
    return read(request)
  }
  context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }]
  context.agents = [agentView({ kind: 'omp' })]
  ;(context.backend.chats as FakeChats).chats.push(SOURCE_TECHMARINE)
  context.backend.handlers.getKanbanCard = () => ({ key: 'DM-77' })
  let available: { version: string } | null = null
  const listeners = new Set<(event: RecoveryEvent) => void>()
  context.backend.recovery = {
    openRepairs: ({ folder: asked }) => Promise.resolve({ ok: true, data: asked !== FOLDER.path ? [] : [{
      incidentId: 'ti_fixture', callerChatId: ORCHESTRATOR.id, callerBinding: { role: 'orchestrator', runId: RUN.id, epicId: 'ep_1' },
      cardId: 'kc_fixture', cardTitle: 'Techmarine repair: get_ticket', command: 'get_ticket',
      repair: { folder: SOURCE_FOLDER, chatId: SOURCE_TECHMARINE.id }, startup: 'running', available
    }] }),
    onEvent: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }
  }
  context.fixRepair = () => {
    available = { version: '0.99.0' }
    // The Techmarine tab reads the app's version once a fix is available; the preview runs at that version.
    window.appInfo = { getVersion: () => Promise.resolve('0.99.0') }
    for (const listener of listeners) listener({ type: 'repairs_changed', folder: FOLDER.path })
  }
  context.chatMail.put({ folder: SOURCE_FOLDER, chatId: SOURCE_TECHMARINE.id, unseenCount: 1, retainedCount: 1 })
  context.epicMail = true
}

/**
 * The epic Magos's chat at work (the Inquisitor's approval waiting in the folder's needs-you list) with the open repair it
 * escalated, so a Techmarine visits its scene.
 */
function seedTechmarineVisit(context: Seeded): void {
  seedEpicRepair(context, { ...anticsCastSnapshot(), status: 'idle', pending: null })
  context.backend.agentChat.attentionResult = { ok: true, data: [{ chatId: ORCHESTRATOR.id, promptId: 'p-cast', kind: 'approval',
    threadId: CAST_INQUISITOR, callsign: castCallsign('Inquisitor', 'DM-1'), arbitration: 'off', title: 'Read the diff?', shown: true }] }
}

/** The Magos's tab of the epic Agent tab, its stage casting the Magos's horde and the visiting Techmarine (frames parked). */
async function reachTechmarineVisit(): Promise<void> {
  await openAgentTab()
  await until(() => $('.ats-tab.is-active [aria-label="Magos"]'), 'the selected Magos tab')
  await chatLoaded()
  await settledCast('section.eap', 'magos techmarine acolyte inquisitor servitor')
}

async function reachGraph(): Promise<void> {
  await until(() => $('[aria-label="Plan graph"] .react-flow__node'), 'the plan graph')
}

/**
 * The epic rail as it stood with its Agents tab selected, measured just before a Browser state clicks the Browser tab,
 * so the capture can show the Browser tab widens it; null outside the Browser states.
 */
let agentsRail: { tab: string | null; width: number } | null = null

/**
 * The epic rail's Browser tab over `FakeBrowser` seeded from `browserScenario.ts`, reached by real clicks: the Agent
 * view, then the rail's Browser tab. The native view does not exist here, so the content area shows only its own box.
 */
function browserState(scenario: BrowserScenarioName, after?: () => Promise<void>): StateDef {
  return {
    mount: 'epic',
    seed: (context) => { context.backend.browser.current = browserScenarios[scenario] },
    reach: async () => {
      await openAgentTab()
      const rail = await until(() => $('aside[aria-label="Epic agents"][data-collapsed="false"]'), 'the expanded Epic agents rail')
      agentsRail = { tab: text($('[role="tab"][aria-selected="true"]', rail)), width: rail.getBoundingClientRect().width }
      await clickWhenPresent(() => $('aside[aria-label="Epic agents"] :is([role="tab"], .rr-strip-tab)[aria-label="Browser"]'),
        'the rail’s Browser tab')
      await until(() => { const badge = text($('.bp [aria-label="Browser owner"]')); return badge !== null && badge !== 'Loading…' },
        'the Browser panel’s ownership badge')
      await after?.()
    }
  }
}

/**
 * The Browser tab's states: no tab with agents off, an Acolyte driving, the person in control, stopped, a private tab,
 * a site card per asker (agent, page, person) docked in the chat beside the panel, the open Sites popover, and the
 * camera's capture popover for a GUI chat and for a terminal one.
 */
const browserStates: Record<string, StateDef> = {
  'browser-empty': browserState('browser-empty'),
  'browser-agent': browserState('browser-agent'),
  'browser-person': browserState('browser-person'),
  'browser-stopped': browserState('browser-stopped'),
  // The private tab is open over the agent tab, and Private tab's inline address field holds the next address.
  'browser-private': browserState('browser-private', async () => {
    await clickWhenPresent(() => buttonNamed('Private tab', $('.bp') ?? document), 'the Private tab button')
    const field = await until(() => $('.bp input[aria-label="Private tab address"]') as HTMLInputElement | null, 'the private tab address field')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, 'https://accounts.example.com/login')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    await until(() => field.value === 'https://accounts.example.com/login', 'the typed private address')
  }),
  'browser-origin': browserState('browser-origin', siteCard),
  'browser-origin-page': browserState('browser-origin-page', siteCard),
  'browser-origin-person': browserState('browser-origin-person', siteCard),
  // The folder's three always-allowed sites, listed in the open Sites popover with the page area hidden behind it.
  'browser-sites': {
    ...browserState('browser-agent', async () => {
      await clickWhenPresent(() => buttonNamed('Sites', $('.bp') ?? document), 'the Sites button')
      await until(() => $('.bp-sites-popover .bp-sites-row'), 'the Sites popover’s rows')
    }),
    seed: (context) => {
      context.backend.browser.current = browserScenarios['browser-agent']
      context.backend.browser.siteList = [...browserSites]
    }
  },
  // The Magos runs in a terminal, so it has no chat column: its site card docks in the Browser panel above the page.
  'browser-origin-terminal': {
    ...browserState('browser-origin', async () => { await until(() => $('.bp .origin-prompt h3'), 'the Browser panel’s site card') }),
    seed: (context) => {
      context.chats = context.chats.map((chat) => chat.id === ORCHESTRATOR.id ? { ...chat, surface: 'terminal' } : chat)
      context.backend.browser.current = browserScenarios['browser-origin']
    }
  },
  // The camera's capture of the agent tab in its popover over the hidden page area: Add to message for the Magos's
  // composer, and Attach as evidence to the epic (the badge's DM-442 is not one of the plan's tickets).
  'browser-camera': browserState('browser-agent', capture),
  // The Magos runs in a terminal, whose view has no composer: Add to message is off and says why.
  'browser-camera-terminal': {
    ...browserState('browser-agent', capture),
    seed: (context) => {
      context.chats = context.chats.map((chat) => chat.id === ORCHESTRATOR.id ? { ...chat, surface: 'terminal' } : chat)
      context.backend.browser.current = browserScenarios['browser-agent']
    }
  }
}

/** The chat's site card for the seeded pending origin, docked above the composer. */
async function siteCard(): Promise<void> {
  await until(() => $('section.agent-chat .origin-prompt h3'), 'the chat’s site card')
}

/** Captures the agent tab with the toolbar's camera, real clicks only, and waits for the popover's loaded thumbnail. */
async function capture(): Promise<void> {
  await clickWhenPresent(() => buttonNamed('Capture the agent tab', $('.bp') ?? document), 'the camera button')
  await until(() => {
    const thumb = $('.bp-camera-popover img.bp-camera-thumb')
    return thumb instanceof HTMLImageElement && thumb.complete && thumb.naturalWidth > 0
  }, 'the capture popover’s thumbnail')
}

/** The delivery seeds: a plan whose Sprint 1 declares delivery to main, as a draft, a held run and a checkpoint. */
const deliveryStates: Record<string, StateDef> = {
  'delivery-editor': {
    mount: 'epic',
    seed: (context) => { context.backend = new FakeBackend(deliveryScenario('draft')) },
    reach: async () => {
      await clickWhenPresent(() => buttonNamed('View draft'), 'View draft')
      await clickWhenPresent(() => [...document.querySelectorAll<HTMLElement>('[aria-label="Plan graph"] .pg-card')]
        .find((card) => text($('.pg-card-title', card)) === 'Sprint 1 acceptance') ?? null, 'the Sprint 1 acceptance node in the draft graph')
      const section = await until(() => $('[aria-label="Edit ticket DM-199"] section[aria-label="Sprint delivery"]'), 'the acceptance node’s Sprint delivery section')
      section.scrollIntoView({ block: 'center' })
    }
  },
  'delivery-pending': {
    mount: 'epic',
    seed: (context) => { context.backend = new FakeBackend(deliveryScenario('run')) },
    reach: async () => {
      await reachGraph()
      await until(() => $('[aria-label="Run"] [role="group"][aria-label="Sprint delivery"] li.is-failed'), 'the run bar’s Sprint delivery line')
    }
  },
  'delivery-checkpoint': {
    mount: 'epic',
    seed: (context) => { context.backend = new FakeBackend(deliveryScenario('checkpoint')) },
    reach: async () => {
      await clickWhenPresent(() => buttonNamed('Sprint report', $('[aria-label="Run"]') ?? document), 'the run bar’s Sprint report button')
      await until(() => $('[aria-label="Delivery on approval"]'), 'the checkpoint gate’s Delivery on approval note')
      const previous = await until(() => $('section[aria-label="Previous sprint delivery"]:has(li.is-failed)'), 'the report’s Previous sprint delivery checks')
      previous.scrollIntoView({ block: 'nearest' })
    }
  }
}

/** DM-1163: the controls' buttons before the push, captured once the screen shows them unlocked. */
let unlockedButtons: { name: string | null; disabled: boolean }[] | null = null

/**
 * Reaches `base`, notes its controls unlocked, then pushes desktop control on as main does: a chat of this window active
 * (`owner`), or another Dark Mechanicus window holding it (`elsewhere`); resolves once the lock note shows.
 */
function desktopLocked(base: StateDef, ready: () => Element | null, by: 'owner' | 'elsewhere' = 'owner'): StateDef {
  return {
    ...base,
    reach: async (context) => {
      await base.reach(context)
      const controls = await until(ready, 'the human-only controls')
      unlockedButtons = [...(controls.parentElement ?? controls).querySelectorAll<HTMLButtonElement>('button')]
        .map((button) => ({ name: text(button), disabled: button.disabled }))
      const api = window.dm.agentChat as FakeAgentChat
      if (by === 'owner') api.emit({ folder: FOLDER.path, chatId: 'chat_desktop_owner', type: 'desktop_control', phase: 'active' })
      else api.emit({ type: 'desktop_control_elsewhere', held: true })
      const note = await until(() => $('.desktop-lock-note'), 'the desktop lock note')
      note.scrollIntoView({ block: 'nearest' })
    }
  }
}

const REVIEW_CARD = cardView({
  id: 'kc_review', key: 'DM-7', title: 'Sign in with SSO', lane: 'ready_for_review', openAttempt: { number: 1, state: 'submitted' },
  body: 'Let a person sign in with the company SSO.',
  acceptanceCriteria: [{ id: 'c1', text: 'Logs in with SSO' }, { id: 'c2', text: 'Shows an error when SSO is down' }]
})

/** The folder's Kanban board over a fake board, its Ready for review card's panel open. */
function kanbanPage(): JSX.Element {
  const dm = new FakeDm()
  const board = new FakeBoard(dm)
  const { id, key, title, lane, priority, updatedAt, playPending, openAttempt, kickBackCount, summary } = REVIEW_CARD
  board.open.push(cardSummary({ id, key, title, lane, priority, updatedAt, playPending, openAttempt, kickBackCount, summary }))
  dm.handlers.getKanbanCard = () => REVIEW_CARD
  dm.handlers.listKanbanMessages = () => []
  window.dm = dm
  return <div className="preview-epic-agent">
    <KanbanBoard folder={FOLDER} refreshToken={0} host={fakeOrchestration({ chats: [], agents: [], statuses: {} })} selectedCardId={REVIEW_CARD.id}
      onCloseCard={() => undefined} />
  </div>
}

/**
 * DM-1163: every human-only control locked with its note while desktop control is on: the checkpoint gate's Approve and
 * retries, a Ready for review card's Approve and Kick back, and a site card's Allow (Deny stays), the last also for an
 * owner in another window.
 */
const desktopLockStates: Record<string, StateDef> = {
  // Every gate met, so Approve is enabled until the push locks it.
  'desktop-locked-checkpoint': desktopLocked({
    mount: 'epic',
    seed: (context) => {
      context.backend = new FakeBackend(scenario({
        saved: savedPlan(), run: runView({ state: 'awaiting_checkpoint' }),
        checkpoint: checkpointView({ gatesMet: true, conditions: [condition('report_submitted', true), condition('approval', false)] })
      }))
    },
    reach: async () => {
      await clickWhenPresent(() => buttonNamed('Sprint report', $('[aria-label="Run"]') ?? document), 'the run bar’s Sprint report button')
      await until(() => $('.cp-gate-actions button'), 'the checkpoint gate’s actions')
    }
  }, () => $('.cp-gate-actions button')),
  'desktop-locked-kanban': desktopLocked({
    mount: 'kanban',
    reach: async () => { await until(() => buttonNamed('Approve'), 'the Ready for review card’s Approve') }
  }, () => buttonNamed('Approve')),
  'desktop-locked-origin': desktopLocked(browserStates['browser-origin'], () => $('.origin-prompt .agent-prompt-options button')),
  'desktop-locked-elsewhere': desktopLocked(browserStates['browser-origin'], () => $('.origin-prompt .agent-prompt-options button'), 'elsewhere')
}

/** The lock notes on screen and the buttons beside each (its parent's), before and after the push (DM-1163). */
function desktopLockObservations(): Record<string, unknown> | null {
  if (unlockedButtons === null) return null
  const notes = [...document.querySelectorAll<HTMLElement>('.desktop-lock-note')]
  return {
    notes: notes.map(text),
    before: unlockedButtons,
    after: notes.flatMap((note) => [...(note.parentElement?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
      .map((button) => ({ name: text(button), disabled: button.disabled })))
  }
}

const STATES: Record<string, StateDef> = {
  graph: { mount: 'epic', reach: reachGraph },
  'header-long': {
    mount: 'epic',
    seed: (context) => {
      context.folder = { ...FOLDER, name: `a-very-long-repository-folder-name-${'that-cannot-fit-beside-the-view-group-'.repeat(3)}at-any-width` }
      context.backend = new FakeBackend(scenario({
        saved: planWithTreeTickets(), run: RUN,
        epic: epicDetail({ title: 'An epic title long enough to need truncating beside the View group and plan actions at 1024 px' })
      }))
    },
    reach: reachGraph
  },
  ...agentStates,
  'chat-watch-only': {
    mount: 'models',
    chat: { role: 'worker' },
    watchOnly: true,
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios.approval.snapshot } },
    reach: async () => { await until(() => $('.agent-chat-watch-only') && $('.agent-prompt-readonly'), 'the Watch only badge and the read-only prompt') }
  },
  'chat-rail': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios.tree.snapshot } },
    reach: async () => {
      await clickWhenPresent(() => $('.agent-chat-agents'), 'the Agents button')
      await selectNode('Inquisitor:DM-2')
      await until(() => treeItem('Inquisitor:DM-2')?.getAttribute('aria-selected') === 'true', 'the selected Inquisitor:DM-2 node')
    }
  },
  'chat-rail-collapsed': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios.tree.snapshot } },
    reach: async () => {
      await clickWhenPresent(() => $('.agent-chat-agents'), 'the Agents button')
      await clickWhenPresent(() => buttonNamed('Collapse Chat agents'), 'Collapse Chat agents')
      await until(() => $('aside[aria-label="Chat agents"]') === null && $('.agent-chat-agents')?.getAttribute('aria-pressed') === 'false',
        'the rail closed by its chevron and the Agents toggle released')
    }
  },
  'chat-rail-legacy': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios.legacy.snapshot } },
    reach: async () => {
      await clickWhenPresent(() => $('.agent-chat-agents'), 'the Agents button')
      await until(() => treeItem('Servitor-1') && treeItem('Servitor-2'), 'both Servitors in the agent tree')
      await selectNode('Servitor-2')
      await until(() => $('[aria-label="Thread: Servitor-2"]') && $('[aria-label="Thread: Servitor-1"]'), 'both Servitor thread blocks in the transcript')
    }
  },
  'agent-composer': {
    mount: 'composer',
    seed: (context) => {
      const turn: AgentChatSnapshot = { items: conversation, status: 'idle', pending: null, queued: 2, surface: 'gui', todos: [] }
      context.chatApi.snapshotResult = { ok: true, data: turn }
      context.busyChatApi.snapshotResult = { ok: true, data: { ...turn, status: 'busy' } }
    },
    reach: async () => {
      const idle = await until(() => $('[aria-label="Idle Magos"] textarea:not(:disabled)') as HTMLTextAreaElement | null, 'the idle composer')
      // React reads the native value setter's input event exactly as it reads typing.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(idle, 'Run the targeted tests\nthen report the failures')
      idle.dispatchEvent(new Event('input', { bubbles: true }))
      await until(() => buttonNamed('Send', $('[aria-label="Idle Magos"]')!)?.disabled === false
        && buttonNamed('Stop', $('[aria-label="Busy Magos"]')!), 'an enabled Send beside the idle draft and Stop on the busy chat')
    }
  },
  'chat-images': {
    mount: 'chat',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: scenarios.images.snapshot }
      context.chatApi.stagedImages = [...(scenarios.images.staged ?? [])]
    },
    reach: async () => {
      const input = await until(() => $('form.chat-composer textarea:not(:disabled)') as HTMLTextAreaElement | null, 'the composer')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, 'Why does the composer wrap in these?')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const shots = await Promise.all(['#d69b4a', '#b51a1f', '#4a8fd6', '#5aa469', '#888888'].map(screenshot))
      pasteFiles(input, shots.slice(0, 4))
      const loaded = (): boolean => [...document.querySelectorAll<HTMLImageElement>('.chat-image-chip > img')]
        .filter((image) => image.complete && image.naturalWidth > 0).length === 4
      await until(() => loaded() && buttonNamed('Send')?.disabled === false, 'four loaded image chips and an enabled Send')
      // A fifth image is refused inline, without staging.
      pasteFiles(input, shots.slice(4))
      await until(() => $('.chat-composer [role="alert"]'), 'the fifth image refused inline')
    }
  },
  // A Skitarii chat on Opus 5.5 · High over the Windows host's catalog, its model chip's menu open upward.
  'model-picker': {
    mount: 'models',
    seed: (context) => {
      context.chatApi.snapshotResult = {
        ok: true, data: { items: conversation, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [], model: 'anthropic/claude-opus-5-5', thinking: 'high' }
      }
      context.chatApi.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } }
    },
    reach: async () => {
      await until(() => $('.model-picker-label')?.textContent === 'Opus 5.5 · High' ? $('.model-picker-label') : null, 'the chip reading Opus 5.5 · High')
      await clickWhenPresent(() => $('.model-picker-chip') as HTMLButtonElement | null, 'the model chip')
      await until(() => $('.model-picker-menu [role="group"][aria-label="Codex"]') && $('.model-picker-menu [role="group"][aria-label="Effort"]'),
        'the open menu with the Codex group and the Effort control')
    }
  },
  // DM-1100: a Codex chat on GPT-6.2-Astra · Low over the `models` golden's `model/list`, its chip's flat menu open upward
  // (no More models, the default model marked, Low through Max: `ultra` has no thinking level).
  'codex-model-picker': {
    mount: 'codexModels',
    seed: (context) => {
      context.chatApi.snapshotResult = {
        ok: true, data: { items: conversation, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [], model: 'gpt-6.2-astra', thinking: 'low' }
      }
      context.chatApi.modelsResult = { ok: true, data: { current: codexCatalog } }
    },
    reach: async () => {
      await until(() => $('.model-picker-label')?.textContent === 'GPT-6.2-Astra · Low' ? $('.model-picker-label') : null, 'the chip reading GPT-6.2-Astra · Low')
      await clickWhenPresent(() => $('.model-picker-chip') as HTMLButtonElement | null, 'the model chip')
      await until(() => $('.model-picker-menu [role="group"][aria-label="Codex"]') && $('.model-picker-menu [role="group"][aria-label="Effort"]'),
        'the open flat Codex menu and the Effort control')
    }
  },
  // DM-1100: the same Codex chat after choosing GPT-6.1 Terra at High: the chip reads the new model and effort.
  'codex-model-chosen': {
    mount: 'codexModels',
    seed: (context) => {
      context.chatApi.snapshotResult = {
        ok: true, data: { items: conversation, status: 'idle', pending: null, queued: 0, surface: 'gui', todos: [], model: 'gpt-6.2-astra', thinking: 'low' }
      }
      context.chatApi.modelsResult = { ok: true, data: { current: codexCatalog } }
    },
    reach: async () => {
      await until(() => $('.model-picker-label')?.textContent === 'GPT-6.2-Astra · Low' ? $('.model-picker-label') : null, 'the chip reading GPT-6.2-Astra · Low')
      await clickWhenPresent(() => $('.model-picker-chip') as HTMLButtonElement | null, 'the model chip')
      await clickWhenPresent(() => [...document.querySelectorAll<HTMLElement>('.model-picker-item')]
        .find((item) => $('.model-picker-name', item)?.textContent === 'GPT-6.1 Terra') ?? null, 'GPT-6.1 Terra')
      await clickWhenPresent(() => [...document.querySelectorAll<HTMLElement>('.model-picker-segment')].find((item) => item.textContent === 'High') ?? null, 'High')
      // The chip reads the pending choice while the switch runs: wait for it to settle before reopening.
      await until(() => $('.model-picker-label')?.textContent === 'GPT-6.1 Terra · High' && $('.model-picker-chip')?.getAttribute('aria-busy') === 'false'
        ? $('.model-picker-label') : null, 'the chip reading GPT-6.1 Terra · High once switched')
      // Reopened: the menu now checks the switched model at its effort.
      await clickWhenPresent(() => $('.model-picker-chip') as HTMLButtonElement | null, 'the model chip again')
      await until(() => $('.model-picker-menu [role="group"][aria-label="Effort"] [aria-checked="true"]')?.textContent === 'High'
        ? $('.model-picker-menu') : null, 'the reopened menu with High checked')
    }
  },
  // DM-1103: a Codex chat's turn: its completed `shell` card, then the final answer streaming in as deltas.
  'codex-transcript': {
    mount: 'codexModels',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: codexTranscript() }
      context.chatApi.modelsResult = { ok: true, data: { current: codexCatalog } }
    },
    reach: async (context) => {
      await until(() => $('.agent-chat li.chat-tool[aria-label="Tool call: shell"]'), 'the completed shell card')
      for (const chunk of [CODEX_STREAM.slice(0, 48), CODEX_STREAM.slice(48)]) {
        context.chatApi.emit({ folder: null, chatId: 'fixture-chat', type: 'delta', itemId: 'codex-final', kind: 'text', text: chunk })
      }
      await until(() => text($('.agent-chat-stream'))?.includes('AgentChat.test.tsx') ? $('.agent-chat-stream') : null, 'the streamed reply')
    }
  },
  // DM-1103: the command approval Codex asks for, docked above the composer with Allow, Allow for this chat and Deny.
  'codex-approval': {
    mount: 'codexModels',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: codexApproval() }
      context.chatApi.modelsResult = { ok: true, data: { current: codexCatalog } }
    },
    reach: async () => {
      await until(() => $('.agent-chat li.chat-tool[aria-label="Tool call: shell"]'), 'the running shell card')
      await until(() => $('.agent-prompt[role="alertdialog"]'), 'the docked command approval')
    }
  },
  // DM-1103: Codex's three questions as one docked form, each answered by a real click, so the one Submit is enabled.
  'codex-question': {
    mount: 'codexModels',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: codexQuestion() }
      context.chatApi.modelsResult = { ok: true, data: { current: codexCatalog } }
    },
    reach: async () => {
      const form = await until(() => $('.agent-prompt-form-card .agent-prompt-form'), 'the docked form of three Codex questions')
      for (const field of form.querySelectorAll<HTMLElement>('fieldset.agent-prompt-field')) {
        click(await until(() => field.querySelector<HTMLInputElement>('input[type="radio"]'), `the first answer to ${text(field.querySelector('legend'))}`))
      }
      await until(() => text($('.agent-prompt-form-card .agent-prompt-count')) === '3 of 3 answered', '3 of 3 answered')
    }
  },
  // The run's Magos as an Antigravity chat in the epic Agent tab (DM-1224): Gemini Neon · High and the Auto mode chip in the
  // composer and its Changes card (an agy write and edit).
  'antigravity-chat': {
    mount: 'epic',
    seed: (context) => antigravityChat(context, { status: 'idle', mode: 'auto' }),
    reach: async () => {
      await antigravityReady('Auto')
      await until(() => /^Changes · 2 files$/.test(text($('.acc-header')) ?? '') ? $('.acc-header') : null, 'the Changes card listing the write and the edit')
    }
  },
  // DM-1224: the same chat busy in Ask mode with its mode menu open upward: the five modes, Unattended disabled with its reason.
  'antigravity-mode-menu': {
    mount: 'epic',
    seed: (context) => antigravityChat(context, { status: 'busy', mode: 'default' }),
    reach: async () => {
      await antigravityReady('Ask')
      await clickWhenPresent(() => $('.mode-chip-button'), 'the mode chip')
      await until(() => $('.mode-chip-menu [role="menuitemradio"]'), 'the open mode menu')
    }
  },
  // DM-1239: a Skitarii Magos whose model menu lists Antigravity below the Skitarii models, headed with the hint that a pick moves the chat.
  'model-menu-two-hosts': {
    mount: 'epic',
    seed: (context) => twoHostChat(context, { status: 'idle', transfer: { allowed: true, reason: null } }),
    reach: openTwoHostMenu
  },
  // DM-1239: the same menu while a turn runs: the Antigravity group disabled, with the reason the snapshot gives.
  'model-menu-move-disabled': {
    mount: 'epic',
    seed: (context) => twoHostChat(context, { status: 'busy', transfer: { allowed: false, reason: BUSY_MOVE_REASON } }),
    reach: async () => {
      await openTwoHostMenu()
      await until(() => $('.model-picker-host .model-picker-refusal'), 'the reason under the disabled Antigravity group')
    }
  },
  // DM-1239: a chat moved to Antigravity: one quiet marker line between the Skitarii turns and the next message.
  'transcript-host-change': {
    mount: 'epic',
    seed: movedChat,
    reach: async () => {
      await openAgentTab()
      await chatLoaded()
      await until(() => [...document.querySelectorAll('.chat-notice')].find((notice) => text(notice)?.startsWith('Moved to')) ?? null, 'the Moved to marker line')
    }
  },
  // DM-1165: a Skitarii chat's header with desktop control Off, Starting, On (the light red badge and Stop) and Ended by a
  // fail-closed end, from main's pushed state; and the chat rail's tree with the lock on the owner's root row.
  'desktop-header-off': {
    mount: 'models',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: { ...scenarios.images.snapshot, desktopControl: 'off' } } },
    reach: async () => { await until(() => desktopToggle(), 'the Desktop control: Off toggle') }
  },
  'desktop-header-starting': {
    mount: 'models',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: { ...scenarios.images.snapshot, desktopControl: 'starting' } } },
    reach: async () => { await until(() => text($('.agent-chat-desktop-note')) === 'Starting desktop control', 'Starting desktop control') }
  },
  'desktop-header-on': {
    mount: 'models',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: { ...scenarios.images.snapshot, desktopControl: 'active' } } },
    reach: async () => { await until(() => $('.agent-chat-desktop-badge'), 'the Desktop control on badge') }
  },
  'desktop-header-ended': {
    mount: 'models',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: { ...scenarios.images.snapshot, desktopControl: 'active' } } },
    reach: async (context) => {
      await until(() => $('.agent-chat-desktop-badge'), 'the Desktop control on badge')
      context.chatApi.emit({ folder: null, chatId: 'fixture-chat', type: 'desktop_control', phase: 'ending', reason: 'hook-exited' })
      context.chatApi.emit({ folder: null, chatId: 'fixture-chat', type: 'desktop_control', phase: 'off', reason: 'hook-exited', overlayClosedMs: 9, treeExitedMs: 104 })
      await until(() => $('.agent-chat-desktop-ended') && desktopToggle(), 'the Ended line and the toggle back')
    }
  },
  'desktop-tree-lock': {
    mount: 'models',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: { ...scenarios.tree.snapshot, desktopControl: 'active' } } },
    reach: async () => {
      await clickWhenPresent(() => $('.agent-chat-agents'), 'the Agents button')
      await until(() => $('.at-desktop-lock'), 'the lock on the root row')
    }
  },
  // DM-1249: an Antigravity Magos's header with desktop control Off, and On with a computer tool call desktop control allowed.
  'desktop-antigravity-off': {
    mount: 'epic',
    seed: (context) => antigravityDesktop(context, 'off'),
    reach: async () => {
      await openAgentTab()
      await chatLoaded()
      await until(() => desktopToggle(), 'the Desktop control: Off toggle')
    }
  },
  'desktop-antigravity-on': {
    mount: 'epic',
    seed: (context) => antigravityDesktop(context, 'active'),
    reach: async () => {
      await openAgentTab()
      await chatLoaded()
      await until(() => $('.agent-chat-desktop-badge'), 'the Desktop control on badge')
      await until(() => (document.body.textContent ?? '').includes('Allowed by desktop control') ? document.body : null, 'the call desktop control allowed')
    }
  },
  // The run's Magos as a Skitarii chat in the epic Agent tab: its model menu open upward with More models expanded,
  // bounded inside the scrolling stage above the chip.
  'model-picker-epic': {
    mount: 'epic',
    seed: (context) => {
      snapshot(context, { ...scenarios.empty.snapshot, items: conversation, model: 'anthropic/claude-opus-5-5', thinking: 'high' })
      context.backend.agentChat.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } }
      context.chats = [{ ...ORCHESTRATOR, agent: 'omp' }]
      context.agents = [agentView({ kind: 'omp' })]
    },
    reach: async () => {
      await openAgentTab()
      await chatLoaded()
      await until(() => $('.model-picker-label')?.textContent === 'Opus 5.5 · High' ? $('.model-picker-label') : null, 'the chip reading Opus 5.5 · High')
      await clickWhenPresent(() => $('.model-picker-chip'), 'the model chip')
      await clickWhenPresent(() => $('.model-picker-more'), 'More models')
      await until(() => $('.model-picker-menu [role="group"][aria-label="More Codex"]'), 'the expanded More models groups')
    }
  },
  'agent-transcript': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: transcriptSnapshot() } },
    reach: async () => {
      const copy = await until(() => buttonNamed('Copy', $('.chat-msg-user') ?? document.createElement('div')), 'the person’s bubble with its Copy')
      await until(() => $('.chat-msg-assistant .chat-msg-actions .copy-button') && $('.chat-msg-assistant .md-code-copy'), 'the reply’s action row and code Copy')
      // Keyboard focus, as Tab would leave it: the bubble's Copy shows without a pointer over it.
      copy.focus()
      await until(() => getComputedStyle($('.chat-msg-user > .chat-msg-actions')!).opacity === '1', 'the bubble’s Copy revealed by focus')
    }
  },
  'agent-worked-for': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: workedForSnapshot() } },
    reach: async () => {
      await clickWhenPresent(() => [...document.querySelectorAll<HTMLButtonElement>('.chat-work-toggle')][1] ?? null, 'the second turn’s Worked for row')
      await until(() => document.querySelectorAll('.chat-work-rows [aria-label^="Tool call: "]').length === 3, 'the opened turn’s three tool cards')
    }
  },
  'image-result': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios['image-result'].snapshot } },
    reach: reachImageResult
  },
  'agent-image-viewer': {
    mount: 'chat',
    seed: (context) => { context.chatApi.snapshotResult = { ok: true, data: scenarios['image-result'].snapshot } },
    reach: async () => {
      await reachImageResult()
      await clickWhenPresent(() => buttonNamed('Open Image from agent, 1440x900'), 'the tool image’s thumbnail')
      await until(() => loadedImage($('[role="dialog"] img.attachment-lightbox-image')), 'the lightbox with the full image loaded')
    }
  },
  'agent-image-evidence': {
    mount: 'epic',
    seed: (context) => snapshot(context, evidenceSnapshot()),
    reach: async () => {
      await openAgentTab()
      const toggle = await until(() => $('[aria-label="Thread: Acolyte:DM-1"] button'), 'the Acolyte:DM-1 thread')
      if (toggle.getAttribute('aria-expanded') === 'false') click(toggle)
      await until(() => [...document.querySelectorAll('.chat-images img')].filter(loadedImage).length === 2, 'both thumbnails loaded')
      await clickWhenPresent(() => buttonNamed('Attach Image from agent, 1280x800 as evidence to DM-1'), 'the capture’s Attach as evidence')
      await until(() => $('.ew-toast'), 'the toast confirming the attach')
    }
  },
  'mail-card': {
    mount: 'mail',
    seed: (context) => {
      context.chatApi.snapshotResult = { ok: true, data: mailSnapshot() }
      seedMail(context.chatMail)
    },
    reach: async () => {
      await until(() => document.querySelectorAll('.chat-mail-received').length === 1 && document.querySelectorAll('.chat-mail-sent').length === 1,
        'a received and a sent mail card')
    }
  },
  'settings-notifications': {
    mount: 'settings',
    reach: async () => { await until(() => $('[role="switch"]'), 'the notification settings form') }
  },
  // DM-1087: Settings → Appearance with Antics, the default, chosen.
  'settings-appearance': {
    mount: 'appearance',
    reach: async () => {
      await until(() => document.querySelector<HTMLInputElement>('.preview-settings input[type="radio"]:checked'), 'the Appearance backdrop choice')
    }
  },
  'agent-role-picker': {
    mount: 'roles',
    reach: async () => {
      await until(() => roleCardsShown('.preview-roles'), 'the Magos and Lexmechanic cards with their art')
    }
  },
  'new-chat-picker': {
    mount: 'newChat',
    reach: async () => {
      const field = await until(() => $('[role="dialog"] textarea') as HTMLTextAreaElement | null, 'the New chat dialog’s prompt field')
      await until(() => document.querySelectorAll('.arp svg[role="img"]').length === 2, 'both role cards with their art')
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, 'Plan the sign-in refresh repair')
      field.dispatchEvent(new Event('input', { bubbles: true }))
      await until(() => buttonNamed('Start')?.disabled === false, 'an enabled Start')
    }
  },
  // A Skitarii folder's New chat: the Magos on Sonnet 5.5 · Low from the host's catalog, the menu open over the choice.
  'new-chat-model': {
    mount: 'newChatModel',
    seed: (context) => { context.chatApi.modelsResult = { ok: true, data: { current: chatModelOptions(hostCatalog) } } },
    reach: async () => {
      await until(() => document.querySelectorAll('.arp svg[role="img"]').length === 2, 'both role cards with their art')
      await chooseCatalogModel('Sonnet 5.5', 'Low')
    }
  },
  // The Magos card opens Start run with the signed-in Skitarii agent: GPT-6 Astra · High from its catalog.
  'start-run-model': {
    mount: 'epic',
    seed: seedSkitariiEpic,
    reach: async () => {
      await openAgentTab()
      await until(() => roleCardsShown('.eap-empty'), 'the epic’s Magos and Lexmechanic cards')
      await clickWhenPresent(() => [...document.querySelectorAll('.eap-empty .arc')].find((card) => text($('.arc-name', card)) === 'Magos') ?? null,
        'the Magos card')
      await until(() => $('[role="dialog"] .model-choice'), 'Start run’s Model field')
      await chooseCatalogModel('GPT-6 Astra', 'High')
    }
  },
  // DM-1188: Start run with a signed-in Claude Code agent beside the Skitarii one, Claude Code then picked, so the capture
  // shows which agent row is selected: the picked row bordered in the selection colour, the other not.
  'start-run-agents': {
    mount: 'epic',
    seed: (context) => {
      seedSkitariiEpic(context)
      context.agents.push(agentView({ kind: 'claude' }))
      context.statuses.claude = { state: 'signed_in', reason: 'Signed in.' }
    },
    reach: async () => {
      await openAgentTab()
      await until(() => roleCardsShown('.eap-empty'), 'the epic’s Magos and Lexmechanic cards')
      await clickWhenPresent(() => [...document.querySelectorAll('.eap-empty .arc')].find((card) => text($('.arc-name', card)) === 'Magos') ?? null,
        'the Magos card')
      const claude = await until(() => [...document.querySelectorAll<HTMLElement>('[role="dialog"] .chat-choice')]
        .find((row) => text($('span', row)) === 'Claude Code')?.querySelector('input') ?? null, 'the Claude Code agent row')
      claude.click()
      await until(() => (claude as HTMLInputElement).checked ? claude : null, 'Claude Code checked')
    }
  },
  // The epic's Lexmechanic card with the Skitarii agent main will pick: Opus 5.5 · Max chosen under the cards.
  'lexmechanic-model': {
    mount: 'epic',
    seed: seedSkitariiEpic,
    reach: async () => {
      await openAgentTab()
      await until(() => roleCardsShown('.eap-empty'), 'the epic’s Magos and Lexmechanic cards')
      await chooseCatalogModel('Opus 5.5', 'Max')
    }
  },
  ...deliveryStates,
  ...browserStates,
  ...desktopLockStates
}

// ---------------------------------------------------------------------------------------------- observations

function accessibleName(element: HTMLElement): string {
  const labelled = element.getAttribute('aria-labelledby')
  const byId = labelled === null ? null : labelled.split(/\s+/).map((id) => text(document.getElementById(id)) ?? '').join(' ').trim()
  const label = (element as HTMLInputElement).labels?.[0]
  return element.getAttribute('aria-label') ?? (byId || null) ?? (label ? text(label) : null) ?? text(element) ?? ''
}

function railObservations(): { railWidth: number | null; railRightOfStage: boolean | null; railLeft: number | null } {
  const rail = $('aside[aria-label="Epic agents"], aside[aria-label="Chat agents"]')
  const stage = $('.eap-centre') ?? $('.agent-chat-main')
  if (rail === null) return { railWidth: null, railRightOfStage: null, railLeft: null }
  const box = rail.getBoundingClientRect()
  return { railWidth: box.width, railRightOfStage: stage === null ? false : box.left >= stage.getBoundingClientRect().right - 1,
    railLeft: Math.round(box.left) }
}

function todoObservations(): Record<string, unknown> {
  const list = $('.todo-card-list')
  const active = list?.querySelector<HTMLElement>('[aria-current="step"]') ?? null
  const inside = (inner: DOMRect, outer: DOMRect): boolean =>
    inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1 && inner.left >= outer.left - 1 && inner.right <= outer.right + 1
  return {
    todosHeader: text($('.todo-card-header')),
    todoRows: document.querySelectorAll('.todo-card-row').length,
    todoListScrolls: list === null ? null : list.scrollHeight > list.clientHeight,
    activeRowVisible: list === null || active === null ? null : inside(active.getBoundingClientRect(), list.getBoundingClientRect()),
    activityLine: text($('.turn-activity'))
  }
}

/** The epic header's row: the breadcrumb and title truncation and tooltips, and their place beside the View group. */
function headerObservations(): Record<string, unknown> | null {
  const heading = $('.ew-heading')
  const crumb = $('.ew-crumb')
  const title = $('.ew-title')
  const view = $('[role="group"][aria-label="View"]')
  if (heading === null || crumb === null || title === null || view === null) return null
  const box = { heading: heading.getBoundingClientRect(), crumb: crumb.getBoundingClientRect(), view: view.getBoundingClientRect() }
  return {
    crumb: crumb.textContent, crumbTitle: crumb.title, crumbTruncated: crumb.scrollWidth > crumb.clientWidth,
    crumbOneLine: box.crumb.height <= parseFloat(getComputedStyle(crumb).lineHeight) + 1,
    title: title.textContent, titleTitle: title.title, titleTruncated: title.scrollWidth > title.clientWidth,
    besideView: box.heading.right <= box.view.left + 0.5,
    sameRow: box.crumb.top < box.view.bottom && box.crumb.bottom > box.view.top,
    contained: [...heading.querySelectorAll('*')].every((element) => element.getBoundingClientRect().right <= box.heading.right + 0.5)
  }
}

/**
 * The delivery regions: the acceptance node's Sprint delivery section, the run bar's Sprint delivery line, the
 * checkpoint's Delivery on approval note and Previous sprint delivery section, and the first failed check as
 * "name: detail" (from the previous-sprint section when shown, else from the run bar's line).
 */
function deliveryObservations(): Record<string, unknown> {
  const line = $('[aria-label="Run"] [role="group"][aria-label="Sprint delivery"]')
  const previous = $('section[aria-label="Previous sprint delivery"]')
  const failed = (previous ?? line)?.querySelector('li.is-failed') ?? null
  return {
    sprintDeliveryRegion: $('[aria-label^="Edit ticket"] section[aria-label="Sprint delivery"]') !== null,
    deliveryLine: text(line?.querySelector(':scope > span') ?? null),
    deliveryApproval: text($('[aria-label="Delivery on approval"]')),
    previousDelivery: previous !== null,
    firstFailedCheck: failed === null ? null : `${text(failed.children[1] ?? null)}: ${text(failed.children[2] ?? null)}`
  }
}

/** Whether `inner` lies wholly inside `outer`, to a pixel. */
function boxInside(inner: DOMRect, outer: DOMRect): boolean {
  return inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1 && inner.left >= outer.left - 1 && inner.right <= outer.right + 1
}

/** Whether `element` lies wholly inside `within` and inside the window. */
function shownIn(element: HTMLElement, within: HTMLElement): boolean {
  const box = element.getBoundingClientRect()
  return boxInside(box, within.getBoundingClientRect()) && boxInside(box, new DOMRect(0, 0, window.innerWidth, window.innerHeight))
}

/** The height of the transcript beside a docked card and the minimum it declares (`--agent-transcript-min`). */
function transcriptBeside(card: HTMLElement | null): { transcriptHeight: number | null; transcriptMin: number | null } {
  const transcript = card?.closest('.agent-chat')?.querySelector<HTMLElement>('.agent-chat-scroll') ?? null
  return {
    transcriptHeight: transcript === null ? null : Math.round(transcript.getBoundingClientRect().height),
    transcriptMin: transcript === null ? null : parseFloat(getComputedStyle(transcript).getPropertyValue('--agent-transcript-min'))
  }
}

/**
 * Which checked options and whether Submit show in the card, and the transcript's height beside it against its minimum.
 * The scrolling list is a form's fields, else a multi question's options.
 */
function questionLayout(form: HTMLElement, checkedRows: HTMLElement[]): Record<string, unknown> {
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
  const list = form.querySelector<HTMLElement>('.agent-prompt-fields, .agent-prompt-choices')
  const card = form.closest<HTMLElement>('.agent-prompt')
  return {
    checkedInView: list === null ? [] : checkedRows.filter((row) => shownIn(row, list)).map((row) => text(row.querySelector('.agent-prompt-check-label'))),
    submitInView: submit === null || card === null ? null : shownIn(submit, card),
    ...transcriptBeside(card)
  }
}

/**
 * The chat's prompt card, docked or floating: its kind (`approval`, `single`, `multi` or
 * `form`), its height, whether its answer is in view in the card and the window (Submit, or every answer button of an
 * approval), the transcript's height beside it against its declared minimum, and the window's size; null without one.
 */
function dockedCardObservations(): Record<string, unknown> | null {
  const card = $('.agent-chat-main .agent-prompt[role="alertdialog"]')
  if (card === null) return null
  const answers = [...card.querySelectorAll<HTMLElement>('button[type="submit"], .agent-prompt-options > button')]
  const kind = card.classList.contains('agent-prompt-multi-card') ? 'multi' : card.classList.contains('agent-prompt-form-card') ? 'form'
    : $('.agent-prompt-single', card) !== null ? 'single' : 'approval'
  return {
    kind,
    cardHeight: Math.round(card.getBoundingClientRect().height),
    answers: answers.map(text),
    submitInView: answers.length > 0 && answers.every((answer) => shownIn(answer, card)),
    ...transcriptBeside(card),
    viewport: { width: window.innerWidth, height: window.innerHeight }
  }
}

/**
 * A checkbox or radio group's layout: `checklist` when its options sit in `ul.agent-prompt-checklist`, how many option
 * rows, whether they stack one per line (one left edge, each below the last), the widest row border, the backgrounds of
 * the rows the pointer is not over, and whether every input shows (at least 16 px, not hidden or unstyled away).
 */
function checklistLayout(group: HTMLElement, type: 'checkbox' | 'radio' = 'checkbox'): Record<string, unknown> {
  const list = group.querySelector<HTMLElement>('ul.agent-prompt-checklist')
  const rows = [...group.querySelectorAll<HTMLElement>('label.agent-prompt-check')].filter((row) => row.querySelector(`input[type="${type}"]`))
  const boxes = rows.map((row) => row.querySelector<HTMLInputElement>(`input[type="${type}"]`)!)
  const rects = rows.map((row) => row.getBoundingClientRect())
  const boxShows = (box: HTMLInputElement): boolean => {
    const style = getComputedStyle(box)
    const rect = box.getBoundingClientRect()
    return rect.width >= 16 && rect.height >= 16 && style.appearance !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0
  }
  return {
    layout: list !== null && rows.every((row) => list.contains(row)) ? 'checklist' : 'other',
    rows: rows.length,
    stacked: rects.every((rect, index) => index === 0 || (Math.abs(rect.left - rects[0].left) <= 1 && rect.top >= rects[index - 1].bottom - 1)),
    rowBorder: Math.max(0, ...rows.map((row) => parseFloat(getComputedStyle(row).borderTopWidth) || 0)),
    rowBackgrounds: [...new Set(rows.filter((row) => !row.matches(':hover')).map((row) => getComputedStyle(row).backgroundColor))],
    boxesVisible: boxes.length > 0 && boxes.every(boxShows)
  }
}

/**
 * A radio group's option labels as the list draws them (DM-1178): each label's text, how many lines it wraps to, and
 * whether it is cut with an ellipsis; then, when it offers Other, the Other answer box's left edge less the labels'
 * (0 when the box is indented to them) and whether it sits below every option.
 */
function radioLabels(group: HTMLElement): Record<string, unknown> {
  const labels = [...group.querySelectorAll<HTMLElement>('label.agent-prompt-check .agent-prompt-check-label')]
  const box = group.querySelector<HTMLElement>('.agent-prompt-other textarea')
  const rows = [...group.querySelectorAll<HTMLElement>('label.agent-prompt-check')]
  return {
    labels: labels.map((label) => ({
      length: label.textContent?.length ?? 0,
      lines: Math.round(label.getBoundingClientRect().height / (parseFloat(getComputedStyle(label).lineHeight) || 17)),
      clipped: (label.textContent ?? '').endsWith('…') || label.scrollWidth > label.clientWidth + 1
    })),
    otherIndent: box === null || labels.length === 0 ? null : Math.round(box.getBoundingClientRect().left - labels[0].getBoundingClientRect().left),
    otherLast: box === null ? null : rows.every((row) => row.getBoundingClientRect().bottom <= box.getBoundingClientRect().top + 1)
  }
}

/**
 * The docked multi-select question: its legend, progress, checked option labels, count and Submit, whether each checked
 * option and Submit are in view, and the transcript's height beside it against its declared minimum; null without one.
 */
function questionObservations(): Record<string, unknown> | null {
  const form = $('.agent-prompt .agent-prompt-multi')
  if (form === null) return null
  const rows = [...form.querySelectorAll<HTMLElement>('label.agent-prompt-check')]
  const list = form.querySelector<HTMLElement>('.agent-prompt-choices')
  const checkedRows = rows.filter((row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked === true)
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
  return {
    legend: text(form.querySelector('legend')),
    progress: text($('.agent-prompt .agent-prompt-progress')),
    checkboxes: rows.length,
    checked: checkedRows.map((row) => text(row.querySelector('.agent-prompt-check-label'))),
    count: text(form.querySelector('.agent-prompt-count')),
    submitEnabled: submit === null ? null : !submit.matches(':disabled'),
    checklists: [checklistLayout(form)],
    choicesScroll: list === null ? null : list.scrollHeight > list.clientHeight,
    otherLast: (list?.lastElementChild?.querySelector('textarea') ?? null) !== null,
    ...questionLayout(form, checkedRows)
  }
}

/**
 * The docked single-choice question that is not a form (DM-1178): its heading, progress, the buttons it shows, its
 * radio list's layout and labels, the checked option and whether Submit is enabled; null without one.
 */
function singleObservations(): Record<string, unknown> | null {
  const form = $('.agent-prompt .agent-prompt-single')
  const card = form?.closest<HTMLElement>('.agent-prompt') ?? null
  if (form === null || card === null) return null
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
  return {
    heading: text(card.querySelector('h3')),
    progress: text(card.querySelector('.agent-prompt-progress')),
    buttons: [...card.querySelectorAll('button')].map(text),
    list: checklistLayout(form, 'radio'),
    ...radioLabels(form),
    checked: [...form.querySelectorAll<HTMLInputElement>('input:checked')].map((input) => text(input.closest('label')?.querySelector('.agent-prompt-check-label') ?? null)),
    submitEnabled: submit === null ? null : !submit.matches(':disabled')
  }
}

/**
 * The docked form prompt: its glass, heading, each fieldset's legend, control kind and checked options, the answered
 * count, every Submit button and whether it is enabled, which legends show in the scrolling field list and whether it
 * scrolls, each checkbox and radio group's list layout, each radio group's labels and Other box, and the same layout as
 * a multi question; null without one.
 */
function formObservations(): Record<string, unknown> | null {
  const form = $('.agent-prompt-form-card .agent-prompt-form')
  const card = form?.closest<HTMLElement>('.agent-prompt') ?? null
  if (form === null || card === null) return null
  const fields = [...form.querySelectorAll<HTMLElement>('fieldset.agent-prompt-field')]
  const list = form.querySelector<HTMLElement>('.agent-prompt-fields')
  const viewport = new DOMRect(0, 0, window.innerWidth, window.innerHeight)
  const legendsInView = list === null ? [] : fields.map((field) => field.querySelector('legend')).filter((legend) => legend !== null
    && boxInside(legend.getBoundingClientRect(), list.getBoundingClientRect()) && boxInside(legend.getBoundingClientRect(), viewport)).map(text)
  const checkedRows = [...form.querySelectorAll<HTMLElement>('label.agent-prompt-check')].filter((row) => row.querySelector('input')?.checked === true)
  const submits = [...card.querySelectorAll<HTMLButtonElement>('button')].filter((button) => text(button) === 'Submit')
  const kind = (field: HTMLElement): string => field.querySelector('input[type="checkbox"]') ? 'checkbox'
    : field.querySelector('input[type="radio"]') ? 'radio' : field.querySelector('textarea') ? 'text' : 'none'
  return {
    cards: document.querySelectorAll('.agent-prompt[role="alertdialog"]').length,
    glassStrong: card.classList.contains('glass-strong'),
    heading: text(card.querySelector('h3')),
    legends: fields.map((field) => text(field.querySelector('legend'))),
    kinds: fields.map(kind),
    checked: fields.map((field) => [...field.querySelectorAll<HTMLInputElement>('input:checked')]
      .map((input) => text(input.closest('label')?.querySelector('.agent-prompt-check-label') ?? null))),
    count: text(card.querySelector('.agent-prompt-count')),
    submits: submits.length,
    submitEnabled: submits.length === 1 ? !submits[0].matches(':disabled') : null,
    legendsInView,
    fieldsScroll: list === null ? null : list.scrollHeight > list.clientHeight,
    lastTextAfterScroll: list === null ? null : lastTextAfterScroll(list, viewport),
    checklists: fields.filter((field) => kind(field) === 'checkbox').map((field) => checklistLayout(field, 'checkbox')),
    radioLists: fields.filter((field) => kind(field) === 'radio').map((field) => checklistLayout(field, 'radio')),
    radioLabels: fields.filter((field) => kind(field) === 'radio').map(radioLabels),
    ...questionLayout(form, checkedRows)
  }
}

/**
 * The form's last question when it is a text box, after scrolling the field list to its end (DM-1178: stacked radios
 * can push it below the fold): whether the list scrolled, the box's top and bottom against the list's, whether it then
 * sits inside the list and the window, and whether it is enabled and takes focus. The scroll and focus are put back,
 * so the capture shows the card as reached.
 */
function lastTextAfterScroll(list: HTMLElement, viewport: DOMRect): Record<string, unknown> | null {
  const box = [...list.querySelectorAll<HTMLElement>('fieldset.agent-prompt-field')].at(-1)?.querySelector<HTMLTextAreaElement>(':scope > textarea') ?? null
  if (box === null) return null
  const [scrollTop, focused] = [list.scrollTop, document.activeElement]
  list.scrollTop = list.scrollHeight
  const rect = box.getBoundingClientRect()
  const bounds = list.getBoundingClientRect()
  box.focus({ preventScroll: true })
  const takesFocus = document.activeElement === box
  const observed = {
    scrolled: list.scrollTop > scrollTop, top: Math.round(rect.top - bounds.top), bottom: Math.round(bounds.bottom - rect.bottom),
    inside: boxInside(rect, bounds) && boxInside(rect, viewport), enabled: !box.matches(':disabled'), takesFocus
  }
  list.scrollTop = scrollTop
  if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  else box.blur()
  return observed
}

/**
 * The surface's Appearance backdrop (DM-1087): the setting it shows (`data-backdrop`), its painted background image,
 * the bubble layers and the floor band's height in it, the animation frames run so far, and whether reduced motion is
 * matched. Null without an Agent surface.
 */
function backdropObservations(): Record<string, unknown> | null {
  const surface = $('section.eap') ?? $('section.agent-chat')
  if (surface === null) return null
  const band = $('.antics-band', surface)
  return {
    setting: surface.dataset.backdrop ?? null, image: getComputedStyle(surface).backgroundImage,
    bubbles: surface.querySelectorAll('.antics-bubbles').length, band: band === null ? null : Math.round(band.getBoundingClientRect().height),
    frames: frameCosts.length, reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
}

/** The Settings → Appearance form: its backdrop choices by label and the one chosen. Null when it is not shown. */
function appearanceObservations(): Record<string, unknown> | null {
  const radios = [...document.querySelectorAll<HTMLInputElement>('.appearance-settings input[type="radio"]')]
  if (radios.length === 0) return null
  const label = (radio: HTMLInputElement): string => (radio.labels?.[0]?.querySelector('span')?.firstChild?.textContent ?? '').trim()
  return { choices: radios.map(label), chosen: radios.filter((radio) => radio.checked).map(label).join(' ') }
}

/**
 * The computed glass of the Agent stage (the epic's, else the folder chat's): the backdrop's image (the Antics stage's
 * scene behind the panes), whether the page matches reduced transparency, and the header's, rail's, docked card's and
 * transcript pane's surfaces with their alpha.
 */
function glassObservations(): Record<string, unknown> | null {
  const stage = $('section.eap') ?? $('section.agent-chat')
  if (stage === null) return null
  const surface = (element: HTMLElement | null): { background: string; alpha: number | null; backdropFilter: string } | null => {
    if (element === null) return null
    const style = getComputedStyle(element)
    const channels = /^rgba?\(([^)]*)\)$/.exec(style.backgroundColor)?.[1].split(',') ?? null
    const alpha = channels === null ? null : channels.length === 4 ? Number(channels[3]) : 1
    return { background: style.backgroundColor, alpha, backdropFilter: style.backdropFilter }
  }
  return {
    backdrop: getComputedStyle($(':scope > .antics-stage', stage) ?? stage).backgroundImage,
    reducedTransparency: window.matchMedia('(prefers-reduced-transparency: reduce)').matches,
    header: surface($('.agent-chat-header')),
    rail: surface($('aside.rr')),
    card: surface($('.agent-prompt')),
    transcript: surface($('.agent-chat-scroll'))
  }
}

const ROLE_CARD_TEXTS = '.arc-name, .arc-role, .arc-facts li, .arc-reason'

/**
 * One role card: its radio's name and checked state, its art's label and rendered size, the card's surface, the texts
 * that overflow their boxes, and whether anything is clipped (an overflowing text, or the card leaving the window).
 */
function roleCardObservation(card: HTMLElement): Record<string, unknown> {
  const radio = $('[role="radio"]', card)
  const art = card.querySelector<SVGSVGElement>('svg[role="img"]')
  if (radio === null || art === null) return { name: null, art: null }
  const box = card.getBoundingClientRect()
  const artBox = art.getBoundingClientRect()
  const overflowing = [...card.querySelectorAll<HTMLElement>(ROLE_CARD_TEXTS)]
    .filter((element) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
    .map((element) => text(element))
  const offscreen = box.left < 0 || box.top < 0 || box.right > window.innerWidth || box.bottom > window.innerHeight
  const style = getComputedStyle(card)
  return {
    name: accessibleName(radio), checked: radio.getAttribute('aria-checked') === 'true', reason: text($('.arc-reason', card)),
    art: art.getAttribute('aria-label'),
    artWidth: artBox.width, artHeight: artBox.height, background: style.backgroundColor, backdropFilter: style.backdropFilter,
    borderColor: style.borderTopColor, borderWidth: style.borderTopWidth, boxWidth: box.width,
    overflowing, clipped: offscreen || overflowing.length > 0
  }
}

/** The agent radio rows (`AgentChoice`) of an open dialog: each row's name, whether it is checked and its border colour. */
function agentChoiceObservations(): Record<string, unknown>[] | null {
  const rows = [...document.querySelectorAll<HTMLElement>('[role="dialog"] .chat-choice')]
  return rows.length === 0 ? null : rows.map((row) => ({
    name: text($('span', row)), checked: row.querySelector<HTMLInputElement>('input')?.checked === true,
    borderColor: getComputedStyle(row).borderTopColor
  }))
}

/** The role picker's cards in order; null when the page shows none. */
function rolePickerObservations(): Record<string, unknown> | null {
  const cards = [...document.querySelectorAll<HTMLElement>('.arp .arc')]
  return cards.length === 0 ? null : { cards: cards.map(roleCardObservation) }
}

/**
 * The New chat dialog: its accessible name, whether the role picker sits wholly above the First prompt field, and
 * whether the dialog scrolls (which would hide Start below the fold).
 */
function newChatObservations(): Record<string, unknown> | null {
  const dialog = $('[role="dialog"]')
  const picker = dialog?.querySelector<HTMLElement>('.arp') ?? null
  const field = dialog?.querySelector('textarea') ?? null
  if (dialog === null || picker === null || field === null) return null
  return {
    title: accessibleName(dialog), pickerAbovePrompt: picker.getBoundingClientRect().bottom <= field.getBoundingClientRect().top,
    scrolls: dialog.scrollHeight > dialog.clientHeight + 1
  }
}

/**
 * Each shared composer on the page: its glass card, text-area height in lines, chips and Send or Stop button, the
 * attach button leading its row, and its image chips (loaded thumbnails, whether they sit above the text, the alert).
 */
function composerObservations(): Record<string, unknown>[] {
  const shape = (button: HTMLElement | null): Record<string, unknown> | null => {
    if (button === null) return null
    const { width, height } = button.getBoundingClientRect()
    return { radius: getComputedStyle(button).borderTopLeftRadius, width, height }
  }
  return [...document.querySelectorAll<HTMLElement>('form.chat-composer')].map((form) => {
    const style = getComputedStyle(form)
    const input = form.querySelector('textarea')
    const inputStyle = input === null ? null : getComputedStyle(input)
    const lines = input === null || inputStyle === null ? null
      : Math.round((input.getBoundingClientRect().height - parseFloat(inputStyle.paddingTop) - parseFloat(inputStyle.paddingBottom))
        / parseFloat(inputStyle.lineHeight))
    return {
      radius: style.borderTopLeftRadius, background: style.backgroundColor, backdropFilter: style.backdropFilter,
      width: form.getBoundingClientRect().width, lines, placeholder: input?.placeholder ?? null,
      chips: [...form.querySelectorAll('.chat-composer-chip')].map(text),
      send: shape(form.querySelector<HTMLElement>('button[aria-label="Send"]')),
      sendEnabled: form.querySelector<HTMLButtonElement>('button[aria-label="Send"]')?.disabled === false,
      stop: shape(form.querySelector<HTMLElement>('button[aria-label="Stop"]')),
      attach: shape(form.querySelector<HTMLElement>('.chat-composer-row > button[aria-label="Attach images"]:first-child')),
      resizeHandles: [...form.querySelectorAll<HTMLElement>(':scope > .edge-resize[role="separator"]')].map((handle) => handle.getAttribute('aria-label')),
      images: imageChipObservations(form, input)
    }
  })
}

function imageChipObservations(form: HTMLElement, input: HTMLTextAreaElement | null): Record<string, unknown> {
  const list = form.querySelector<HTMLElement>('ul[aria-label="Attached images"]')
  const thumbnails = [...form.querySelectorAll<HTMLImageElement>('.chat-image-chip > img')]
  return {
    chips: thumbnails.length,
    loaded: thumbnails.filter((image) => image.complete && image.naturalWidth > 0).length,
    removable: form.querySelectorAll('.chat-image-chip > button[aria-label^="Remove image"]').length,
    aboveText: list !== null && input !== null && list.getBoundingClientRect().bottom <= input.getBoundingClientRect().top,
    alert: text(form.querySelector('[role="alert"]'))
  }
}

/** The agent-transcript state's layout: the reading column, the person's bubble, the plain reply and the Copy buttons. */
function transcriptObservations(): Record<string, unknown> | null {
  const rows = $('.chat-rows')
  const bubble = $('.chat-msg-user > article')
  const reply = $('.chat-msg-assistant > article')
  const block = $('.chat-msg-assistant .md-code-block')
  if (rows === null || bubble === null || reply === null || block === null) return null
  const column = rows.getBoundingClientRect()
  const holder = rows.parentElement!.getBoundingClientRect()
  const bubbleBox = bubble.getBoundingClientRect()
  const replyStyle = getComputedStyle(reply)
  const visible = (button: HTMLElement | null): string | null => {
    if (button === null) return null
    let element: HTMLElement | null = button
    for (; element !== null; element = element.parentElement) if (getComputedStyle(element).opacity === '0') return null
    return text(button)
  }
  const codeCopy = $('.md-code-copy', block)
  const codeBox = block.getBoundingClientRect()
  const copyBox = codeCopy?.getBoundingClientRect() ?? null
  return {
    columnWidth: column.width,
    columnOffset: Math.abs((column.left - holder.left) - (holder.right - column.right)),
    bubble: {
      radius: getComputedStyle(bubble).borderTopLeftRadius, background: getComputedStyle(bubble).backgroundColor,
      rightGap: column.right - bubbleBox.right, leftGap: bubbleBox.left - column.left
    },
    bubbleCopy: visible($('.chat-msg-user .copy-button')),
    bubbleCopyFocused: document.activeElement === $('.chat-msg-user .copy-button'),
    reply: { background: replyStyle.backgroundColor, border: replyStyle.borderTopWidth, width: reply.getBoundingClientRect().width },
    replyActions: [...document.querySelectorAll<HTMLElement>('.chat-msg-assistant > .chat-msg-actions .copy-button')].map(visible),
    codeCopy: visible(codeCopy),
    codeCopyCorner: copyBox === null ? null : { top: copyBox.top - codeBox.top, right: codeBox.right - copyBox.right }
  }
}

/** Whether the active tab meets the chat header on the header's own surface, with rounded top corners only. */
function activeTabJoined(active: HTMLElement | null): { activeJoined: boolean; roundedTop: boolean } {
  const header = $('.eap-centre .agent-chat-header')
  if (active === null || header === null) return { activeJoined: false, roundedTop: false }
  const style = getComputedStyle(active)
  return {
    activeJoined: style.backgroundColor === getComputedStyle(header).backgroundColor
      && Math.abs(active.getBoundingClientRect().bottom - header.getBoundingClientRect().top) <= 1,
    roundedTop: style.borderTopLeftRadius === '8px' && style.borderTopRightRadius === '8px' && style.borderBottomLeftRadius === '0px'
  }
}

/**
 * The epic-agent-tabs strip: each tab's accessible name, selection, unread dot and ✕; whether the strip sits above the
 * chat; and whether the active tab joins the chat header.
 */
function agentTabsObservations(): Record<string, unknown> | null {
  const list = $('[role="tablist"][aria-label="Agent tabs"]')
  if (list === null) return null
  const chat = $('.eap-centre .agent-chat')
  return {
    tabs: [...list.querySelectorAll<HTMLElement>('.ats-tab')].map((tab) => ({
      name: $('[role="tab"]', tab)?.getAttribute('aria-label') ?? null,
      selected: $('[role="tab"]', tab)?.getAttribute('aria-selected') === 'true',
      unread: $('.ats-unread', tab) !== null,
      closable: $('.ats-close', tab) !== null
    })),
    aboveChat: chat !== null && list.getBoundingClientRect().bottom <= chat.getBoundingClientRect().top + 1,
    ...activeTabJoined($('.ats-tab.is-active', list))
  }
}

/** Whether `element`'s text is painted in the Techmarine role colour, as the page resolves `--role-techmarine`. */
function inRoleColour(element: HTMLElement | null): boolean {
  if (element === null) return false
  const probe = document.createElement('span')
  probe.style.color = 'var(--role-techmarine)'
  document.body.append(probe)
  const role = getComputedStyle(probe).color
  probe.remove()
  return getComputedStyle(element).color === role
}

/** A rendered Techmarine icon: its drawn size, and whether it is the Techmarine's own art. */
function techmarineIcon(scope: Element | null): { width: number; height: number } | null {
  const art = scope?.querySelector<SVGElement>('svg.role-art') ?? null
  if (art === null || art.querySelector('.ra-stroke-techmarine') === null) return null
  const box = art.getBoundingClientRect()
  return { width: Math.round(box.width), height: Math.round(box.height) }
}

/** A Techmarine role chip: its text, role hook, icon and whether its text wears the role colour. */
function techmarineChip(chip: HTMLElement | null): Record<string, unknown> {
  return { chip: text(chip), role: chip?.dataset.role ?? null, icon: techmarineIcon(chip), coloured: inRoleColour(chip) }
}

/** The Techmarine's tab: its accessible name, whether it is active, its icon and its role-colour mark. */
function techmarineTab(): Record<string, unknown> | null {
  const tab = $('.ats-tab[data-role="Techmarine"]')
  if (tab === null) return null
  return {
    name: $('[role="tab"]', tab)?.getAttribute('aria-label') ?? null, active: tab.classList.contains('is-active'),
    icon: techmarineIcon($('.ats-icon', tab)), marked: getComputedStyle(tab).boxShadow.includes('inset')
  }
}

/** The techmarine-chip state: the Techmarine's sidebar icon, header chip, tree root chip, tab and docked approval heading. */
function techmarineObservations(): Record<string, unknown> | null {
  const side = $('.preview-techmarine-side')
  if (side === null) return null
  const sideIcon = $('.chat-row-role', side)
  const treeRow = treeItem('Techmarine')
  return {
    sidebar: { label: sideIcon?.getAttribute('aria-label') ?? null, icon: techmarineIcon(sideIcon), rowsWithIcon: side.querySelectorAll('.chat-row-role').length },
    header: techmarineChip($('.chat-header .chat-chip')),
    tree: { ...techmarineChip(treeRow && $(':scope > .at-row .at-chip', treeRow)), selected: treeRow?.getAttribute('aria-selected') === 'true' },
    tab: techmarineTab(),
    cardHeading: text($('.agent-prompt h3')),
    // techmarine-gui: the header's GUI switch and the user turns on the Agent stage.
    guiSwitch: buttonNamed('GUI', $('.preview-techmarine-main .chat-header') ?? document.createElement('div')) !== null,
    turns: [...document.querySelectorAll<HTMLElement>('.preview-techmarine-main .chat-msg-user > article')]
      .map((bubble) => [...bubble.children].filter((part) => !part.classList.contains('chat-msg-who')).map(text).join(' '))
  }
}

/**
 * The epic-techmarine-tab state: the strip's tab names in order, the Techmarine tab (icon, role mark, unread dot,
 * tooltip), the chat it shows (its section's label, composer, user turns) and the rail's selected Techmarine root.
 */
function epicTechmarineObservations(): Record<string, unknown> | null {
  const tab = $('.ats-tab[data-role="Techmarine"]')
  if (tab === null || $('.preview-techmarine-side') !== null) return null
  const chat = $('.eap-centre section.agent-chat')
  return {
    tabs: [...document.querySelectorAll<HTMLElement>('.ats [role="tab"] .ats-name')].map(text),
    tab: { ...techmarineTab(), ...epicTechmarineTabMarks(tab) },
    chat: chat?.getAttribute('aria-label') ?? null,
    composer: chat !== null && $(`#agent-message-${SOURCE_TECHMARINE.id}`, chat) !== null,
    turns: [...(chat?.querySelectorAll<HTMLElement>('.chat-msg-user > article') ?? [])]
      .map((bubble) => [...bubble.children].filter((part) => !part.classList.contains('chat-msg-who')).map(text).join(' ')),
    tree: epicTechmarineRoot()
  }
}

/** The epic Techmarine tab's unread dot, ✕, tooltip and name colour. */
function epicTechmarineTabMarks(tab: HTMLElement): Record<string, unknown> {
  return { unread: $('.ats-unread', tab) !== null, closable: $('.ats-close', tab) !== null,
    tooltip: $('[role="tab"]', tab)?.getAttribute('title') ?? null, coloured: inRoleColour($('.ats-name', tab)) }
}

/** The rail's Techmarine root: whether it is selected, and its chip. */
function epicTechmarineRoot(): Record<string, unknown> {
  const treeRow = treeItem('Techmarine')
  return { selected: treeRow?.getAttribute('aria-selected') === 'true', chip: text(treeRow && $(':scope > .at-row .at-chip', treeRow)) }
}

/** The mail-card state's transcript: rows in order (mail or item) and each card's head, body and whether markup rendered. */
function mailObservations(mail: FakeChatMail | null): Record<string, unknown> | null {
  const cards = [...document.querySelectorAll<HTMLElement>('.chat-mail')]
  if (cards.length === 0) return null
  return {
    rows: [...document.querySelectorAll<HTMLElement>('.chat-rows > li')].map((row) => row.classList.contains('chat-mail') ? 'mail' : 'item'),
    cards: cards.map((card) => ({
      direction: card.classList.contains('chat-mail-sent') ? 'sent' : 'received',
      head: text($('.chat-mail-head', card)),
      reply: text($('.chat-mail-reply', card)),
      body: $('.chat-mail-body', card)?.textContent ?? null,
      markup: $('.chat-mail-body *', card) !== null
    })),
    seen: mail?.calls.filter((call) => call.method === 'markSeen').map((call) => call.args) ?? null
  }
}

/** The agent-worked-for state: each turn's disclosure and whether it is open, what follows a folded one, and the tool cards shown. */
function workedForObservations(): Record<string, unknown> | null {
  const toggles = [...document.querySelectorAll<HTMLButtonElement>('.chat-work-toggle')]
  if (toggles.length === 0) return null
  const tools = (root: ParentNode): string[] => [...root.querySelectorAll('[aria-label^="Tool call: "]')].map((row) => row.getAttribute('aria-label') ?? '')
  const folded = toggles.find((toggle) => toggle.getAttribute('aria-expanded') === 'false')?.closest('li')
  const opened = $('.chat-work-rows')
  return {
    toggles: toggles.map((toggle) => [(toggle.textContent ?? '').replace('›', '').trim(), toggle.getAttribute('aria-expanded') === 'true']),
    afterFolded: folded?.nextElementSibling?.querySelector('article')?.getAttribute('aria-label') ?? null,
    openedTools: opened === null ? [] : tools(opened),
    toolsOutside: tools(document).length - (opened === null ? 0 : tools(opened).length)
  }
}

/**
 * The transcript's image thumbnails in document order (whose they are, name, scheme, lazy, loaded, box width) and the
 * open lightbox, or null when the transcript shows none.
 */
function chatImageObservations(): Record<string, unknown> | null {
  const pictures = [...document.querySelectorAll<HTMLElement>('.chat-images .chat-image-picture')]
  if (pictures.length === 0) return null
  const dialog = $('[role="dialog"].attachment-lightbox')
  const full = dialog === null ? null : $('img.attachment-lightbox-image', dialog)
  return {
    thumbs: pictures.map((picture) => ({
      under: picture.closest('.chat-msg-user') !== null ? 'you' : picture.closest('.chat-tool') !== null ? 'tool' : null,
      name: picture instanceof HTMLImageElement ? picture.alt : picture.getAttribute('aria-label'),
      scheme: picture instanceof HTMLImageElement ? new URL(picture.src).protocol : null,
      lazy: picture instanceof HTMLImageElement && picture.loading === 'lazy',
      loaded: loadedImage(picture),
      width: picture.closest('.chat-image-thumb')?.getBoundingClientRect().width ?? null
    })),
    // Attach as evidence, by each button's accessible name: inside an epic only.
    evidence: [...document.querySelectorAll<HTMLElement>('.chat-image-evidence')].map((button) => button.getAttribute('aria-label')),
    viewer: dialog === null ? null : {
      name: dialog.getAttribute('aria-label'),
      scheme: full instanceof HTMLImageElement ? new URL(full.src).protocol : null,
      loaded: loadedImage(full),
      closeFocused: document.activeElement === buttonNamed('Close', dialog)
    }
  }
}

/** The epic workspace's toast and the Attach as evidence requests that reached the fake main. */
function evidenceObservations(context: Seeded | null): Record<string, unknown> {
  return { toast: text($('.ew-toast span')), requests: context === null ? [] : context.backend.agentChat.callsOf('attachEvidence') }
}

const menuRadios = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]

/** Where clipping starts above `element`: the window's top or, lower, the top of any ancestor that clips or scrolls. */
function clipTop(element: HTMLElement): number {
  let top = 0
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    if (getComputedStyle(node).overflowY !== 'visible') top = Math.max(top, node.getBoundingClientRect().top)
  }
  return top
}

/** Where the model menu sits: the chip just before Send, the menu above it, inside the window and whatever clips it. */
function modelMenuPlacement(chip: HTMLElement, menu: HTMLElement): Record<string, unknown> {
  const row = chip.closest('.chat-composer-row')
  const send = row === null ? null : buttonNamed('Send', row)
  const box = menu.getBoundingClientRect()
  return {
    beforeSend: send !== null && chip.closest('.model-picker')?.nextElementSibling === send,
    upward: box.bottom <= chip.getBoundingClientRect().top,
    inWindow: box.top >= 0 && box.left >= 0 && box.right <= window.innerWidth,
    unclipped: box.top >= clipTop(chip)
  }
}

/** What the open model menu lists: its provider groups, the checked model, More models and the Effort control. */
function modelMenuContents(menu: HTMLElement): Record<string, unknown> {
  const more = $('.model-picker-more', menu)
  const style = getComputedStyle(menu)
  return {
    groups: [...menu.querySelectorAll<HTMLElement>('.model-picker-list [role="group"]')].map((group) => ({
      label: group.getAttribute('aria-label'), models: menuRadios(group).map((item) => text($('.model-picker-name', item)))
    })),
    checked: menuRadios(menu).filter((item) => item.hasAttribute('data-model') && item.getAttribute('aria-checked') === 'true')
      .map((item) => text($('.model-picker-name', item))),
    more: more === null ? null : { name: text(more), expanded: more.getAttribute('aria-expanded') },
    defaults: menuRadios(menu).filter((item) => [...item.querySelectorAll('.model-picker-context')].some((tag) => text(tag)?.endsWith('default') === true))
      .map((item) => text($('.model-picker-name', item))),
    codexPrefix: (menu.closest('.model-picker')?.textContent ?? '').includes('codex/'),
    efforts: menuRadios($('[role="group"][aria-label="Effort"]', menu) ?? document.createElement('div'))
      .map((item) => ({ label: text(item), checked: item.getAttribute('aria-checked') === 'true' })),
    surface: { background: style.backgroundColor, backdropFilter: style.backdropFilter }
  }
}

/** The words a chip prints are not cut: its label fits its box. */
const fits = (label: HTMLElement | null): boolean => label !== null && label.scrollWidth <= label.clientWidth

/** The Antigravity mode chip: its label, its place before the model chip, whether the two chips overlap or clip, and its open menu. */
function modeChipObservations(): Record<string, unknown> | null {
  const chip = $('.mode-chip-button')
  if (chip === null) return null
  const model = $('.model-picker > .model-picker-chip')
  return {
    chip: text($('.model-picker-label', chip)),
    beforeModel: chip.closest('.mode-chip')?.nextElementSibling === model?.closest('.model-picker'),
    overlap: model !== null && intersects(chip.getBoundingClientRect(), model.getBoundingClientRect()),
    clipped: !fits($('.model-picker-label', chip)) || !fits($('.model-picker-label', model ?? document)),
    menu: modeMenuObservations(chip)
  }
}

const intersects = (a: DOMRect, b: DOMRect): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/** The open mode menu's modes, the checked one, the disabled ones with their reason, and where it sits; null while closed. */
function modeMenuObservations(chip: HTMLElement): Record<string, unknown> | null {
  const menu = $('.mode-chip-menu')
  if (menu === null) return null
  const box = menu.getBoundingClientRect()
  const name = (item: HTMLElement): string | null => text($('.model-picker-name', item))
  return {
    labels: [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map(name),
    checked: [...menu.querySelectorAll<HTMLElement>('[aria-checked="true"]')].map(name),
    disabled: [...menu.querySelectorAll<HTMLElement>('[aria-disabled="true"]')].map((item) => ({ label: name(item), reason: text($('.mode-chip-reason', item)) })),
    upward: box.bottom <= chip.getBoundingClientRect().top,
    inWindow: box.top >= 0 && box.left >= 0 && box.right <= window.innerWidth,
    unclipped: box.top >= clipTop(chip)
  }
}

/** The other host's group of the open model menu: its heading, hint, kept mark, rows, disabled rows and refusal, and whether it shows in the menu. */
function hostMenuObservations(menu: HTMLElement): Record<string, unknown> | null {
  const host = $('.model-picker-host', menu)
  if (host === null) return null
  const rows = [...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  const box = host.getBoundingClientRect()
  const list = $('.model-picker-list', menu)!.getBoundingClientRect()
  return {
    name: text($('.model-picker-host-name', host)), hint: text($('.model-picker-hint', host)), kept: $('.model-picker-kept', host) !== null,
    reason: text($('.model-picker-refusal', host)), rows: rows.map((row) => text($('.model-picker-name', row))), disabledRows: rows.filter((row) => row.disabled).length,
    inView: box.top >= list.top - 1 && box.top < list.bottom, afterCurrent: host.previousElementSibling !== null
  }
}

/** The one-line notices that mark a chat's move to another host. */
const hostChangeLines = (): string[] => [...document.querySelectorAll('.chat-notice')].map((notice) => text(notice) ?? '').filter((line) => line.startsWith('Moved to'))

/** The model-picker state's chip and its open menu; null on a page without both. */
function modelPickerObservations(): Record<string, unknown> | null {
  const menu = $('.model-picker > .model-picker-menu')
  const chip = menu === null ? null : $('.model-picker-chip', menu.closest('.model-picker') ?? document)
  if (chip === null || menu === null) return null
  return { chip: text($('.model-picker-label', chip)), ...modelMenuPlacement(chip, menu), ...modelMenuContents(menu), host: hostMenuObservations(menu) }
}

/**
 * DM-1103's Codex chat states: the composer's agent chip, the closed model chip, the tool cards (name, summary and
 * status), the streaming reply's text, whether Stop shows, and the docked approval card's buttons; null outside a Codex chat.
 */
function codexObservations(): Record<string, unknown> | null {
  const agent = $('.chat-composer-chip[aria-label^="Agent: "]')
  if (text(agent) !== 'Magos · Codex') return null
  const card = $('.agent-prompt[role="alertdialog"]')
  return {
    agent: text(agent),
    model: text($('.model-picker-label')),
    tools: [...document.querySelectorAll<HTMLElement>('.agent-chat li.chat-tool')].map((tool) => ({
      name: tool.getAttribute('aria-label'), summary: text($('.chat-tool-summary', tool)), status: text($('.pill', tool))
    })),
    stream: [...($('.agent-chat-stream')?.children ?? [])].filter((part) => !part.matches('.chat-msg-who, .agent-chat-thinking')).map(text).join(' ') || null,
    stop: $('form.chat-composer button[aria-label="Stop"]') !== null,
    approvalButtons: card === null ? null : [...card.querySelectorAll('button')].map(text)
  }
}

/** The header's Desktop control toggle, while it is off. */
const desktopToggle = (): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('.agent-chat-header button')].find((button) => text(button) === 'Desktop control: Off') ?? null

/**
 * The chat header's desktop control (DM-1165): the toggle, the badge (its text, role and the WCAG contrast of its text on
 * its fill, with the fill's alpha: an opaque fill keeps that contrast over any glass or backdrop behind the header), Stop,
 * the Starting/Ending note and the Ended line, and the tree rows that carry the lock; null with none of them.
 */
function desktopObservations(): Record<string, unknown> | null {
  const header = $('.agent-chat-header')
  const badge = $('.agent-chat-desktop-badge')
  const locks = [...document.querySelectorAll<HTMLElement>('.at-desktop-lock')]
  if (header === null || ($('.agent-chat-desktop') === null && locks.length === 0)) return null
  const toggle = desktopToggle()
  return {
    toggle: toggle === null ? null : { text: text(toggle), pressed: toggle.getAttribute('aria-pressed') },
    badge: badge === null ? null : { text: text(badge), role: badge.getAttribute('role'), ...badgeLegibility(badge) },
    stop: [...header.querySelectorAll('button')].some((button) => text(button) === 'Stop desktop control'),
    note: text($('.agent-chat-desktop-note')),
    ended: text($('.agent-chat-desktop-ended')),
    locks: locks.map((lock) => ({ row: lock.closest('[role="treeitem"]')?.getAttribute('aria-label') ?? null, name: lock.getAttribute('aria-label') }))
  }
}

/** The badge's fill alpha and the WCAG contrast of its text on that fill, to two decimals. */
function badgeLegibility(badge: HTMLElement): { fillAlpha: number; contrast: number } {
  const style = getComputedStyle(badge)
  const fill = rgbaOf(style.backgroundColor)
  const [light, dark] = [luminance(rgbaOf(style.color)), luminance(fill)].sort((x, y) => y - x)
  return { fillAlpha: fill.a, contrast: Math.round((light + 0.05) / (dark + 0.05) * 100) / 100 }
}

/** A start surface's Model field (`CatalogModelChoice`): its label, the dialog it is in (null outside one) and its hint. */
function modelChoiceObservations(): Record<string, unknown> | null {
  const field = $('[role="dialog"] .model-choice') ?? $('.model-choice')
  if (field === null) return null
  const dialog = field.closest<HTMLElement>('[role="dialog"]')
  return { label: text($('.field-label', field)), dialog: dialog === null ? null : accessibleName(dialog), hint: text($('.field-hint', field)) }
}

/** A composer's rendered height in px: the idle one shows Send, the busy one Stop; null without such a composer. */
function composerHeight(button: 'Send' | 'Stop'): number | null {
  const form = [...document.querySelectorAll<HTMLElement>('form.chat-composer')].find((card) => $(`button[aria-label="${button}"]`, card))
  return form === undefined ? null : Math.round(form.getBoundingClientRect().height)
}

/**
 * The review's summary of the image and polish states: composer image chips and transcript thumbnails counted, the idle and
 * busy composer heights, the Copy buttons shown, the Worked for rows' text, the role card names and the question's checked count.
 */
function polishObservations(): Record<string, unknown> {
  const question = $('.agent-prompt .agent-prompt-multi')
  return {
    imageChips: document.querySelectorAll('.chat-image-chip').length,
    thumbnails: document.querySelectorAll('.chat-images .chat-image-picture').length,
    composerHeights: { idle: composerHeight('Send'), busy: composerHeight('Stop') },
    copyButtons: document.querySelectorAll('.copy-button').length,
    workedForRows: [...document.querySelectorAll<HTMLElement>('.chat-work-toggle')].map((toggle) => (toggle.textContent ?? '').replace('›', '').trim()),
    roleNames: [...document.querySelectorAll<HTMLElement>('.arp .arc [role="radio"]')].map(accessibleName),
    checkedCount: question === null ? null : question.querySelectorAll('input[type="checkbox"]:checked').length
  }
}

/** The Browser panel's control buttons a person can see, of Stop agent, Take control and Hand back, in that order. */
const BROWSER_CONTROLS = ['Stop agent', 'Take control', 'Hand back']

/** The panel's ownership badge, tab titles and control buttons: whether Stop agent is on and what the toggle reads. */
function browserControlObservations(panel: HTMLElement): Record<string, unknown> {
  const stop = buttonNamed('Stop agent', panel)
  return {
    badge: text($('[aria-label="Browser owner"]', panel)),
    tabs: [...panel.querySelectorAll('.bp-tab-title')].map(text),
    stopEnabled: stop === null ? null : !stop.disabled,
    toggle: text(buttonNamed('Take control', panel) ?? buttonNamed('Hand back', panel)),
    controls: BROWSER_CONTROLS.filter((name) => buttonNamed(name, panel) !== null)
  }
}

/** The page area's own note, and the preview-only label the preview draws over it while it holds none. */
function browserPageObservations(content: HTMLElement | null): { page: string | null; pageStandIn: string | null } {
  const standIn = content === null ? 'none' : getComputedStyle(content, '::before').content
  return { page: text(content), pageStandIn: standIn === 'none' || standIn === 'normal' ? null : standIn.replace(/^"|"$/g, '') }
}

/**
 * The Browser panel's chrome as a person reads it, the stage the widened rail shares, the rail as it stood on its Agents
 * tab, the chat's site card and the open Sites popover's origins; null without a panel.
 */
function browserObservations(): Record<string, unknown> | null {
  const panel = $('section.bp')
  if (panel === null) return null
  const enabled = $('input[role="switch"]', panel)
  const address = $('input[aria-label="Private tab address"]', panel)
  const sites = $('.bp-sites-popover', panel)
  const content = $('.bp-content', panel)
  return {
    ...browserControlObservations(panel),
    enabled: enabled instanceof HTMLInputElement ? enabled.checked : null,
    ...browserPageObservations(content),
    privateAddress: address instanceof HTMLInputElement ? address.value : null,
    stageWidth: $('section.eap')?.getBoundingClientRect().width ?? null,
    agentsRail,
    siteCard: siteCardObservations($('section.agent-chat .origin-prompt'), $('section.agent-chat .chat-composer')),
    panelSiteCard: siteCardObservations($('.origin-prompt', panel), content),
    sites: sites === null ? null : [...sites.querySelectorAll('.bp-sites-origin')].map(text),
    sitesInPanel: sites === null ? null : boxInside(sites.getBoundingClientRect(), panel.getBoundingClientRect()),
    camera: cameraObservations($('.bp-camera-popover', panel), panel)
  }
}

/** The camera's popover: its thumbnail loaded, each button and whether it is on, its notes, and that it stays in the panel. */
function cameraObservations(shot: HTMLElement | null, panel: HTMLElement): Record<string, unknown> | null {
  if (shot === null) return null
  const thumb = $('img.bp-camera-thumb', shot)
  return {
    thumbLoaded: thumb instanceof HTMLImageElement && thumb.complete && thumb.naturalWidth > 0,
    buttons: [...shot.querySelectorAll('button')].map((button) => ({ text: text(button), enabled: !button.disabled })),
    notes: [...shot.querySelectorAll('.bp-camera-note')].map(text),
    inPanel: boxInside(shot.getBoundingClientRect(), panel.getBoundingClientRect())
  }
}

/**
 * A docked site card: its heading, label and buttons, and whether it sits wholly above what follows it (the chat's
 * composer, or the Browser panel's page area the native view covers).
 */
function siteCardObservations(card: HTMLElement | null, next: HTMLElement | null): Record<string, unknown> | null {
  if (card === null) return null
  return {
    heading: text($('h3', card)),
    label: card.getAttribute('aria-label'),
    buttons: [...card.querySelectorAll('button')].map(text),
    above: next === null ? null : card.getBoundingClientRect().bottom <= next.getBoundingClientRect().top
  }
}

/**
 * The Antics observations: the stage, the bubble, the open menu over it, the poke, the backdrop, and a seeking state's
 * frames run on the simulated clock (null for a state whose frames run as the browser paints).
 */
function anticsSurfaceObservations(): Record<string, unknown> {
  return { antics: anticsObservations(), bubble: bubbleObservations(), bubbleBehindPane: bubbleBehindPane(), menuOverBubble: menuOverBubble(),
    poke: pokeObservations(), backdrop: backdropObservations(), seekFrames: parked === null ? null : parked.frames, anchorDock }
}

/** The composer's host chips and the chat header's desktop control: models, modes, moves and the locks. */
function hostObservations(): Record<string, unknown> {
  return {
    modelPicker: modelPickerObservations(), modeChip: modeChipObservations(), codex: codexObservations(), hostChanges: hostChangeLines(),
    desktop: desktopObservations(), desktopLock: desktopLockObservations(), modelChoice: modelChoiceObservations()
  }
}

function observe(state: string, context: Seeded | null): Record<string, unknown> {
  const view = $('[role="group"][aria-label="View"]')
  const agentLabel = $('.ew-toggle-agent strong')
  return {
    state,
    viewButtons: view === null ? [] : [...view.querySelectorAll('button')].map((button) => text(button)),
    agentFontWeight: agentLabel === null ? null : getComputedStyle(agentLabel).fontWeight,
    header: headerObservations(),
    planGraph: $('[aria-label="Plan graph"]') !== null,
    planList: $('[aria-label="Plan list"]') !== null,
    scorecard: $('section.es') !== null,
    agentChatRegion: $('section[aria-label="Agent chat"]') !== null,
    ...railObservations(),
    treeRows: [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].map((row) => ({
      name: row.getAttribute('aria-label'),
      level: Number(row.getAttribute('aria-level')),
      expanded: row.hasAttribute('aria-expanded') ? row.getAttribute('aria-expanded') === 'true' : null,
      selected: row.getAttribute('aria-selected') === 'true'
    })),
    finishedExpandedAtStart: context?.finishedExpandedAtStart ?? null,
    ...todoObservations(),
    changesHeader: text($('.acc-header')),
    cardHeading: text($('.agent-prompt h3')),
    cardRequest: text($('.agent-prompt .agent-prompt-request')),
    cardArbitration: text($('.agent-prompt .agent-prompt-arbitration')),
    questionCard: questionObservations(), formCard: formObservations(), singleCard: singleObservations(), dockedCard: dockedCardObservations(),
    approvalRecord: text($('.chat-approval-card')),
    glass: glassObservations(),
    rolePicker: rolePickerObservations(), agentChoice: agentChoiceObservations(),
    newChat: newChatObservations(),
    needsYouHeader: text($('.at-header')),
    badgedRows: document.querySelectorAll('button.at-needs').length,
    ticketPanel: $('.tp') !== null,
    settingsControls: [...document.querySelectorAll<HTMLElement>('.preview-settings :is(input, textarea, select, button)')].map(accessibleName),
    summoned: summonedObservations(),
    agentsPressed: $('.agent-chat-agents')?.getAttribute('aria-pressed') ?? null,
    composers: composerObservations(),
    transcript: transcriptObservations(),
    mail: mailObservations(context?.chatMail ?? null),
    agentTabs: agentTabsObservations(), techmarine: techmarineObservations(), epicTechmarine: epicTechmarineObservations(),
    workedFor: workedForObservations(),
    chatImages: chatImageObservations(),
    evidence: evidenceObservations(context),
    ...hostObservations(),
    ...deliveryObservations(),
    ...polishObservations(),
    browserPanel: browserObservations(), dialog: dialogObservations(), appearance: appearanceObservations(),
    ...anticsSurfaceObservations(), errors: [...window.__errors]
  }
}

function publish(observations: Record<string, unknown>): void {
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = 'observations'
  script.textContent = JSON.stringify(observations)
  script.dataset.ready = '1'
  document.body.append(script)
}

// ---------------------------------------------------------------------------------------------- mount

/** The shell's mail store over the seeded mailboxes, tracking the preview's folder. */
function epicMailStore(context: Seeded): AgentMailStore {
  context.backend.chats.mail = context.chatMail
  const store = createAgentMailStore(context.chatMail)
  store.track([FOLDER.path])
  return store
}

function seeded(): Seeded {
  const backend = new FakeBackend(scenario({ saved: planWithTreeTickets(), run: RUN }))
  const chatApi = new FakeAgentChat()
  return {
    backend, chatApi, busyChatApi: new FakeAgentChat(), chatMail: new FakeChatMail(), epicMail: false,
    clock: createManualClock(agentChatScenarioClockStart), chats: [ORCHESTRATOR], agents: [], statuses: {},
    folder: FOLDER, finishedExpandedAtStart: null, landing: null, techmarineSwitch: false, backdrop: 'antics', fixRepair: () => undefined
  }
}

/** The standalone Magos chat over its mailbox, under the shell's mail store. */
function mailChat(context: Seeded): JSX.Element {
  const dm = new FakeDm()
  dm.agentChat = context.chatApi
  dm.chats.mail = context.chatMail
  window.dm = dm
  const store = createAgentMailStore(context.chatMail)
  store.track([FOLDER.path])
  return <ClockContext.Provider value={context.clock}><AgentMailContext.Provider value={store}><div className="preview-chat">
    <AgentChat folder={FOLDER.path} chatId={MAIL_CHAT} agentLabel="Magos" agentChip="Magos · Skitarii" context="dark-mechanicus" api={context.chatApi} />
  </div></AgentMailContext.Provider></ClockContext.Provider>
}

/** The folder New chat dialog; a Skitarii folder's (`newChatModel`) asks for the model from the seeded catalog too. */
function newChatDialog(mount: 'newChat' | 'newChatModel', context: Seeded): JSX.Element {
  if (mount === 'newChat') {
    return <div className="preview-roles"><FirstPromptDialog roles onSubmit={async () => false} onClose={() => undefined} /></div>
  }
  const dm = new FakeDm()
  dm.agentChat = context.chatApi
  window.dm = dm
  return <div className="preview-roles">
    <FirstPromptDialog roles catalog={{ folder: FOLDER.path, agent: 'omp' }} onSubmit={async () => false} onClose={() => undefined} />
  </div>
}

/**
 * The folder chat mount (`chat`, or `models` with its Skitarii models), under `chatId` (which also seeds its Antics
 * scene) and the chat record `chat` (a run's orchestrator unless a state sets one), inside the app's Appearance provider
 * with the state's backdrop (`antics` unless it sets one).
 */
function folderChat(context: Seeded, modelCatalog: ChatModelCatalog | null, { chatId = 'fixture-chat', chat = { role: 'orchestrator', runId: 'rn_fixture' }, watchOnly }: Pick<StateDef, 'chatId' | 'chat' | 'watchOnly'>): JSX.Element {
  const dm = new FakeDm()
  dm.agentChat = context.chatApi
  dm.settings.appearance = { ...dm.settings.appearance, backdrop: context.backdrop }
  window.dm = dm
  return <ClockContext.Provider value={context.clock}><AppearanceProvider><div className="preview-chat">
    <AgentChat folder={null} chatId={chatId} agentLabel="Magos" agentChip={modelCatalog === 'codex' ? 'Magos · Codex' : 'Magos · Skitarii'}
      context="dark-mechanicus" api={context.chatApi} rail="toggle" chat={chat} modelCatalog={modelCatalog} watchOnly={watchOnly} />
  </div></AppearanceProvider></ClockContext.Provider>
}

/** The Settings mounts: Notifications & approvals (`settings`), or Appearance (`appearance`) with the state's backdrop. */
function settingsPage(mount: 'settings' | 'appearance', context: Seeded): JSX.Element {
  const dm = new FakeDm()
  dm.settings.appearance = { ...dm.settings.appearance, backdrop: context.backdrop }
  window.dm = dm
  return <ToastProvider scheduler={browserScheduler}><AppearanceProvider><div className="preview-settings">
    {mount === 'settings' ? <NotificationSettings /> : <AppearanceSettings />}
  </div></AppearanceProvider></ToastProvider>
}

function render(mount: Mount, context: Seeded, definition: Pick<StateDef, 'chatId' | 'chat' | 'watchOnly'>): JSX.Element {
  if (mount === 'roles') {
    return <div className="preview-roles"><AgentRolePicker onChoose={() => undefined} /></div>
  }
  if (mount === 'newChat' || mount === 'newChatModel') return newChatDialog(mount, context)
  if (mount === 'settings' || mount === 'appearance') return settingsPage(mount, context)
  const clock: Clock = context.clock
  const page = { chat: folderChat, models: folderChat, codexModels: folderChat, mail: mailChat, techmarine: techmarinePage, kanban: kanbanPage }[mount as string]
  if (page !== undefined) return page(context, mount === 'models' ? 'omp' : mount === 'codexModels' ? 'codex' : null, definition)
  if (mount === 'composer') {
    const dm = new FakeDm()
    dm.agentChat = context.chatApi
    window.dm = dm
    const pane = (label: string, chatId: string, api: FakeAgentChat): JSX.Element => <div className="preview-chat" aria-label={label}>
      <AgentChat folder={null} chatId={chatId} agentLabel="Magos" agentChip="Magos · Skitarii" context="dark-mechanicus" api={api} />
    </div>
    return <ClockContext.Provider value={clock}><div className="preview-composer">
      {pane('Idle Magos', 'fixture-chat', context.chatApi)}
      {pane('Busy Magos', 'fixture-busy-chat', context.busyChatApi)}
    </div></ClockContext.Provider>
  }
  return epicWorkspace(context)
}

/** The epic workspace over the seeded backend: the epic mount, and the main column of the Techmarine page. */
function epicWorkspace(context: Seeded): JSX.Element {
  window.dm = context.backend
  return <ClockContext.Provider value={context.clock}><ViewMemoryContext.Provider value={createViewMemory()}>
    <AgentMailContext.Provider value={context.epicMail ? epicMailStore(context) : null}><div className="preview-epic-agent">
      <EpicWorkspace folder={context.folder} epicId="ep_1" refreshToken={0} onChanged={() => undefined} onOpenEpic={() => undefined}
        onDeleted={() => undefined} orchestration={fakeOrchestration({ chats: context.chats, agents: context.agents, statuses: context.statuses })}
        landing={context.landing} onLanded={() => undefined} />
    </div></AgentMailContext.Provider>
  </ViewMemoryContext.Provider></ClockContext.Provider>
}

/**
 * The Techmarine's surfaces on one page: the sidebar's chat rows (the Techmarine selected among the epic's chats), the
 * folder chat view's header for its record, and the epic's Agent stage with its tab, tree root and docked approval.
 */
function techmarinePage(context: Seeded): JSX.Element {
  const rows = [TECHMARINE, { ...ORCHESTRATOR, agent: 'omp' }, { ...PLANNER, agent: 'omp' }]
  return <div className="preview-techmarine">
    <aside className="sidebar preview-techmarine-side" aria-label="Chats">
      <ul className="chat-list">
        {rows.map((chat) => <li key={chat.id}>
          <ChatRow chat={chat} agents={context.agents} signInWaiting={false} selected={chat.id === TECHMARINE.id}
            onOpen={() => undefined} onRename={() => undefined} onDelete={() => undefined} />
        </li>)}
      </ul>
    </aside>
    <div className="preview-techmarine-main">
      <ChatHeader chat={TECHMARINE} agentName="Skitarii" fact="Running"
        surfaceTarget={context.techmarineSwitch ? { folder: FOLDER.path, agentKind: 'omp' } : undefined} />
      {epicWorkspace(context)}
    </div>
  </div>
}

/** The states the capture also takes at a fixed width, as `<state>-1024` and `<state>-1440`. */
const SIZED_STATES: Record<string, true> = {
  'agent-composer': true, 'agent-role-picker': true, 'epic-agent-tabs': true, 'agent-glass': true, 'epic-agent-glass': true,
  'question-form': true, 'question-checklist-long': true, 'question-radio-list': true, 'question-single': true, 'question-html-form': true,
  'question-form-decline': true, 'browser-empty': true, 'browser-agent': true, 'browser-person': true, 'browser-stopped': true,
  'browser-private': true, 'browser-origin': true, 'browser-origin-page': true, 'browser-origin-person': true, 'browser-sites': true,
  'browser-origin-terminal': true, 'browser-camera': true, 'browser-camera-terminal': true, 'techmarine-chip': true, 'techmarine-gui': true,
  'epic-techmarine-tab': true, 'antics-folder': true, 'antics-epic': true, 'antics-lexmechanic': true, 'antics-wave': true,
  'antics-stumble': true, 'antics-bubble': true, 'antics-bubble-epic': true, 'antics-bubble-behind-pane': true,
  'antics-bubble-behind-pane-epic': true, 'antics-bubble-menu': true, 'antics-poke': true, 'antics-still': true, 'antics-off': true,
  'antics-techmarine-lead': true, 'antics-techmarine-repairing': true, 'antics-techmarine-fixed': true, 'epic-agent-dialog': true,
  'antigravity-chat': true, 'antigravity-mode-menu': true,
  'model-menu-two-hosts': true, 'model-menu-move-disabled': true, 'transcript-host-change': true,
  'antics-floor-anchor': true, 'antics-floor-anchor-epic': true, 'antics-floor-anchor-docked': true, 'antics-floor-anchor-docked-epic': true,
  'codex-model-picker': true, 'codex-model-chosen': true, 'codex-transcript': true, 'codex-approval': true, 'codex-question': true,
  'summoned-agent-tree': true, 'summoned-agent-open': true,
  'desktop-header-off': true, 'desktop-header-starting': true, 'desktop-header-on': true, 'desktop-header-ended': true, 'desktop-tree-lock': true,
  'desktop-antigravity-off': true, 'desktop-antigravity-on': true,
  'desktop-locked-checkpoint': true, 'desktop-locked-kanban': true, 'desktop-locked-origin': true, 'desktop-locked-elsewhere': true
}

/** The definition a `?state=` names: a sized state's is its unsized one's. */
function definitionOf(state: string): StateDef | undefined {
  const base = state.replace(/-(1024|1440)$/, '')
  return base === state || SIZED_STATES[base] === true ? STATES[base] : undefined
}

/**
 * The states laid out for the room a one-line composer leaves in their window, which open with the person's composer
 * dragged to one line (DM-1250's stored size, `MIN_HEIGHT`). DM-1250 made the composer a fixed, person-resizable three
 * lines, 42 px taller than the one-line composer these states were drawn for. At 1024x768 that closes the epic Agent
 * tab's floor band (the band never squeezes the transcript under `MIN_TRANSCRIPT`), so no dooder or bubble stands in
 * it; it squeezes a docked form or multi-select card to the transcript's minimum, so its checked defaults scroll out of
 * view; and it lowers the Browser rail's narrow stage until the catwalk's cogitator no longer clears the floor
 * stations. The default three-line composer at those windows stays captured by every other state (`antics-epic-1024`
 * with its band closed, the question cards' fields scrolling with Submit in view, `question-html-form-1024`).
 */
const ONE_LINE_COMPOSER_STATES: Record<string, true> = {
  'antics-bubble-epic-1024': true, 'antics-bubble-behind-pane-epic-1024': true, 'antics-floor-anchor-epic-1024': true,
  'antics-techmarine-lead-1024': true, 'antics-techmarine-repairing-1024': true, 'antics-techmarine-fixed-1024': true,
  'question-multi': true, 'question-form-1024': true, 'browser-origin-1024': true, 'browser-origin-page-1024': true,
  'browser-origin-person-1024': true
}

async function main(): Promise<void> {
  // One Electron profile serves every state: no rail, card or view memory may carry over from the previous one.
  window.localStorage.clear()
  const state = new URLSearchParams(window.location.search).get('state') ?? ''
  if (ONE_LINE_COMPOSER_STATES[state] === true) window.localStorage.setItem(COMPOSER_RESIZE.key, JSON.stringify({ height: MIN_HEIGHT, width: null }))
  measureFrames()
  const definition = definitionOf(state)
  if (definition === undefined) {
    window.__errors.push(`Unknown state "${state}"`)
    publish(observe(state, null))
    return
  }
  const context = seeded()
  definition.seed?.(context)
  if (definition.seek) parked = createSeek()
  createRoot(document.getElementById('root')!).render(render(definition.mount, context, definition))
  try {
    await definition.reach(context)
    await sleep(300)
  } catch (cause) {
    window.__errors.push(cause instanceof Error ? cause.message : String(cause))
  }
  publish(observe(state, context))
}

void main()
