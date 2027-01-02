import { chordOfEvent, type KeyboardSystem, type KeyChord } from '../../../shared/keyboard/chords'

/** What one key press means while a key is being recorded. */
type RecordedPress = { kind: 'chord'; chord: KeyChord } | { kind: 'cancel' } | { kind: 'unsupported' }

const MODIFIER_KEYS: readonly string[] = ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn']

/** The `keyCode` of a key press an input method (IME) took for the text it is composing. */
const IME_KEY_CODE = 229

/**
 * Reads a key press for the recorder: Esc alone cancels. A modifier on its own, and a key an input method took for its
 * own text, are no press (undefined) and keep it listening.
 */
export function readPress(event: KeyboardEvent, system: KeyboardSystem): RecordedPress | undefined {
  if (MODIFIER_KEYS.includes(event.key) || event.key === 'Process' || event.keyCode === IME_KEY_CODE) return undefined
  const chord = chordOfEvent(event, system)
  if (chord === undefined) return { kind: 'unsupported' }
  const plain = !chord.meta && !chord.ctrl && !chord.alt && !chord.shift
  return plain && chord.key === 'Escape' ? { kind: 'cancel' } : { kind: 'chord', chord }
}
