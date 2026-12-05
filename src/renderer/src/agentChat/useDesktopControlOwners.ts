import { useSyncExternalStore } from 'react'
import type { AgentChatApi, DesktopControlPhase } from '../../../shared/agents/agentChat'

const NONE: ReadonlySet<string> = new Set()

/**
 * The chats whose desktop control is active, from main's `desktop_control` pushes (sent to every window) and from each
 * chat snapshot a view reads (`noteDesktopControl`). One store per bridge, subscribed from its first reader for the
 * app's life, so a tree mounted later still knows an owner whose start it saw.
 */
class DesktopControlOwners {
  private owners: ReadonlySet<string> = NONE
  private readonly listeners = new Set<() => void>()

  constructor(api: AgentChatApi) {
    api.onEvent((event) => { if (event.type === 'desktop_control') this.note(event.chatId, event.phase) })
  }

  note(chatId: string, phase: DesktopControlPhase): void {
    const active = phase === 'active'
    if (active === this.owners.has(chatId)) return
    const next = new Set(this.owners)
    if (active) next.add(chatId)
    else next.delete(chatId)
    this.owners = next
    for (const listener of this.listeners) listener()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly current = (): ReadonlySet<string> => this.owners
}

const stores = new WeakMap<AgentChatApi, DesktopControlOwners>()

function storeOf(api: AgentChatApi): DesktopControlOwners {
  let store = stores.get(api)
  if (store === undefined) {
    store = new DesktopControlOwners(api)
    stores.set(api, store)
  }
  return store
}

/** A chat view's snapshot phase: an owner whose start this window never saw pushed still gets its lock. */
export function noteDesktopControl(api: AgentChatApi, chatId: string, phase: DesktopControlPhase): void {
  storeOf(api).note(chatId, phase)
}

/** The ids of the chats whose desktop control is active (D §5.3: their root row shows the lock). */
export function useDesktopControlOwners(api: AgentChatApi = window.dm.agentChat): ReadonlySet<string> {
  const store = storeOf(api)
  return useSyncExternalStore(store.subscribe, store.current)
}
