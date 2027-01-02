import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { KEYBOARD_COMMANDS, type KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordLabel, chordsEqual, type KeyChord, type KeyboardSystem } from '../../../shared/keyboard/chords'
import {
  bindingProblem, commandFor, MAX_BINDINGS_PER_COMMAND, resolveBindings, toSavedKeymap, withBindings, type KeyBindings, type SavedKeymap
} from '../../../shared/keyboard/keymap'
import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { useKeymap, useKeyRecorder, useSaveKeymap, type KeymapUpdate } from '../keyboard/KeyboardProvider'
import { readPress } from './keyRecorder'

type Command = (typeof KEYBOARD_COMMANDS)[number]

/**
 * What a row says about the last thing asked of it: a chord the rules refuse, its catalog keys being held by other
 * commands when it was reset, or words about a press that changes nothing.
 */
type Notice = { kind: 'refused'; chord: KeyChord } | { kind: 'reset' } | { kind: 'said'; text: string }

/** The installed keymap, the one notice, and the one way the rows change the keymap. */
interface KeymapForm {
  keymap: SavedKeymap
  bindings: KeyBindings
  system: KeyboardSystem
  /** The notice of the row it is on; there is one at a time, so a refusal does not outlive work on another row. */
  notice: { id: KeyboardCommandId; notice: Notice } | null
  /** Shows `notice` on the row of `id`, in place of any other; null clears every row. */
  say(id: KeyboardCommandId, notice: Notice | null): void
  /**
   * Clears the notice, then saves and installs what `update` makes of the installed keymap. Changes asked for in quick
   * succession are saved in order, each on top of the one before. A refused save is reported and changes nothing.
   */
  change(update: KeymapUpdate): void
}

const FULL = `A command has at most ${MAX_BINDINGS_PER_COMMAND} keys. Remove one first.`

/** The "Keyboard" section: every catalog command with its keys, which can be added, moved, removed and reset. */
export function KeyboardSettings(): JSX.Element {
  const { load, retry } = useKeymap()
  if (load.kind === 'loading') return <p className="settings-empty">Loading…</p>
  if (load.kind === 'failed') {
    return (
      <div className="settings-load-failed">
        <p className="form-error" role="alert">
          Could not load the keyboard settings. {load.message}
        </p>
        <Button size="sm" onClick={retry}>
          Retry
        </Button>
      </div>
    )
  }
  return <KeymapEditor keymap={load.keymap} />
}

/** Saves through the provider's queue and reports a save that main refuses or that cannot reach it. */
function useReportedSave(): (update: KeymapUpdate) => void {
  const saveKeymap = useSaveKeymap()
  const toasts = useToasts()
  return (update) => {
    saveKeymap(update).then((result) => {
      if (!result.ok) toasts.reportError(new CommandError(result.error))
    }, toasts.reportError)
  }
}

function useKeymapForm(keymap: SavedKeymap): KeymapForm {
  const { bindings, system } = useKeymap()
  const save = useReportedSave()
  const [notice, setNotice] = useState<KeymapForm['notice']>(null)
  return {
    keymap,
    bindings,
    system,
    notice,
    say: (id, said) => setNotice(said === null ? null : { id, notice: said }),
    change(update) {
      setNotice(null)
      save(update)
    }
  }
}

