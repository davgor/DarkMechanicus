/**
 * The window's one key dispatcher. A single capture-phase `keydown` listener on `window` resolves each keystroke
 * against the installed keymap (`resolveBindings`, `commandFor`) and runs the command's handler. Components register a
 * handler with `useCommand(id, handler, { enabled })`; a command with no registered handler, and a chord no command
 * holds, leave the event untouched. The keymap is read from main once and replaced by each save (`useSaveKeymap`), so
 * a rebinding takes effect at once; `useCommandKeys` gives a command's installed keys for its key hint. A command that
 * cannot run now may say why (`refusal`), for the command palette, which reads the registered handlers through
 * `useCommandHandlers`.
 *
 * A focused chat terminal (`.xterm`) keeps every key the CLI needs, except the chords `leavesTerminal` hands to the
 * app (Cmd chords, and terminal-safe commands other than plain Ctrl+letter). The terminal asks the same rule through
 * `useWindowChord`. Under a modal dialog no command runs.
 */
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { CommandResult } from '../../../shared/desktop/api'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordOfEvent, type KeyboardEventLike, type KeyboardSystem, type KeyChord } from '../../../shared/keyboard/chords'
import {
  commandFor, leavesTerminal, resolveBindings, toSavedKeymap, type KeyBindings, type SavedKeymap
} from '../../../shared/keyboard/keymap'
import { useLatest } from '../app/useLatest'

/** A registered command: what it runs, or why it refuses to run now. */
export interface CommandHandler {
  run(): void
  refusal: string | null
}

/** The registered commands; replaced, never changed in place, so a reader sees each change as a new map. */
export type CommandHandlers = ReadonlyMap<KeyboardCommandId, CommandHandler>

/** The registered handlers, and who to tell when one comes or goes. */
interface HandlerStore {
  add(id: KeyboardCommandId, handler: CommandHandler): () => void
  current(): CommandHandlers
  subscribe(listener: () => void): () => void
}

