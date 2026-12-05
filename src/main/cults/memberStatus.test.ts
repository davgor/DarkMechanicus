/**
 * The supervisor's view of a member's status (`memberActivity.ts`), as one table over both hosts (DM-1243): a Skitarii
 * member's `cult-status.json` is written by its extension on its turn events (`attachCultStatus`), an Antigravity
 * member's by main from the chat's status events (`cultMemberHost.ts`); its end is the host's exit either way. Real
 * files in a scratch user data folder, on a fake clock.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachCultStatus, cultStatusWriter, type CultStatusContext } from '../../../resources/skitarii/extension/cultStatus'
import { DM_CLIENT_DESCRIPTOR_ENV } from '../../../resources/skitarii/extension/dmClient'
import type { AgentChatSnapshot } from '../../shared/agents/agentChat'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CultAgent } from '../../shared/cults/cult'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import { FakeClock } from '../terminals/__mocks__/terminalSessionsRig'
import { dmClientDescriptorPath } from '../terminals/terminalFiles'
import { createCultMemberHost } from './cultMemberHost'
import { ACTIVITY_THROTTLE_MS, createMemberActivity } from './memberActivity'

const CHAT = 'chat_member'
const RUN = 'run_1'
const MAIN = { agent: { kind: 'main' } }

type Step = 'start' | 'work' | 'idle' | 'end'

/** One host's member: what each step does to it, and its exit as the supervisor hears it. */
interface Member {
  step(step: Step): Promise<void>
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A Skitarii member: its extension's status writer on the turn events OMP sends its main session. */
function skitariiMember(userData: string, onExit: (chatId: string) => void): Member {
  const descriptor = dmClientDescriptorPath(userData, CHAT, 'gen-1')
  mkdirSync(dirname(descriptor), { recursive: true })
  const handlers = new Map<string, (event: unknown, ctx: CultStatusContext) => unknown>()
  attachCultStatus({ on: (event, handler) => handlers.set(event, handler) }, cultStatusWriter({ [DM_CLIENT_DESCRIPTOR_ENV]: descriptor })!)
  const events: Record<Exclude<Step, 'end'>, string> = { start: 'session_start', work: 'agent_start', idle: 'agent_end' }
  return {
    step: async (step) => {
      if (step === 'end') onExit(CHAT)
      else handlers.get(events[step])!({}, MAIN)
    }
  }
}

/** An Antigravity member: main's member host over the chat's status events, from a session manager stand-in. */
async function antigravityMember(userData: string, onExit: (chatId: string) => void): Promise<Member> {
  const statuses = new Set<(chatId: string, status: AgentChatSnapshot['status']) => void>()
  const sessions = {
    start: async () => ({ status: 'starting' }) as AgentChatSnapshot,
    pidOf: () => 4242,
    onStatus: (listener: (chatId: string, status: AgentChatSnapshot['status']) => void) => { statuses.add(listener); return () => statuses.delete(listener) }
  } as unknown as AgentChatSessions
  const host = createCultMemberHost({ userData, sessions })
  const chat = { id: CHAT, folder: '/work', agent: 'antigravity', cultRunId: RUN, cultRole: 'acolyte' } as ChatRecord
  await host.start(chat, { kickoff: 'Sweep.', cultRole: 'acolyte', rules: 'Rules.' })
  const tell = (status: AgentChatSnapshot['status']): void => statuses.forEach((listener) => listener(CHAT, status))
  return {
    step: async (step) => {
      if (step === 'start') tell('starting')
      if (step === 'work') tell('busy')
      if (step === 'idle') tell('idle')
      if (step === 'end') {
        tell('exited')
        onExit(CHAT)
      }
    }
  }
}

describe.each<[CultAgent, typeof skitariiMember | typeof antigravityMember]>([
  ['omp', skitariiMember],
  ['antigravity', antigravityMember]
])('the supervisor\'s view of a %s member', (agent, memberOn) => {
  it('is idle at start, working while its turn runs, idle once it ends, and gone once its process ends', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'dm-member-status-'))
    roots.push(userData)
    const clock = new FakeClock()
    const tracker = createMemberActivity({
      userData, agentOf: () => agent,
      clock: { now: () => new Date(Date.parse('2026-12-05T09:00:00.000Z') + clock.now).toISOString(), after: (callback, ms) => clock.after(callback, ms) }
    })
    const member = await memberOn(userData, (chatId) => tracker.untrack(chatId))
    tracker.track(RUN, CHAT)
    const seen = async (working: boolean): Promise<void> => {
      await vi.waitFor(() => {
        clock.advance(ACTIVITY_THROTTLE_MS)
        expect(tracker.of(CHAT)?.working).toBe(working)
      })
    }
    await member.step('start')
    await seen(false)
    await member.step('work')
    await seen(true)
    await member.step('idle')
    await seen(false)
    await member.step('end')
    expect(tracker.of(CHAT)).toBeNull()
    expect(tracker.polling()).toBe(false)
    tracker.dispose()
  })
})
