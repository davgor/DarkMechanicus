/**
 * The window's one key dispatcher. A single capture-phase `keydown` listener on `window` resolves each keystroke
 * against the installed keymap (`resolveBindings`, `commandFor`) and runs the command's handler. Components register a
 * handler with `useCommand(id, handler, { enabled })`; a command with no registered handler, and a chord no command
 * holds, leave the event untouched. The keymap is read from main once and replaced by each save (`useSaveKeymap`), so
 * a rebinding takes effect at once; `useCommandKeys` gives a command's installed keys for its key hint. While a key is
 * being recorded (`useKeyRecorder`) every key press goes to the recorder and runs no command. The listener and the
 * handlers are registered in layout effects, so a key pressed right after the first DOM commit already runs its command.
 *
 * A focused chat terminal (`.xterm`) keeps every key the CLI needs, except the chords `leavesTerminal` hands to the
 * app (Cmd chords, and terminal-safe commands other than plain Ctrl+letter). The terminal asks the same rule through
 * `useWindowChord`. Under a modal dialog no command runs.
 */
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode
} from 'react'
import type { CommandResult } from '../../../shared/desktop/api'
import type { KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordOfEvent, type KeyboardEventLike, type KeyboardSystem, type KeyChord } from '../../../shared/keyboard/chords'
import {
  commandFor, leavesTerminal, resolveBindings, toSavedKeymap, type KeyBindings, type SavedKeymap
} from '../../../shared/keyboard/keymap'
import { CommandError, errorMessage } from '../api/dm'
import { useLatest } from '../app/useLatest'

type Handlers = Map<KeyboardCommandId, () => void>
type Recorder = (event: KeyboardEvent) => void

/** What stays the same while the provider is mounted, so a rebinding re-registers nothing and remounts no terminal. */
interface Keyboard {
  add(id: KeyboardCommandId, run: () => void): () => void
  /** Whether a focused terminal leaves this key to the app, by the keymap installed when it is asked. */
  windowChord(event: KeyboardEventLike): boolean
  /**
   * Saves the keymap `update` makes of the installed one. Saves run one at a time in the order asked, each on the
   * keymap the one before it installed, so changes made in quick succession all hold. An `update` that returns the
   * keymap it was given saves nothing. A save that is refused or fails changes nothing and the ones after it still run.
   */
  save(update: KeymapUpdate): Promise<CommandResult<SavedKeymap>>
  /** Sends every key press to `recorder`, and to no command, until the returned function is called. */
  record(recorder: Recorder): () => void
}

/** The keymap to save, made from the one installed when the save's turn comes. */
export type KeymapUpdate = (current: SavedKeymap) => SavedKeymap

/** Main's keymap as read so far; the catalog keys are installed until it is loaded. */
type KeymapLoad = { kind: 'loading' } | { kind: 'failed'; message: string } | { kind: 'loaded'; keymap: SavedKeymap }

interface InstalledKeymap {
  load: KeymapLoad
  /** Reads the keymap again after a failure. */
  retry(): void
  bindings: KeyBindings
  system: KeyboardSystem
}

const NO_OVERRIDES = toSavedKeymap({})

const KeyboardContext = createContext<Keyboard | null>(null)
const KeymapContext = createContext<InstalledKeymap | null>(null)

/** Runs the handler of the command the keystroke is bound to; any other keystroke is left alone. */
function dispatch(event: KeyboardEvent, system: KeyboardSystem, bindings: KeyBindings, handlers: Handlers): void {
  if (event.isComposing || event.repeat) return
  const chord = chordOfEvent(event, system)
  if (chord === undefined) return
  const inTerminal = event.target instanceof Element && event.target.closest('.xterm') !== null
  if (inTerminal && !leavesTerminal(chord, bindings)) return
  const id = commandFor(chord, bindings)
  const run = id === undefined ? undefined : handlers.get(id)
  if (run === undefined) return
  if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
  event.preventDefault()
  event.stopPropagation()
  run()
}

/** Hands the key press to the recorder alone; a held key's repeats are swallowed, not recorded again. */
function recordPress(event: KeyboardEvent, recorder: Recorder): void {
  event.preventDefault()
  event.stopPropagation()
  if (!event.isComposing && !event.repeat) recorder(event)
}

interface StoredKeymap {
  load: KeymapLoad
  retry(): void
  install(keymap: SavedKeymap): void
  /** The installed keymap, set the moment it is installed and not at the redraw that shows it. */
  current: MutableRefObject<SavedKeymap>
}

/**
 * Main's keymap: read once, again on `retry`, and replaced by `install` after a save. A read that answers after a save
 * succeeded is older than that save, so it is dropped.
 */
