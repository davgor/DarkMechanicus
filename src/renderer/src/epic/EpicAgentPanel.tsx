/**
 * The epic's Agent stage: the selected agent's chat in the centre and the epic's agent tree in a right rail. A root
 * is a chat bound to the epic, or the Techmarine of an open repair the epic's Magos escalated, whose chat lives in the
 * Dark Mechanicus source folder: everything shown for it (transcript, composer, needs-you, rail, Browser) reads that
 * folder. A subagent is a thread of a loaded transcript, shown read-only with a composer that relays the person's
 * message through the chat that owns the thread.
 */
import './epicAgentPanel.css'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AgentTodoPhase } from '../../../shared/agents/agentChat'
import type { ChatItem, ChatRecord } from '../../../shared/agents/chat'
import { AgentChangesCard } from '../agentChat/AgentChangesCard'
import { AgentChat } from '../agentChat/AgentChat'
import type { ChatEpic } from '../agentChat/ChatImages'
import { ChatComposer } from '../agentChat/ChatComposer'
import { todoProgress, todoProgressLabel, withoutTodoCalls } from '../agentChat/todoPanelModel'
import { useAgentChat } from '../agentChat/useAgentChat'
import { ChatImagesContext, type ChatImagesHandle } from '../agentChat/useChatImages'
import { useNeedsYou } from '../agentChat/useNeedsYou'
import { AgentTree, type NeedsYouControls } from '../agentTree/AgentTree'
import { buildAgentTree, type AgentTreeNode, type AgentTreeNodeInput } from '../agentTree/agentTreeModel'
import { ChatTranscript } from '../agents/ChatTranscript'
import { agentName } from '../agents/agentText'
import { withLegacyNames } from '../agents/threadModel'
import { errorMessage } from '../api/dm'
import { BrowserEpicContext } from '../browser/BrowserCamera'
import { browserRailTab } from '../browser/BrowserPanel'
import { RightRail, type RailReveal, type RailTab } from '../components/RightRail'
import { EpicRolePicker } from './AgentPickerDialog'
import { AgentTabStrip } from './AgentTabStrip'
import {
  activeOrchestratorId, defaultAgentChatId, epicAgentNodes, epicChats, owningChatId, relayMessage, threadTranscript,
  type EpicAgentNodesInput, type LoadedTranscript
} from './epicAgentsView'
import { agentRows, needsYouRows, type NeedsYouCount } from './needsYou'
import { repairTabName } from './agentTabs'
import { useEpicRepairs, type EpicRepair } from './useEpicRepairs'
import type { WorkspaceHandle } from './useWorkspace'
import { useWatchedMailFolders } from '../agents/useAgentMail'
import { AnticsBand, AnticsStage } from '../antics/AnticsStage'
import { bubbleLines } from '../antics/bubbles'
import type { StageCast } from '../antics/cast'
import { useAnticsCast } from '../antics/useAnticsCast'
import { useBackdrop } from '../settings/appearance'
import type { OpenRepair } from '../../../shared/agents/toolingRecovery'
import { chatModelCatalog } from '../../../shared/agents/models'
import { useDesktopControlOwners } from '../agentChat/useDesktopControlOwners'

/** Where a root chat lives: its folder and that folder's attachment key (null when it is not listed), and a Techmarine's tab name. */
interface ChatPlace {
  folder: string
  folderKey: string | null
  name?: string
}

/** A watched chat's transcript plus its to-do lists by thread ('' is the chat's own). */
interface WatchedChat extends LoadedTranscript {
  todos: ReadonlyMap<string, AgentTodoPhase[]>
}

/** Subscribes to one chat's structured transcript and reports it; renders nothing. */
function TranscriptFeed({ folder, chatId, onLoaded }: {
  folder: string
  chatId: string
  onLoaded(chatId: string, transcript: WatchedChat): void
}): null {
  const { state } = useAgentChat({ folder, chatId })
  useEffect(() => {
    onLoaded(chatId, { items: state.items, busy: state.status === 'busy', todos: state.todos })
  }, [chatId, onLoaded, state.items, state.status, state.todos])
  return null
}

