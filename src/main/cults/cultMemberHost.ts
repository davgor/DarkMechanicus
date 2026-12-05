/**
 * The port a cult supervisor hosts its members through, implemented over GUI chat sessions (`AgentChatSessions`, one
 * agent process per member) as the DM-1144 probe (`docs/reports/cult-gui-probe.md`) found they must be:
 *
 * - **Start** writes the member's rules (`cultRules.ts`) into its own agent folder (`cultMemberFolder.ts`), which the
 *   start appends to its instructions; the launch's DM client descriptor carries the chat's `cultRole` and its grant
 *   `cultMember` (`agentChatSessions.ts`). The kickoff is the first prompt, and every start is a new launch generation.
 * - **Graceful end** replaces the terminal's Ctrl+D: stdin is closed, and the process tree is killed 3 s later if it
 *   is still running, bounded at 5 s (`AgentProcess.stop`). rpc mode carries out the control file's `shutdown` only
 *   after its next command, so nothing waits on it.
 * - **Resume** sends rpc `resume`: a pause's user-interrupt abort holds every later turn back (OMP's
 *   `autoResumeSuppressed`), so the control file's `resume` alone never starts one.
 * - **Pid** is the GUI child's. On Windows it is the owned job supervisor's (`windowsAgentJob`), not omp's.
 *
 * **Antigravity members** have no Skitarii extension to poll their control file or write their status, so main, which
 * owns their process, does both as the extension would (`resources/skitarii/extension/cultControl.ts`, `cultStatus.ts`):
 * `applyControl` turns `interrupt` into the session's interrupt, `shutdown` into an interrupt and a graceful end, and
 * every other action into one turn with the extension's fixed text, sent only to a running member (never restarting
 * one); and each status the chat reports is written to its `cult-status.json` (busy is `working`, any other `idle`).
 */
import { DomainError } from '../../core/errors'
import { cultControlTurnText } from '../../../resources/skitarii/extension/cultControl'
import { cultStatusWriterIn, type CultStatusWriter } from '../../../resources/skitarii/extension/cultStatus'
import type { ChatRecord } from '../../shared/agents/chat'
import type { CultAgent, MemberRole } from '../../shared/cults/cult'
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import type { ChatRef } from '../agents/chatStore'
import type { CultControlRequest } from './cultControl'
import { cultMemberFolder } from './cultMemberFolder'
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
  /**
   * Applies a control action to a member main controls itself (Antigravity) and resolves true; an action for one that
   * is not running is dropped. False for every other member, whose extension applies its control file.
   */
  applyControl(chatId: string, request: CultControlRequest): Promise<boolean>
  /** The host this one started the member on; Skitarii (OMP) for a chat it never started. */
  agentOf(chatId: string): CultAgent
  /** Whether the member's turn is running (its last status was busy). */
  isBusy(chatId: string): boolean
  onExit(listener: (chatId: string) => void): () => void
  onLaunch(listener: (chatId: string) => void): () => void
  isRunning(chatId: string): boolean
  generationOf(chatId: string): string | null
  pidOf(chatId: string): number | null
  attachGrant(chatId: string, grantId: string): boolean
  detachGrant(chatId: string, grantId: string): boolean
}

type MemberSessions = Pick<AgentChatSessions, 'start' | 'endChat' | 'resume' | 'interrupt' | 'send' | 'onExit' | 'onLaunch' | 'onStatus' |
  'isRunning' | 'generationOf' | 'pidOf' | 'attachGrant' | 'detachGrant'>

interface CultMemberHostDeps {
  userData: string
  sessions: MemberSessions
  /** Told of a graceful end that failed after an Antigravity member's `shutdown`. */
  onError?: (error: unknown) => void
}

/** An Antigravity member main controls: its chat, its status file's writer and whether its turn runs. */
interface MainMember {
  ref: ChatRef
  status: CultStatusWriter
  busy: boolean
}

