import { describe, expect, it } from 'vitest'
import { KEYBOARD_COMMANDS, KEYBOARD_COMMAND_IDS } from './catalog'
import { chordOfEvent, chordLabel, keyChord } from './chords'
import {
  bindingProblem,
  commandFor,
  readSavedKeymap,
  resolveBindings,
  toSavedKeymap,
  withBindings
} from './keymap'

describe('default keys (catalog)', () => {
  it('gives every command a unique id', () => {
    expect(new Set(KEYBOARD_COMMANDS.map((command) => command.id)).size).toBe(KEYBOARD_COMMANDS.length)
    expect(KEYBOARD_COMMANDS).toHaveLength(12)
    expect(KEYBOARD_COMMANDS.map((command) => command.id)).toEqual([...KEYBOARD_COMMAND_IDS])
  })

  it('gives no two commands the same default chord on one system', () => {
    for (const system of ['mac', 'other'] as const) {
      const seen = new Map<string, string>()
      for (const command of KEYBOARD_COMMANDS) {
        for (const chord of command.keys[system]) {
          const label = chordLabel(chord, system)
          expect(seen.get(label), `${label} on ${system}`).toBeUndefined()
          seen.set(label, command.id)
        }
      }
    }
  })

  it('never gives a command a reserved default chord', () => {
    for (const system of ['mac', 'other'] as const) {
      for (const command of KEYBOARD_COMMANDS) {
        for (const chord of command.keys[system]) {
          expect(bindingProblem(command.id, chord, system, {})).toBeUndefined()
        }
      }
    }
  })
})

describe('resolveBindings', () => {
  it('uses ⌘K for the palette on macOS and Ctrl+K and Ctrl+Shift+K elsewhere, with no saved keymap', () => {
    expect(resolveBindings('commands.palette', 'mac', {}).map((chord) => chordLabel(chord, 'mac'))).toEqual(['⌘K'])
    expect(resolveBindings('commands.palette', 'other', {}).map((chord) => chordLabel(chord, 'other'))).toEqual([
      'Ctrl+K',
      'Ctrl+Shift+K'
    ])
  })

  it('uses a saved override in place of the catalog keys', () => {
    const overrides = withBindings({}, 'commands.palette', [keyChord('J', { meta: true })])
    expect(resolveBindings('commands.palette', 'mac', overrides)).toEqual([keyChord('J', { meta: true })])
    expect(commandFor(keyChord('K', { meta: true }), 'mac', overrides)).toBeUndefined()
  })
})

describe('bindingProblem', () => {
  it('refuses a reserved system chord and names the reserved action', () => {
    const problem = bindingProblem('commands.palette', keyChord('C', { ctrl: true }), 'other', {})
    expect(problem).toBe('Ctrl+C is reserved for Copy.')
  })

  it('refuses a bare letter that has no modifier', () => {
    expect(bindingProblem('commands.palette', keyChord('K'), 'other', {})).toBe('K needs a modifier key (⌘, Ctrl or Alt).')
  })

  it('refuses a chord another command already holds and names that command', () => {
    const problem = bindingProblem('commands.palette', keyChord('/', { ctrl: true }), 'other', {})
    expect(problem).toBe('Ctrl+/ is already used by Show keyboard shortcuts.')
  })

  it('allows a chord no command holds', () => {
    expect(bindingProblem('commands.palette', keyChord('J', { ctrl: true }), 'other', {})).toBeUndefined()
  })
})

describe('readSavedKeymap', () => {
  it('keeps a valid override, drops an unknown id and keeps the rest', () => {
    const stored = {
      version: 1,
      commands: {
        'commands.palette': [{ key: 'J', meta: true, ctrl: false, alt: false, shift: false }],
        'no.such.command': [{ key: 'X', meta: true, ctrl: false, alt: false, shift: false }]
      }
    }
    const { overrides, problems } = readSavedKeymap(stored)
    expect(overrides['commands.palette']).toEqual([keyChord('J', { meta: true })])
    expect(overrides).not.toHaveProperty('no.such.command')
    expect(problems).toEqual(["The stored keymap has an unknown command 'no.such.command'; it was dropped."])
  })

  it('reads a stored malformed chord as no override, with one problem for it', () => {
    const stored = {
      version: 1,
      commands: {
        'commands.palette': [{ key: 'NotAKey', meta: true, ctrl: false, alt: false, shift: false }]
      }
    }
    const { overrides, problems } = readSavedKeymap(stored)
    expect(overrides).toEqual({})
    expect(problems).toHaveLength(1)
  })

  it('round-trips through toSavedKeymap', () => {
    const overrides = withBindings({}, 'settings.open', [keyChord(',', { meta: true, shift: true })])
    expect(readSavedKeymap(toSavedKeymap(overrides)).overrides).toEqual(overrides)
  })
})

describe('chordOfEvent', () => {
  it('reads a letter from its physical key, so AZERTY Q is the KeyQ position', () => {
    const chord = chordOfEvent({ code: 'KeyQ', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }, 'mac')
    expect(chord).toEqual(keyChord('Q', { meta: true }))
  })
})

describe('commandFor', () => {
  it('finds the command holding a keystroke on the given system', () => {
    expect(commandFor(keyChord('K', { meta: true }), 'mac', {})).toBe('commands.palette')
    expect(commandFor(keyChord('K', { ctrl: true }), 'mac', {})).toBeUndefined()
  })
})