function useTranscripts(): [ReadonlyMap<string, WatchedChat>, (chatId: string, transcript: WatchedChat) => void] {
  const [transcripts, setTranscripts] = useState<ReadonlyMap<string, WatchedChat>>(() => new Map())
  const onLoaded = useCallback((chatId: string, transcript: WatchedChat) => {
    setTranscripts((previous) => new Map(previous).set(chatId, transcript))
  }, [])
  return [transcripts, onLoaded]
}

/** A row's mono `closed/total` from the agent's recorded to-do phases; nothing without a list. */
function TodoProgress({ phases }: { phases: readonly AgentTodoPhase[] }): JSX.Element | null {
  const label = todoProgressLabel(phases)
  if (label === null) return null
  const { closed, total } = todoProgress(phases)
  return <span className="at-todos" role="img" aria-label={`To-dos ${closed} of ${total} done`}>{label}</span>
}

/** A GUI chat row's own to-do progress; reading only, so listing an agent never starts it. */
function AgentRowTodos({ folder, chatId }: { folder: string; chatId: string }): JSX.Element | null {
  const { state } = useAgentChat({ folder, chatId }, { autoStart: false })
  return <TodoProgress phases={state.todos.get('') ?? []} />
}

/** No chat is bound to the epic yet: start its Lexmechanic or Magos from the role cards. */
function NoAgents({ ws }: { ws: WorkspaceHandle }): JSX.Element {
  return (
    <div className="eap-empty">
      <p className="ew-empty">No agents yet</p>
      <EpicRolePicker ws={ws} />
    </div>
  )
}

/**
 * A terminal chat's actions: the epic has no terminal kit, so it links to the chat or switches it to the GUI. Main
 * owns the switch (it refuses while the terminal is live), so the epic never talks to the chat's GUI process directly.
 * Both name the folder the chat lives in: a Techmarine's is the source folder, not the epic's.
 */
function SurfaceActions({ ws, place, chat }: { ws: WorkspaceHandle; place: ChatPlace; chat: ChatRecord }): JSX.Element {
  const [switching, setSwitching] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function switchToGui(): Promise<void> {
    setSwitching(true)
    setProblem(null)
    try {
      const result = await window.dm.agentChat.setSurface({ folder: place.folder, chatId: chat.id, surface: 'gui' })
      if (result.ok) await ws.orchestration.onChatsChanged()
      else setProblem(result.error.message)
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setSwitching(false)
    }
  }
  const openTerminal = (): void => {
    if (place.folder === ws.folder.path) ws.orchestration.onOpenChat(chat.id)
    else ws.orchestration.onOpenChatIn(place.folder, chat.id)
  }
  return (
    <>
      <div className="eap-actions">
        <button className="btn" type="button" onClick={openTerminal}>Open terminal</button>
        <button className="btn btn-primary" type="button" disabled={switching} onClick={() => void switchToGui()}>Switch to GUI</button>
      </div>
      {problem !== null && <p role="alert" className="ew-notice-error">{problem}</p>}
    </>
  )
}

function TerminalChat({ ws, place, chat, name }: { ws: WorkspaceHandle; place: ChatPlace; chat: ChatRecord; name: string }): JSX.Element {
  return (
    <section className="eap-terminal" aria-label={`${name} chat`}>
      <h2>{chat.title}</h2>
      <p className="ew-empty">This chat runs in a terminal.</p>
      <SurfaceActions ws={ws} place={place} chat={chat} />
    </section>
  )
}

/**
 * A subagent's thread, read-only. The relay composer is offered only while the owning chat runs in the GUI: sending
 * to a terminal chat's GUI bridge would start a hidden process behind its terminal, so a terminal owner offers its
 * terminal and the switch to the GUI instead.
 */