function KeymapEditor({ keymap }: { keymap: SavedKeymap }): JSX.Element {
  const form = useKeymapForm(keymap)
  const [filter, setFilter] = useState('')
  const [resetting, setResetting] = useState(false)
  const [resets, setResets] = useState(0)
  const filterField = useRef<HTMLInputElement>(null)
  const focusFilter = useCallback(() => filterField.current?.focus(), [])
  // The dialog hands the focus back to Reset all keys, which the reset disables; the filter field stays usable.
  useEffect(() => {
    if (resets > 0) focusFilter()
  }, [resets, focusFilter])
  const shown = KEYBOARD_COMMANDS.filter((command) => matches(command, form, filter))
  return (
    <div className="keyboard-settings">
      <div className="keyboard-toolbar">
        <input
          ref={filterField}
          type="search"
          className="input"
          aria-label="Filter commands"
          placeholder="Filter by command or key"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <Button size="sm" disabled={Object.keys(keymap.commands).length === 0} onClick={() => setResetting(true)}>
          Reset all keys
        </Button>
      </div>
      {shown.length === 0 ? (
        <p className="settings-empty">No command matches.</p>
      ) : (
        <ul className="keyboard-commands" aria-label="Keyboard commands">
          {shown.map((command) => <CommandRow key={command.id} command={command} form={form} onGone={focusFilter} />)}
        </ul>
      )}
      {resetting ? (
        <ResetAllDialog
          onCancel={() => setResetting(false)}
          onConfirm={() => {
            setResetting(false)
            setResets((count) => count + 1)
            form.change(() => toSavedKeymap({}))
          }}
        />
      ) : null}
    </div>
  )
}

function ResetAllDialog({ onCancel, onConfirm }: { onCancel(): void; onConfirm(): void }): JSX.Element {
  return (
    <Dialog
      title="Reset all keys?"
      description="Every command goes back to the keys it came with. The keys you added, moved or removed are forgotten."
      onClose={onCancel}
      actions={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="danger" onClick={onConfirm}>
            Reset all keys
          </Button>
        </>
      }
    />
  )
}

/** Whether every typed word is in the command's label, its search words or one of its keys. */
function matches(command: Command, { bindings, system }: KeymapForm, filter: string): boolean {
  const keys = bindings[command.id].map((chord) => chordLabel(chord, system))
  const text = [command.label, ...command.words, ...keys].join(' ').toLowerCase()
  return filter.toLowerCase().split(/\s+/).every((word) => text.includes(word))
}

/**
 * The changes a row asks for. Each is decided on the keymap installed when its turn to be saved comes, not on the keys
 * the row showed when it was asked: one that no longer applies saves nothing and says why on the row.
 */
function rowChanges(command: Command, { system, say }: KeymapForm) {
  const { id } = command
  const refuse = (current: SavedKeymap, notice: Notice): SavedKeymap => {
    say(id, notice)
    return current
  }
  const add = (chord: KeyChord): KeymapUpdate => (current) => {
    const bindings = resolveBindings(current, system)
    const keys = bindings[id]
    if (keys.some((key) => chordsEqual(key, chord))) {
      return refuse(current, { kind: 'said', text: `${chordLabel(chord, system)} is already a key of ${command.label}.` })
    }
    if (keys.length >= MAX_BINDINGS_PER_COMMAND) return refuse(current, { kind: 'said', text: FULL })
    if (bindingProblem(chord, id, bindings, system) !== undefined) return refuse(current, { kind: 'refused', chord })
    return withBindings(current, id, [...keys, chord])
  }
  return {
    add,
    remove: (chord: KeyChord): KeymapUpdate => (current) => {
      const keys = resolveBindings(current, system)[id]
      return keys.some((key) => chordsEqual(key, chord)) ? withBindings(current, id, without(keys, [chord])) : current
    },
    /**
     * Takes `chord` from the command that holds it and gives it to this one, so it is never held twice or lost. When
     * nothing is left to move it from, it is added as a new key would be.
     */
    move: (chord: KeyChord): KeymapUpdate => (current) => {
      const bindings = resolveBindings(current, system)
      const holder = holderToMoveFrom(chord, id, bindings, system)
      if (holder === undefined) return add(chord)(current)
      return withBindings(withBindings(current, holder.id, without(bindings[holder.id], [chord])), id, [...bindings[id], chord])
    },
    reset: (): KeymapUpdate => (current) => {
      if (catalogKeyHolders(command, resolveBindings(current, system), system).length > 0) return refuse(current, { kind: 'reset' })
      return toSavedKeymap({ ...current.commands, [id]: undefined })
    },
    /** Resets the row and takes its catalog keys from the commands that hold them, all in one keymap. */
    resetAndMove: (): KeymapUpdate => (current) => {
      const bindings = resolveBindings(current, system)
      const commands: Partial<Record<KeyboardCommandId, readonly KeyChord[] | null>> = { ...current.commands, [id]: undefined }
      for (const holder of catalogKeyHolders(command, bindings, system)) commands[holder.id] = without(bindings[holder.id], command.keys[system])
      return toSavedKeymap(commands)
    }
  }
}

