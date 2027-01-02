import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { AgentChatSessions } from '../../agentChat/agentChatSessions'
import { builtInAgent } from '../../agents/__mocks__/chatFixtures'
import { COMPUTER_PRELUDE_MARKER, createDesktopControl } from '../desktopControl'
import { createMachineOwner } from '../machineOwner'
import type { MutexProbe, MutexState } from '../mutexProbe'

/**
 * Desktop control as the lock reads it (`DesktopControl.locked()`), for the lock's callers. Both instances are the real
 * desktop control over the real `machineOwner`, with a fake mutex probe and hook helper (the `dc-machine-owner` seam).
 */

const SENDER = { window: 'app' }
const OWNER_CHAT = { id: 'chat_owner', folder: null, agent: 'omp', surface: 'gui', title: 'Owner' } as unknown as ChatRecord

function scratchOwnerDir(): { dir: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'dm-desktop-lock-'))
  return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/** The overlay windows, for instances whose border this mock never shows. */
const NO_OVERLAY = { open: () => {}, close: () => {} }
const NO_HELPER = (): never => { throw new Error('No Antigravity chat takes control in this mock') }

interface ProbeStream extends MutexProbe { report(state: MutexState): void }

function probeStream(): ProbeStream {
  const states = new Set<(state: MutexState) => void>()
  return {
    pid: 777,
    onState(listener) { states.add(listener); return () => { states.delete(listener) } },
    onExit: () => () => {},
    stop: async () => {},
    report(state) { for (const listener of states) listener(state) }
  }
}

/** Sessions that never run anything: an instance that only reads the desktop's owner. */
const IDLE_SESSIONS = { onExit: () => () => {} } as unknown as AgentChatSessions

/**
 * Instance B: another Dark Mechanicus instance holds the named mutex, so B's probe reports it `held`. `report('free')`
 * is that owner's hook helper ending (its process gone), which releases the mutex.
 */
export function heldElsewhere() {
  const owners = scratchOwnerDir()
  const probe = probeStream()
  const machine = createMachineOwner({ userData: join(owners.dir, 'b'), ownerDir: owners.dir, startProbe: () => probe,
    startHook: async () => { throw new Error('Instance B never takes control') } })
  probe.report('held')
  const control = createDesktopControl<typeof SENDER>({
    platform: 'win32', userData: join(owners.dir, 'b'), store: { getChat: () => null }, agentFor: () => null, sessions: IDLE_SESSIONS,
    machine, overlay: NO_OVERLAY, startHelper: NO_HELPER, confirm: async () => false, push: () => {}
  })
  return {
    control,
    report: (state: MutexState) => probe.report(state),
    dispose: async () => { await control.dispose(); owners.remove() }
  }
}

/**
 * This instance owns control: an OMP GUI chat was turned on and confirmed active. `stop()` is the person's Stop; its
 * force stop stays pending until `exitOwner()`, when the owner's process has exited.
 */
export async function ownedHere() {
  const owners = scratchOwnerDir()
  const probe = probeStream()
  let running = true
  // The repository's ES library predates Promise.withResolvers.
  let ownerExited: () => void = () => {}
  const exited = new Promise<void>(resolve => { ownerExited = resolve })
  let launched = false
  const sessions = {
    onExit: () => () => {},
    // The relaunch's force stop of the idle chat ends at once; once the computer launch runs, a stop waits for its exit.
    endChat: async () => {
      if (!launched) return
      await exited
      running = false
    },
    start: async () => { launched = true; return {} },
    isRunning: () => running,
    pidOf: () => 4242,
    generationOf: () => 1,
    ompRequest: async (_ref: unknown, type: string) => type === 'computer_status' ? { output: 'Computer use: enabled' } : { systemPrompt: COMPUTER_PRELUDE_MARKER }
  } as unknown as AgentChatSessions
  const machine = createMachineOwner({ userData: join(owners.dir, 'a'), ownerDir: owners.dir, startProbe: () => probe,
    startHook: async () => ({ pid: 4243, onLine: () => () => {}, selfTestEscape: () => {}, releaseButton: async () => false, stop: async () => {} }) })
  probe.report('free')
  const control = createDesktopControl<typeof SENDER>({
    platform: 'win32', userData: join(owners.dir, 'a'), store: { getChat: () => OWNER_CHAT }, agentFor: () => builtInAgent('omp'), sessions,
    machine, overlay: NO_OVERLAY, startHelper: NO_HELPER, confirm: async () => true, push: () => {}
  })
  const state = await control.set(SENDER, OWNER_CHAT, true)
  if (state.phase !== 'active') throw new Error(`Desktop control did not start: ${JSON.stringify(state)}`)
  return {
    control,
    stop: () => control.set(SENDER, OWNER_CHAT, false),
    // The owner's process and its hook helper are gone: the mutex probe reads the desktop free again.
    exitOwner: () => { ownerExited(); probe.report('free') },
    dispose: async () => { ownerExited(); await control.dispose(); owners.remove() }
  }
}
