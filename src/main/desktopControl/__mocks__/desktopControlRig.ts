import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { AgentChatEvent } from '../../../shared/agents/agentChat'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { ChatStore } from '../../agents/chatStore'
import type { AgentChatSessions, AgentChatSessionsDeps } from '../../agentChat/agentChatSessions'
import { createDesktopControl, type DesktopControl } from '../desktopControl'
import type { EscHook, EscKill } from '../escHook'
import { createMachineOwner } from '../machineOwner'
import type { MutexProbe, MutexState } from '../mutexProbe'

/** The window a test's requests come from. */
export const SENDER = { window: 'app' }

interface FakeProbe extends MutexProbe { report(state: MutexState): void }

/** A mutex probe stream the test drives (`machineOwner`'s `startProbe` seam). */
function fakeProbe(): FakeProbe {
  const states = new Set<(state: MutexState) => void>()
  return {
    pid: 777,
    onState(listener) { states.add(listener); return () => { states.delete(listener) } },
    onExit: () => () => {},
    stop: async () => {},
    report(state) { for (const listener of states) listener(state) }
  }
}

interface DesktopControlRigOptions {
  /** Shared by two instances so each reads the other's owner record. */
  ownerDir?: string
  /** The person's answer to the confirmation (default: confirm). */
  answer?: boolean
  platform?: NodeJS.Platform
  agentFor?: AgentChatSessionsDeps['agentFor']
}

/**
 * One instance's desktop control over `sessions`: the real `machineOwner` over a fake probe (reporting `free`) and fake
 * hook helpers, a recorded confirmation and the recorded push. `dispose` ends control and removes a temp owner folder.
 */
export function desktopControlRig(
  r: { userData: string; store: Pick<ChatStore, 'getChat'>; deps: Pick<AgentChatSessionsDeps, 'agentFor'> },
  sessions: AgentChatSessions, options: DesktopControlRigOptions = {}
) {
  const ownerDir = options.ownerDir ?? mkdtempSync(join(tmpdir(), 'dm-desktop-owner-'))
  const probe = fakeProbe()
  const kills: Array<(kill: EscKill) => void> = []
  const hooks: EscHook[] = []
  const machine = createMachineOwner({ userData: r.userData, ownerDir, startProbe: () => probe, startHook: async onKill => {
    kills.push(onKill)
    const hook: EscHook = { pid: 4242, onLine: () => () => {}, selfTestEscape: () => {}, stop: vi.fn(async () => {}) }
    hooks.push(hook)
    return hook
  } })
  probe.report('free')
  const dialogs: ChatRecord[] = []
  const pushes: AgentChatEvent[] = []
  const platform = options.platform ?? 'win32'
  const control: DesktopControl<typeof SENDER> = createDesktopControl<typeof SENDER>({
    platform, userData: r.userData, store: r.store, agentFor: options.agentFor ?? r.deps.agentFor, sessions,
    machine: platform === 'win32' ? machine : null,
    confirm: async (sender, chat) => {
      if (sender !== SENDER) throw new Error('The confirmation is modal to the requesting window.')
      dialogs.push(chat)
      return options.answer ?? true
    },
    push: event => { pushes.push(event) }
  })
  return {
    control, machine, probe, kills, hooks, dialogs, pushes, ownerDir,
    dispose: async () => {
      await control.dispose()
      if (options.ownerDir === undefined) rmSync(ownerDir, { recursive: true, force: true })
    }
  }
}