function createHandlerStore(): HandlerStore {
  let handlers: CommandHandlers = new Map()
  const listeners = new Set<() => void>()
  const replace = (next: CommandHandlers): void => {
    handlers = next
    for (const listener of listeners) listener()
  }
  return {
    add(id, handler) {
      replace(new Map(handlers).set(id, handler))
      return () => {
        if (handlers.get(id) !== handler) return
        const next = new Map(handlers)
        next.delete(id)
        replace(next)
      }
    },
    current: () => handlers,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/** What stays the same while the provider is mounted, so a rebinding re-registers nothing and remounts no terminal. */
interface Keyboard {
  system: KeyboardSystem
  handlers: HandlerStore
  /** Whether a focused terminal leaves this key to the app, by the keymap installed when it is asked. */
  windowChord(event: KeyboardEventLike): boolean
  save(next: SavedKeymap): Promise<CommandResult<SavedKeymap>>
}

const KeyboardContext = createContext<Keyboard | null>(null)
const BindingsContext = createContext<KeyBindings | null>(null)

/** The handler of the command the chord is bound to, when it can run now. */
function runnableHandler(chord: KeyChord, bindings: KeyBindings, handlers: CommandHandlers): CommandHandler | undefined {
  const id = commandFor(chord, bindings)
  const handler = id === undefined ? undefined : handlers.get(id)
  return handler?.refusal === null ? handler : undefined
}

/** Runs the handler of the command the keystroke is bound to; any other keystroke is left alone. */
function dispatch(event: KeyboardEvent, system: KeyboardSystem, bindings: KeyBindings, handlers: CommandHandlers): void {
  if (event.isComposing || event.repeat) return
  const chord = chordOfEvent(event, system)
  if (chord === undefined) return
  const inTerminal = event.target instanceof Element && event.target.closest('.xterm') !== null
  if (inTerminal && !leavesTerminal(chord, bindings)) return
  const handler = runnableHandler(chord, bindings, handlers)
  if (handler === undefined) return
  if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
  event.preventDefault()
  event.stopPropagation()
  handler.run()
}

export function KeyboardProvider({ children }: { children: ReactNode }): JSX.Element {
  // The running system: Cmd is the command key on macOS, Ctrl elsewhere.
  const system = useMemo<KeyboardSystem>(() => (navigator.userAgent.includes('Mac') ? 'mac' : 'other'), [])
  const [bindings, setBindings] = useState<KeyBindings>(() => resolveBindings(toSavedKeymap({}), system))
  const installed = useLatest(bindings)
  const [handlers] = useState(createHandlerStore)

  useEffect(() => {
    let live = true
    void window.dm.settings.getKeymap().then((result) => {
      if (live && result.ok) setBindings(resolveBindings(result.data, system))
    })
    return () => {
      live = false
    }
  }, [system])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => dispatch(event, system, installed.current, handlers.current())
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [installed, handlers, system])

  const keyboard = useMemo<Keyboard>(() => ({
    system,
    handlers,
    windowChord(event) {
      const chord = chordOfEvent(event, system)
      return chord !== undefined && leavesTerminal(chord, installed.current)
    },
    async save(next) {
      const result = await window.dm.settings.setKeymap(next)
      if (result.ok) setBindings(resolveBindings(result.data, system))
      return result
    }
  }), [installed, handlers, system])

  return (
    <KeyboardContext.Provider value={keyboard}>
      <BindingsContext.Provider value={bindings}>{children}</BindingsContext.Provider>
    </KeyboardContext.Provider>
  )
}

interface CommandOptions {
  enabled?: boolean
  /** Why the command cannot run while it is not `enabled`, for the command palette. */
  refusal?: string
}

/** Runs `handler` when the person presses a key bound to `id`, while `enabled`. Calls the latest `handler`. */
export function useCommand(id: KeyboardCommandId, handler: () => void, { enabled = true, refusal }: CommandOptions = {}): void {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error(`useCommand('${id}') needs a KeyboardProvider above it.`)
  const latest = useLatest(handler)
  useEffect(() => {
    if (!enabled && refusal === undefined) return undefined
    return keyboard.handlers.add(id, { run: () => latest.current(), refusal: enabled ? null : refusal ?? null })
  }, [keyboard, id, enabled, refusal, latest])
}

/** The commands registered now, kept current as screens register and drop theirs. */
export function useCommandHandlers(): CommandHandlers {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error('useCommandHandlers needs a KeyboardProvider above it.')
  return useSyncExternalStore(keyboard.handlers.subscribe, keyboard.handlers.current)
}

/** The running system's keyboard, for writing a chord as the person reads it (`chordLabel`). */
export function useKeyboardSystem(): KeyboardSystem {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error('useKeyboardSystem needs a KeyboardProvider above it.')
  return keyboard.system
}

/** The installed keys of a command, for its key hint (`chordLabel`); empty when it has none. */
export function useCommandKeys(id: KeyboardCommandId): readonly KeyChord[] {
  const bindings = useContext(BindingsContext)
  if (bindings === null) throw new Error(`useCommandKeys('${id}') needs a KeyboardProvider above it.`)
  return bindings[id]
}

/** Saves a keymap through main and installs the one main answers; a refused save changes nothing and answers why. */
export function useSaveKeymap(): Keyboard['save'] {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error('useSaveKeymap needs a KeyboardProvider above it.')
  return keyboard.save
}

const NO_WINDOW_CHORD: Keyboard['windowChord'] = () => false

/**
 * The terminal's `windowChord`. It keeps its identity and reads the installed keymap per key, so an open terminal
 * follows a rebinding. Without a provider (a pane rendered on its own) nothing dispatches, so no key is handed over.
 */
export function useWindowChord(): Keyboard['windowChord'] {
  return useContext(KeyboardContext)?.windowChord ?? NO_WINDOW_CHORD
}
