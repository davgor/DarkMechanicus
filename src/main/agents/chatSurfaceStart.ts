/**
 * The one launch path of a chat on its stored `surface`: a GUI chat through the one agent-chat session manager, any
 * other chat in its terminal. `launchChatOnSurface` starts a chat with its kickoff (the GUI's first user turn) and says
 * how that went; `startChatOnSurface` answers only why the agent did not start, or null once it runs, and
 * `resumeChatOnSurface` wakes an existing chat with no kickoff (peer and board delivery), and `pasteBoardOnSurface`
 * puts a pending person body into it as input. Failures that are not DomainErrors are reported to `onError` too.
 */
import { boardContextText, peerContextPacket, type BoardContextBody, type PeerContextBody } from '../../../resources/skitarii/extension/contextDelivery'
import { DomainError } from '../../core/errors'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentChatSessions, StartResult } from '../agentChat/agentChatSessions'
import type { TerminalSessions, TerminalStart } from '../terminals/terminalSessions'
import type { AgentView } from '../../shared/desktop/api'
import { resumeContextChat, type AgentContextDelivery } from './agentContextDelivery'

interface ChatStarters {
  terminals: Pick<TerminalSessions, 'start'>
  /** The one GUI session manager (`wireAgentChats`); never a second one. */
  agentChats: Pick<AgentChatSessions, 'start'>
  onError?: (error: unknown) => void
}

/** How a launch went: running, refused because the agent is signed out (another agent may be tried), or failed. */
export type ChatLaunch = { state: 'running' } | { state: 'signed_out' | 'failed'; message: string }

const SIGNED_OUT = 'The agent is signed out. Sign in from Agents, then start the chat again.'

function guiLaunch(started: StartResult): ChatLaunch {
  if ('code' in started) return { state: 'failed', message: 'The chat is running in a terminal.' }
  if (started.status === 'signed_out') return { state: 'signed_out', message: SIGNED_OUT }
  if (started.status === 'failed' || started.status === 'exited') return { state: 'failed', message: 'The agent process did not start.' }
  return { state: 'running' }
}

/** A terminal start's or paste's answer as a launch. */
export function terminalLaunch(started: TerminalStart): ChatLaunch {
  if (started.state === 'running') return { state: 'running' }
  return { state: started.state === 'signed_out' ? 'signed_out' : 'failed', message: started.message }
}

function launchFailure(deps: Pick<ChatStarters, 'onError'>, error: unknown): ChatLaunch {
  if (!(error instanceof DomainError)) deps.onError?.(error)
  return { state: 'failed', message: error instanceof Error ? error.message : String(error) }
}

export async function launchChatOnSurface(deps: ChatStarters, chat: ChatRecord, kickoff: string): Promise<ChatLaunch> {
  try {
    return chat.surface === 'gui' ? guiLaunch(await deps.agentChats.start(chat, { firstMessage: kickoff })) : terminalLaunch(await deps.terminals.start(chat, { kickoff }))
  } catch (error) {
    return launchFailure(deps, error)
  }
}

export async function startChatOnSurface(deps: ChatStarters, chat: ChatRecord, kickoff: string): Promise<string | null> {
  const launched = await launchChatOnSurface(deps, chat, kickoff)
  return launched.state === 'running' ? null : launched.message
}

interface ChatResumers {
  terminals: Pick<TerminalSessions, 'attach' | 'detach'>
  agentChats: Pick<AgentChatSessions, 'start'>
}

/**
 * Same-chat background activation on the stored surface, with no kickoff: a GUI chat's process started (a running one
 * is left as it is), a terminal chat attached as `resumeContextChat` does. Null once the agent runs, else why not.
 * Refusals throw, as the terminal attach's do, for the caller to record.
 */
export async function resumeChatOnSurface(deps: ChatResumers, chat: ChatRecord): Promise<string | null> {
  if (chat.surface !== 'gui') return resumeContextChat(deps.terminals, chat)
  const launched = guiLaunch(await deps.agentChats.start(chat))
  return launched.state === 'running' ? null : launched.message
}

interface BoardPasters {
  terminals: Pick<TerminalSessions, 'paste' | 'isRunning'>
  /** The agent kind of a chat's agent; an Antigravity terminal chat's delivery waits for its terminal to run rather than starting it. */
  agentKind(chat: ChatRecord): AgentView['kind']
  agentChats: Pick<AgentChatSessions, 'start' | 'send'>
  /** The ledger's claim on the body (`AgentContextDelivery.reserveBoardInput`): false once it was delivered or an input attempt is unverified. */
  reserveBoardInput(chat: ChatRecord, messageId: string, content: string): boolean
}

const TERMINAL_STOPPED = 'This chat runs in a terminal that is not running; the message is pasted once it runs.'

const ALREADY_SENT = 'The person message was already sent to this chat; it is not sent again until the agent’s transcript shows it.'

/**
 * A pending board body as input on the chat's stored surface: a terminal chat's PTY paste (the terminal claims the body
 * in the ledger before it writes), a GUI chat's user turn through the one GUI manager, started first when stopped (no
 * PTY) and queued behind a running turn, never interrupting it. The GUI claim precedes the send, so a body is sent at
 * most once; only the host transcript then proves delivery. Null once the input was handed over, else why not.
 */
