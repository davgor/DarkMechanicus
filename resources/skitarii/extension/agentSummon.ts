import { isAbsolute } from 'node:path'
import { DM_CLIENT_DESCRIPTOR_ENV, parseDmClientDescriptor, type DmCallResult, type DmClientDeps } from './dmClient'
import { parseWorldMailDescriptor } from './worldDmClient'
import { inertJson, mailSupport, type MailApi, type MailContext, type MailToolDefinition, type ToolResult, type TypeBuilder } from './messaging'
import { callControl, type ControlLimits } from './recoveryClient'

/** The longest wait the control pipe accepts, and what its own deadline adds to it (`shared/agents/childChatControl.ts`). */
const WAIT_MAX_SECONDS = 150
const WAIT_SLACK_MS = 10_000
/** A wait's reply carries up to 20,000 characters of the child's last message. */
const WAIT_RESPONSE_BYTES = 96 * 1024
const ID = '^[A-Za-z0-9_-]{1,128}$'

type Tool = Omit<MailToolDefinition, 'name'> & { name: string }
type Operation = 'summon_agent' | 'message_agent' | 'wait_agent' | 'stop_agent' | 'list_agents'
type Params = Record<string, unknown>

const record = (value: unknown): value is Params => typeof value === 'object' && value !== null && !Array.isArray(value)
const answer = (text: string, isError?: true): ToolResult => ({ content: [{ type: 'text', text }], ...(isError === undefined ? {} : { isError }) })

/** The agent's text for one answer: what the operation returned, or its code and message, never a stack. */
export function summonText(op: Operation, result: DmCallResult<unknown>): ToolResult {
  if (!result.ok) return answer(`${op} refused (${result.error.source === 'dm' ? 'dm' : 'client'}: ${result.error.code}): ${result.error.message}`, true)
  return answer(okText(op, result.data))
}

function okText(op: Operation, data: unknown): string {
  if (!record(data)) return inertJson(data)
  if (Array.isArray(data.agents)) {
    const rows = data.agents.filter(record).map(agentLine)
    return rows.length === 0 ? 'No summoned agents.' : rows.join('\n')
  }
  if (typeof data.chatId === 'string') return agentLine(data)
  if (op === 'wait_agent') return waitLine(data)
  return op === 'stop_agent' ? 'Stopped.' : op === 'message_agent' ? 'Sent.' : inertJson(data)
}

function agentLine(agent: Params): string {
  const { chatId, state, label, host } = agent
  return `child ${String(chatId)} state ${String(state)} host ${String(host)} label ${inertJson(label)}`
}

function waitLine(data: Params): string {
  const state = String(data.state)
  const reply = typeof data.reply === 'string' && data.reply !== '' ? `\nreply: ${inertJson(data.reply)}` : ''
  const again = state === 'running' ? '\nStill running: call wait_agent again.' : ''
  return `state ${state}${reply}${again}`
}

function limitsOf(op: Operation, params: Params): ControlLimits | undefined {
  if (op !== 'wait_agent') return undefined
  const seconds = typeof params.timeoutSeconds === 'number' ? params.timeoutSeconds : WAIT_MAX_SECONDS
  return { timeoutMs: seconds * 1000 + WAIT_SLACK_MS, responseBytes: WAIT_RESPONSE_BYTES }
}

interface Spec { op: Operation; label: string; description: string; parameters: unknown; pick: (params: Params) => Params }

function tool(deps: DmClientDeps, { op, label, description, parameters, pick }: Spec): Tool {
  return {
    name: op, label, description, parameters, approval: op === 'list_agents' ? 'read' : 'write', loadMode: 'essential',
    execute: async (_id, params, signal) => {
      const args = pick(record(params) ? params : {})
      const result = await callControl(deps, () => ({ op, args }), signal, limitsOf(op, args))
      return summonText(op, result)
    }
  }
}

const keep = (params: Params, keys: string[]): Params => Object.fromEntries(keys.filter((key) => params[key] !== undefined && params[key] !== null).map((key) => [key, params[key]]))

