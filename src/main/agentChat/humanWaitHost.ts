/**
 * Main's side of a GUI chat's human wait (the Antigravity bridge's `wait_for_human`). The Skitarii extension holds
 * this state machine in its own process (`resources/skitarii/extension/humanWait.ts`); an MCP server cannot see a
 * turn end or inject a message, so the bridge only reports the request (control operation `human_wait`) and main
 * arms, cancels and fires:
 *
 * - a request is a candidate until the chat's turn ends idle; a second request replaces a candidate, and is refused
 *   once the wait is armed; a chat in an agy terminal has no observable turn end, so its wait is armed by the call itself,
 *   and only the person's keyboard input to that terminal (`personMessage`) cancels it;
 * - the ten minutes (an injectable clock) run from that turn end; a message from the person, or the chat stopping,
 *   clears the wait and no wake is sent;
 * - at ten minutes one wake turn with a fresh wait id is sent, at once when the chat is idle (or its terminal pasted
 *   into), else at its next turn end; it is never sent twice, and a refused send is not retried; a terminal that no longer
 *   runs gets none;
 * - `contact_waiting_human` claims that id through the same operation: only the current wake's id, once.
 */
import { randomUUID } from 'node:crypto'
import { NamingControlError, type NamingOperation } from '../../shared/agents/chatNaming'
import { TEN_MINUTES, wakePrompt } from '../../../resources/skitarii/extension/humanWait'
import type { ChatRef } from '../agents/chatStore'
import { removeHumanWait } from '../../../resources/skitarii/extension/humanWaitLease'
import type { NamingDispatcher, NamingOperationContext } from '../naming/controlPipe'
import type { TerminalSessions } from '../terminals/terminalSessions'
import type { AgentChatSessions } from './agentChatSessions'

export interface HumanWaitClock {
  /** Runs `callback` after `ms`; the returned function cancels it. */
  after(callback: () => void, ms: number): () => void
}

export interface HumanWaitHostDeps {
  clock?: HumanWaitClock
  /** Sends the wake as a user turn of the chat. */
  send(chat: ChatRef, text: string): Promise<void>
  /** A chat's agy terminal: whether it runs, and pasting the wake into it (false when it does not run). */
  terminal?: { running(chat: ChatRef): boolean; paste(chat: ChatRef, text: string): boolean }
  /** True while the chat's process runs a turn. */
  busy(chat: ChatRef): boolean
  /** Revokes the human-wait lease of `waitId` (`removeHumanWait`): a reply in chat ends a contact already made. */
  revoke(waitId: string): void
  newId?: () => string
  onError(error: unknown): void
}

type HumanWaitArgs = Extract<NamingOperation, { op: 'human_wait' }>['args']
interface Request { question: string; why: string }
interface Wait extends Request {
  id: string
  expired: boolean
  wakeSent: boolean
  contacted: boolean
  cancel: () => void
}
/** A chat's request and, once its turn ended and it was armed, the wait that runs from it. */
interface Slot {
  chat: ChatRef
  request: Request
  /** The wait belongs to the chat's terminal, not its GUI turns. */
  terminal: boolean
  wait?: Wait
}

export interface HumanWaitHost {
  /** Records the chat's request; it arms when the chat's turn next ends idle. */
  register(chat: ChatRef, request: Request): void
  /**
   * A turn of the chat ended idle: a normal end (`completed`) arms a candidate; a stopped or failed turn drops it, as in
   * the extension. Either sends a wake that fell due during the turn.
   */
  turnEnded(chatId: string, completed: boolean): void
  /** The person sent the chat a message: its wait is over. */
  personMessage(chatId: string): void
  /** The chat's process stopped or its chat was removed. */
  stopped(chatId: string): void
  /** The current wake's request, once; anything else is `not_found`. */
  claim(chatId: string, waitId: string): Request
  /** The control pipe's `human_wait` operation, answering for the chat its grant is bound to. */
  dispatch: NamingDispatcher
}

const defaultClock: HumanWaitClock = {
  after: (callback, ms) => {
    const timer = setTimeout(callback, ms)
    return () => clearTimeout(timer)
  }
}

class ChatHumanWaits implements HumanWaitHost {
  readonly #slots = new Map<string, Slot>()
  readonly #clock: HumanWaitClock

  constructor(private readonly deps: HumanWaitHostDeps) {
    this.#clock = deps.clock ?? defaultClock
  }

