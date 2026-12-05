import { DomainError } from '../../core/errors'
import { NamingControlError, namingErrorCodeSchema, namingOperationSchema, type NamingErrorCode, type NamingOperation } from '../../shared/agents/chatNaming'
import { CHILD_OPERATION_NAMES, isChildOperation } from '../../shared/agents/childChatControl'
import type { NamingDispatcher } from '../naming/controlPipe'
import type { ChatStore } from './chatStore'
import type { ChildChats } from './childChats'

interface ChildControlDeps {
  store: Pick<ChatStore, 'getChat'>
  /** The child-chat service, once the session manager exists. */
  chats: () => ChildChats | null
}

/** A service refusal as the wire code that names it; any other failure is internal and never carries its text. */
function wireError(error: unknown): NamingControlError {
  if (error instanceof NamingControlError) return error
  const parsed = error instanceof DomainError ? namingErrorCodeSchema.safeParse(error.code) : null
  return new NamingControlError(parsed?.success === true ? parsed.data as NamingErrorCode : 'internal_error')
}

type ChildOperation = Extract<NamingOperation, { op: (typeof CHILD_OPERATION_NAMES)[number] }>
type Parent = { folder: string | null; id: string }

/** The operation's effect, run once the caller is known to be a parent; `owned` refuses a child that is not the caller's. */
function run(chats: ChildChats, parent: Parent, operation: ChildOperation): Promise<unknown> | unknown {
  const owned = (child: string): { parent: Parent; child: string } => {
    if (!chats.list(parent).some((view) => view.chatId === child)) throw new NamingControlError('not_your_child')
    return { parent, child }
  }
  switch (operation.op) {
    case 'summon_agent': return chats.summon({ parent, ...operation.args })
    case 'message_agent': return chats.message({ ...owned(operation.args.child), text: operation.args.text }).then(() => ({ sent: true }))
    case 'wait_agent': return chats.wait({ ...owned(operation.args.child), timeoutSeconds: operation.args.timeoutSeconds })
    case 'stop_agent': return chats.stop(owned(operation.args.child)).then(() => ({ stopped: true }))
    case 'list_agents': return { agents: chats.list(parent) }
  }
}

/**
 * Child-chat operations of the control pipe. The parent is always the caller's own chat, taken from its live grant:
 * a request names no parent. A summoned chat has no authority here, and `message`, `wait` and `stop` take only a
 * child this caller summoned.
 */
export function createChildChatDispatcher(deps: ChildControlDeps): NamingDispatcher {
  return async (input, context) => {
    const parsed = namingOperationSchema.safeParse(input)
    if (!parsed.success || !isChildOperation(parsed.data.op)) throw new NamingControlError('invalid_request')
    const chats = deps.chats()
    if (chats === null) throw new NamingControlError('operation_unavailable')
    const parent = { folder: context.binding.folder, id: context.binding.chatId }
    const caller = deps.store.getChat(parent)
    if (caller === null) throw new NamingControlError('not_found')
    if (caller.parentChatId !== undefined) throw new NamingControlError('child_caller')
    try {
      await context.verifyActive?.()
      return await run(chats, parent, parsed.data as ChildOperation)
    } catch (error) { throw wireError(error) }
  }
}