interface HostState {
  deps: CultMemberHostDeps
  /** Every Antigravity member this host started, by chat id; kept after it ends, for `agentOf`. */
  main: Map<string, MainMember>
}

async function startMember(s: HostState, chat: ChatRecord, input: CultMemberStart): Promise<CultMemberLaunch> {
  const { deps } = s
  if (chat.cultRunId === undefined || chat.cultRole !== input.cultRole) {
    throw new DomainError('invalid_input', `The chat is not a ${input.cultRole} of a cult run.`)
  }
  const agent: CultAgent = chat.agent === 'antigravity' ? 'antigravity' : 'omp'
  await writeCultRules(deps.userData, chat.id, input.rules, agent)
  // A fresh writer per launch, so the launch's first status replaces whatever an earlier one left.
  if (agent === 'antigravity') s.main.set(chat.id, { ref: { folder: chat.folder, id: chat.id }, status: cultStatusWriterIn(cultMemberFolder(deps.userData, chat.id, agent)), busy: false })
  const started = await deps.sessions.start(chat, { firstMessage: input.kickoff })
  if ('code' in started) return { state: 'refused', message: 'The chat is running in its terminal.' }
  if (started.status === 'signed_out') return { state: 'signed_out', message: 'The agent is signed out.' }
  const pid = deps.sessions.pidOf(chat.id)
  if (started.status === 'failed' || pid === null) return { state: 'failed', message: `The member's chat did not start (${started.status}).` }
  return { state: 'running', pid }
}

/** The extension's `CultControlWatcher` behaviour, applied by main to a running Antigravity member. */
async function applyControl(s: HostState, chatId: string, request: CultControlRequest): Promise<boolean> {
  const member = s.main.get(chatId)
  if (member === undefined) return false
  const { sessions } = s.deps
  if (!sessions.isRunning(chatId)) return true
  if (request.action === 'interrupt' || request.action === 'shutdown') await sessions.interrupt(member.ref)
  // A busy turn was interrupted first, so the close does not wait for it; the launcher's bounds still escalate.
  if (request.action === 'shutdown') sessions.endChat(chatId, { force: false }).catch((error: unknown) => s.deps.onError?.(error))
  const text = cultControlTurnText(request)
  if (text !== null && sessions.isRunning(chatId)) await sessions.send(member.ref, { text })
  return true
}

/** Writes each status an Antigravity member reports to its `cult-status.json`, in the extension's schema. */
function watchStatus(s: HostState): void {
  s.deps.sessions.onStatus((chatId, status) => {
    const member = s.main.get(chatId)
    if (member === undefined) return
    member.busy = status === 'busy'
    void member.status.write(member.busy ? 'working' : 'idle')
  })
}

export function createCultMemberHost(deps: CultMemberHostDeps): CultMemberHost {
  const { sessions } = deps
  const s: HostState = { deps, main: new Map() }
  watchStatus(s)
  return {
    start: (chat, input) => startMember(s, chat, input),
    endGracefully: (chatId) => sessions.endChat(chatId, { force: false }),
    kill: (chatId) => sessions.endChat(chatId, { force: true }),
    resume: (chatId) => sessions.resume(chatId),
    applyControl: (chatId, request) => applyControl(s, chatId, request),
    agentOf: (chatId) => (s.main.has(chatId) ? 'antigravity' : 'omp'),
    isBusy: (chatId) => s.main.get(chatId)?.busy === true && sessions.isRunning(chatId),
    onExit: (listener) => sessions.onExit(listener),
    onLaunch: (listener) => sessions.onLaunch(listener),
    isRunning: (chatId) => sessions.isRunning(chatId),
    generationOf: (chatId) => sessions.generationOf(chatId),
    pidOf: (chatId) => sessions.pidOf(chatId),
    attachGrant: (chatId, grantId) => sessions.attachGrant(chatId, grantId),
    detachGrant: (chatId, grantId) => sessions.detachGrant(chatId, grantId)
  }
}
