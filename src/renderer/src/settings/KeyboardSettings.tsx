import { useId, useRef, useState } from 'react'
import { KEYBOARD_COMMANDS, type KeyboardCommandId } from '../../../shared/keyboard/catalog'
import { chordLabel, chordsEqual, type KeyChord, type KeyboardSystem } from '../../../shared/keyboard/chords'
import {
  bindingProblem, commandFor, MAX_BINDINGS_PER_COMMAND, toSavedKeymap, withBindings, type KeyBindings, type SavedKeymap
} from '../../../shared/keyboard/keymap'
import { CommandError } from '../api/dm'
import { useToasts } from '../app/toasts'
import { Button } from '../components/Button'
import { Dialog } from '../components/Dialog'
import { useKeymap, useKeyRecorder, useSaveKeymap } from '../keyboard/KeyboardProvider'
import { readPress } from './keyRecorder'

type Command = (typeof KEYBOARD_COMMANDS)[number]

/** The installed keymap and the one way the rows change it. */
interface KeymapForm {
  keymap: SavedKeymap
  bindings: KeyBindings
  system: KeyboardSystem
  /** Saves and installs `next`; a refused save is reported and changes nothing. */
  save(next: SavedKeymap): Promise<void>
}

/** The "Keyboard" section: every catalog command with its keys, which can be added, moved, removed and reset. */
export function KeyboardSettings(): JSX.Element {
  const { load, retry, bindings, system } = useKeymap()
  const save = useReportedSave()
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
  return <KeymapEditor form={{ keymap: load.keymap, bindings, system, save }} />
}

/** Saves one keymap at a time: each one is built from the installed keymap, so a second save in flight would undo the first. */
function useReportedSave(): KeymapForm['save'] {
  const saveKeymap = useSaveKeymap()
  const toasts = useToasts()
  const saving = useRef(false)
  return async (next) => {
    if (saving.current) return
    saving.current = true
    try {
      const result = await saveKeymap(next)
      if (!result.ok) toasts.reportError(new CommandError(result.error))
    } catch (error) {
      toasts.reportError(error)
    } finally {
      saving.current = false
    }
  }
}

