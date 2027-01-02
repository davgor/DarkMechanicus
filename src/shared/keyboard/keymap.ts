/**
 * The saved keymap: the person's chord overrides per command, layered over the catalog defaults; `null` leaves a
 * command without keys. A binding is refused when it is a reserved system chord, has no Cmd, Ctrl or Alt, or is
 * already another command's chord; each refusal says which. An override applies on both keyboard systems, so a saved
 * chord is checked against the running platform.
 */
import { z } from 'zod'
import {
  KEYBOARD_COMMAND_IDS,
  KEYBOARD_COMMANDS,
  isKeyboardCommandId,
  type KeyboardCommandId
} from './catalog'
import { chordLabel, chordsEqual, isChordKey, keyChord, type KeyChord, type KeyboardSystem } from './chords'

export const MAX_BINDINGS_PER_COMMAND = 4

/** Chords the system or the text fields own; a command may not take them. */
const RESERVED: Readonly<Record<KeyboardSystem, readonly { chord: KeyChord; owner: string }[]>> = {
  mac: [
    { chord: keyChord('Q', { meta: true }), owner: 'Quit' },
    { chord: keyChord('W', { meta: true }), owner: 'Close window' },
    { chord: keyChord('H', { meta: true }), owner: 'Hide' },
    { chord: keyChord('M', { meta: true }), owner: 'Minimize' },
    { chord: keyChord('C', { meta: true }), owner: 'Copy' },
    { chord: keyChord('V', { meta: true }), owner: 'Paste' },
    { chord: keyChord('X', { meta: true }), owner: 'Cut' },
    { chord: keyChord('A', { meta: true }), owner: 'Select all' },
    { chord: keyChord('Z', { meta: true }), owner: 'Undo' },
    { chord: keyChord('Z', { meta: true, shift: true }), owner: 'Redo' }
  ],
  other: [
    { chord: keyChord('C', { ctrl: true }), owner: 'Copy' },
    { chord: keyChord('V', { ctrl: true }), owner: 'Paste' },
    { chord: keyChord('X', { ctrl: true }), owner: 'Cut' },
    { chord: keyChord('A', { ctrl: true }), owner: 'Select all' },
    { chord: keyChord('Z', { ctrl: true }), owner: 'Undo' },
    { chord: keyChord('Y', { ctrl: true }), owner: 'Redo' },
    { chord: keyChord('F4', { alt: true }), owner: 'Close window' }
  ]
}

const chordSchema = z
  .object({
    key: z.string().refine(isChordKey, 'not a chord key'),
    meta: z.boolean(),
    ctrl: z.boolean(),
    alt: z.boolean(),
    shift: z.boolean()
  })
  .strict()

function reservedOwner(chord: KeyChord, system: KeyboardSystem): string | undefined {
  return RESERVED[system].find((entry) => chordsEqual(entry.chord, chord))?.owner
}

/** Whether the chord holds Cmd, Ctrl or Alt; Shift alone is no modifier. */
function hasModifier(chord: KeyChord): boolean {
  return chord.meta || chord.ctrl || chord.alt
}

/** Why no command may hold `chord` on `system`, whatever else is bound; undefined when one may. */
function chordProblem(chord: KeyChord, system: KeyboardSystem): string | undefined {
  const owner = reservedOwner(chord, system)
  if (owner !== undefined) return `${chordLabel(chord, system)} is reserved for ${owner}.`
  return hasModifier(chord) ? undefined : `${chordLabel(chord, system)} needs a modifier key (⌘, Ctrl or Alt).`
}

/** A command's saved keys: its chords, or null for no keys. */
const savedKeysSchema = z.array(chordSchema).max(MAX_BINDINGS_PER_COMMAND).nullable()

const storedKeymapSchema = z.object({ version: z.literal(1), commands: z.record(z.string(), z.unknown()) })

/** A save is checked strictly: only catalog ids, each with a well-formed chord list or null. */
export const savedKeymapSchema = z
  .object({
    version: z.literal(1),
    commands: z
      .object(Object.fromEntries(KEYBOARD_COMMAND_IDS.map((id) => [id, savedKeysSchema.optional()])))
      .strict()
  })
  .strict()

/** The saved overrides: command id to its chords, null for no keys. A command absent here keeps its catalog keys. */
type KeymapOverrides = Partial<Record<KeyboardCommandId, readonly KeyChord[] | null>>

/** The keymap as stored and sent over IPC. */
export interface SavedKeymap {
  version: 1
  commands: Partial<Record<KeyboardCommandId, KeyChord[] | null>>
}

/** Every command's chords on one system, as `resolveBindings` gives them. */
export type KeyBindings = Readonly<Record<KeyboardCommandId, readonly KeyChord[]>>