function ThreadView({ ws, place, owner, ownerName, threadId, name, items }: {
  ws: WorkspaceHandle
  place: ChatPlace
  owner: ChatRecord
  ownerName: string
  threadId: string
  name: string
  items: readonly ChatItem[]
}): JSX.Element {
  // Legacy threads are numbered over the whole chat before the subset is taken, so nested ones keep their tree names.
  const entries = useMemo(() => withoutTodoCalls(threadTranscript(withLegacyNames(items), threadId)), [items, threadId])
  return (
    <section className="agent-chat" aria-label={`${name} thread`}>
      <header className="agent-chat-header glass"><h2>{name}</h2></header>
      <div className="agent-chat-scroll glass-strong" data-antics-empty="">
        {entries.length === 0 && <p className="agent-chat-empty">Nothing in this thread yet.</p>}
        <ChatTranscript folder={place.folder} agentName={name} entries={entries} />
      </div>
      <AnticsBand />
      {owner.surface === 'gui'
        ? <RelayComposer folder={place.folder} context={ws.data.epic.title} ownerId={owner.id} ownerName={ownerName} threadId={threadId}
          name={name} />
        : <div className="eap-terminal">
          <p className="ew-empty">{ownerName} runs in a terminal. Message this worker there, or switch {ownerName} to the GUI.</p>
          <SurfaceActions ws={ws} place={place} chat={owner} />
        </div>}
    </section>
  )
}

/** Sends the person's text to the owning chat inside the fixed relay marker; the thread's label is never part of it. */
function RelayComposer({ folder, context, ownerId, ownerName, threadId, name }: {
  folder: string
  context: string
  ownerId: string
  ownerName: string
  threadId: string
  name: string
}): JSX.Element {
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  async function send(text: string): Promise<boolean> {
    setSending(true)
    setProblem(null)
    try {
      const result = await window.dm.agentChat.send({ folder, chatId: ownerId, text: relayMessage(threadId, text) })
      if (!result.ok) setProblem(result.error.message)
      return result.ok
    } catch (error) {
      setProblem(errorMessage(error))
      return false
    } finally {
      setSending(false)
    }
  }
  return (
    <ChatComposer id={`eap-relay-${threadId}`} chatId={ownerId} label={`Message ${name}`} placeholder={`Message ${name} (through ${ownerName})…`}
      note={`Your message goes through ${ownerName}, which passes it to this worker.`} agent={name} context={context} queued={0}
      maxLength={18_000} disabled={false} acting={sending} busy={false} error={problem} send={send} />
  )
}

function railTabs(nodes: AgentTreeNodeInput[], { selectedId, onSelect, now, changes, needsYou, progress, desktopControl, browser }: {
  selectedId: string | null
  onSelect: (id: string) => void
  now: number
  changes: ReactNode
  needsYou: NeedsYouControls
  progress: (node: AgentTreeNode) => ReactNode
  /** The chats holding desktop control: their root row shows the lock. */
  desktopControl: ReadonlySet<string>
  browser: RailTab
}): RailTab[] {
  const tree = buildAgentTree(nodes)
  const { needsYou: waiting, working } = tree.counts
  const badge: RailTab['badge'] = waiting > 0
    ? { text: String(waiting), tone: 'attention' }
    : working > 0 ? { text: String(working), tone: 'running' } : undefined
  return [{
    id: 'agents',
    label: 'Agents',
    icon: 'agent',
    ...(badge === undefined ? {} : { badge }),
    content: <>
      <AgentTree tree={tree} selectedId={selectedId} onSelect={onSelect} now={now} label="Epic agents" needsYou={needsYou}
        progress={progress} desktopControl={desktopControl} />
      {changes}
    </>
  }, browser]
}

/**
 * One selected thread: a summoned agent is a chat of its own, shown live with a composer that writes to it and never
 * through its parent; any other subagent is its read-only thread with the owner's relay.
 */
