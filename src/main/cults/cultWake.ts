/**
 * The standing cult wake, main's side (`docs/design/cults.md`, section 2). Peer mail does not wake an idle cult member
 * by itself; the trusted predicate `cultWakeAllowed` decides, from main's own records only: both endpoints are chats of
 * the folder, both are live members of the same run this app supervises, and the supervisor's `isWakeOpen` says that
 * run is running (not paused, ending or ended). Then the recipient's wake is armed in its private `cult-wake.json`
 * (mode 0600, beside `cult-control.json`; only main writes the folder) with a fresh number and nothing else: the
 * member's extension (`resources/skitarii/extension/cultWake.ts`) takes it once and starts a turn with its own fixed
 * reminder, never with peer text. Each message arms at most once (no retry, no refund).
 *
 * The moment a run leaves `running` (pause, stop, expiry, kill) and at quit, every armed wake of its members is
 * disarmed (`wake: null`), so one not yet taken never fires. Mail itself is never purged or hidden here.
 *
 * An Antigravity member has no extension to take its wake: it is armed here in memory, for the member's running launch
 * only, and main's mail delivery takes it (`mailLead`), sending the fixed reminder with the waiting mail as one turn
 * (`createMailTransport`, `chatSurfaceStart.ts`); while the member's turn runs, its mail goes in behind that turn.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { CULT_WAKE_FILE, CULT_WAKE_REMINDER } from '../../../resources/skitarii/extension/cultWake'
import type { CultAgent } from '../../shared/cults/cult'
import type { ChatStore } from '../agents/chatStore'
import { writePrivateFile } from '../terminals/privateFile'
import { cultMemberFolder } from './cultMemberFolder'
import type { CultMemberHost } from './cultMemberHost'
import type { CultSupervisor } from './cultSupervisor'

interface CultWakeDeps {
  userData: string
  supervisor: Pick<CultSupervisor, 'memberOf' | 'isWakeOpen' | 'onWakeClose'>
  chats: Pick<ChatStore, 'listChats'>
  /** The generation of the chat's running launch; null while none runs (nothing to wake). */
  epochOf: (chatId: string) => string | null
  /** Each member's host: an Antigravity member's wake is kept in memory for main's mail delivery to take. */
  host?: Pick<CultMemberHost, 'agentOf' | 'isBusy'>
  onError?: (error: unknown) => void
}

/** A message as the mail sweep sees it: only its id and its sender's endpoint are read, never its body. */
interface WakeMessage {
  id: string
  from: { endpointId: string }
}

export interface CultWake {
  /** Whether mail from `senderEndpoint` may wake `recipientEndpoint` (both chats of `folder`) without the person. */
  cultWakeAllowed(folder: string, senderEndpoint: string, recipientEndpoint: string): boolean
  /** Arms the recipient's wake once for the first not-yet-offered message the predicate allows. */
  offer(folder: string, recipient: { id: string; endpointId?: string }, messages: readonly WakeMessage[]): Promise<void>
  /** Disarms every armed wake (quit) and stops listening. */
  dispose(): Promise<void>
  /**
   * An Antigravity member's mail turn: the reminder when it takes its armed wake of the running launch (once), '' while
   * its turn runs, otherwise null (its mail is held, as a Skitarii member's waits for its next turn).
   */
  mailLead(chatId: string): string | null
}

/** The chat's wake file in its own agent folder (`cultMemberFolder`); OMP's by default. Throws for a malformed chat id. */
export function cultWakePath(userData: string, chatId: string, agent: CultAgent = 'omp'): string {
  return join(cultMemberFolder(userData, chatId, agent), CULT_WAKE_FILE)
}

interface ChatWake {
  seq: number
  /** Whether the last queued write arms the wake. */
  wanted: boolean
  /** An Antigravity member's armed wake: the launch it was armed for; null when none is armed. */
  armedFor: string | null
  chain: Promise<void>
}

export function createCultWake(deps: CultWakeDeps): CultWake {
  const wakes = new Map<string, ChatWake>()
  const offered = new Set<string>()
  const onError = deps.onError ?? (() => {})
  const write = (chatId: string, arm: boolean): Promise<void> => {
    const state = wakes.get(chatId) ?? { seq: 0, wanted: false, armedFor: null, chain: Promise.resolve() }
    wakes.set(chatId, state)
    // What the last queued write leaves: a disarm also covers an arm queued but not yet written.
    state.wanted = arm
    state.chain = state.chain.catch(() => {}).then(() => publish(deps, chatId, state, arm)).catch(onError)
    return state.chain
  }
  const disarm = (chatIds: Iterable<string>): Promise<void> =>
    Promise.all([...chatIds].filter((id) => wakes.get(id)?.wanted === true).map((id) => write(id, false))).then(() => {})
  // Awaited by the supervisor before it tells or ends a member of a run that left `running`.
  const off = deps.supervisor.onWakeClose((chatIds) => disarm(chatIds))
  return {
    cultWakeAllowed: (folder, sender, recipient) => cultWakeAllowed(deps, folder, sender, recipient),
    offer: async (folder, recipient, messages) => {
      if (recipient.endpointId === undefined) return
      const fresh = messages.filter((message) => !offered.has(`${recipient.id}\0${message.id}`))
      for (const message of fresh) offered.add(`${recipient.id}\0${message.id}`)
      if (fresh.some((message) => cultWakeAllowed(deps, folder, message.from.endpointId, recipient.endpointId!))) await write(recipient.id, true)
    },
    dispose: async () => {
      off()
      await disarm(wakes.keys())
    },
    mailLead: (chatId) => {
      const state = wakes.get(chatId)
      if (state?.armedFor != null && state.armedFor === deps.epochOf(chatId)) {
        state.armedFor = null
        state.wanted = false
        return CULT_WAKE_REMINDER
      }
      return deps.host?.isBusy(chatId) === true ? '' : null
    }
  }
}

function cultWakeAllowed(deps: CultWakeDeps, folder: string, sender: string, recipient: string): boolean {
  if (sender === recipient) return false
  const chats = deps.chats.listChats(folder)
  const runs = [sender, recipient].map((endpoint) => {
    const chat = chats.find((candidate) => candidate.endpointId === endpoint)
    // The chat's own record and the supervisor's live membership must agree on the run.
    const member = chat?.cultRunId === undefined ? null : deps.supervisor.memberOf(chat.id)
    return member !== null && member.run.id === chat?.cultRunId ? member.run.id : null
  })
  return runs[0] !== null && runs[0] === runs[1] && deps.supervisor.isWakeOpen(runs[0])
}

async function publish(deps: CultWakeDeps, chatId: string, state: ChatWake, arm: boolean): Promise<void> {
  const epoch = deps.epochOf(chatId)
  if (deps.host?.agentOf(chatId) === 'antigravity') {
    state.armedFor = arm ? epoch : null
    return
  }
  const path = cultWakePath(deps.userData, chatId)
  if (epoch === null) {
    await rm(path, { force: true })
    return
  }
  if (arm) state.seq += 1
  await writePrivateFile(path, JSON.stringify({ version: 1, chatId, epoch, wake: arm ? state.seq : null }), 0o600)
}
