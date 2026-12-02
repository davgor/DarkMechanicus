/**
 * Repair resume: on every app start (an update restart or a plain quit and reopen), each open tooling incident whose
 * Techmarine chat was started gets that same chat back on its same session. First the incidents whose card reached Done
 * or no longer exists, or whose repair chat was removed, are closed. Then each remaining open, started incident, one at
 * a time and at most `MAX_REPAIR_RESUMES` per start, is resumed on its incident lane: the persisted incident guard is
 * checked, a legacy terminal repair chat is switched to the GUI, and the chat receives one fixed restart message through
 * the GUI manager's lazy `--resume` of its stored session. The launch itself goes through the GUI manager's start, whose
 * `assertRecoveryLaunch` checks the same guard again. The incident records `startup` and `problem`; nothing is retried
 * here and nothing throws at startup.
 */
import type { AgentChatSessions } from '../agentChat/agentChatSessions'
import type { TerminalSessions } from '../terminals/terminalSessions'
import type { DesktopToolingRecovery } from './toolingRecoveryDesktop'

export const MAX_REPAIR_RESUMES = 20

interface RepairResumeLog {
  info(message: string): void
  warn(message: string, error?: unknown): void
}

interface RepairResumeDeps {
  recovery: Pick<DesktopToolingRecovery, 'closeFinished' | 'openRepairs' | 'restartRepair'>
  /** The one GUI session manager (`wireAgentChats`). */
  sessions: Pick<AgentChatSessions, 'setSurface' | 'send' | 'isLive'>
  terminals: Pick<TerminalSessions, 'isLive'>
  log: RepairResumeLog
}

async function resumeOne(deps: RepairResumeDeps, id: string): Promise<void> {
  await deps.recovery.restartRepair(id, async (repair, text) => {
    // Already running (a live terminal, or a replayed escalate that started it first): left alone, never sent twice.
    if (deps.terminals.isLive(repair) || deps.sessions.isLive(repair)) {
      deps.log.info(`Repair resume left incident ${id}'s running Techmarine chat ${repair.id} alone.`)
      return null
    }
    try {
      // A legacy terminal repair chat switches first; with its terminal gone the switch needs no confirmation.
      if (repair.surface !== 'gui') await deps.sessions.setSurface(repair, 'gui')
      await deps.sessions.send(repair, { text })
    } catch (error) {
      deps.log.warn(`Repair resume could not resume incident ${id}'s Techmarine chat ${repair.id}:`, error)
      throw error
    }
    deps.log.info(`Repair resume sent incident ${id}'s Techmarine chat ${repair.id} the restart message.`)
    return null
  })
}

/** Startup: closes finished incidents, then resumes each open, started incident's repair chat once. Never rejects. */
export async function resumeOpenRepairs(deps: RepairResumeDeps): Promise<void> {
  try {
    await deps.recovery.closeFinished()
  } catch (error) {
    deps.log.warn('Repair resume could not check every incident for closing:', error)
  }
  const open = deps.recovery.openRepairs()
  const listed = open.slice(0, MAX_REPAIR_RESUMES)
  if (listed.length < open.length) deps.log.warn(`Repair resume resumes only ${listed.length} of ${open.length} open repair incidents.`)
  for (const id of listed) {
    try {
      await resumeOne(deps, id)
    } catch (error) {
      deps.log.warn(`Repair resume failed for incident ${id}:`, error)
    }
  }
}
