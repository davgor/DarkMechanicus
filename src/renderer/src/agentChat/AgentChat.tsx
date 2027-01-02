import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { chatImageUrl } from '../../../shared/agents/chatImageUrl'
import type { AgentChatAnswer, AgentChatApi, AttentionItem } from '../../../shared/agents/agentChat'
import type { BrowserApi } from '../../../shared/browser/browserApi'
import type { CommandResult } from '../../../shared/desktop/api'
import { OriginPromptCard } from '../browser/OriginPromptCard'
import { ChatTranscript } from '../agents/ChatTranscript'
import { RevealThreadContext } from '../agents/revealThread'
import type { Scheduler } from '../app/scheduler'
import { AnticsBand, AnticsStage } from '../antics/AnticsStage'
import { bubbleLines } from '../antics/bubbles'
import { folderCastInput, useAnticsCast } from '../antics/useAnticsCast'
import { useOpenRepairs } from '../epic/useEpicRepairs'
import { useBackdrop } from '../settings/appearance'
import type { Backdrop } from '../../../shared/desktop/appearanceSettings'
import { useNeedsYou } from './useNeedsYou'
import { StreamingBubble } from './StreamingBubble'
import { PendingPromptCard } from './PendingPromptCard'
import { TodoCard } from './TodoCard'
import { ChatComposer } from './ChatComposer'
import { ModeChip } from './ModeChip'
import { ModelPicker } from './ModelPicker'
import { ChatDesktopControl, desktopHost } from './DesktopControlHeader'
import type { ChatModelCatalog } from '../../../shared/agents/models'
import { ChatImageAttachButton, ChatImageChips } from './ChatImageChips'
import { ChatEvidenceProvider, useChatEvidence, type ChatEpic, type ChatImageSrc } from './ChatImages'
import { ChildPane, ChildPrompts, useOpenChild, type OpenChild, type OpenChildHandle } from './ChildChats'
import { TurnActivityLine } from './TurnActivityLine'
import { ChatAgentsRail, useChatRail, useThreadReveal, type RailChat } from './ChatAgentsRail'
import type { AgentChatState as ChatState } from './agentChatModel'
import { useAgentChat, useMailTranscript, type TranscriptLine } from './useAgentChat'
import { ChatImagesContext, useChatImages, type ChatImages, type ChatImagesHandle, type StageImage } from './useChatImages'
import { EdgeResizeHandles, useEdgeResize } from './edgeResize'
import { TRANSCRIPT_RESIZE } from './TranscriptResize'
import '../agents/chatView.css'
import './agentChat.css'
import '../agents/chatThreads.css'

interface Props {
  folder: string | null
  /** The folder's attachment key (`TrackedFolderView.attachmentKey`), the host of the chat's image addresses; null without a folder. */
  folderKey?: string | null
  chatId: string
  agentLabel: string
  /** The composer's agent chip: the label with its role or CLI, such as `Magos · Skitarii`; the label alone by default. */
  agentChip?: string
  /** The composer's context chip: the epic or folder the chat works in; none by default. */
  context?: string | null
  api?: AgentChatApi
  scheduler?: Scheduler
  /** `toggle` offers an Agents rail listing this chat's subagents; the epic panel keeps the default `none`. */
  rail?: 'none' | 'toggle'
  /** The chat record's role and run, which alone can name the tree's root, and whether it was summoned or is a cult member's. */
  chat?: RailChat
  /** The chat's folder is a Forge World, whose Antigravity chats cannot control the desktop. */
  forgeWorld?: boolean
  /** A thread (a `thread` item's id) to open and scroll to once the chat has loaded. */
  revealThreadId?: string | null
  /** Called once the requested thread was revealed. */
  onRevealed?(): void
  /** The epic the chat works in, whose images it may attach as evidence; none outside an epic. */
  epic?: ChatEpic
  /**
   * The app-side model catalog the chat has (`chatModelCatalog`): a Skitarii (`omp`), Codex (`codex`) or Antigravity (`antigravity`) chat's composer
   * offers its model and effort chip. Claude and every other chat has none.
   */
  modelCatalog?: ChatModelCatalog | null
  /** The in-app browser (`window.dm.browser`): its pending site prompt docks above the composer. None shows no site card. */
  browser?: BrowserApi
  /**
   * Hands the composer's images to a panel outside the chat (the epic's Browser rail, whose camera adds captures as
   * chips); called with null once the chat closes. The chat's own rail gets them from context without it.
   */
  shareImages?(images: ChatImagesHandle | null): void
  /**
   * Whether the chat draws its own Antics stage behind its panes (default). The epic Agent tab passes false: its one
   * stage sits behind the tabs, the chat and the rail together.
   */
  backdrop?: boolean
  /**
   * Watch the chat without steering it: it is read, never started, and shows no composer, model chip, Terminal, Stop or
   * prompt answers, only a Watch only badge. The Agents rail stays available.
   */
  watchOnly?: boolean
  /** Whether the header offers the Terminal button (default). A cult member's chat passes false: it cannot switch surface. */
  terminal?: boolean
}

