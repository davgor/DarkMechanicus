/**
 * The window's one key dispatcher. A single capture-phase `keydown` listener on `window` resolves each keystroke
 * against the saved keymap (`resolveBindings`, `commandFor`) and runs the command's handler. Components register a
 * handler with `useCommand(id, run, enabled)`; a command with no registered handler, and a chord no command holds,
 * leave the event untouched.
 *
 * A focused chat terminal (`.xterm`) keeps every key the CLI needs, except the chords `leavesTerminal` hands to the
 * app (Cmd chords, and terminal-safe commands other than plain Ctrl+letter). Under a modal dialog no command runs.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordOfEvent, type KeyboardSystem } from '../../../shared/keyboard/chords'
import { commandFor, leavesTerminal, resolveBindings, toSavedKeymap, type KeyBindings } from '../../../shared/keyboard/keymap'

interface Registry {
  add(id: KeyboardCommandId, run: () => void): () => void
}

const KeyboardContext = createContext<Registry | null>(null)

// The running system: Cmd is the command key on macOS, Ctrl elsewhere.
export function KeyboardProvider({ children }: { children: ReactNode }): JSX.Element {
  const system = useMemo<KeyboardSystem>(() => (navigator.userAgent.includes('Mac') ? 'mac' : 'other'), [])
  const [bindings, setBindings] = useState<KeyBindings>(() => resolveBindings(toSavedKeymap({}), system))
  const handlers = useRef(new Map<KeyboardCommandId, () => void>())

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
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing || event.repeat) return
      const chord = chordOfEvent(event, system)
      if (chord === undefined) return
      const inTerminal = event.target instanceof Element && event.target.closest('.xterm') !== null
      if (inTerminal && !leavesTerminal(chord, bindings)) return
      const id = commandFor(chord, bindings)
      const run = id === undefined ? undefined : handlers.current.get(id)
      if (run === undefined) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
      event.preventDefault()
      event.stopPropagation()
      run()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [bindings, system])

  const registry = useMemo<Registry>(() => ({
    add(id, run) {
      handlers.current.set(id, run)
      return () => {
        if (handlers.current.get(id) === run) handlers.current.delete(id)
      }
    }
  }), [])

  return <KeyboardContext.Provider value={registry}>{children}</KeyboardContext.Provider>
}

/** Runs `run` when the person presses the chord bound to `id`, while `enabled`. Reads the latest `run`. */
export function useCommand(id: KeyboardCommandId, run: () => void, enabled = true): void {
  const registry = useContext(KeyboardContext)
  if (registry === null) throw new Error(`useCommand('${id}') needs a KeyboardProvider above it.`)
  const latest = useRef(run)
  latest.current = run
  useEffect(() => {
    if (!enabled) return undefined
    return registry.add(id, () => latest.current())
  }, [registry, id, enabled])
}
