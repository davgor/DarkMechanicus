import { z } from 'zod'
import { COMPUTER_OPERATION_SCHEMAS } from '../../shared/desktop/desktopActions'

/** An MCP call as agy names it in a permission request's `rawInput` (docs/reports/antigravity-desktop-backend.md, K4). */
const mcpCallSchema = z.strictObject({ ServerName: z.literal('darkmechanicus'), ToolName: z.string(), Arguments: z.unknown() })

/** Whether agy's `rawInput` is exactly a call of one of the chat bridge's computer tools, with arguments that tool takes. */
export function isComputerToolCall(rawInput: unknown): boolean {
  const call = mcpCallSchema.safeParse(rawInput)
  if (!call.success) return false
  const operation = { op: call.data.ToolName, args: call.data.Arguments }
  return COMPUTER_OPERATION_SCHEMAS.some((schema) => schema.safeParse(operation).success)
}