/** Key local drafts and in-flight UI state to the chat, just like the model subscription. */
export function AgentChat(props: Props): JSX.Element {
  return <ChatView key={JSON.stringify([props.folder, props.chatId])} {...props} />
}

type Command = () => Promise<CommandResult<unknown>>
interface ChatCommand {
  error: string | null
  acting: boolean
  run(command: Command): Promise<boolean>
}

function useChatCommand(): ChatCommand {
  const [error, setError] = useState<string | null>(null)
  const [acting, setActing] = useState(false)
  const locked = useRef(false)
  async function run(command: Command): Promise<boolean> {
    if (locked.current) return false
    locked.current = true
    setActing(true)
    setError(null)
    try {
      const result = await command()
      if (!result.ok) setError(result.error.message)
      return result.ok
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The chat command failed.')
      return false
    } finally {
      locked.current = false
      setActing(false)
    }
  }
  return { error, acting, run }
}

const ORDINARY_CHAT: RailChat = { role: 'worker' }

/** The composer's images, handed to `shareImages` (see `Props.shareImages`) while the chat is open, and null after. */
function useComposerImages(stage: StageImage, shareImages: Props['shareImages']): ChatImages {
  const images = useChatImages(stage)
  const { addStaged } = images
  useEffect(() => {
    if (shareImages === undefined) return undefined
    shareImages({ addStaged })
    return () => shareImages(null)
  }, [shareImages, addStaged])
  return images
}

/** Only a planner's or an orchestrator's chat can escalate a tooling repair, so only theirs reads the open repairs. */
const CALLER_ROLES: Partial<Record<RailChat['role'], true>> = { planner: true, orchestrator: true }
const NO_ATTENTION: readonly AttentionItem[] = []

/**
 * The chat's own Antics stage behind its panes, cast from its record and live agent state: its sub-agents, the prompts
 * waiting on the person (its pending card and the folder's needs-you list) and the repairs it escalated.
 */
function LiveChatStage({ folder, chatId, chat, state, api }: { folder: string | null; chatId: string; chat: RailChat; state: ChatState; api: AgentChatApi | undefined }): JSX.Element {
  const { role, runId, repairIncidentId } = chat
  const attention = useNeedsYou(folder, api).get(chatId) ?? NO_ATTENTION
  const open = useOpenRepairs(CALLER_ROLES[role] ? folder : null)
  const repairs = useMemo(() => open.filter((repair) => repair.callerChatId === chatId), [open, chatId])
  const input = folderCastInput({ chat: { role, runId, repairIncidentId }, items: state.items, pending: state.pending, attention, repairs })
  const stage = useAnticsCast(folder, chatId, input)
  const lines = useMemo(() => bubbleLines(state.items), [state.items])
  return <AnticsStage cast={stage.cast} seed={stage.seed} lines={lines} />
}

