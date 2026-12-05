/**
 * The per-chat session manifest `dm usage` reads when it is given no session file (`DM_HOST_SESSIONS` names it). Main
 * writes it in the chat's own agent folder: where the chat's own host session is, and where the host session of each
 * child chat it summoned is. It holds only paths, hosts, chat ids and labels: never a token, never transcript content.
 */
import { z } from 'zod'
import { chatIdSchema } from './chat'

/** The environment variable that names the manifest in a chat's launch environment. */
export const HOST_SESSIONS_ENV = 'DM_HOST_SESSIONS'
/** The manifest's file name, in the chat's agent folder. */
export const HOST_SESSIONS_FILE = 'host-sessions.json'

const hostSchema = z.enum(['omp', 'antigravity'])
const pathSchema = z.string().min(1).max(4096)

const selfSchema = z.strictObject({ host: hostSchema, sessionFile: pathSchema })
/** A child whose session id is not known yet has no file. */
const childSchema = z.strictObject({ chatId: chatIdSchema, host: hostSchema, sessionFile: pathSchema.nullable(), label: z.string().max(120) })

const manifestSchema = z.strictObject({ version: z.literal(1), self: selfSchema.nullable(), children: z.array(childSchema).max(64) })

export type HostSessions = z.infer<typeof manifestSchema>
export type HostSessionsChild = z.infer<typeof childSchema>

/** The manifest in `text`, or null when it is not a version 1 manifest. */
export function parseHostSessions(text: string): HostSessions | null {
  try {
    const parsed = manifestSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
