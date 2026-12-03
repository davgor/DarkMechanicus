/**
 * The port a cult supervisor hosts its members through, implemented over GUI chat sessions (`AgentChatSessions`, one
 * OMP rpc-ui process per member) as the DM-1144 probe (`docs/reports/cult-gui-probe.md`) found they must be:
 *
 * - **Start** writes the member's rules (`cultRules.ts`), which the start appends to its instructions; the launch's DM
 *   client descriptor carries the chat's `cultRole` and its grant `cultMember` (`agentChatSessions.ts`). The kickoff is
 *   the first prompt, and every start is a new launch generation.
 * - **Graceful end** replaces the terminal's Ctrl+D: stdin is closed, and the process tree is killed 3 s later if it
 *   is still running, bounded at 5 s (`AgentProcess.stop`). rpc mode carries out the control file's `shutdown` only
 *   after its next command, so nothing waits on it.
 * - **Resume** sends rpc `resume`: a pause's user-interrupt abort holds every later turn back (OMP's
 *   `autoResumeSuppressed`), so the control file's `resume` alone never starts one.
 * - **Pid** is the GUI child's. On Windows it is the owned job supervisor's (`windowsAgentJob`), not omp's.
 */
import { DomainError } from '../../core/errors'
import type { ChatRecord } from '../../shared/agents/chat'
import type { MemberRole } from '../../shared/cults/cult'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import { writeCultRules } from './cultRules'

/** What a member starts with: its first prompt, its role in the run and its rules. */
interface CultMemberStart {
  kickoff: string
  cultRole: MemberRole
  rules: string
}

/** What a start answers: the running member's pid, or why it did not start (as `TerminalStart`). */
export type CultMemberLaunch = { state: 'running'; pid: number } | { state: 'refused' | 'signed_out' | 'failed'; message: string }

export interface CultMemberHost {
  /** Refused `invalid_input` for a chat that is not a member of a cult run in `cultRole`. */
  start(chat: ChatRecord, input: CultMemberStart): Promise<CultMemberLaunch>
  /** Closes the member's stdin; its tree is killed if it is still running 3 s later. Resolves once ended (at most 5 s). */
  endGracefully(chatId: string): Promise<void>
  /** Kills the member's process tree at once and revokes its grants. */
  kill(chatId: string): Promise<void>
  /** Sends rpc `resume` after the control file's `resume`; false when no live session of the member runs. */
  resume(chatId: string): Promise<boolean>
  onExit(listener: (chatId: string) => void): () => void
  onLaunch(listener: (chatId: string) => void): () => void
  isRunning(chatId: string): boolean
  generationOf(chatId: string): string | null
  pidOf(chatId: string): number | null
  attachGrant(chatId: string, grantId: string): boolean
  detachGrant(chatId: string, grantId: string): boolean
}

type MemberSessions = Pick<AgentChatSessions, 'start' | 'endChat' | 'resume' | 'onExit' | 'onLaunch' | 'isRunning' |
  'generationOf' | 'pidOf' | 'attachGrant' | 'detachGrant'>

interface CultMemberHostDeps {
  userData: string
  sessions: MemberSessions
}

async function startMember(deps: CultMemberHostDeps, chat: ChatRecord, input: CultMemberStart): Promise<CultMemberLaunch> {
  if (chat.cultRunId === undefined || chat.cultRole !== input.cultRole) {
    throw new DomainError('invalid_input', `The chat is not a ${input.cultRole} of a cult run.`)
  }
  await writeCultRules(deps.userData, chat.id, input.rules)
  const started = await deps.sessions.start(chat, { firstMessage: input.kickoff })
  if ('code' in started) return { state: 'refused', message: 'The chat is running in its terminal.' }
  if (started.status === 'signed_out') return { state: 'signed_out', message: 'The agent is signed out.' }
  const pid = deps.sessions.pidOf(chat.id)
  if (started.status === 'failed' || pid === null) return { state: 'failed', message: `The member's chat did not start (${started.status}).` }
  return { state: 'running', pid }
}

export function createCultMemberHost(deps: CultMemberHostDeps): CultMemberHost {
  const { sessions } = deps
  return {
    start: (chat, input) => startMember(deps, chat, input),
    endGracefully: (chatId) => sessions.endChat(chatId, { force: false }),
    kill: (chatId) => sessions.endChat(chatId, { force: true }),
    resume: (chatId) => sessions.resume(chatId),
    onExit: (listener) => sessions.onExit(listener),
    onLaunch: (listener) => sessions.onLaunch(listener),
    isRunning: (chatId) => sessions.isRunning(chatId),
    generationOf: (chatId) => sessions.generationOf(chatId),
    pidOf: (chatId) => sessions.pidOf(chatId),
    attachGrant: (chatId, grantId) => sessions.attachGrant(chatId, grantId),
    detachGrant: (chatId, grantId) => sessions.detachGrant(chatId, grantId)
  }
}
