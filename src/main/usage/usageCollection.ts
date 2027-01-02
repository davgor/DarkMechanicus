/**
 * Decides when a chat's usage is collected: two seconds after each turn ends, at each exit, every five minutes for a
 * running terminal, and once at startup for the chats updated in the last week. Collects of one chat run one after
 * another; a collect that fails is logged and the next trigger runs as usual. Nothing here blocks a chat or startup.
 */
import type { ChatRecord } from '../../shared/agents/chat'

/** A turn's collect waits this long, so a turn that ends and its exit at once are one pass of the session files. */
const TURN_SETTLE_MS = 2_000
const TERMINAL_INTERVAL_MS = 5 * 60_000
const STARTUP_WINDOW_MS = 7 * 86_400_000

export interface UsageCollectionDeps {
  collect: (chat: ChatRecord) => Promise<unknown>
  onTurnEnd: (listener: (chat: ChatRecord) => void) => () => void
  /** Tells `listener` each chat whose process exits: a GUI chat's and a terminal's. */
  onExit: (listener: (chat: ChatRecord) => void) => () => void
  /** The chats with a terminal running now. */
  running: () => ChatRecord[]
  /** Every chat of every tracked folder, project-less chats and cult sanctums included. */
  startupChats: () => ChatRecord[]
  now: () => number
  log: { warn: (line: string) => void }
}

export interface UsageCollection {
  /** Stops every trigger, waits for the collects already running, and starts none after. */
  close: () => Promise<void>
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}

/** The chats updated in the startup window, newest first. */
function recentChats(deps: UsageCollectionDeps): ChatRecord[] {
  const since = deps.now() - STARTUP_WINDOW_MS
  return deps.startupChats()
    .filter(chat => Date.parse(chat.updatedAt) >= since)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

/** Collects the recent chats one at a time, newest first, and stops once `isClosed` says so. Never rejects. */
async function startupPass(deps: UsageCollectionDeps, queue: (chat: ChatRecord) => Promise<void>, isClosed: () => boolean): Promise<void> {
  try {
    for (const chat of recentChats(deps)) {
      if (isClosed()) return
      await queue(chat)
    }
  } catch (error) {
    deps.log.warn(`The startup usage pass stopped (${codeOf(error)}).`)
  }
}

export function startUsageCollection(deps: UsageCollectionDeps): UsageCollection {
  let closed = false
  /** The last queued collect of each chat: a new one runs after it. Never rejects. */
  const chains = new Map<string, Promise<void>>()
  const turnTimers = new Map<string, ReturnType<typeof setTimeout>>()

  async function collectOnce(chat: ChatRecord): Promise<void> {
    if (closed) return
    try {
      await deps.collect(chat)
    } catch (error) {
      deps.log.warn(`Usage of chat ${chat.id} was not collected (${codeOf(error)}).`)
    }
  }

  function queue(chat: ChatRecord): Promise<void> {
    const next = (chains.get(chat.id) ?? Promise.resolve()).then(() => collectOnce(chat))
    chains.set(chat.id, next)
    void next.then(() => { if (chains.get(chat.id) === next) chains.delete(chat.id) })
    return next
  }

  function onTurnEnd(chat: ChatRecord): void {
    if (closed) return
    clearTimeout(turnTimers.get(chat.id))
    turnTimers.set(chat.id, setTimeout(() => {
      turnTimers.delete(chat.id)
      void queue(chat)
    }, TURN_SETTLE_MS))
  }

  function onExit(chat: ChatRecord): void {
    if (!closed) void queue(chat)
  }

  const unsubscribes = [deps.onTurnEnd(onTurnEnd), deps.onExit(onExit)]
  const interval = setInterval(() => {
    if (!closed) for (const chat of deps.running()) void queue(chat)
  }, TERMINAL_INTERVAL_MS)
  const startup = startupPass(deps, queue, () => closed)

  return {
    async close() {
      closed = true
      clearInterval(interval)
      for (const timer of turnTimers.values()) clearTimeout(timer)
      turnTimers.clear()
      for (const unsubscribe of unsubscribes) unsubscribe()
      await startup
      await Promise.all(chains.values())
    }
  }
}
