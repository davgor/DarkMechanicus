import { z } from 'zod'
import { chatIdSchema, thinkingLevelSchema } from './chat'

/** The longest prompt or message a pipe request carries: well inside the shared 32 KiB request frame. */
export const CHILD_TEXT_MAX_CHARS = 8000
/** The longest wait one request holds. */
export const CHILD_WAIT_MAX_SECONDS = 150
/** What the pipe adds to a wait's own seconds before it cancels the operation. */
export const CHILD_WAIT_MARGIN_MS = 5_000
/** A wait's reply is at most 20,000 characters of the child's last message; its frame outgrows the shared reply bound. */
export const CHILD_RESPONSE_BYTES = 96 * 1024

const LINE = /^[^\p{Cc}\u2028\u2029]*$/u
const text = z.string().min(1).max(CHILD_TEXT_MAX_CHARS).refine((value) => value.trim() !== '')

export const CHILD_OPERATION_NAMES = ['summon_agent', 'message_agent', 'wait_agent', 'stop_agent', 'list_agents'] as const
export function isChildOperation(op: string): boolean {
  return (CHILD_OPERATION_NAMES as readonly string[]).includes(op)
}

const op = <Name extends (typeof CHILD_OPERATION_NAMES)[number], Args extends z.ZodType>(name: Name, args: Args) =>
  z.strictObject({ op: z.literal(name), args })
const child = { child: chatIdSchema }

/** The summoning chat comes from the caller's grant, never from the request. */
export const CHILD_OPERATION_SCHEMAS = [
  op('summon_agent', z.strictObject({
    host: z.string().min(1).max(80).regex(LINE), label: z.string().trim().min(1).max(120).regex(LINE), prompt: text,
    model: z.string().min(1).max(200).regex(LINE).nullable().optional(), effort: thinkingLevelSchema.nullable().optional()
  })),
  op('message_agent', z.strictObject({ ...child, text })),
  op('wait_agent', z.strictObject({ ...child, timeoutSeconds: z.number().int().min(1).max(CHILD_WAIT_MAX_SECONDS) })),
  op('stop_agent', z.strictObject(child)),
  op('list_agents', z.strictObject({}))
] as const

const state = z.enum(['running', 'idle', 'exited', 'failed'])
export const childViewSchema = z.strictObject({
  chatId: chatIdSchema, threadId: z.string().max(100), label: z.string().max(120), host: z.string().max(80), state
})
export const CHILD_RESULT_SCHEMAS = [
  childViewSchema,
  z.strictObject({ sent: z.literal(true) }),
  z.strictObject({ state, reply: z.string().max(20_000).nullable().optional() }),
  z.strictObject({ stopped: z.literal(true) }),
  z.strictObject({ agents: z.array(childViewSchema).max(64) })
] as const

export const CHILD_ERROR_CODES = [
  'child_caller', 'not_your_child', 'invalid_state', 'unsupported', 'unsupported_agent', 'no_agent', 'capacity_exceeded'
] as const
export type ChildErrorCode = (typeof CHILD_ERROR_CODES)[number]
export const CHILD_ERROR_MESSAGES: Readonly<Record<ChildErrorCode, string>> = {
  child_caller: 'A summoned agent cannot summon or manage agents.',
  not_your_child: 'This chat summoned no agent with that id.',
  invalid_state: 'The summoning chat is not running.',
  unsupported: 'This chat cannot summon agents.',
  unsupported_agent: 'That agent cannot host a summoned agent: choose Skitarii or Antigravity.',
  no_agent: 'That agent is not signed in.',
  capacity_exceeded: 'This chat already has the most summoned agents it may run.'
}
