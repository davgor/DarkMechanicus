/**
 * The chat bridge's human-wait tools: `wait_for_human` and `contact_waiting_human`, with the Skitarii extension's names,
 * descriptions, parameters and result texts (`resources/skitarii/extension/humanWait.ts`). The extension holds the wait's
 * state in its own process; an MCP server sees neither a turn end nor can it inject a message, so main does
 * (`src/main/agentChat/humanWaitHost.ts`) and the bridge only talks to it through the control operation `human_wait`:
 * it registers the request, and later claims the wake's id. The grant decides which chat each call is for.
 */
import { homedir } from 'node:os'
import {
  askInput, CONTACT_DESCRIPTION, CONTACT_TOOL, contactParameters, declaredText, notQueuedText, queuedText, STALE_TEXT, UNAVAILABLE_TEXT,
  WAIT_DESCRIPTION, WAIT_TOOL, waitParameters
} from '../../resources/skitarii/extension/humanWait'
import { openHumanWait } from '../../resources/skitarii/extension/humanWaitLease'
import type { DmCallResult, DmClient } from '../../resources/skitarii/extension/dmClient'
import type { ToolResult, TypeBuilder } from '../../resources/skitarii/extension/messaging'
import { resolveHomeDir } from '../core/repo/storageMode'
import type { BridgeTool } from './chatBridge'

/** One `human_wait` operation of the control pipe, for the chat the launch grant is bound to. */
export type HumanWaitControl = (args: Record<string, string>, signal: AbortSignal) => Promise<DmCallResult<unknown>>

interface HumanWaitOptions {
  client: Pick<DmClient, 'run'>
  control: HumanWaitControl
  env: Readonly<Record<string, string | undefined>>
  /** The bridge's JSON Schema builders, so the parameters are the extension's own. */
  types: TypeBuilder
}

const WAIT_REFUSED = 'Provide the exact question or action and why progress is blocked.'
const ALREADY_WAITING = 'This conversation already has an outstanding human request. Do not re-arm it.'
const NOT_ACTIVE = 'Only an active main chat can record a human wait.'
const NOT_RECORDED = 'The human wait could not be recorded. Ask in your final chat response and finish the turn.'

const answer = (text: string, isError?: true): ToolResult => ({ content: [{ type: 'text', text }], isError })
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= max

function refusalText(result: Extract<DmCallResult<unknown>, { ok: false }>): string {
  if (result.error.code === 'busy') return ALREADY_WAITING
  return result.error.code === 'operation_unavailable' ? NOT_ACTIVE : NOT_RECORDED
}

async function declare(options: HumanWaitOptions, params: unknown, signal: AbortSignal): Promise<ToolResult> {
  if (!record(params) || !text(params.question, 1500) || !text(params.why, 1500)) return answer(WAIT_REFUSED, true)
  const question = params.question.trim()
  const why = params.why.trim()
  const result = await options.control({ question, why }, signal)
  return result.ok ? answer(declaredText(question, why)) : answer(refusalText(result), true)
}

/** The wake's request, once: main refuses any other id, so nothing runs for it. */
async function claimed(options: HumanWaitOptions, id: string, signal: AbortSignal): Promise<{ question: string; why: string } | ToolResult> {
  const result = await options.control({ waitId: id }, signal)
  if (!result.ok) return answer(result.error.code === 'not_found' ? STALE_TEXT : UNAVAILABLE_TEXT, true)
  const { data } = result
  return record(data) && typeof data.question === 'string' && typeof data.why === 'string' ? { question: data.question, why: data.why } : answer(UNAVAILABLE_TEXT, true)
}

function queued(result: DmCallResult<unknown>, id: string): boolean {
  return result.ok && record(result.data) && result.data.questionId === id && result.data.state === 'queued'
}

async function contact(options: HumanWaitOptions, params: unknown, signal: AbortSignal): Promise<ToolResult> {
  if (!record(params) || Object.keys(params).length !== 1 || typeof params.waitId !== 'string' || params.waitId.length !== 36) return answer(STALE_TEXT, true)
  const id = params.waitId
  const request = await claimed(options, id, signal)
  if (!('question' in request)) return request
  const home = resolveHomeDir(options.env, homedir())
  let release: (() => void) | undefined
  try {
    // A reply in chat takes the lease back (main removes its file), which ends this contact.
    release = openHumanWait(home, id, () => release?.())
  } catch {
    return answer(UNAVAILABLE_TEXT, true)
  }
  const result = await options.client.run('ask_human', askInput(request.question, request.why, id), signal)
  if (queued(result, id)) return answer(queuedText(id))
  release()
  return answer(notQueuedText(result), true)
}

/** `wait_for_human` and `contact_waiting_human`, as the bridge's registry takes them. */
export function humanWaitTools(options: HumanWaitOptions): BridgeTool[] {
  return [
    {
      name: WAIT_TOOL, description: WAIT_DESCRIPTION,
      inputSchema: waitParameters(options.types, false) as Record<string, unknown>,
      call: (args, signal) => declare(options, args, signal)
    },
    {
      name: CONTACT_TOOL, description: CONTACT_DESCRIPTION,
      inputSchema: contactParameters(options.types) as Record<string, unknown>,
      call: (args, signal) => contact(options, args, signal)
    }
  ]
}