/** The overrides in their stored form; a command whose keys were all removed is stored as null. */
export function toSavedKeymap(overrides: KeymapOverrides): SavedKeymap {
  const commands: SavedKeymap['commands'] = {}
  for (const command of KEYBOARD_COMMANDS) {
    const chords = overrides[command.id]
    if (chords !== undefined) commands[command.id] = chords?.length ? chords.map((chord) => ({ ...chord })) : null
  }
  return { version: 1, commands }
}

interface ReadKeymapResult {
  keymap: SavedKeymap
  /** One message per dropped entry. */
  problems: string[]
}

/**
 * Reads a stored keymap leniently, entry by entry: a valid command keeps its chords (or null, no keys), an unknown id
 * is dropped, and a chord list that is malformed, or holds a chord that is reserved on `system` or has no modifier,
 * falls back to that command's catalog keys. Each dropped entry is named in `problems` with the reason. A value that is
 * not a saved keymap at all gives no overrides.
 */
export function readSavedKeymap(stored: unknown, system: KeyboardSystem): ReadKeymapResult {
  const envelope = storedKeymapSchema.safeParse(stored)
  if (!envelope.success) {
    return { keymap: toSavedKeymap({}), problems: ['The stored keymap is not valid; using the default keys.'] }
  }
  const overrides: KeymapOverrides = {}
  const problems: string[] = []
  for (const [id, value] of Object.entries(envelope.data.commands)) {
    if (!isKeyboardCommandId(id)) {
      problems.push(`The stored keymap has an unknown command '${id}'; it was dropped.`)
      continue
    }
    const keys = savedKeysSchema.safeParse(value)
    if (!keys.success) {
      problems.push(`The stored keys for '${id}' are malformed; its default keys are used.`)
      continue
    }
    const refused = keys.data?.map((chord) => chordProblem(chord, system)).find((problem) => problem !== undefined)
    if (refused !== undefined) {
      problems.push(`The stored keys for '${id}' cannot be used; its default keys are used. ${refused}`)
      continue
    }
    overrides[id] = keys.data
  }
  return { keymap: toSavedKeymap(overrides), problems }
}

/** Every command's chords on `system`: its saved keys (none for null), else its catalog keys. */
export function resolveBindings(saved: SavedKeymap, system: KeyboardSystem): KeyBindings {
  const bindings = {} as Record<KeyboardCommandId, readonly KeyChord[]>
  for (const command of KEYBOARD_COMMANDS) {
    const keys = saved.commands[command.id]
    bindings[command.id] = keys !== undefined ? (keys ?? []) : command.keys[system]
  }
  return bindings
}

/** The command a keystroke triggers, or undefined when no command holds it. Resolve `bindings` once per keymap. */
export function commandFor(chord: KeyChord, bindings: KeyBindings): KeyboardCommandId | undefined {
  return KEYBOARD_COMMANDS.find((command) => bindings[command.id].some((bound) => chordsEqual(bound, chord)))?.id
}

/**
 * Whether a keystroke leaves a focused chat terminal for the app's window commands. Cmd always does, so the app menu
 * keeps it. Plain Ctrl+letter always goes to the CLI, even after a rebind. Any other chord leaves only when a
 * terminal-safe command holds it.
 */
export function leavesTerminal(chord: KeyChord, bindings: KeyBindings): boolean {
  if (chord.meta) return true
  if (chord.ctrl && !chord.alt && !chord.shift && /^[A-Z]$/.test(chord.key)) return false
  const id = commandFor(chord, bindings)
  return id !== undefined && KEYBOARD_COMMANDS.find((command) => command.id === id)?.scope === 'terminal-safe'
}

/**
 * Why `chord` may not be bound to `id` on `system`, or undefined when it may. The reasons name what they conflict with
 * so the person can see why the key is refused. Shift alone is no modifier, and function keys need one too.
 */
export function bindingProblem(
  chord: KeyChord,
  id: KeyboardCommandId,
  bindings: KeyBindings,
  system: KeyboardSystem
): string | undefined {
  const problem = chordProblem(chord, system)
  if (problem !== undefined) return problem
  const holder = KEYBOARD_COMMANDS.find(
    (command) => command.id !== id && bindings[command.id].some((bound) => chordsEqual(bound, chord))
  )
  if (holder) return `${chordLabel(chord, system)} is already used by ${holder.label}.`
  return undefined
}

/** The keymap with `id` set to `chords`; an empty list removes the command's keys (null). */
export function withBindings(saved: SavedKeymap, id: KeyboardCommandId, chords: readonly KeyChord[]): SavedKeymap {
  return toSavedKeymap({ ...saved.commands, [id]: chords })
}