function ThreadPane({ ws, place, owner, ownerName, thread, threadId, items, epic }: {
  ws: WorkspaceHandle
  place: ChatPlace
  owner: ChatRecord
  ownerName: string
  thread: AgentTreeNodeInput | undefined
  threadId: string
  items: readonly ChatItem[]
  epic: ChatEpic
}): JSX.Element {
  const name = thread?.name ?? 'Subagent'
  const child = thread?.child
  if (child === undefined) return <ThreadView ws={ws} place={place} owner={owner} ownerName={ownerName} threadId={threadId} name={name} items={items} />
  return <AgentChat folder={place.folder} folderKey={place.folderKey} chatId={child.chatId} agentLabel={name}
    agentChip={child.host === null ? name : `${name} · ${child.host}`} context={ws.data.epic.title} epic={epic}
    browser={window.dm.browser} terminal={false} backdrop={false} />
}

/** The selected root's chat (GUI or terminal), one of its threads, or a summoned agent's own chat, read in its own folder; a GUI chat shares its composer's images. */
function CentrePane({ ws, place, chat, threadId, nodes, items, epic, shareImages }: {
  ws: WorkspaceHandle
  place: ChatPlace
  chat: ChatRecord
  threadId: string | null
  nodes: readonly AgentTreeNodeInput[]
  items: readonly ChatItem[]
  epic: ChatEpic
  shareImages(images: ChatImagesHandle | null): void
}): JSX.Element {
  const named = (id: string): string | undefined => nodes.find((node) => node.id === id)?.name
  const name = place.name ?? named(chat.id) ?? chat.title
  if (threadId !== null) {
    return <ThreadPane ws={ws} place={place} owner={chat} ownerName={name} thread={nodes.find((node) => node.id === threadId)} threadId={threadId}
      items={items} epic={epic} />
  }
  if (chat.surface === 'gui') {
    return <AgentChat folder={place.folder} folderKey={place.folderKey} chatId={chat.id} agentLabel={name}
      agentChip={`${name} · ${agentName(chat.agent, ws.orchestration.agents)}`} context={ws.data.epic.title} epic={epic}
      modelCatalog={chatModelCatalog(ws.orchestration.agents.find((agent) => agent.id === chat.agent)?.kind)} browser={window.dm.browser}
      shareImages={shareImages} chat={chat} backdrop={false} />
  }
  return <TerminalChat ws={ws} place={place} chat={chat} name={name} />
}

/**
 * The epic's agent nodes with attention applied: a row with its own prompt waiting on the person takes the needs-you
 * status, so the tree's own header count and collapsed-ancestor bubbling show it. The epic's chats read the epic
 * folder's prompts and a Techmarine's read its source folder's.
 */
function useNeedsYouNodes(folder: string, repairFolder: string | null, input: Omit<EpicAgentNodesInput, 'needsYou'>): {
  nodes: AgentTreeNodeInput[]
  counts: ReadonlyMap<string, NeedsYouCount>
} {
  const own = useNeedsYou(folder)
  const source = useNeedsYou(repairFolder === folder ? null : repairFolder)
  const { chats, run, epicId, repairChats, transcripts, savedTickets } = input
  const attention = useMemo(() => {
    if (repairFolder === null || repairFolder === folder) return own
    const repairIds = new Set((repairChats ?? []).map((chat) => chat.id))
    return new Map([...own, ...[...source].filter(([chatId]) => repairIds.has(chatId))])
  }, [own, source, folder, repairFolder, repairChats])
  const base = useMemo(() => epicAgentNodes({ chats, run, epicId, repairChats, transcripts, savedTickets }),
    [chats, run, epicId, repairChats, transcripts, savedTickets])
  const counts = useMemo(() => needsYouRows(agentRows(base), attention), [base, attention])
  const nodes = useMemo(() => {
    const waiting = new Set([...counts].filter(([, count]) => count.own > 0).map(([id]) => id))
    return waiting.size === 0 ? base : epicAgentNodes({ chats, run, epicId, repairChats, transcripts, savedTickets, needsYou: waiting })
  }, [base, counts, chats, run, epicId, repairChats, transcripts, savedTickets])
  return { nodes, counts }
}

