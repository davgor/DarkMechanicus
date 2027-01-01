/**
 * The keyboard command catalog: every command the app answers to a key, with a stable id (never renamed or reused
 * once shipped), its label and search words, the scope it may be reached in and its default keys on each system.
 * `settings:getKeymap` layers the person's overrides over these defaults (`keymap.ts`).
 */
import { keyChord, type KeyChord, type KeyboardSystem } from './chords'

export const KEYBOARD_COMMAND_IDS = [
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
] as const

export type KeyboardCommandId = (typeof KEYBOARD_COMMAND_IDS)[number]

/** `window`: fires anywhere in the window; `terminal-safe`: also fires while a terminal has the focus. */
export type KeyboardCommandScope = 'window' | 'terminal-safe'

export interface KeyboardCommand {
  readonly id: KeyboardCommandId
  readonly label: string
  readonly words: readonly string[]
  readonly scope: KeyboardCommandScope
  /** Every command fires once per press; a held key never repeats it. */
  readonly repeat: false
  readonly keys: Readonly<Record<KeyboardSystem, readonly KeyChord[]>>
}

const META = { meta: true }
const CTRL = { ctrl: true }
const NONE: readonly KeyChord[] = []

export const KEYBOARD_COMMANDS: readonly KeyboardCommand[] = [
  {
    id: 'commands.palette',
    label: 'Command palette',
    words: ['command', 'palette', 'search', 'find', 'go', 'open'],
    scope: 'terminal-safe',
    repeat: false,
    keys: {
      mac: [keyChord('K', META)],
      other: [keyChord('K', CTRL), keyChord('K', { ctrl: true, shift: true })]
    }
  },
  {
    id: 'help.shortcuts',
    label: 'Show keyboard shortcuts',
    words: ['help', 'keys', 'shortcuts', 'keyboard', 'cheat sheet'],
    scope: 'terminal-safe',
    repeat: false,
    keys: { mac: [keyChord('/', META)], other: [keyChord('/', CTRL)] }
  },
  {
    id: 'settings.open',
    label: 'Open settings',
    words: ['settings', 'preferences', 'options'],
    scope: 'window',
    repeat: false,
    keys: { mac: [keyChord(',', META)], other: [keyChord(',', CTRL)] }
  },
  {
    id: 'settings.keyboard',
    label: 'Keyboard settings',
    words: ['keyboard', 'keys', 'keymap', 'rebind', 'shortcuts'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  },
  {
    id: 'agentTabs.next',
    label: 'Next agent tab',
    words: ['tab', 'next', 'agent', 'switch'],
    scope: 'terminal-safe',
    repeat: false,
    keys: { mac: [keyChord('Tab', CTRL)], other: [keyChord('Tab', CTRL)] }
  },
  {
    id: 'agentTabs.previous',
    label: 'Previous agent tab',
    words: ['tab', 'previous', 'back', 'agent', 'switch'],
    scope: 'terminal-safe',
    repeat: false,
    keys: {
      mac: [keyChord('Tab', { ctrl: true, shift: true })],
      other: [keyChord('Tab', { ctrl: true, shift: true })]
    }
  },
  {
    id: 'privacy.toggle',
    label: 'Toggle private details',
    words: ['privacy', 'private', 'hide', 'reveal', 'details', 'mask'],
    scope: 'terminal-safe',
    repeat: false,
    keys: {
      mac: [keyChord('P', { meta: true, alt: true })],
      other: [keyChord('P', { ctrl: true, alt: true })]
    }
  },
  {
    id: 'theme.next',
    label: 'Next theme',
    words: ['theme', 'appearance', 'color', 'next', 'switch'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  },
  {
    id: 'folder.track',
    label: 'Track a folder',
    words: ['folder', 'track', 'add', 'project', 'repository'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  },
  {
    id: 'folder.clone',
    label: 'Clone a repository',
    words: ['clone', 'folder', 'repository', 'git', 'download'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  },
  {
    id: 'chat.new',
    label: 'New chat',
    words: ['chat', 'new', 'conversation', 'agent'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  },
  {
    id: 'firstLaunch.open',
    label: 'Open first-launch setup',
    words: ['setup', 'wizard', 'first launch', 'onboarding', 'welcome'],
    scope: 'window',
    repeat: false,
    keys: { mac: NONE, other: NONE }
  }
]

/** The catalog entry of `id`; every id of `KEYBOARD_COMMAND_IDS` has one. */
export function keyboardCommand(id: KeyboardCommandId): KeyboardCommand {
  const command = KEYBOARD_COMMANDS.find((entry) => entry.id === id)
  if (command === undefined) throw new Error(`No keyboard command '${id}'.`)
  return command
}

export function isKeyboardCommandId(id: string): id is KeyboardCommandId {
  return (KEYBOARD_COMMAND_IDS as readonly string[]).includes(id)
}
