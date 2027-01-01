/**
 * The saved keymap: the person's chord overrides per command, layered over the catalog defaults. A binding is refused
 * when it is a reserved system chord, has no modifier, or is already another command's chord; each refusal says which.
 * An override applies on both keyboard systems, so a saved chord is checked against the running platform.
 */
import { z } from 'zod'
import {
  KEYBOARD_COMMAND_IDS,
  KEYBOARD_COMMANDS,
  isKeyboardCommandId,
  keyboardCommand,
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

const chordListSchema = z.array(chordSchema).max(MAX_BINDINGS_PER_COMMAND)

const storedKeymapSchema = z.object({ version: z.literal(1), commands: z.record(z.string(), z.unknown()) })

/** A save is checked strictly: only catalog ids, each with a well-formed chord list. */
export const savedKeymapSchema = z
  .object({
    version: z.literal(1),
    commands: z
      .object(Object.fromEntries(KEYBOARD_COMMAND_IDS.map((id) => [id, chordListSchema.optional()])))
      .strict()
  })
  .strict()

/** The saved overrides: command id to its chords. A command absent here keeps its catalog keys. */
export type KeymapOverrides = Partial<Record<KeyboardCommandId, readonly KeyChord[]>>

/** The keymap as stored and sent over IPC. */
export interface SavedKeymap {
  version: 1
  commands: Partial<Record<KeyboardCommandId, KeyChord[]>>
}

export function toSavedKeymap(overrides: KeymapOverrides): SavedKeymap {
  const commands: SavedKeymap['commands'] = {}
  for (const command of KEYBOARD_COMMANDS) {
    const chords = overrides[command.id]
    if (chords !== undefined) commands[command.id] = chords.map((chord) => ({ ...chord }))
  }
  return { version: 1, commands }
}

export interface ReadKeymapResult {
  overrides: KeymapOverrides
  /** One message per dropped entry. */
  problems: string[]
}

/**
 * Reads a stored keymap leniently, entry by entry: a valid command keeps its chords, an unknown id is dropped and a
 * malformed chord list falls back to that command's catalog keys. Each dropped entry is named in `problems`. A value
 * that is not a saved keymap at all gives no overrides.
 */
export function readSavedKeymap(stored: unknown): ReadKeymapResult {
  const envelope = storedKeymapSchema.safeParse(stored)
  if (!envelope.success) {
    return { overrides: {}, problems: ['The stored keymap is not valid; using the default keys.'] }
  }
  const overrides: KeymapOverrides = {}
  const problems: string[] = []
  for (const [id, value] of Object.entries(envelope.data.commands)) {
    if (!isKeyboardCommandId(id)) {
      problems.push(`The stored keymap has an unknown command '${id}'; it was dropped.`)
      continue
    }
    const chords = chordListSchema.safeParse(value)
    if (!chords.success) {
      problems.push(`The stored keys for '${id}' are malformed; its default keys are used.`)
      continue
    }
    overrides[id] = chords.data.map((chord) => ({ ...chord }))
  }
  return { overrides, problems }
}

/** The chords of a command: its override if one is saved, else its catalog keys for `system`. */
export function resolveBindings(id: KeyboardCommandId, system: KeyboardSystem, overrides: KeymapOverrides): readonly KeyChord[] {
  return overrides[id] ?? keyboardCommand(id).keys[system]
}

/** Every command's resolved chords on `system`. */
export function resolveAll(system: KeyboardSystem, overrides: KeymapOverrides): Record<KeyboardCommandId, readonly KeyChord[]> {
  const resolved = {} as Record<KeyboardCommandId, readonly KeyChord[]>
  for (const command of KEYBOARD_COMMANDS) resolved[command.id] = resolveBindings(command.id, system, overrides)
  return resolved
}

/** The command a keystroke triggers on `system`, or undefined when no command holds it. */
export function commandFor(chord: KeyChord, system: KeyboardSystem, overrides: KeymapOverrides): KeyboardCommandId | undefined {
  const resolved = resolveAll(system, overrides)
  for (const command of KEYBOARD_COMMANDS) {
    if (resolved[command.id].some((bound) => chordsEqual(bound, chord))) return command.id
  }
  return undefined
}

/**
 * Why `chord` may not be bound to `id` on `system`, or undefined when it may. The reasons name what they conflict with
 * so the person can see why the key is refused.
 */
export function bindingProblem(
  id: KeyboardCommandId,
  chord: KeyChord,
  system: KeyboardSystem,
  overrides: KeymapOverrides
): string | undefined {
  const reserved = RESERVED[system].find((entry) => chordsEqual(entry.chord, chord))
  if (reserved) return `${chordLabel(chord, system)} is reserved for ${reserved.owner}.`
  const hasModifier = chord.meta || chord.ctrl || chord.alt
  if (!hasModifier && !/^F([1-9]|1[0-2])$/.test(chord.key)) {
    return `${chordLabel(chord, system)} needs a modifier key (⌘, Ctrl or Alt).`
  }
  const holder = KEYBOARD_COMMANDS.find(
    (command) => command.id !== id && resolveBindings(command.id, system, overrides).some((bound) => chordsEqual(bound, chord))
  )
  if (holder) return `${chordLabel(chord, system)} is already used by ${holder.label}.`
  return undefined
}

/** The overrides with `id` set to `chords`; an empty list removes the command's keys. */
export function withBindings(overrides: KeymapOverrides, id: KeyboardCommandId, chords: readonly KeyChord[]): KeymapOverrides {
  return { ...overrides, [id]: chords.map((chord) => ({ ...chord })) }
}
