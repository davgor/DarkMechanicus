import { describe, expect, it } from 'vitest'
import { KEYBOARD_COMMANDS } from './catalog'
import { ariaKeyShortcut, chordOfEvent, chordLabel, keyChord, systemOf, type KeyChord } from './chords'
import {
  bindingProblem,
  commandFor,
  leavesTerminal,
  readSavedKeymap,
  resolveBindings,
  savedKeymapSchema,
  toSavedKeymap,
  withBindings,
  type SavedKeymap
} from './keymap'

const EMPTY: SavedKeymap = { version: 1, commands: {} }
const MAC = resolveBindings(EMPTY, 'mac')
const OTHER = resolveBindings(EMPTY, 'other')

describe('resolveBindings', () => {
  it('uses ⌘K for the palette on macOS and Ctrl+K and Ctrl+Shift+K elsewhere, with no saved keymap', () => {
    expect(MAC['commands.palette'].map((chord) => chordLabel(chord, 'mac'))).toEqual(['⌘K'])
    expect(OTHER['commands.palette'].map((chord) => chordLabel(chord, 'other'))).toEqual(['Ctrl+K', 'Ctrl+Shift+K'])
  })

  it('uses a saved override in place of the catalog keys and leaves the other commands alone', () => {
    const bindings = resolveBindings(withBindings(EMPTY, 'commands.palette', [keyChord('J', { meta: true })]), 'mac')
    expect(bindings).toEqual({ ...MAC, 'commands.palette': [keyChord('J', { meta: true })] })
    expect(commandFor(keyChord('J', { meta: true }), bindings)).toBe('commands.palette')
    expect(commandFor(keyChord('K', { meta: true }), bindings)).toBeUndefined()
  })

  it('gives a command saved as null no keys, not its catalog keys, and frees its chord', () => {
    const bindings = resolveBindings({ version: 1, commands: { 'commands.palette': null } }, 'mac')
    expect(bindings).toEqual({ ...MAC, 'commands.palette': [] })
    expect(commandFor(keyChord('K', { meta: true }), bindings)).toBeUndefined()
    expect(bindingProblem(keyChord('K', { meta: true }), 'chat.new', bindings, 'mac')).toBeUndefined()
  })
})

describe('withBindings', () => {
  it('stores a command whose keys were all removed as null', () => {
    expect(withBindings(EMPTY, 'commands.palette', [])).toEqual({ version: 1, commands: { 'commands.palette': null } })
  })
})

describe('commandFor', () => {
  it('finds the command holding a keystroke on the given system', () => {
    expect(commandFor(keyChord('K', { meta: true }), MAC)).toBe('commands.palette')
    expect(commandFor(keyChord('K', { ctrl: true }), MAC)).toBeUndefined()
    expect(commandFor(keyChord('K', { ctrl: true, shift: true }), OTHER)).toBe('commands.palette')
  })
})

describe('bindingProblem', () => {
  it.each([
    ['mac', ['⌘Q', '⌘W', '⌘H', '⌘M', '⌘C', '⌘V', '⌘X', '⌘A', '⌘Z', '⌘⇧Z'], [
      ...['Q', 'W', 'H', 'M', 'C', 'V', 'X', 'A', 'Z'].map((key) => keyChord(key, { meta: true })),
      keyChord('Z', { meta: true, shift: true })
    ]],
    ['other', ['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+A', 'Ctrl+Z', 'Ctrl+Y', 'Alt+F4'], [
      ...['C', 'V', 'X', 'A', 'Z', 'Y'].map((key) => keyChord(key, { ctrl: true })),
      keyChord('F4', { alt: true })
    ]]
  ] as const)('refuses every reserved chord on %s', (system, labels, chords) => {
    const bindings = resolveBindings(EMPTY, system)
    const problems = chords.map((chord) => bindingProblem(chord, 'commands.palette', bindings, system))
    expect(problems).toEqual(labels.map((label) => expect.stringContaining(`${label} is reserved for `)))
  })

  it('names the action a reserved chord is reserved for', () => {
    expect(bindingProblem(keyChord('C', { ctrl: true }), 'commands.palette', OTHER, 'other')).toBe('Ctrl+C is reserved for Copy.')
  })

  it.each([
    ['K', keyChord('K')],
    ['Shift+K', keyChord('K', { shift: true })],
    ['F5', keyChord('F5')],
    ['Shift+F12', keyChord('F12', { shift: true })]
  ])('refuses %s, which has no Cmd, Ctrl or Alt', (label, chord) => {
    expect(bindingProblem(chord, 'commands.palette', OTHER, 'other')).toBe(`${label} needs a modifier key (⌘, Ctrl or Alt).`)
  })

  it('refuses a chord another command already holds and names that command', () => {
    expect(bindingProblem(keyChord('/', { ctrl: true }), 'commands.palette', OTHER, 'other'))
      .toBe('Ctrl+/ is already used by Show keyboard shortcuts.')
  })

  it("allows a free chord, a function key with a modifier and the command's own chord", () => {
    for (const chord of [keyChord('J', { ctrl: true }), keyChord('F5', { ctrl: true }), keyChord('K', { ctrl: true })]) {
      expect(bindingProblem(chord, 'commands.palette', OTHER, 'other')).toBeUndefined()
    }
  })
})

