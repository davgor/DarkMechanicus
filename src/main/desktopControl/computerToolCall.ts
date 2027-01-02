import { z } from 'zod'
import { COMPUTER_OPERATION_SCHEMAS } from '../../shared/desktop/desktopActions'

/**
 * Whether agy's `rawInput` is exactly a call of one of the computer tools on `server`, with arguments that tool takes. agy
 * sends these three fields (docs/reports/antigravity-desktop-backend.md, K4); only the exact server name counts, since any
 * server the person configured may offer tools of the same names.
 */
export function isComputerToolCall(rawInput: unknown, server: string): boolean {
  const call = z.strictObject({ ServerName: z.literal(server), ToolName: z.string(), Arguments: z.unknown() }).safeParse(rawInput)
  if (!call.success) return false
  const operation = { op: call.data.ToolName, args: call.data.Arguments }
  return COMPUTER_OPERATION_SCHEMAS.some((schema) => schema.safeParse(operation).success)
}
