import { agentChanges } from './agentChanges'
import type { ChatItem } from './chat'
import { maskAgentChatSecretsDeep } from './secretMask'

const DEFAULT_BUDGET_CHARS = 48_000
const TOOL_LINE_CHARS = 160
/** The share of the budget the changed-files and to-dos lists may take before they are cut short. */
const FOOTER_SHARE = 0.25
/** Room for the "N earlier messages left out" line and its newline. */
const OMITTED_LINE_RESERVE = 64
const TARGET_KEYS = ['command', 'file_path', 'notebook_path', 'path', 'url', 'pattern'] as const
const TODO_LIST_TOOLS: Record<string, true> = { TodoWrite: true, todo: true }

export interface HandoffOptions {
  /** Only items after this one; an id not in the transcript counts from its start. */
  afterItemId?: string
  /** Names the host the transcript came from, in the handoff's heading. */
  fromLabel?: string
  budgetChars?: number
}

/**
 * The text a new host is given to continue a chat: the main thread's messages and tool calls after `afterItemId`, with
 * the newest messages kept within the budget, then the files the chat changed and its open to-dos. Null when no message
 * or tool call follows. The same items always give the same text.
 */
export function buildHandoff(items: readonly ChatItem[], options: HandoffOptions = {}): string | null {
  const budget = options.budgetChars ?? DEFAULT_BUDGET_CHARS
  const start = options.afterItemId === undefined ? 0 : items.findIndex((item) => item.id === options.afterItemId) + 1
  const main = items.slice(start).filter((item) => item.threadId === undefined && (item.kind === 'user_message' || item.kind === 'assistant_text' || item.kind === 'tool_call'))
  if (main.length === 0) return null

  const footer = footerText(main, Math.floor(budget * FOOTER_SHARE))
  const heading = options.fromLabel === undefined ? '' : maskAgentChatSecretsDeep(`Handoff from ${options.fromLabel}.`)
  const available = budget - OMITTED_LINE_RESERVE - withNewline(heading) - withNewline(footer)

  const entries = main.map(entryFor)
  let used = 0
  let first = entries.length
  for (let index = entries.length - 1; index >= 0; index--) {
    const cost = entries[index].text.length + 1
    if (used + cost > available) break
    used += cost
    first = index
  }
  const omitted = entries.slice(0, first).filter((entry) => entry.message).length
  const body = [
    ...(heading === '' ? [] : [heading]),
    ...(omitted > 0 ? [`[${omitted} earlier messages left out]`] : []),
    ...entries.slice(first).map((entry) => entry.text)
  ]
  return [body.join('\n'), footer].filter((part) => part !== '').join('\n')
}

function withNewline(text: string): number {
  return text === '' ? 0 : text.length + 1
}

function entryFor(item: ChatItem): { text: string; message: boolean } {
  if (item.kind === 'user_message') return { text: maskAgentChatSecretsDeep(`User: ${item.text}`), message: true }
  if (item.kind === 'assistant_text') return { text: maskAgentChatSecretsDeep(`Assistant: ${item.text}`), message: true }
  return { text: toolLine(item as Extract<ChatItem, { kind: 'tool_call' }>), message: false }
}

function toolLine(item: Extract<ChatItem, { kind: 'tool_call' }>): string {
  const target = TARGET_KEYS.map((key) => item.input[key]).find((value): value is string => typeof value === 'string' && value.trim() !== '')
  const line = maskAgentChatSecretsDeep(`Tool ${item.name}${target === undefined ? '' : `: ${target}`}`).replace(/\s+/g, ' ')
  return line.length <= TOOL_LINE_CHARS ? line : `${line.slice(0, TOOL_LINE_CHARS - 1)}…`
}

function footerText(main: readonly ChatItem[], cap: number): string {
  const files = agentChanges(main, { kind: 'chat' }, null).map((change) => `- ${maskAgentChatSecretsDeep(change.path)}`)
  const todos = openTodos(main).map((todo) => `- ${maskAgentChatSecretsDeep(todo)}`)
  const sections = [
    ...(files.length === 0 ? [] : ['Changed files:', ...files]),
    ...(todos.length === 0 ? [] : ['Open to-dos:', ...todos])
  ]
  return capLines(sections, cap).join('\n')
}

/** Keeps whole lines within the cap and says how many were cut. */
function capLines(lines: string[], cap: number): string[] {
  const kept: string[] = []
  let used = 0
  for (let index = 0; index < lines.length; index++) {
    const next = used + lines[index].length + 1
    if (next > cap - 32) {
      kept.push(`… ${lines.length - index} more lines`)
      break
    }
    kept.push(lines[index])
    used = next
  }
  return kept
}

/** The open to-dos of the latest todo list the main thread wrote. */
function openTodos(main: readonly ChatItem[]): string[] {
  for (let index = main.length - 1; index >= 0; index--) {
    const item = main[index]
    if (item.kind !== 'tool_call' || TODO_LIST_TOOLS[item.name] !== true || !Array.isArray(item.input.todos)) continue
    return item.input.todos.flatMap((todo) => {
      if (typeof todo !== 'object' || todo === null || !('content' in todo) || typeof todo.content !== 'string') return []
      const status = 'status' in todo ? todo.status : undefined
      return status === 'completed' || status === 'abandoned' ? [] : [todo.content]
    })
  }
  return []
}
