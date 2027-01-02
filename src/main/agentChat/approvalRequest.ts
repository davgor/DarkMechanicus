import type { PendingPrompt } from '../../shared/agents/agentChat'
import { maskAgentChatSecretsDeep as mask } from '../../shared/agents/secretMask'

export type ApprovalRequest = Extract<PendingPrompt, { kind: 'approval' }>['request']

/** The most a card is given of one request. Past it the card says how many characters are missing. */
export const APPROVAL_TEXT_LIMIT = 100_000
/** The fields read first: a sandbox bypass, then the command, or the server and its tool. */
const FIRST = ['BypassSandbox', 'dangerouslyDisableSandbox', 'CommandLine', 'command', 'ServerName', 'ToolName']

/** One line per field, its value as JSON (and an unusual key too), so nothing in one field can pass for another. */
export function fieldLines(fields: Record<string, unknown>): string {
  const keys = [...FIRST.filter(key => key in fields), ...Object.keys(fields).filter(key => !FIRST.includes(key))]
  return keys.map(key => `${/^[\w.-]+$/.test(key) ? key : JSON.stringify(key)}: ${JSON.stringify(fields[key])}`).join('\n')
}

/** What the person approves, whole: masked first, and only then cut at the limit, with the count of what is missing. */
export function approvalRequest(kind: ApprovalRequest['kind'], text: string, outsideSandbox = false): ApprovalRequest {
  const masked = mask(text)
  return { kind, outsideSandbox, text: masked.slice(0, APPROVAL_TEXT_LIMIT), missing: Math.max(0, masked.length - APPROVAL_TEXT_LIMIT) }
}