/** A chat surface's `data-backdrop`: the Appearance backdrop, `pending` while it is read, undefined with no stage of its own. */
type SurfaceBackdrop = Backdrop | 'pending' | undefined

/**
 * The chat surface's backdrop: undefined when it draws none of its own (`own` false: the epic Agent tab's chat, which
 * sits on the tab's one stage), else the Appearance backdrop, `pending` while it is being read.
 */
function useChatBackdrop(own: boolean | undefined): SurfaceBackdrop {
  const backdrop = useBackdrop()
  if (own === false) return undefined
  return backdrop ?? 'pending'
}

/** The chat's own stage, only on an Antics surface: Gradient, pending or none mounts no loop, no art and no floor band. */
function ChatStage(props: { folder: string | null; chatId: string; chat: RailChat; state: ChatState; api: AgentChatApi | undefined; backdrop: SurfaceBackdrop }): JSX.Element | null {
  const { backdrop, ...stage } = props
  return backdrop === 'antics' ? <LiveChatStage {...stage} /> : null
}

function ChatView({
  folder, folderKey = null, chatId, agentLabel, agentChip, context, api, scheduler, rail = 'none', chat = ORDINARY_CHAT, revealThreadId, onRevealed,
  epic, modelCatalog, browser, shareImages, backdrop, watchOnly, terminal, forgeWorld
}: Props): JSX.Element {
  const { state, send, stageImage, interrupt, setSurface, answer, models, setModel, setMode, transfer, setDesktopControl } = useAgentChat({ folder, chatId, api, scheduler }, { autoStart: !watchOnly })
  const transcript = useMailTranscript(folder, chatId, state.items)
  const images = useComposerImages(stageImage, shareImages)
  const evidence = useChatEvidence({ folder, chatId, api, items: state.items, epic })
  const command = useChatCommand()
  const agents = useChatRail(chatId)
  const { reveal, show } = useThreadReveal(state, revealThreadId, onRevealed)
  const child = useOpenChild(state.items, show), railId = useId()
  const imageSrc = useCallback<ChatImageSrc>((ref) => chatImageUrl(folderKey, chatId, ref.id), [folderKey, chatId])
  const controls = chatControls({ watchOnly, terminal }, state.status === 'busy', command, { interrupt, setSurface, answer })
  const { stop } = controls
  const agentsOpen = !agents.state.collapsed, showRail = rail === 'toggle' && agentsOpen, surface = useChatBackdrop(backdrop)
  return (
    <section className="agent-chat" aria-label={`${agentLabel} chat`} data-backdrop={surface} data-watch-only={controls.watchOnly}
      onKeyDown={(event) => escapeStops(event, stop)}>
      <ChatStage folder={folder} chatId={chatId} chat={chat} state={state} api={api} backdrop={surface} />
      <ChatHeader state={state} agentLabel={agentLabel} acting={command.acting}
        terminal={controls.terminal} watchOnly={controls.watchOnly === true}
        desktop={<ChatDesktopControl api={api} chatId={chatId} host={desktopHost(modelCatalog, folder, chat, forgeWorld)} watchOnly={watchOnly === true}
          phase={state.desktopControl} ended={state.desktopEnded} set={setDesktopControl} />}
        agents={rail === 'toggle' ? { open: agentsOpen, toggle: () => agents.setCollapsed(agentsOpen), controls: railId } : null} />
      <ChatImagesContext.Provider value={images}><div className="agent-chat-body">
        <div className="agent-chat-main">
          <ChatMain child={child} parent={agentLabel} chat={{ folder, folderKey, context, api, scheduler, epic, browser }}>
          {state.statusDetail && <p className="agent-chat-detail">{state.statusDetail}</p>}
          <RevealThreadContext.Provider value={reveal}><ChatEvidenceProvider value={evidence}>
            <Messages state={state} transcript={transcript} folder={folder} agentLabel={agentLabel} imageSrc={imageSrc} />
          </ChatEvidenceProvider></RevealThreadContext.Provider>
          <AnticsBand />
          <TurnActivityLine state={state} stop={stop} acting={command.acting} />
          <PromptSlot folder={folder} chatId={chatId} pending={state.pending} answer={controls.answer} browser={browser} />
          <ChildPrompts folder={folder} items={state.items} api={api} />
          <TodoCard chatId={chatId} state={state} />
          {stop && <Composer chatId={chatId} folderKey={folderKey} agentLabel={agentLabel} agentChip={agentChip} context={context} state={state}
            command={command} images={images} send={send} stop={stop}
            model={<ModelSlot catalog={modelCatalog} state={state} chips={{ models, setModel, setMode, transfer }} cultMember={chat.cultRunId !== undefined} />} />}
          </ChatMain>
        </div>
        {showRail && <div id={railId} className="agent-chat-rail">
          <ChatAgentsRail folder={folder} folderKey={folderKey} chatId={chatId} chat={chat} agentLabel={agentLabel} state={state} rail={agents}
            selected={child.selected(reveal.target)} select={child.select} api={api} />
        </div>}
      </div></ChatImagesContext.Provider>
    </section>
  )
}

