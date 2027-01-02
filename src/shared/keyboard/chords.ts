/**
 * Key chords: one keystroke on one of the two keyboard systems. `mac` reads ⌘ (meta) and ⌥ (alt); `other` reads Ctrl
 * and Alt. A letter or digit is read from `event.code`, so a layout such as AZERTY names the key by its position and
 * Shift never changes which key a chord names.
 */

export type KeyboardSystem = 'mac' | 'other'

/** One keystroke. `key` is an upper-case letter ('K'), a digit ('7'), a function key ('F4') or a name ('/', 'Tab'). */
export interface KeyChord {
  key: string
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
}

type Modifiers = Partial<Omit<KeyChord, 'key'>>

export function keyChord(key: string, modifiers: Modifiers = {}): KeyChord {
  return { key, meta: false, ctrl: false, alt: false, shift: false, ...modifiers }
}

const PUNCTUATION: Readonly<Record<string, string>> = {
  Slash: '/',
  Comma: ',',
  Period: '.',
  Semicolon: ';',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Quote: "'",
  Backquote: '`',
  Backslash: '\\',
  Tab: 'Tab',
  Space: 'Space',
  Enter: 'Enter',
  Escape: 'Escape'
}

/** Whether `key` is a key a chord may name (what `chordOfEvent` can produce). */
export function isChordKey(key: string): boolean {
  return /^[A-Z]$/.test(key) || /^[0-9]$/.test(key) || /^F([1-9]|1[0-2])$/.test(key) || Object.values(PUNCTUATION).includes(key)
}

/** The keyboard event fields a chord reads; a DOM `KeyboardEvent` has them all. */
export interface KeyboardEventLike {
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/** The key a physical `event.code` names, or undefined for one that is no chord key (Shift alone, dead keys). */
function keyOfCode(code: string): string | undefined {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter) return letter[1]
  const digit = /^Digit([0-9])$/.exec(code)
  if (digit) return digit[1]
  const fKey = /^(F(?:[1-9]|1[0-2]))$/.exec(code)
  if (fKey) return fKey[1]
  return PUNCTUATION[code]
}

/** The chord a keydown makes, or undefined when the key is not one a chord may name. */
export function chordOfEvent(event: KeyboardEventLike, _system: KeyboardSystem): KeyChord | undefined {
  const key = keyOfCode(event.code)
  if (key === undefined) return undefined
  return { key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey }
}

/** `mac` for darwin, `other` for every other platform. */
export function systemOf(platform: string): KeyboardSystem {
  return platform === 'darwin' ? 'mac' : 'other'
}

/** The chord as the person reads it: ⌃⌥⌘⇧ order on macOS (⌘⇧K, ⌥⌘P), Ctrl+Shift+K elsewhere. */
export function chordLabel(chord: KeyChord, system: KeyboardSystem): string {
  if (system === 'mac') {
    return `${chord.ctrl ? '⌃' : ''}${chord.alt ? '⌥' : ''}${chord.meta ? '⌘' : ''}${chord.shift ? '⇧' : ''}${chord.key}`
  }
  const parts = [chord.ctrl && 'Ctrl', chord.alt && 'Alt', chord.shift && 'Shift', chord.meta && 'Meta', chord.key]
  return parts.filter(Boolean).join('+')
}

/** The chord in `aria-keyshortcuts` form (Control+Shift+K); several are joined by a space. */
export function ariaKeyShortcut(chord: KeyChord): string {
  return [chord.ctrl && 'Control', chord.alt && 'Alt', chord.shift && 'Shift', chord.meta && 'Meta', chord.key].filter(Boolean).join('+')
}

/** Equal for two chords exactly when they are the same keystroke. */
function chordId(chord: KeyChord): string {
  return `${chord.key}|${chord.meta ? 1 : 0}${chord.ctrl ? 1 : 0}${chord.alt ? 1 : 0}${chord.shift ? 1 : 0}`
}

export function chordsEqual(a: KeyChord, b: KeyChord): boolean {
  return chordId(a) === chordId(b)
}