/** The five tools, over the launch's control address; `Optional` fields are left out when the agent gave none. */
export function summonTools(deps: DmClientDeps, type: TypeBuilder): Tool[] {
  const child = { child: type.String({ minLength: 1, maxLength: 128, pattern: ID, description: 'The child id summon_agent returned.' }) }
  const strict = { additionalProperties: false }
  const specs: Spec[] = [
    {
      op: 'summon_agent', label: 'Summon an agent',
      description: 'Start an agent on another host and give it a first prompt. host is `omp` (Skitarii) or `antigravity`. For a run worker, label should be `<Role>:<KEY> <purpose>`, for example `Acolyte:DM-12 build the parser`; a claimed ticket\'s packet, including its claim token, goes in prompt. Returns the child id and its state; read its reply with wait_agent. Summoned agents cannot summon.',
      parameters: type.Object({
        host: type.String({ pattern: '^(omp|antigravity)$', description: '`omp` or `antigravity`.' }),
        label: type.String({ minLength: 1, maxLength: 120, description: 'Short name shown in the agent tree.' }),
        prompt: type.String({ minLength: 1, maxLength: 8000, description: 'The first message the agent receives.' }),
        model: type.Optional(type.String({ minLength: 1, maxLength: 200, description: 'A model of that host; omit for its default.' })),
        effort: type.Optional(type.String({ pattern: '^(off|minimal|low|medium|high|xhigh|max)$', description: 'Thinking level; omit for the default.' }))
      }, strict),
      pick: (params) => keep(params, ['host', 'label', 'prompt', 'model', 'effort'])
    },
    {
      op: 'message_agent', label: 'Message a summoned agent',
      description: 'Send a follow-up message to an agent you summoned. It does not wait for the reply: use wait_agent.',
      parameters: type.Object({ ...child, text: type.String({ minLength: 1, maxLength: 8000 }) }, strict), pick: (params) => keep(params, ['child', 'text'])
    },
    {
      op: 'wait_agent', label: 'Wait for a summoned agent',
      description: `Wait up to timeoutSeconds (1 to ${WAIT_MAX_SECONDS}) for an agent you summoned to finish its turn. Returns its state and last reply; the state \`running\` after the timeout means it is not done: call wait_agent again.`,
      parameters: type.Object({ ...child, timeoutSeconds: type.Integer({ minimum: 1, maximum: WAIT_MAX_SECONDS }) }, strict), pick: (params) => keep(params, ['child', 'timeoutSeconds'])
    },
    { op: 'stop_agent', label: 'Stop a summoned agent', description: 'Stop an agent you summoned.', parameters: type.Object({ ...child }, strict), pick: (params) => keep(params, ['child']) },
    { op: 'list_agents', label: 'List summoned agents', description: 'List the agents you summoned, with their state.', parameters: type.Object({}, strict), pick: () => ({}) }
  ]
  return specs.map((spec) => tool(deps, spec))
}

async function summonAllowed(deps: DmClientDeps): Promise<boolean> {
  const path = deps.env[DM_CLIENT_DESCRIPTOR_ENV]
  if (path === undefined || !isAbsolute(path)) return false
  const text = await deps.readFile(path).catch(() => '')
  const world = parseWorldMailDescriptor(path, text)
  if (world !== null) return world.summon === true
  const parsed = parseDmClientDescriptor(path, text)
  return parsed.ok && parsed.value.summon === true && parsed.value.cultRole === undefined
}

/**
 * Registers the five tools once, in the chat's main agent, when its descriptor says it may summon: a summoned chat,
 * a cult member and every subagent get none.
 */
export function attachAgentSummon(pi: MailApi, deps: DmClientDeps): void {
  const support = mailSupport(pi)
  if (!support.ok) return
  let done = false
  pi.on('session_start', async (_event, ctx: MailContext) => {
    if (done || ctx.agent?.kind !== 'main') return
    done = true
    if (!(await summonAllowed(deps))) return
    for (const definition of summonTools(deps, support.type)) pi.registerTool?.(definition as unknown as MailToolDefinition)
  })
}