/** The chat's main column: the chat's own transcript and composer, or the summoned agent's chat once its node is selected. */
function ChatMain({ child, parent, chat, children }: { child: OpenChildHandle; parent: string; chat: ChildChatProps; children: ReactNode }): JSX.Element {
  return child.open === null ? <>{children}</>
    : <ChildPane child={child.open} parent={parent} close={child.close}><ChildChat child={child.open} {...chat} /></ChildPane>
}

type ChildChatProps = Pick<Props, 'folder' | 'folderKey' | 'context' | 'api' | 'scheduler' | 'epic' | 'browser'>

/** A summoned agent's own chat, opened in its parent's pane: a real chat with its composer and Stop, never a relay through the parent. */
function ChildChat({ child, ...rest }: { child: OpenChild } & ChildChatProps): JSX.Element {
  return <AgentChat {...rest} chatId={child.chatId} agentLabel={child.name} agentChip={child.host === null ? child.name : `${child.name} · ${child.host}`}
    terminal={false} backdrop={false} />
}

/** The composer's chips that `useAgentChat` serves: the model and effort, a move to another host, and an Antigravity chat's mode. */
type ModelChips = Pick<ReturnType<typeof useAgentChat>, 'models' | 'setModel' | 'setMode' | 'transfer'>

/**
 * The composer's model chip, with an Antigravity chat's permission mode chip before it (no other host has one); none
 * for a chat without an app-side model catalog.
 */
function ModelSlot({ catalog, state, chips, cultMember }: { catalog: ChatModelCatalog | null | undefined; state: ChatState; chips: ModelChips; cultMember: boolean }): JSX.Element | null {
  if (!catalog) return null
  return <>
    {catalog === 'antigravity' ? <ModeChip state={state} choose={chips.setMode} cultMember={cultMember} /> : null}
    <ModelPicker key={catalog} state={state} load={chips.models} choose={chips.setModel} transfer={chips.transfer} catalog={catalog} />
  </>
}

/** Escape stops the turn (`stop` acts only while busy); a watch-only chat (no `stop`) ignores it. */
function escapeStops(event: React.KeyboardEvent, stop: (() => void) | undefined): void {
  if (event.key !== 'Escape' || !stop) return
  event.preventDefault()
  stop()
}

/** The commands a chat steers its agent with, as `useAgentChat` returns them. */
interface Steering {
  interrupt(): Promise<CommandResult<unknown>>
  setSurface(surface: 'terminal'): Promise<CommandResult<unknown>>
  answer(request: AgentChatAnswer): Promise<CommandResult<null>>
}