/**
 * Tells `onGone` when the row leaves the list while the focus is in it: a change to its keys can take it out of a
 * filtered list, and the focus would go with it. Runs while the row is still in the document.
 */
function useRowGone(onGone: () => void): RefObject<HTMLLIElement> {
  const row = useRef<HTMLLIElement>(null)
  useLayoutEffect(() => {
    const element = row.current
    return () => {
      if (element?.contains(document.activeElement)) onGone()
    }
  }, [onGone])
  return row
}

function CommandRow({ command, form, onGone }: { command: Command; form: KeymapForm; onGone(): void }): JSX.Element {
  const labelId = useId()
  const row = useRowGone(onGone)
  const actions = useRef<HTMLDivElement>(null)
  const [recording, setRecording] = useState(false)
  const changes = rowChanges(command, form)
  const notice = form.notice?.id === command.id ? form.notice.notice : null
  // The pressed Remove, Move or Reset button goes away or is disabled by its change; Add key never is, so it takes the focus.
  const change = (update: KeymapUpdate): void => {
    actions.current?.querySelector('button')?.focus()
    form.change(update)
  }
  return (
    <li ref={row} className="keyboard-command" aria-labelledby={labelId}>
      <div className="keyboard-command-name">
        <span id={labelId} className="keyboard-command-label">{command.label}</span>
        {/* Out of the flow, under the label: recording moves no control, so a click that ends it lands where it was aimed. */}
        {recording ? <span role="status" className="keyboard-recording">Press a key. Esc cancels.</span> : null}
      </div>
      <KeyChips command={command} form={form} onRemove={(chord) => change(changes.remove(chord))} />
      <div ref={actions} className="keyboard-command-actions">
        <AddKey command={command} form={form} recording={recording} setRecording={setRecording} onChord={(chord) => form.change(changes.add(chord))} />
        <Button
          size="sm"
          variant="ghost"
          aria-label={`Reset ${command.label}`}
          disabled={form.keymap.commands[command.id] === undefined}
          onClick={() => change(changes.reset())}
        >
          Reset
        </Button>
      </div>
      {notice === null ? null : (
        <RowNotice
          notice={notice}
          command={command}
          form={form}
          onMove={() => change(notice.kind === 'refused' ? changes.move(notice.chord) : changes.resetAndMove())}
        />
      )}
    </li>
  )
}

function KeyChips({ command, form, onRemove }: { command: Command; form: KeymapForm; onRemove(chord: KeyChord): void }): JSX.Element {
  const keys = form.bindings[command.id]
  if (keys.length === 0) return <span className="keyboard-no-key">No key</span>
  return (
    <span className="keyboard-keys">
      {keys.map((chord) => {
        const label = chordLabel(chord, form.system)
        return (
          <span key={label} className="keyboard-key">
            <kbd>{label}</kbd>
            <button type="button" aria-label={`Remove ${label} from ${command.label}`} title={`Remove ${label}`} onClick={() => onRemove(chord)}>
              ×
            </button>
          </span>
        )
      })}
    </span>
  )
}

interface AddKeyProps {
  command: Command
  form: KeymapForm
  recording: boolean
  setRecording(recording: boolean): void
  onChord(chord: KeyChord): void
}

/**
 * Add key: once pressed, the next key press is recorded. Esc, a second press of the button or the focus leaving it
 * cancels. It is never disabled, so the focus stays on it through the save of a fourth key; a full command says so.
 * It is as wide while it reads Cancel as while it reads Add key, so the controls beside it stay where they are.
 */