function KeymapEditor({ form }: { form: KeymapForm }): JSX.Element {
  const [filter, setFilter] = useState('')
  const [resetting, setResetting] = useState(false)
  const shown = KEYBOARD_COMMANDS.filter((command) => matches(command, form, filter))
  return (
    <div className="keyboard-settings">
      <div className="keyboard-toolbar">
        <input
          type="search"
          className="input"
          aria-label="Filter commands"
          placeholder="Filter by command or key"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <Button size="sm" disabled={Object.keys(form.keymap.commands).length === 0} onClick={() => setResetting(true)}>
          Reset all keys
        </Button>
      </div>
      {shown.length === 0 ? (
        <p className="settings-empty">No command matches.</p>
      ) : (
        <ul className="keyboard-commands" aria-label="Keyboard commands">
          {shown.map((command) => <CommandRow key={command.id} command={command} form={form} />)}
        </ul>
      )}
      {resetting ? (
        <ResetAllDialog
          onCancel={() => setResetting(false)}
          onConfirm={() => {
            setResetting(false)
            void form.save(toSavedKeymap({}))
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

/** What a row says about the last press: a chord the rules refuse, or a press that changes nothing. */
type Notice = { kind: 'refused'; chord: KeyChord } | { kind: 'said'; text: string }

function CommandRow({ command, form }: { command: Command; form: KeymapForm }): JSX.Element {
  const { bindings, system } = form
  const keys = bindings[command.id]
  const labelId = useId()
  const add = useRef<HTMLDivElement>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  // The pressed Remove, Move or Reset button goes away with its change, so the focus returns to Add key.
  const change = (next: SavedKeymap): void => {
    setNotice(null)
    add.current?.querySelector('button')?.focus()
    void form.save(next)
  }
  const onChord = (chord: KeyChord): void => {
    if (keys.some((key) => chordsEqual(key, chord))) {
      setNotice({ kind: 'said', text: `${chordLabel(chord, system)} is already a key of ${command.label}.` })
    } else if (bindingProblem(chord, command.id, bindings, system) !== undefined) {
      setNotice({ kind: 'refused', chord })
    } else {
      void form.save(withBindings(form.keymap, command.id, [...keys, chord]))
    }
  }
  const reset = (): void => {
    const taken = command.keys[system].find((chord) => bindingProblem(chord, command.id, bindings, system) !== undefined)
    if (taken === undefined) change(toSavedKeymap({ ...form.keymap.commands, [command.id]: undefined }))
    else setNotice({ kind: 'refused', chord: taken })
  }
  return (
    <li className="keyboard-command" aria-labelledby={labelId}>
      <span id={labelId} className="keyboard-command-label">{command.label}</span>
      <KeyChips command={command} form={form} onRemove={(chord) => change(withBindings(form.keymap, command.id, without(keys, chord)))} />
      <div ref={add} className="keyboard-command-actions">
        <AddKey command={command} form={form} onStart={() => setNotice(null)} onChord={onChord} onSaid={(text) => setNotice({ kind: 'said', text })} />
        <Button size="sm" variant="ghost" aria-label={`Reset ${command.label}`} disabled={form.keymap.commands[command.id] === undefined} onClick={reset}>
          Reset
        </Button>
      </div>
      {notice === null ? null : <RowNotice notice={notice} command={command} form={form} onMove={change} />}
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
  onStart(): void
  onChord(chord: KeyChord): void
  onSaid(text: string): void
}

/** Add key: once pressed, the next key press is recorded. Esc, a second press of the button or leaving it cancels. */
function AddKey({ command, form, onStart, onChord, onSaid }: AddKeyProps): JSX.Element {
  const [recording, setRecording] = useState(false)
  useKeyRecorder(recording, (event) => {
    const press = readPress(event, form.system)
    if (press === undefined) return
    setRecording(false)
    if (press.kind === 'chord') onChord(press.chord)
    else if (press.kind === 'unsupported') onSaid('That key cannot be used. Press a letter, a digit, punctuation or F1 to F12 with a modifier key.')
  })
  const full = form.bindings[command.id].length >= MAX_BINDINGS_PER_COMMAND
  return (
    <>
      {recording ? <span role="status" className="keyboard-recording">Press the new key. Esc cancels.</span> : null}
      <Button
        size="sm"
        aria-label={recording ? `Cancel adding a key to ${command.label}` : `Add key to ${command.label}`}
        title={full ? `A command has at most ${MAX_BINDINGS_PER_COMMAND} keys.` : undefined}
        disabled={full}
        onBlur={() => setRecording(false)}
        onClick={() => {
          onStart()
          setRecording(!recording)
        }}
      >
        {recording ? 'Cancel' : 'Add key'}
      </Button>
    </>
  )
}

interface RowNoticeProps {
  notice: Notice
  command: Command
  form: KeymapForm
  onMove(next: SavedKeymap): void
}

/** Why the key was refused, by the keys installed now; a key that only clashes with another command can be moved here. */
function RowNotice({ notice, command, form, onMove }: RowNoticeProps): JSX.Element | null {
  const text = notice.kind === 'said' ? notice.text : bindingProblem(notice.chord, command.id, form.bindings, form.system)
  if (text === undefined) return null
  const holder = notice.kind === 'said' ? undefined : holderToMoveFrom(notice.chord, command.id, form)
  return (
    <div className="keyboard-notice">
      <p className="form-error" role="alert">{text}</p>
      {notice.kind === 'refused' && holder !== undefined ? (
        <Button size="sm" onClick={() => onMove(movedKeymap(notice.chord, holder.id, command.id, form))}>
          {`Move from ${holder.label}`}
        </Button>
      ) : null}
    </div>
  )
}

/** The command to move `chord` from, when being used there is all that keeps it from `id`. */
function holderToMoveFrom(chord: KeyChord, id: KeyboardCommandId, { bindings, system }: KeymapForm): Command | undefined {
  const holder = commandFor(chord, bindings)
  if (holder === undefined || bindings[id].length >= MAX_BINDINGS_PER_COMMAND) return undefined
  const freed = { ...bindings, [holder]: without(bindings[holder], chord) }
  if (bindingProblem(chord, id, freed, system) !== undefined) return undefined
  return KEYBOARD_COMMANDS.find((command) => command.id === holder)
}

/** One keymap that takes `chord` from one command and gives it to the other, so it is never held twice or lost. */
function movedKeymap(chord: KeyChord, from: KeyboardCommandId, to: KeyboardCommandId, { keymap, bindings }: KeymapForm): SavedKeymap {
  return withBindings(withBindings(keymap, from, without(bindings[from], chord)), to, [...bindings[to], chord])
}

function without(keys: readonly KeyChord[], chord: KeyChord): KeyChord[] {
  return keys.filter((key) => !chordsEqual(key, chord))
}
