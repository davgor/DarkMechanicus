import { useSyncExternalStore } from 'react'
import type { AgentChatApi, DesktopControlPhase } from '../../../shared/agents/agentChat'

/** The note on every human-only control while a chat in this instance holds desktop control (D §5.6). */
export const DESKTOP_LOCK_NOTE = 'Locked while desktop control is on: press Esc or Stop first'
/** The note while another Dark Mechanicus instance on this desktop holds it. */
export const DESKTOP_LOCK_ELSEWHERE_NOTE = 'Locked while desktop control is on in another Dark Mechanicus window'

const NONE: ReadonlySet<string> = new Set()

interface DesktopControlView {
  /** The chats of this instance whose desktop control is active. */
  owners: ReadonlySet<string>
  /** Another instance holds control and this one has none (main's `desktop_control_elsewhere`). */
  elsewhere: boolean
}

const IDLE: DesktopControlView = { owners: NONE, elsewhere: false }

/**
 * Desktop control as main pushes it to every window: the chats whose control is active, from the `desktop_control`
 * pushes and from each chat snapshot a view reads (`noteDesktopControl`), and whether another instance holds it, from
 * the `desktop_control_elsewhere` pushes over the value read once at the start. One store per bridge, subscribed from
 * its first reader for the app's life, so a tree mounted later still knows an owner whose start it saw.
 */
class DesktopControlOwners {
  private view: DesktopControlView = IDLE
  private pushed = false
  private readonly listeners = new Set<() => void>()

  constructor(api: AgentChatApi) {
    api.onEvent((event) => {
      if (event.type === 'desktop_control') this.note(event.chatId, event.phase)
      else if (event.type === 'desktop_control_elsewhere') {
        this.pushed = true
        this.set({ ...this.view, elsewhere: event.held })
      }
    })
    // A push that arrived meanwhile is newer than this answer.
    void Promise.resolve().then(() => api.desktopElsewhere()).then(
      (result) => { if (result.ok && !this.pushed) this.set({ ...this.view, elsewhere: result.data }) },
      () => undefined)
  }

  note(chatId: string, phase: DesktopControlPhase): void {
    const active = phase === 'active'
    if (active === this.view.owners.has(chatId)) return
    const owners = new Set(this.view.owners)
    if (active) owners.add(chatId)
    else owners.delete(chatId)
    this.set({ ...this.view, owners })
  }

  private set(view: DesktopControlView): void {
    if (view.owners === this.view.owners && view.elsewhere === this.view.elsewhere) return
    this.view = view
    for (const listener of this.listeners) listener()
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly current = (): DesktopControlView => this.view
}

const stores = new WeakMap<AgentChatApi, DesktopControlOwners>()
/** A window without the chat bridge (a test that mounts one screen alone): nothing is ever locked. */
const DETACHED = { subscribe: () => () => undefined, current: () => IDLE }

function storeOf(api: AgentChatApi): DesktopControlOwners {
  let store = stores.get(api)
  if (store === undefined) {
    store = new DesktopControlOwners(api)
    stores.set(api, store)
  }
  return store
}

function useDesktopControl(api: AgentChatApi | undefined): DesktopControlView {
  const store = api === undefined ? DETACHED : storeOf(api)
  return useSyncExternalStore(store.subscribe, store.current)
}

/** A chat view's snapshot phase: an owner whose start this window never saw pushed still gets its lock. */
export function noteDesktopControl(api: AgentChatApi, chatId: string, phase: DesktopControlPhase): void {
  storeOf(api).note(chatId, phase)
}

/** The ids of the chats whose desktop control is active (D §5.3: their root row shows the lock). */
export function useDesktopControlOwners(api: AgentChatApi | undefined = window.dm?.agentChat): ReadonlySet<string> {
  return useDesktopControl(api).owners
}

/**
 * The lock note a human-only control shows, and is disabled by, while desktop control is on (D §5.6); null while it is
 * off. Main enforces the lock; this only mirrors it. `chatId` names the chat the control writes to as the person
 * (its composer): the owner chat itself is never locked for it. Without `chatId`, any owner locks.
 */
export function useDesktopLock(chatId?: string, api: AgentChatApi | undefined = window.dm?.agentChat): string | null {
  return lockNote(useDesktopControl(api), chatId)
}

function lockNote({ owners, elsewhere }: DesktopControlView, chatId?: string): string | null {
  if (elsewhere) return DESKTOP_LOCK_ELSEWHERE_NOTE
  if (owners.size === 0 || (chatId !== undefined && owners.has(chatId))) return null
  return DESKTOP_LOCK_NOTE
}

/**
 * The note a `desktop_control_active` refusal from main shows, for a push that arrived late: the other-window note
 * once that push is in, else the lock note.
 */
export function desktopLockRefusalNote(api: AgentChatApi | undefined = window.dm?.agentChat): string {
  return api !== undefined && storeOf(api).current().elsewhere ? DESKTOP_LOCK_ELSEWHERE_NOTE : DESKTOP_LOCK_NOTE
}

/** A `desktop_control_active` refusal from main, kept as itself so that its note follows the live lock (`useFailureNote`). */
export interface LockRefusal {
  /** Desktop control as this window knew it when the refusal arrived. */
  readonly known: DesktopControlView
}

/** Marks a `desktop_control_active` refusal from main as it arrives. */
export function lockRefusal(api: AgentChatApi | undefined = window.dm?.agentChat): LockRefusal {
  return { known: api === undefined ? IDLE : storeOf(api).current() }
}

/**
 * What a kept failure shows: its message, or for a lock refusal the lock note read live, with the other-window wording
 * only while another instance holds control, and nothing once the lock is off. A refusal that arrived before the push
 * of its lock shows the lock note until this window next hears of desktop control.
 */
export function useFailureNote(failure: string | LockRefusal | null, api: AgentChatApi | undefined = window.dm?.agentChat): string | null {
  const view = useDesktopControl(api)
  if (failure === null || typeof failure === 'string') return failure
  return lockNote(view) ?? (view === failure.known ? DESKTOP_LOCK_NOTE : null)
}
