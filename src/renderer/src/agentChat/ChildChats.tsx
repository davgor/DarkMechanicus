import { useMemo, useState, type ReactNode } from 'react'
import type { AgentChatApi } from '../../../shared/agents/agentChat'
import { formatCallsign, subagentCallsign } from '../../../shared/agents/callsign'
import type { ChatItem } from '../../../shared/agents/chat'
import { PendingPromptCard } from './PendingPromptCard'
import { useAgentChat } from './useAgentChat'
import './childChats.css'

type ThreadItem = Extract<ChatItem, { kind: 'thread' }>

/** A summoned agent that is a chat of its own: the parent's thread item for it, named as its tree node is. */
export interface OpenChild {
  chatId: string
  threadId: string
  name: string
  host: string | null
}

const HOST_LABELS = { omp: 'Skitarii', antigravity: 'Antigravity' } as const

function isChildThread(item: ChatItem): item is ThreadItem & { childChatId: string } {
  return item.kind === 'thread' && item.childChatId !== undefined
}

function describe(item: ThreadItem & { childChatId: string }): OpenChild {
  const callsign = subagentCallsign(item.callsign)
  return {
    chatId: item.childChatId,
    threadId: item.id,
    name: callsign === null ? item.label : formatCallsign(callsign),
    host: item.childHost === undefined ? null : HOST_LABELS[item.childHost]
  }
}

/** The summoned child chat a thread id names in the parent's transcript; null for any other thread. */
export function childOf(items: readonly ChatItem[], threadId: string): OpenChild | null {
  const item = items.find((candidate) => candidate.id === threadId)
  return item !== undefined && isChildThread(item) ? describe(item) : null
}

/**
 * Which summoned child's chat the pane shows in place of the parent's transcript. Selecting a child thread opens it;
 * any other thread goes on to `show`, which scrolls the parent's transcript to it. A child gone from the transcript
 * closes.
 */
export interface OpenChildHandle {
  open: OpenChild | null
  select(threadId: string): void
  close(): void
  /** The thread the rail marks selected: the open child's, else `fallback`. */
  selected(fallback: string | null): string | null
}

export function useOpenChild(items: readonly ChatItem[], show: (threadId: string) => void): OpenChildHandle {
  const [openId, setOpenId] = useState<string | null>(null)
  const open = useMemo(() => (openId === null ? null : childOf(items, openId)), [items, openId])
  return {
    open,
    select: (threadId) => {
      if (childOf(items, threadId) !== null) setOpenId(threadId)
      else { setOpenId(null); show(threadId) }
    },
    close: () => setOpenId(null),
    selected: (fallback) => open?.threadId ?? fallback
  }
}

function ChildPrompt({ folder, child, api }: { folder: string | null; child: OpenChild; api?: AgentChatApi }): JSX.Element {
  // Reading only: listing a child never starts it, and the answer goes to the child's own chat.
  const { state, answer } = useAgentChat({ folder, chatId: child.chatId, api }, { autoStart: false })
  return <PendingPromptCard prompt={state.pending} answer={answer} from={child.name} />
}

/** The prompts of the parent's running summoned agents, docked in the parent's prompt slot under each child's callsign. */
export function ChildPrompts({ folder, items, api }: {
  folder: string | null
  items: readonly ChatItem[]
  api?: AgentChatApi
}): JSX.Element {
  const running = items.filter((item): item is ThreadItem & { childChatId: string } => isChildThread(item) && item.state === 'running')
  return <>{running.map((item) => <ChildPrompt key={item.id} folder={folder} child={describe(item)} api={api} />)}</>
}

/** The open child's chat under a bar that goes back to the parent's transcript. */
export function ChildPane({ child, parent, close, children }: { child: OpenChild; parent: string; close(): void; children: ReactNode }): JSX.Element {
  return (
    <div className="agent-chat-child">
      <div className="agent-chat-child-bar">
        <button className="btn btn-sm" type="button" onClick={close}>← Back to {parent}</button>
        {child.host !== null && <span className="chat-chip">{child.host}</span>}
      </div>
      {children}
    </div>
  )
}