function useStoredKeymap(): StoredKeymap {
  const [attempt, setAttempt] = useState(0)
  const [load, setLoad] = useState<KeymapLoad>({ kind: 'loading' })
  const current = useRef<SavedKeymap>(NO_OVERRIDES)
  const saved = useRef(false)
  useEffect(() => {
    let live = true
    const settle = (next: KeymapLoad): void => {
      if (!live || saved.current) return
      if (next.kind === 'loaded') current.current = next.keymap
      setLoad(next)
    }
    window.dm.settings
      .getKeymap()
      .then((result) => {
        if (!result.ok) throw new CommandError(result.error)
        settle({ kind: 'loaded', keymap: result.data })
      })
      .catch((error: unknown) => settle({ kind: 'failed', message: errorMessage(error) }))
    return () => {
      live = false
    }
  }, [attempt])
  const retry = useCallback((): void => {
    setLoad({ kind: 'loading' })
    setAttempt((count) => count + 1)
  }, [])
  const install = useCallback((keymap: SavedKeymap): void => {
    saved.current = true
    current.current = keymap
    setLoad({ kind: 'loaded', keymap })
  }, [])
  return { load, retry, install, current }
}

/** `save` of the provider: one save at a time, in the order asked. */
function useQueuedSave({ current, install }: Pick<StoredKeymap, 'current' | 'install'>): Keyboard['save'] {
  const last = useRef<Promise<unknown>>(Promise.resolve())
  return useCallback((update) => {
    const saved = last.current.then(async (): Promise<CommandResult<SavedKeymap>> => {
      const next = update(current.current)
      if (next === current.current) return { ok: true, data: next }
      const result = await window.dm.settings.setKeymap(next)
      if (result.ok) install(result.data)
      return result
    })
    // A save that throws is its caller's to report; the next one runs all the same.
    last.current = saved.catch(() => undefined)
    return saved
  }, [current, install])
}

/**
 * The window's one keydown listener: a listening recorder takes the key press, else its command runs. It is added in a
 * layout effect, in the task that commits the DOM, so no key can arrive between the first paint and the listener.
 */
function useKeyListener(
  system: KeyboardSystem,
  installed: MutableRefObject<KeyBindings>,
  handlers: MutableRefObject<Handlers>,
  recorder: MutableRefObject<Recorder | null>
): void {
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (recorder.current !== null) recordPress(event, recorder.current)
      else dispatch(event, system, installed.current, handlers.current)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [system, installed, handlers, recorder])
}

export function KeyboardProvider({ children }: { children: ReactNode }): JSX.Element {
  // The running system: Cmd is the command key on macOS, Ctrl elsewhere.
  const system = useMemo<KeyboardSystem>(() => (navigator.userAgent.includes('Mac') ? 'mac' : 'other'), [])
  const { load, retry, install, current } = useStoredKeymap()
  const save = useQueuedSave({ current, install })
  const bindings = useMemo(() => resolveBindings(load.kind === 'loaded' ? load.keymap : NO_OVERRIDES, system), [load, system])
  const installed = useLatest(bindings)
  const handlers = useRef<Handlers>(new Map())
  const recorder = useRef<Recorder | null>(null)
  useKeyListener(system, installed, handlers, recorder)

  const keyboard = useMemo<Keyboard>(() => ({
    add(id, run) {
      handlers.current.set(id, run)
      return () => {
        if (handlers.current.get(id) === run) handlers.current.delete(id)
      }
    },
    windowChord(event) {
      const chord = chordOfEvent(event, system)
      return chord !== undefined && leavesTerminal(chord, installed.current)
    },
    save,
    record(next) {
      recorder.current = next
      return () => {
        recorder.current = null
      }
    }
  }), [save, installed, system])
  const keymap = useMemo(() => ({ load, retry, bindings, system }), [load, retry, bindings, system])

  return (
    <KeyboardContext.Provider value={keyboard}>
      <KeymapContext.Provider value={keymap}>{children}</KeymapContext.Provider>
    </KeyboardContext.Provider>
  )
}

/** Runs `handler` when the person presses a key bound to `id`, while `enabled`. Calls the latest `handler`. */
export function useCommand(id: KeyboardCommandId, handler: () => void, { enabled = true }: { enabled?: boolean } = {}): void {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error(`useCommand('${id}') needs a KeyboardProvider above it.`)
  const latest = useLatest(handler)
  // With the listener: a layout effect, so the command answers its key from the commit that shows it.
  useLayoutEffect(() => {
    if (!enabled) return undefined
    return keyboard.add(id, () => latest.current())
  }, [keyboard, id, enabled, latest])
}

/** The installed keys of a command, for its key hint (`chordLabel`); empty when it has none. */
export function useCommandKeys(id: KeyboardCommandId): readonly KeyChord[] {
  const keymap = useContext(KeymapContext)
  if (keymap === null) throw new Error(`useCommandKeys('${id}') needs a KeyboardProvider above it.`)
  return keymap.bindings[id]
}

/** The whole installed keymap, for the screens that list or change it. */
export function useKeymap(): InstalledKeymap {
  const keymap = useContext(KeymapContext)
  if (keymap === null) throw new Error('useKeymap needs a KeyboardProvider above it.')
  return keymap
}

/** While `recording`, sends every key press to `onPress` and to no command. */
export function useKeyRecorder(recording: boolean, onPress: Recorder): void {
  const keyboard = useContext(KeyboardContext)
  if (keyboard === null) throw new Error('useKeyRecorder needs a KeyboardProvider above it.')
  const latest = useLatest(onPress)
  useLayoutEffect(() => (recording ? keyboard.record((event) => latest.current(event)) : undefined), [keyboard, recording, latest])
}

/** Saves a change to the installed keymap through main and installs the one main answers (`Keyboard.save`). */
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
