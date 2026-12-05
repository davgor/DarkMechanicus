/**
 * The channel inventory of the desktop-control lock (D §5.6): every channel main registers through the sender guard is
 * found by scanning `src/main` for `.handle(` registrations, the way `windows.test.ts` scans for windows, and must be
 * classified in `LOCK_CLASSIFICATION`. A new channel fails here, by name, until someone classifies it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_CHAT_CHANNELS } from '../../shared/agents/agentChat'
import { TERMINAL_ATTACH_CHANNEL, TERMINAL_SIGN_IN_CHANNEL } from '../../shared/agents/terminalApi'
import { RECOVERY_CHANNELS } from '../../shared/agents/toolingRecovery'
import { BROWSER_CHANNELS } from '../../shared/browser/browserApi'
import { SETTINGS_CHANNELS } from '../../shared/desktop/notificationSettings'
import { NOTIFICATION_CHANNELS } from '../../shared/desktop/notifications'
import { CULT_CHANNELS } from '../cults/cultHandlers'
import { LOCK_CLASSIFICATION, confirmUnlessLocked, refusedWhileLocked } from './lockClassification'

const MAIN_DIR = fileURLToPath(new URL('..', import.meta.url))
/** An IPC registration: `ipcMain.handle(<channel>, …)` or `ipc.handle(<channel>, …)`; `protocol.handle` serves URLs. */
const REGISTRATION = /\b(?:ipcMain|ipc)\.handle\(\s*([^,]+?)\s*,/g

/** What each non-literal channel expression in a registration stands for. */
const EXPRESSIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ...Object.entries({ AGENT_CHAT_CHANNELS, BROWSER_CHANNELS, SETTINGS_CHANNELS, NOTIFICATION_CHANNELS, RECOVERY_CHANNELS })
    .flatMap(([name, channels]) => Object.entries(channels).map(([key, channel]): [string, string[]] => [`${name}.${key}`, [channel]])),
  ['TERMINAL_ATTACH_CHANNEL', [TERMINAL_ATTACH_CHANNEL]],
  ['TERMINAL_SIGN_IN_CHANNEL', [TERMINAL_SIGN_IN_CHANNEL]],
  ['`cults:${method}`', CULT_CHANNELS.map(method => `cults:${method}`)]
])

/** Every production source file of the main process but the guard itself, keyed by its path relative to src/main. */
function mainSources(): [string, string][] {
  return readdirSync(MAIN_DIR, { recursive: true, encoding: 'utf8' })
    .map(path => path.split('\\').join('/'))
    .filter(path => path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.includes('__mocks__/') && path !== 'ipcGuard.ts')
    .map((path): [string, string] => [path, readFileSync(join(MAIN_DIR, path), 'utf8')])
    .sort(([a], [b]) => a.localeCompare(b))
}

/** The channels the sources register; an expression the inventory cannot resolve is reported as `<file>: <expression>`. */
function registeredChannels(sources: readonly [string, string][]): string[] {
  const channels = new Set<string>()
  for (const [path, text] of sources) {
    for (const [, expression] of text.matchAll(REGISTRATION)) {
      const literal = /^'([^']+)'$/.exec(expression!)?.[1]
      for (const channel of literal === undefined ? EXPRESSIONS.get(expression!) ?? [`${path}: ${expression}`] : [literal]) channels.add(channel)
    }
  }
  return [...channels].sort()
}

function unclassified(sources: readonly [string, string][]): string[] {
  return registeredChannels(sources).filter(channel => !Object.hasOwn(LOCK_CLASSIFICATION, channel))
}

describe('the lock classification inventory', () => {
  it('classifies every channel main registers through the sender guard, and nothing it does not register', () => {
    const registered = registeredChannels(mainSources())
    expect(registered.length).toBeGreaterThan(150)
    expect(unclassified(mainSources())).toEqual([])
    expect(Object.keys(LOCK_CLASSIFICATION).filter(channel => !registered.includes(channel))).toEqual([])
  })

  it('fails for a test-only channel registered through the guard and absent from LOCK_CLASSIFICATION, naming it', () => {
    const extra: [string, string] = ['test/extra.ts', "export function register(ipc) {\n  ipc.handle('test:unclassified', () => null)\n}\n"]
    expect(unclassified([...mainSources(), extra])).toEqual(['test:unclassified'])
  })

  it('names the file and expression of a registration it cannot resolve', () => {
    expect(unclassified([['test/dynamic.ts', 'ipcMain.handle(channelOf(name), listener)']])).toEqual(['test/dynamic.ts: channelOf(name)'])
  })

  it('locks the channels that use the person\'s authority without runCommand (D §5.6 rule 1)', () => {
    const locked = Object.entries(LOCK_CLASSIFICATION).filter(([, rule]) => rule.kind === 'locked').map(([channel]) => channel).sort()
    expect(locked).toEqual(expect.arrayContaining([
      'autoUpdate:quitAndInstall', 'chats:kickBackKanbanCard', 'chats:startKanbanCard', 'chats:startOrchestrator', 'chats:startPlanner',
      'corrections:createCrossRepo', 'dm:approveLearningCard', 'forge:convert', 'forge:pickConvert', 'forge:restore'
    ]))
    for (const channel of ['agentChat:answer', 'browser:decideOrigin', 'browser:setEnabled', 'chats:create']) {
      expect(LOCK_CLASSIFICATION[channel]?.kind, channel).toBe('locked-when')
    }
    // Stop, chat stop and Stop desktop control are never locked.
    for (const channel of ['agentChat:stop', 'agentChat:interrupt', 'agentChat:setDesktopControl', 'browser:stopAgent', 'cults:stop', 'cults:killNow']) {
      expect(refusedWhileLocked(channel, [{ on: false }]), channel).toBe(false)
    }
  })

  it('fails closed for a channel it does not classify, without reading inherited keys', () => {
    expect(refusedWhileLocked('test:unclassified', [])).toBe(true)
    expect(refusedWhileLocked('toString', [])).toBe(true)
  })

  it('answers "not confirmed" without the dialog while locked, and asks the dialog otherwise', async () => {
    const dialog = vi.fn(async (_summary: string) => true)
    let locked = true
    const confirm = confirmUnlessLocked(() => locked, dialog)
    expect(await confirm('loosen')).toBe(false)
    expect(dialog).not.toHaveBeenCalled()
    locked = false
    expect(await confirm('loosen')).toBe(true)
    expect(dialog).toHaveBeenCalledExactlyOnceWith('loosen')
  })
})