export async function pasteBoardOnSurface(deps: BoardPasters, chat: ChatRecord, message: BoardContextBody): Promise<string | null> {
  const content = boardContextText(message)
  if (chat.surface !== 'gui') {
    if (deps.agentKind(chat) === 'antigravity' && !deps.terminals.isRunning(chat.id)) return TERMINAL_STOPPED
    const pasted = await deps.terminals.paste(chat, content, message.id)
    return pasted.state === 'running' ? null : pasted.message
  }
  const started = guiLaunch(await deps.agentChats.start(chat))
  if (started.state !== 'running') return started.message
  if (!deps.reserveBoardInput(chat, message.id, content)) return ALREADY_SENT
  await deps.agentChats.send(chat, { text: content })
  return null
}

interface MailDeliverers {
  agentChats: Pick<AgentChatSessions, 'start' | 'send'>
  terminals: Pick<TerminalSessions, 'isRunning' | 'pasteIfRunning'>
  /** The ledger's claim on the bodies (`AgentContextDelivery.claimPeerInput`): those with no earlier input attempt. */
  claimPeerInput(chat: ChatRecord, messages: readonly PeerContextBody[]): PeerContextBody[]
}

const MAIL_ALREADY_SENT = 'The mail was already sent to this chat; it is not sent again until the agent’s transcript shows it.'

/**
 * Unread peer mail as one input turn for a chat whose host has no mail watcher of its own (Antigravity): the GUI process
 * is started when stopped and the turn queues behind a running one, never interrupting it. A terminal chat is never
 * written to here unless its agy terminal runs: the one input is pasted there, and a stopped terminal's mail stays pending until
 * it runs. The ledger claim precedes the send or paste, so a body is sent at most once; only the host transcript proves
 * delivery. `lead` (a cult wake's fixed reminder, a GUI member's) opens the turn when given. Null once the input was handed
 * over, else why not.
 */
export async function deliverMailOnSurface(deps: MailDeliverers, chat: ChatRecord, messages: readonly PeerContextBody[], lead = ''): Promise<string | null> {
  if (chat.surface !== 'gui') return pasteMail(deps, chat, messages)
  const started = guiLaunch(await deps.agentChats.start(chat))
  if (started.state !== 'running') return started.message
  const claimed = deps.claimPeerInput(chat, messages)
  if (claimed.length === 0) return MAIL_ALREADY_SENT
  const packet = peerContextPacket(claimed, claimed[0]!.project)
  await deps.agentChats.send(chat, { text: lead === '' ? packet : `${lead}\n\n${packet}` })
  return null
}

const MAIL_TERMINAL_STOPPED = 'This chat runs in a terminal that is not running; its mail is pasted once it runs.'

/** Unread peer mail pasted once into the chat's running terminal; checked and claimed in one step, so a stopped terminal is never claimed. */
function pasteMail(deps: MailDeliverers, chat: ChatRecord, messages: readonly PeerContextBody[]): string | null {
  if (!deps.terminals.isRunning(chat.id)) return MAIL_TERMINAL_STOPPED
  const claimed = deps.claimPeerInput(chat, messages)
  if (claimed.length === 0) return MAIL_ALREADY_SENT
  deps.terminals.pasteIfRunning(chat, peerContextPacket(claimed, claimed[0]!.project))
  return null
}

interface MailTransportDeps {
  /** The agent kind of a chat's agent (`custom` when it is unknown). */
  agentKind(chat: ChatRecord): AgentView['kind']
  agentChats(): MailDeliverers['agentChats']
  terminals: MailDeliverers['terminals']
  delivery: Pick<AgentContextDelivery, 'claimPeerInput'>
}

/** A cult member's mail turn (`CultWake.mailLead`): the text it opens with ('' for none), or null to hold the mail. */
interface CultMailGate {
  mailLead(chatId: string): string | null
}

export interface MailTransport {
  owns(chat: ChatRecord): boolean
  deliver(chat: ChatRecord, messages: readonly PeerContextBody[]): Promise<string | null>
  /** Lets cult members' mail in by their cult wake, once the cult supervisor has started; until then it is held. */
  gateCults(gate: CultMailGate): void
}

const CULT_MAIL_HELD = 'The cult member takes this mail with its next cult wake or turn.'

/**
 * Main-owned peer mail delivery for the Antigravity chats, the one host with no mail watcher of its own. A cult member's
 * mail goes in only as its cult wake allows, like a Skitarii member's (`cultWake.ts`): it never starts, restarts or wakes
 * a member on its own, so a paused, dismissed or ended member stays as its supervisor left it.
 */
export function createMailTransport(deps: MailTransportDeps): MailTransport {
  const deliverers = (): MailDeliverers => ({ agentChats: deps.agentChats(), terminals: deps.terminals, claimPeerInput: (to, bodies) => deps.delivery.claimPeerInput(to, bodies) })
  let cultGate: CultMailGate | null = null
  return {
    owns: chat => deps.agentKind(chat) === 'antigravity',
    deliver: async (chat, messages) => {
      if (chat.cultRunId === undefined) return deliverMailOnSurface(deliverers(), chat, messages)
      const lead = cultGate === null ? null : cultGate.mailLead(chat.id)
      return lead === null ? CULT_MAIL_HELD : deliverMailOnSurface(deliverers(), chat, messages, lead)
    },
    gateCults: (gate) => { cultGate = gate }
  }
}
