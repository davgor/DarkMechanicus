/**
 * The app's chat usage: the session reader thread, the collector and its triggers over the app's chats, and how they
 * end when the app quits. The startup pass reads the chats of every tracked folder, the project-less ones and those of
 * the cult sanctums.
 */
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentView, TrackedFolderView } from '../../shared/desktop/api'
import type { ChatStore } from '../agents/chatStore'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import type { TerminalSessions } from '../terminals/terminalSessions'
import type { SessionSamplesLane } from './sessionSamplesLane'
import { createSessionUsage } from './sessionUsage'
import { codeOf, startUsageCollection } from './usageCollection'
import type { UsageLedger } from './usageLedger'

/** The chats' part of the app's quit. */
interface ChatsQuit {
  busy: () => boolean
  dispose: () => Promise<void>
}

export interface ChatUsageDeps {
  ledger: Pick<UsageLedger, 'record'>
  userData: string
  /** The environment the chats' CLIs are started with (main's own). */
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  reader: SessionSamplesLane
  folders: { list: () => Pick<TrackedFolderView, 'path' | 'available'>[] }
  sanctums: { list: () => string[] }
  agents: { get: (id: string) => Pick<AgentView, 'kind'> | null }
  store: Pick<ChatStore, 'listChats' | 'getChat'>
  terminals: Pick<TerminalSessions, 'activeChats' | 'onExit'>
  agentChats: Pick<AgentChatSessions, 'onTurnEnd' | 'onChatExit'>
  /** The ticket key of an attempt, read in the chat's folder; null when it cannot be told. */
  ticketKeyOfAttempt: (folder: string, attemptId: string) => Promise<string | null>
  now: () => number
  log: { warn: (line: string) => void }
}

/** The chats the startup pass looks at, one folder per turn of the event loop; an unreachable folder is logged and skipped. */
async function* startupChats({ store, folders, sanctums, log }: ChatUsageDeps): AsyncGenerator<ChatRecord[]> {
  const sources = [{ path: null, available: true }, ...folders.list(), ...sanctums.list().map(path => ({ path, available: true }))]
  const skip = (why: string): void => log.warn(`The startup usage pass skipped a folder (${why}).`)
  for (const { path, available } of sources) {
    await new Promise(resolve => { setImmediate(resolve) })
    if (!available) {
      skip('unavailable')
      continue
    }
    try {
      yield store.listChats(path)
    } catch (error) {
      skip(codeOf(error))
    }
  }
}

/**
 * Starts collecting chat usage and answers `quit` with the end of the collection added. Disposing stops every trigger
 * and the reader and ends the chats at the same moment: a slow read never delays the chats, and a failed usage cleanup
 * is only logged. It settles once all of them have, and nothing is recorded after it begins.
 */
export function startChatUsage(deps: ChatUsageDeps, quit: ChatsQuit): ChatsQuit {
  const { terminals, agentChats, reader, store, log, now } = deps
  let quitting = false
  const usage = createSessionUsage({
    ledger: deps.ledger,
    userData: deps.userData,
    env: deps.env,
    platform: deps.platform,
    agentKind: chat => deps.agents.get(chat.agent)?.kind ?? 'custom',
    ticketKeyOfAttempt: deps.ticketKeyOfAttempt,
    now,
    log,
    read: session => reader.read(session),
    stopped: () => quitting
  })
  const collection = startUsageCollection({
    collect: chat => usage.collect(chat),
    getChat: chat => store.getChat(chat),
    onTurnEnd: listener => agentChats.onTurnEnd(listener),
    onExit: listener => {
      const stopTerminals = terminals.onExit(listener), stopChats = agentChats.onChatExit(listener)
      return () => { stopTerminals(); stopChats() }
    },
    running: () => terminals.activeChats(),
    startupChats: () => startupChats(deps),
    now,
    log
  })

  async function stop(): Promise<void> {
    quitting = true
    for (const ended of await Promise.allSettled([collection.close(), reader.close()])) {
      if (ended.status === 'rejected') log.warn(`Chat usage did not stop cleanly (${codeOf(ended.reason)}).`)
    }
  }
  return {
    busy: quit.busy,
    dispose: async () => {
      const stopping = stop()
      try {
        await quit.dispose()
      } finally {
        await stopping
      }
    }
  }
}