/**
 * The chat's steering controls: Stop, Terminal and prompt answers. A watch-only chat gets none of them, so it can never
 * interrupt, switch surface or answer (and, with no Stop, mounts no Composer to send from); `terminal: false` drops only
 * the Terminal switch.
 */
function chatControls({ watchOnly, terminal }: Pick<Props, 'watchOnly' | 'terminal'>, busy: boolean, command: ChatCommand, steering: Steering) {
  if (watchOnly) return { watchOnly: true, stop: undefined, terminal: null, answer: undefined }
  return {
    watchOnly: undefined,
    stop: (): void => { if (busy) void command.run(steering.interrupt) },
    terminal: terminal === false ? null : (): void => { void command.run(() => steering.setSurface('terminal')) },
    answer: steering.answer
  }
}

/** The prompt slot above the composer: the agent's approval or question, then the chat's browser site prompt below it. */
function PromptSlot({ folder, chatId, pending, answer, browser }: {
  folder: string | null
  chatId: string
  pending: ChatState['pending']
  /** Answers the agent's prompt; none shows it read-only (a watch-only chat). */
  answer: ((request: AgentChatAnswer) => Promise<CommandResult<null>>) | undefined
  browser: BrowserApi | undefined
}): JSX.Element {
  const card = <PendingPromptCard prompt={pending} answer={answer} />
  return (
    <>
      {pending?.kind === 'question' ? <div className="agent-question-layer">{card}</div> : card}
      {browser && <OriginPromptCard folder={folder} chatId={chatId} api={browser} />}
    </>
  )
}

/**
 * The chat's shared composer: Message the agent while the transcript is empty, Reply to it once there is one. Staged
 * images go with the text by id and leave the composer only once the send was taken.
 */
function Composer({ chatId, folderKey, agentLabel, agentChip, context, state, command, images, send, stop, model }: {
  chatId: string
  folderKey: string | null
  agentLabel: string
  agentChip: string | undefined
  context: string | null | undefined
  state: ChatState
  command: ChatCommand
  images: ChatImages
  send(message: { text: string; imageIds: readonly string[] }): Promise<CommandResult<null>>
  stop(): void
  /** The model chip (and an Antigravity chat's mode chip before it), just left of Send; none for a chat that cannot switch models. */
  model: JSX.Element | null
}): JSX.Element {
  const busy = state.status === 'busy'
  const disabled = !(state.status === 'idle' || busy)
  const empty = state.items.length === 0 && state.streaming.size === 0
  async function sendWithImages(text: string): Promise<boolean> {
    const imageIds = images.images.map((image) => image.id)
    const sent = await command.run(() => send({ text, imageIds }))
    if (sent) images.clear(imageIds)
    return sent
  }
  return (
    <ChatComposer id={`agent-message-${chatId}`} chatId={chatId} label={`Message ${agentLabel}`}
      placeholder={empty ? `Message ${agentLabel}…` : `Reply to ${agentLabel}…`} agent={agentChip ?? agentLabel} context={context ?? null}
      queued={state.queued} maxLength={20_000} disabled={disabled} acting={command.acting} busy={busy}
      error={command.error} send={sendWithImages} stop={stop} trailing={model}
      leading={<ChatImageAttachButton pickerProps={images.pickerProps} disabled={disabled} />}
      attachments={{
        chips: <ChatImageChips folderKey={folderKey} chatId={chatId} images={images.images} staging={images.staging} error={images.error}
          remove={images.remove} />,
        count: images.images.length, staging: images.staging, intake: images.targetProps
      }} />
  )
}

/**
 * The chat's header: its desktop control (a Skitarii or Antigravity chat's), the Terminal button when `terminal` is given, or a Watch only
 * badge for a watch-only chat.
 */