/**
 * Each row's to-do progress: a worker thread's list lives in its owning chat's state, and a chat row reads its own
 * only while it runs in the GUI, in the folder it lives in.
 */
function rowTodos(placeOf: (chatId: string) => ChatPlace, chats: readonly ChatRecord[], nodes: readonly AgentTreeNodeInput[],
  watched: ReadonlyMap<string, WatchedChat>): (node: AgentTreeNode) => ReactNode {
  return (node) => {
    if (node.parentId !== null) {
      const owner = owningChatId(nodes, node.id)
      const phases = owner === null ? undefined : watched.get(owner)?.todos.get(node.id)
      return phases === undefined ? null : <TodoProgress phases={phases} />
    }
    const row = chats.find((item) => item.id === node.id)
    return row?.surface === 'gui' ? <AgentRowTodos folder={placeOf(row.id).folder} chatId={row.id} /> : null
  }
}

/**
 * The rail's reveal request while an agent link or landing is pending: it expands the rail, which starts collapsed on
 * a narrow window and would hide the selected agent's row, then clears the request.
 */
function useRailReveal(ws: WorkspaceHandle): RailReveal | null {
  const { dispatch } = ws
  const pending = ws.state.agentReveal
  return useMemo<RailReveal | null>(() => pending ? { tab: 'agents', onRevealed: () => dispatch({ type: 'agent_revealed' }) } : null,
    [pending, dispatch])
}

/** The tab strip's inputs from the tree: each root's name, and the roots with a prompt of their own or a worker's waiting. */
function tabInputs(nodes: readonly AgentTreeNodeInput[], counts: ReadonlyMap<string, NeedsYouCount>): {
  names: ReadonlyMap<string, string>
  waiting: ReadonlySet<string>
} {
  return {
    names: new Map(nodes.filter((node) => node.parentId === null).map((node) => [node.id, node.name])),
    waiting: new Set([...counts].filter(([, count]) => count.own + count.descendants > 0).map(([id]) => id))
  }
}

/**
 * The selected chat's Browser rail tab, in the chat's own folder. A GUI chat shown in the centre docks its site
 * prompt above its composer; a terminal chat, or a thread shown in its place, has no such slot, so the prompt docks in
 * the Browser panel instead.
 */
function browserTab(place: ChatPlace, chat: ChatRecord, threadId: string | null): RailTab {
  return browserRailTab({
    folder: place.folder, folderKey: place.folderKey, chatId: chat.id, siteCard: chat.surface !== 'gui' || threadId !== null
  })
}

/** The epic a chat's images, and the Browser camera's captures, go to as evidence; the toast confirms where. */
function useChatEpic(ws: WorkspaceHandle): ChatEpic {
  const { dispatch, epicId } = ws
  const savedTickets = ws.data.savedTickets
  return useMemo<ChatEpic>(() => ({ epicId, tickets: savedTickets, confirm: (text) => dispatch({ type: 'toast', text }) }),
    [epicId, savedTickets, dispatch])
}

/** The tree's needs-you dots: the counts below each row, the deciding rows, and a dot's click selecting the owning chat. */
function needsYouControls(ws: WorkspaceHandle, nodes: readonly AgentTreeNodeInput[], counts: ReadonlyMap<string, NeedsYouCount>): NeedsYouControls {
  return {
    below: new Map([...counts].map(([id, count]) => [id, count.descendants])),
    deciding: new Set([...counts].filter(([, count]) => count.deciding > 0).map(([id]) => id)),
    // The card waits in the owning chat's own view, so the dot selects that chat rather than the thread.
    select: (id) => {
      const owner = owningChatId(nodes, id)
      if (owner !== null) ws.dispatch({ type: 'select_agent', chatId: owner })
    }
  }
}