describe('savedKeymapSchema', () => {
  const chords = (count: number): KeyChord[] =>
    ['1', '2', '3', '4', '5'].slice(0, count).map((key) => keyChord(key, { ctrl: true }))
  const accepts = (commands: unknown): boolean => savedKeymapSchema.safeParse({ version: 1, commands }).success

  it('accepts null and up to four keys for a command, and refuses a fifth', () => {
    expect(accepts({ 'chat.new': null })).toBe(true)
    expect(accepts({ 'chat.new': chords(4) })).toBe(true)
    expect(accepts({ 'chat.new': chords(5) })).toBe(false)
  })

  it('refuses an unknown command id and a malformed chord', () => {
    expect(accepts({ 'no.such.command': chords(1) })).toBe(false)
    expect(accepts({ 'chat.new': [{ ...keyChord('J', { ctrl: true }), key: 'NotAKey' }] })).toBe(false)
  })
})

describe('readSavedKeymap', () => {
  const palette = [keyChord('J', { meta: true })]

  it('keeps a valid override and a null, and drops an unknown id', () => {
    const stored = { version: 1, commands: { 'commands.palette': palette, 'help.shortcuts': null, 'no.such.command': palette } }
    expect(readSavedKeymap(stored, 'mac')).toEqual({
      keymap: { version: 1, commands: { 'commands.palette': palette, 'help.shortcuts': null } },
      problems: ["The stored keymap has an unknown command 'no.such.command'; it was dropped."]
    })
  })

  it.each([
    ['a malformed chord', [{ ...keyChord('J', { meta: true }), key: 'NotAKey' }]],
    ['five keys', ['1', '2', '3', '4', '5'].map((key) => keyChord(key, { ctrl: true }))]
  ])('falls back to the catalog keys for a command stored with %s', (_case, keys) => {
    const { keymap, problems } = readSavedKeymap({ version: 1, commands: { 'commands.palette': keys } }, 'mac')
    expect(resolveBindings(keymap, 'mac')).toEqual(MAC)
    expect(problems).toEqual(["The stored keys for 'commands.palette' are malformed; its default keys are used."])
  })

  it('says that a dropped chord has no Cmd, Ctrl or Alt', () => {
    const stored = { version: 1, commands: { 'commands.palette': [keyChord('J', { shift: true })] } }
    expect(readSavedKeymap(stored, 'mac')).toEqual({
      keymap: EMPTY,
      problems: ["The stored keys for 'commands.palette' cannot be used; its default keys are used. ⇧J needs a modifier key (⌘, Ctrl or Alt)."]
    })
  })

  it.each([
    ['mac', 'other', keyChord('C', { meta: true }), '⌘C'],
    ['other', 'mac', keyChord('C', { ctrl: true }), 'Ctrl+C']
  ] as const)('drops a chord that is reserved on %s and says so, and keeps it on %s', (reservedOn, freeOn, chord, label) => {
    const stored = { version: 1, commands: { 'commands.palette': [chord], 'chat.new': [keyChord('J', { alt: true })] } }
    expect(readSavedKeymap(stored, reservedOn)).toEqual({
      keymap: { version: 1, commands: { 'chat.new': [keyChord('J', { alt: true })] } },
      problems: [`The stored keys for 'commands.palette' cannot be used; its default keys are used. ${label} is reserved for Copy.`]
    })
    expect(readSavedKeymap(stored, freeOn)).toEqual({ keymap: stored, problems: [] })
  })

  it.each(['mac', 'other'] as const)('never drops a default key stored on %s', (system) => {
    const stored = toSavedKeymap(Object.fromEntries(KEYBOARD_COMMANDS.map((command) => [command.id, command.keys[system]])))
    expect(readSavedKeymap(stored, system)).toEqual({ keymap: stored, problems: [] })
  })

  it('gives no overrides for a value that is no keymap', () => {
    expect(readSavedKeymap({ version: 2 }, 'mac')).toEqual({
      keymap: EMPTY,
      problems: ['The stored keymap is not valid; using the default keys.']
    })
  })

  it('round-trips through toSavedKeymap', () => {
    const saved = toSavedKeymap({ 'settings.open': [keyChord(',', { meta: true, shift: true })], 'chat.new': [] })
    expect(readSavedKeymap(JSON.parse(JSON.stringify(saved)), 'mac')).toEqual({ keymap: saved, problems: [] })
  })
})