function ChatHeader({ state, agentLabel, acting, terminal, watchOnly, desktop, agents }: {
  state: ChatState; agentLabel: string; acting: boolean; terminal: (() => void) | null; watchOnly: boolean; desktop: JSX.Element | null
  agents: { open: boolean; toggle(): void; controls: string } | null
}): JSX.Element {
  const disabled = state.status !== 'idle' || state.pending !== null || acting
  const status = state.status === 'busy' ? 'working' : state.status === 'signed_out' ? 'signed out' : state.status ?? 'starting'
  const threads = state.items.filter((item) => item.kind === 'thread').length
  return (
    <header className="agent-chat-header glass">
      <h2>{agentLabel}</h2>
      <span className="agent-chat-status" role="status">{status}</span>
      {desktop}
      {agents && <button className="btn btn-sm agent-chat-agents" type="button" aria-pressed={agents.open}
        aria-controls={agents.controls} onClick={agents.toggle}>
        Agents <span className="chat-chip" aria-label={`${threads} threads`}>{threads}</span>
      </button>}
      {terminal ? <span title={disabled ? 'Terminal is available when the agent is idle with no pending prompt or command.' : 'Continue this session in Terminal'}>
        <button className="btn btn-sm" type="button" disabled={disabled} onClick={terminal}>Terminal</button>
      </span> : null}
      {watchOnly ? <span className="chat-chip agent-chat-watch-only">Watch only</span> : null}
    </header>
  )
}

function Messages({ state, transcript, folder, agentLabel, imageSrc }: {
  state: ChatState; transcript: readonly TranscriptLine[]; folder: string | null; agentLabel: string; imageSrc: ChatImageSrc
}): JSX.Element {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  // The scroll position the view last saw or set: only a move up from it (the person scrolling away) unpins.
  const lastTop = useRef(0)
  const resize = useEdgeResize<HTMLDivElement>(TRANSCRIPT_RESIZE)
  useLayoutEffect(() => {
    const scroll = () => {
      const node = viewport.current
      if (!pinned.current || !node) return
      node.scrollTop = node.scrollHeight
      lastTop.current = node.scrollTop
    }
    scroll()
    // Content growth and composer/window resizing can move the bottom without a model event.
    if (typeof ResizeObserver === 'undefined' || !content.current || !viewport.current) return
    const observer = new ResizeObserver(scroll)
    observer.observe(content.current)
    observer.observe(viewport.current)
    return () => observer.disconnect()
  }, [transcript, state.streaming])
  return (
    // The person's size (edgeResize.tsx) is on the pane; the scroller inside it fills it, so the handles never scroll away.
    <div className="agent-chat-pane" ref={resize.box} style={resize.boxStyle}>
      {/* The pane's blank room below its last row is Antics play space (`antics/poke.ts`); its padding beside the rows is not. */}
      <div className="agent-chat-scroll glass-strong" ref={viewport} tabIndex={0} aria-label="Chat messages" data-antics-empty="" onScroll={(event) => {
        // The event of the view's own scroll comes before the resize observers in a frame: content that grew or a
        // viewport that shrank since can leave the bottom out of reach without the person scrolling at all.
        const node = event.currentTarget
        if (node.scrollHeight - node.scrollTop - node.clientHeight <= 32) pinned.current = true
        else if (node.scrollTop < lastTop.current) pinned.current = false
        lastTop.current = node.scrollTop
      }}>
        <div ref={content}>
          {state.items.length === 0 && transcript.length === 0 && state.streaming.size === 0 && <p className="agent-chat-empty">Send a message to {agentLabel} to begin.</p>}
          <ChatTranscript folder={folder ?? ''} agentName={agentLabel} entries={transcript} imageSrc={imageSrc} status={state.status}
            pendingId={state.pending?.id ?? null} />
          {Array.from(state.streaming, ([id, stream]) => <StreamingBubble key={id} {...stream} />)}
        </div>
      </div>
      <EdgeResizeHandles resize={resize} />
    </div>
  )
}