function AddKey({ command, form, recording, setRecording, onChord }: AddKeyProps): JSX.Element {
  const say = (notice: Notice | null): void => form.say(command.id, notice)
  useKeyRecorder(recording, (event) => {
    const press = readPress(event, form.system)
    if (press === undefined) return
    setRecording(false)
    if (press.kind === 'chord') onChord(press.chord)
    else if (press.kind === 'unsupported') say({ kind: 'said', text: 'That key cannot be used. Press a letter, a digit, punctuation or F1 to F12 with a modifier key.' })
  })
  const start = (): void => {
    if (form.bindings[command.id].length >= MAX_BINDINGS_PER_COMMAND) return say({ kind: 'said', text: FULL })
    say(null)
    setRecording(true)
  }
  return (
    <Button
      size="sm"
      aria-label={recording ? `Cancel adding a key to ${command.label}` : `Add key to ${command.label}`}
      onBlur={() => setRecording(false)}
      onClick={recording ? () => setRecording(false) : start}
    >
      <span className="keyboard-add-words">
        <span data-shown={!recording}>Add key</span>
        <span data-shown={recording}>Cancel</span>
      </span>
    </Button>
  )
}

interface RowNoticeProps {
  notice: Notice
  command: Command
  form: KeymapForm
  onMove(): void
}

/**
 * Why the row refused, by the keys installed now, so a reason that no longer holds is not shown. A key that only
 * clashes with another command can be moved here; a reset can take the catalog keys back from the commands holding them.
 */
function RowNotice({ notice, command, form, onMove }: RowNoticeProps): JSX.Element | null {
  const { bindings, system } = form
  if (notice.kind === 'said') return <NoticeLine text={notice.text} />
  if (notice.kind === 'refused') {
    const text = bindingProblem(notice.chord, command.id, bindings, system)
    if (text === undefined) return null
    return <NoticeLine text={text} moveFrom={holderToMoveFrom(notice.chord, command.id, bindings, system)?.label} onMove={onMove} />
  }
  const holders = catalogKeyHolders(command, bindings, system)
  if (holders.length === 0) return null
  const problems = command.keys[system].map((chord) => bindingProblem(chord, command.id, bindings, system))
  return (
    <NoticeLine
      text={problems.filter((problem) => problem !== undefined).join(' ')}
      moveFrom={new Intl.ListFormat('en', { type: 'conjunction' }).format(holders.map((holder) => holder.label))}
      onMove={onMove}
    />
  )
}

function NoticeLine({ text, moveFrom, onMove }: { text: string; moveFrom?: string | undefined; onMove?(): void }): JSX.Element {
  return (
    <div className="keyboard-notice">
      <p className="form-error" role="alert">{text}</p>
      {moveFrom === undefined ? null : (
        <Button size="sm" onClick={onMove}>
          {`Move from ${moveFrom}`}
        </Button>
      )}
    </div>
  )
}

/** The command to move `chord` from, when being used there is all that keeps it from `id`. */
function holderToMoveFrom(chord: KeyChord, id: KeyboardCommandId, bindings: KeyBindings, system: KeyboardSystem): Command | undefined {
  const holder = commandFor(chord, bindings)
  if (holder === undefined || bindings[id].length >= MAX_BINDINGS_PER_COMMAND) return undefined
  const freed = { ...bindings, [holder]: without(bindings[holder], [chord]) }
  if (bindingProblem(chord, id, freed, system) !== undefined) return undefined
  return KEYBOARD_COMMANDS.find((command) => command.id === holder)
}

/** The other commands that hold a catalog key of `command`, which keeps it from being reset until they give it up. */
function catalogKeyHolders(command: Command, bindings: KeyBindings, system: KeyboardSystem): Command[] {
  const catalog = command.keys[system]
  return KEYBOARD_COMMANDS.filter((other) => other.id !== command.id && bindings[other.id].some((key) => catalog.some((chord) => chordsEqual(key, chord))))
}

function without(keys: readonly KeyChord[], chords: readonly KeyChord[]): KeyChord[] {
  return keys.filter((key) => !chords.some((chord) => chordsEqual(key, chord)))
}