/** The epic's chats with the Techmarine chats of its Magos's open repairs, and where each one lives. */
function useStageChats(ws: WorkspaceHandle): {
  chats: readonly ChatRecord[]
  repairs: readonly EpicRepair[]
  open: readonly OpenRepair[]
  stage: readonly ChatRecord[]
  placeOf(chatId: string): ChatPlace
} {
  const run = ws.data.run
  const chats = useMemo(() => epicChats(ws.orchestration.chats, run, ws.epicId), [ws.orchestration.chats, run, ws.epicId])
  const { tabs: repairs, open } = useEpicRepairs(ws.folder.path, ws.epicId)
  useWatchedMailFolders(useMemo(() => [...new Set(repairs.map((repair) => repair.folder))], [repairs]))
  const stage = useMemo(() => {
    const own = new Set(chats.map((chat) => chat.id))
    return [...chats, ...repairs.map((repair) => repair.chat).filter((chat) => !own.has(chat.id))]
  }, [chats, repairs])
  const home: ChatPlace = { folder: ws.folder.path, folderKey: ws.folder.attachmentKey }
  const placeOf = (chatId: string): ChatPlace => {
    const repair = repairs.find((item) => item.chat.id === chatId)
    return repair === undefined ? home : { folder: repair.folder, folderKey: repair.folderKey, name: repairTabName(repair.label) }
  }
  return { chats, repairs, open, stage, placeOf }
}

/** The selected root (the request, else the default), the watched transcripts and the tree nodes with attention. */
function useSelection(ws: WorkspaceHandle) {
  const run = ws.data.run
  const stageChats = useStageChats(ws)
  const { chats, repairs, stage } = stageChats
  const [transcripts, onLoaded] = useTranscripts()
  const fallbackId = defaultAgentChatId(chats, run)
  const chat = stage.find((item) => item.id === ws.state.agentChatId) ?? chats.find((item) => item.id === fallbackId)
  const lead = activeOrchestratorId(chats, run)
  // Only chats still subscribed feed the tree; a chat no longer watched would otherwise stay frozen as it was.
  const watched = useMemo(() => new Map([...transcripts].filter(([id]) => id === lead || id === chat?.id)), [transcripts, lead, chat?.id])
  const repairChats = useMemo(() => repairs.map((repair) => repair.chat), [repairs])
  const { nodes, counts } = useNeedsYouNodes(ws.folder.path, repairs[0]?.folder ?? null, {
    chats, run, epicId: ws.epicId, repairChats, transcripts: watched, savedTickets: ws.data.savedTickets
  })
  return { ...stageChats, chat, lead, watched, onLoaded, nodes, counts }
}

/**
 * The epic stage's cast, from the selected tab's chat in its own folder (a Techmarine tab's chat lives in the source
 * folder): its lead (a Techmarine `fixed` once the repair's fix is available, else `repairing`; waving while the chat's
 * own prompt waits), its sub-agents from the tree with their needs-you status, and a Techmarine visiting for each open
 * repair it escalated.
 */
function useSelectedCast(place: ChatPlace, chat: ChatRecord, { repairs, open, nodes }: {
  repairs: readonly EpicRepair[]
  open: readonly OpenRepair[]
  nodes: readonly AgentTreeNodeInput[]
}): StageCast {
  const state = repairs.find((item) => item.chat.id === chat.id)?.state
  const agents = nodes.filter((node) => node.id !== chat.id && owningChatId(nodes, node.id) === chat.id)
  return useAnticsCast(place.folder, chat.id, {
    chat: { role: chat.role, runId: chat.runId, repairIncidentId: chat.repairIncidentId },
    leadRepair: state === undefined || state === 'repairing' ? 'repairing' : 'fixed',
    leadWaiting: nodes.find((node) => node.id === chat.id)?.status === 'needs_you',
    agents: agents.map(({ id, chip, status }) => ({ id, chip, status })),
    repairs: open.filter((repair) => repair.callerChatId === chat.id)
  })
}

const NO_ITEMS: readonly ChatItem[] = []