  register(chat: ChatRef, request: Request): void {
    if (this.#slots.get(chat.id)?.wait !== undefined) throw new NamingControlError('busy')
    const terminal = this.deps.terminal?.running(chat) === true
    if (!terminal && !this.deps.busy(chat)) throw new NamingControlError('operation_unavailable')
    const slot: Slot = { chat, request, terminal }
    this.#slots.set(chat.id, slot)
    if (terminal) this.#arm(slot)
  }

  turnEnded(chatId: string, completed: boolean): void {
    const slot = this.#slots.get(chatId)
    if (slot === undefined) return
    if (slot.wait === undefined) {
      if (completed) this.#arm(slot)
      else this.#slots.delete(chatId)
    }
    else if (slot.wait.expired) this.#wake(slot, slot.wait)
  }

  personMessage(chatId: string): void { this.#clear(chatId) }

  stopped(chatId: string): void { this.#clear(chatId) }

  claim(chatId: string, waitId: string): Request {
    const wait = this.#slots.get(chatId)?.wait
    if (wait === undefined || !wait.wakeSent || wait.contacted || wait.id !== waitId) throw new NamingControlError('not_found')
    wait.contacted = true
    return { question: wait.question, why: wait.why }
  }

  readonly dispatch: NamingDispatcher = (operation: NamingOperation, context: NamingOperationContext) => {
    if (operation.op !== 'human_wait') throw new NamingControlError('operation_unavailable')
    context.assertActive()
    const { chatId, folder } = context.binding
    const args: HumanWaitArgs = operation.args
    if ('waitId' in args) return this.claim(chatId, args.waitId)
    this.register({ folder, id: chatId }, { question: args.question, why: args.why })
    return { registered: true as const }
  }

  #clear(chatId: string): void {
    const wait = this.#slots.get(chatId)?.wait
    this.#slots.delete(chatId)
    if (wait === undefined) return
    wait.cancel()
    if (wait.contacted) this.deps.revoke(wait.id)
  }

  #wake(slot: Slot, wait: Wait): void {
    if (wait.wakeSent) return
    const text = wakePrompt(wait.question, wait.why, wait.id)
    if (slot.terminal) {
      if (this.deps.terminal?.paste(slot.chat, text) === true) wait.wakeSent = true
      else this.#clear(slot.chat.id)
      return
    }
    wait.wakeSent = true
    this.deps.send(slot.chat, text).catch((error: unknown) => this.deps.onError(error))
  }

  #arm(slot: Slot): void {
    const wait: Wait = {
      ...slot.request, id: (this.deps.newId ?? randomUUID)(), expired: false, wakeSent: false, contacted: false,
      cancel: this.#clock.after(() => {
        wait.expired = true
        if (slot.terminal || !this.deps.busy(slot.chat)) this.#wake(slot, wait)
      }, TEN_MINUTES)
    }
    slot.wait = wait
  }
}

export function createHumanWaitHost(deps: HumanWaitHostDeps): HumanWaitHost {
  return new ChatHumanWaits(deps)
}

type WaitingSessions = Pick<AgentChatSessions, 'send' | 'snapshot' | 'onIdle' | 'onExit'>

/**
 * The host over the GUI session manager: a turn that ends idle arms a registered wait, the chat's exit clears it, and
 * the wake is a user turn of the chat. `home` is the Dark Mechanicus home the `ask_human` lease lives in.
 */
export function wireHumanWait(sessions: WaitingSessions, options: { home(): string; terminals?: Pick<TerminalSessions, 'isRunning' | 'pasteIfRunning' | 'onPersonInput'>; onError(error: unknown): void }): HumanWaitHost {
  const { terminals } = options
  const host = createHumanWaitHost({
    ...(terminals === undefined ? {} : { terminal: { running: chat => terminals.isRunning(chat.id), paste: (chat, text) => terminals.pasteIfRunning(chat, text) } }),
    send: (chat, text) => sessions.send(chat, { text }),
    busy: chat => sessions.snapshot(chat).status === 'busy',
    revoke: id => removeHumanWait(options.home(), id),
    onError: options.onError
  })
  sessions.onIdle(host.turnEnded.bind(host))
  terminals?.onPersonInput(host.personMessage.bind(host))
  sessions.onExit(host.stopped.bind(host))
  return host
}

/** The control pipe's dispatcher with `human_wait` answered by `host` and every other operation by `next`. */
export function withHumanWait(host: Pick<HumanWaitHost, 'dispatch'>, next: NamingDispatcher): NamingDispatcher {
  return (operation, context) => operation.op === 'human_wait' ? host.dispatch(operation, context) : next(operation, context)
}

/** The sessions the app window talks to: a message from the person ends the chat's human wait before it is sent. */
export function withPersonMessages<S extends Pick<AgentChatSessions, 'send'>>(sessions: S, host: Pick<HumanWaitHost, 'personMessage'>): S {
  return { ...sessions, send: (ref, input) => { host.personMessage(ref.id); return sessions.send(ref, input) } }
}