describe('leavesTerminal', () => {
  it('hands every Cmd chord to the app', () => {
    expect(leavesTerminal(keyChord('C', { meta: true }), MAC)).toBe(true)
  })

  it('keeps plain Ctrl+letter with the CLI, even when the app holds it', () => {
    expect(leavesTerminal(keyChord('K', { ctrl: true }), OTHER)).toBe(false)
    const rebound = resolveBindings({ version: 1, commands: { 'commands.palette': [keyChord('J', { ctrl: true })] } }, 'other')
    expect(leavesTerminal(keyChord('J', { ctrl: true }), rebound)).toBe(false)
  })

  it('hands the terminal-safe app chords to the app', () => {
    expect(leavesTerminal(keyChord('K', { ctrl: true, shift: true }), OTHER)).toBe(true)
    expect(leavesTerminal(keyChord('Tab', { ctrl: true }), OTHER)).toBe(true)
    expect(leavesTerminal(keyChord('Tab', { ctrl: true, shift: true }), OTHER)).toBe(true)
    expect(leavesTerminal(keyChord('/', { ctrl: true }), OTHER)).toBe(true)
  })

  it('keeps window-scoped chords, Tab and Escape with the CLI', () => {
    expect(leavesTerminal(keyChord(',', { ctrl: true }), OTHER)).toBe(false)
    expect(leavesTerminal(keyChord('Tab', {}), OTHER)).toBe(false)
    expect(leavesTerminal(keyChord('Escape', {}), OTHER)).toBe(false)
  })
})

describe('chordOfEvent', () => {
  const press = (code: string, key: string, held: { metaKey?: boolean; shiftKey?: boolean } = {}) =>
    ({ code, key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...held })

  it("reads a letter from its code, so AZERTY's KeyQ is Q although it types 'a'", () => {
    expect(chordOfEvent(press('KeyQ', 'a', { metaKey: true }), 'mac')).toEqual(keyChord('Q', { meta: true }))
  })

  it.each([
    ['Digit7', '&', '7'],
    ['Slash', '?', '/'],
    ['Comma', '<', ','],
    ['Tab', 'Tab', 'Tab'],
    ['F5', 'F5', 'F5']
  ])('reads %s with Shift held', (code, key, expected) => {
    expect(chordOfEvent(press(code, key, { shiftKey: true }), 'other')).toEqual(keyChord(expected, { shift: true }))
  })

  it.each(['ShiftLeft', 'F13', 'Unidentified', ''])('makes no chord of the code %j', (code) => {
    expect(chordOfEvent(press(code, 'k'), 'other')).toBeUndefined()
  })
})

describe('chordLabel', () => {
  it('writes ⌃⌥⌘⇧ in that order on macOS and words joined by + elsewhere', () => {
    expect(chordLabel(keyChord('K', { meta: true, shift: true }), 'mac')).toBe('⌘⇧K')
    expect(chordLabel(keyChord('P', { meta: true, alt: true }), 'mac')).toBe('⌥⌘P')
    expect(chordLabel(keyChord('K', { meta: true, ctrl: true, alt: true, shift: true }), 'mac')).toBe('⌃⌥⌘⇧K')
    expect(chordLabel(keyChord('K', { ctrl: true, shift: true }), 'other')).toBe('Ctrl+Shift+K')
  })
})

describe('ariaKeyShortcut', () => {
  it('names the modifiers as aria-keyshortcuts does', () => {
    expect(ariaKeyShortcut(keyChord(',', { meta: true }))).toBe('Meta+,')
    expect(ariaKeyShortcut(keyChord('K', { ctrl: true, alt: true, shift: true }))).toBe('Control+Alt+Shift+K')
  })
})

describe('systemOf', () => {
  it('is mac for darwin and other for every other platform', () => {
    expect(['darwin', 'win32', 'linux'].map(systemOf)).toEqual(['mac', 'other', 'other'])
  })
})