/** The epic Agent tab's one stage, behind its tabs, the selected chat and the rail; its dooders speak from `items`. */
function EpicStage(props: { place: ChatPlace; chat: ChatRecord; repairs: readonly EpicRepair[]; open: readonly OpenRepair[]; nodes: readonly AgentTreeNodeInput[]; items: readonly ChatItem[] }): JSX.Element {
  const cast = useSelectedCast(props.place, props.chat, props)
  const lines = useMemo(() => bubbleLines(props.items), [props.items])
  return <AnticsStage cast={cast.cast} seed={cast.seed} lines={lines} />
}

/**
 * The Agent tab's surface with its Appearance backdrop (`data-backdrop`): Antics draws `stage`, the tab's one stage;
 * Gradient, or a backdrop not yet read, draws none, so no loop, no art and no floor band.
 */
function EpicSurface({ stage, children }: { stage: ReactNode; children: ReactNode }): JSX.Element {
  const backdrop = useBackdrop()
  return (
    <section aria-label="Agent chat" className="eap" data-backdrop={backdrop ?? 'pending'}>
      {backdrop === 'antics' && stage}
      {children}
    </section>
  )
}

export function EpicAgentPanel({ ws }: { ws: WorkspaceHandle }): JSX.Element {
  const folder = ws.folder.path
  const { chats, repairs, open, stage, placeOf, chat, lead, watched, onLoaded, nodes, counts } = useSelection(ws)
  const reveal = useRailReveal(ws)
  const epic = useChatEpic(ws)
  // The selected GUI chat's composer images, which the rail's camera adds captures to; none for a terminal chat or a
  // thread, whose view has no composer that takes images.
  const [composerImages, setComposerImages] = useState<ChatImagesHandle | null>(null)
  const desktopControl = useDesktopControlOwners()
  if (chat === undefined) {
    return <EpicSurface stage={<AnticsStage cast={[]} seed={1} />}><NoAgents ws={ws} /></EpicSurface>
  }
  const place = placeOf(chat.id)
  const threadId = ws.state.agentChatId === chat.id ? ws.state.agentThreadId : null
  const onSelect = (id: string): void => {
    const owner = owningChatId(nodes, id)
    if (owner !== null) ws.dispatch({ type: 'select_agent', chatId: owner, threadId: owner === id ? null : id })
  }
  const needsYou = needsYouControls(ws, nodes, counts)
  const progress = rowTodos(placeOf, stage, nodes, watched)
  const { names, waiting } = tabInputs(nodes, counts)
  return (
    <EpicSurface stage={<EpicStage place={place} chat={chat} repairs={repairs} open={open} nodes={nodes} items={watched.get(chat.id)?.items ?? NO_ITEMS} />}>
      {lead !== null && <TranscriptFeed folder={folder} chatId={lead} onLoaded={onLoaded} />}
      {chat.id !== lead && <TranscriptFeed folder={place.folder} chatId={chat.id} onLoaded={onLoaded} />}
      <div className="eap-centre">
        <AgentTabStrip ws={ws} chats={chats} run={ws.data.run} repairs={repairs} selectedId={chat.id} names={names} needsYou={waiting} />
        <CentrePane ws={ws} place={place} chat={chat} threadId={threadId} nodes={nodes} items={watched.get(chat.id)?.items ?? []} epic={epic}
          shareImages={setComposerImages} />
      </div>
      <ChatImagesContext.Provider value={composerImages}><BrowserEpicContext.Provider value={epic}>
        <RightRail label="Epic agents" storageKey={`dm.epicRail.v1:${folder}\n${ws.epicId}`} reveal={reveal}
          tabs={railTabs(nodes, {
            selectedId: threadId ?? chat.id, onSelect, now: ws.now, needsYou, progress, desktopControl, browser: browserTab(place, chat, threadId),
            changes: <AgentChangesCard folder={place.folder} epicId={ws.epicId} chat={chat} threadId={threadId}
              onOpenSourceFile={ws.orchestration.onOpenSourceFile} />
          })} />
      </BrowserEpicContext.Provider></ChatImagesContext.Provider>
    </EpicSurface>
  )
}
