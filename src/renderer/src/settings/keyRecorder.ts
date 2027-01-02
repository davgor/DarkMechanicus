import { chordOfEvent, type KeyboardSystem, type KeyChord } from '../../../shared/keyboard/chords'

/** What one key press means while a key is being recorded. */
type RecordedPress = { kind: 'chord'; chord: KeyChord } | { kind: 'cancel' } | { kind: 'unsupported' }

const MODIFIER_KEYS: readonly string[] = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']

/** Reads a key press for the recorder: Esc alone cancels, and a modifier on its own (undefined) keeps it listening. */
export function readPress(event: KeyboardEvent, system: KeyboardSystem): RecordedPress | undefined {
  if (MODIFIER_KEYS.includes(event.key)) return undefined
  const chord = chordOfEvent(event, system)
  if (chord === undefined) return { kind: 'unsupported' }
  const plain = !chord.meta && !chord.ctrl && !chord.alt && !chord.shift
  return plain && chord.key === 'Escape' ? { kind: 'cancel' } : { kind: 'chord', chord }
}
