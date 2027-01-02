import type { AgentDownloadResult, AgentFindResult, AgentView } from '../../../shared/desktop/api'

/** What an agent action came to, ready to show inline where it was started. */
export interface AgentOutcome {
  tone: 'ok' | 'warn' | 'error'
  title: string
  detail: string | null
  /** The installer's last output lines (only a failed download has any). */
  output: readonly string[]
}

const outcome = (tone: AgentOutcome['tone'], title: string, detail: string | null = null, output: readonly string[] = []): AgentOutcome => ({
  tone,
  title,
  detail,
  output
})

/** A built-in's version follows its name; a custom CLI has none. */
function withVersion(verb: string, name: string, agent: AgentView): string {
  return agent.version === null ? `${verb} ${name}` : `${verb} ${name} ${agent.version}`
}

/** Null when the person closed the file dialog: nothing happened, so there is nothing to say. */
export function findOutcome(name: string, result: AgentFindResult): AgentOutcome | null {
  switch (result.outcome) {
    case 'connected':
      return outcome('ok', withVersion('Connected', name, result.agent))
    case 'cancelled':
      return null
    case 'refused':
      return outcome('error', 'Not connected', result.reason)
  }
}

/** Electron's wrapping of a handler's rejection, before the handler's own message. */
const INVOKE_PREFIX = /^Error invoking remote method '[^']*': (?:\w*Error: )?/

/** Why main refused to connect a detected CLI: another connect got there first, or the CLI is gone or could not be checked. */
export function connectRefusal(connected: boolean, message: string): AgentOutcome {
  const reason = message.replace(INVOKE_PREFIX, '')
  return connected ? outcome('warn', 'Already connected', reason) : outcome('error', 'Not connected', reason)
}

/** What editing a custom CLI came to; null when the person closed the file dialog of a repick, which changed nothing. */
export function editOutcome(name: string, result: AgentFindResult): AgentOutcome | null {
  switch (result.outcome) {
    case 'connected':
      return outcome('ok', withVersion('Saved', name, result.agent))
    case 'cancelled':
      return null
    case 'refused':
      return outcome('error', 'Not saved', result.reason)
  }
}

export function downloadOutcome(name: string, result: AgentDownloadResult): AgentOutcome {
  switch (result.outcome) {
    case 'installed':
      return outcome('ok', withVersion(result.updated ? 'Updated' : 'Installed', name, result.agent))
    case 'cancelled':
      return outcome('warn', 'Download cancelled', 'Nothing was downloaded or changed.')
    case 'failed':
      return outcome('error', 'Download failed', result.reason, result.output)
  }
}
