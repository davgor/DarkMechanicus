import { describe, expect, it } from 'vitest'
import { KEYBOARD_COMMANDS } from './catalog'
import { chordLabel } from './chords'
import { bindingProblem, resolveBindings } from './keymap'

/** The shipped ids, written out: a saved keymap names commands by them, so none may be renamed or reused. */
const STABLE_IDS = [
  'commands.palette',
  'help.shortcuts',
  'settings.open',
  'settings.keyboard',
  'agentTabs.next',
  'agentTabs.previous',
  'privacy.toggle',
  'theme.next',
  'folder.track',
  'folder.clone',
  'chat.new',
  'firstLaunch.open'
]

describe('the keyboard command catalog', () => {
  it('holds exactly the twelve stable ids, each once', () => {
    const ids = KEYBOARD_COMMANDS.map((command) => command.id)
    expect([...ids].sort()).toEqual([...STABLE_IDS].sort())
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*$/)
  })

  it('gives every command a label and search words', () => {
    for (const command of KEYBOARD_COMMANDS) {
      expect(command.label.trim(), command.id).not.toBe('')
      expect(command.words.length, command.id).toBeGreaterThan(0)
    }
  })

  it.each([
    ['mac', {
      'commands.palette': ['⌘K'],
      'help.shortcuts': ['⌘/'],
      'settings.open': ['⌘,'],
      'agentTabs.next': ['⌃Tab'],
      'agentTabs.previous': ['⌃⇧Tab'],
      'privacy.toggle': ['⌥⌘P']
    }],
    ['other', {
      'commands.palette': ['Ctrl+K', 'Ctrl+Shift+K'],
      'help.shortcuts': ['Ctrl+/'],
      'settings.open': ['Ctrl+,'],
      'agentTabs.next': ['Ctrl+Tab'],
      'agentTabs.previous': ['Ctrl+Shift+Tab'],
      'privacy.toggle': ['Ctrl+Alt+P']
    }]
  ] as const)('has the planned default keys on %s', (system, expected) => {
    const withKeys = KEYBOARD_COMMANDS.filter((command) => command.keys[system].length > 0)
    expect(Object.fromEntries(withKeys.map((command) => [
      command.id, command.keys[system].map((chord) => chordLabel(chord, system))
    ]))).toEqual(expected)
  })

  it.each(['mac', 'other'] as const)('gives no two commands the same default key on %s', (system) => {
    const labels = KEYBOARD_COMMANDS.flatMap((command) => command.keys[system].map((chord) => chordLabel(chord, system)))
    expect(new Set(labels).size, labels.join(' ')).toBe(labels.length)
  })

  it.each(['mac', 'other'] as const)('has no reserved or modifier-less default key on %s', (system) => {
    const defaults = resolveBindings({ version: 1, commands: {} }, system)
    for (const command of KEYBOARD_COMMANDS) {
      for (const chord of command.keys[system]) {
        expect(bindingProblem(chord, command.id, defaults, system), command.id).toBeUndefined()
      }
    }
  })
})
