/**
 * The Skitarii OMP extension: the mascot banner, the drill working indicator, the Mechanicus working messages and the
 * Skitarii title, the chat's private `dm` client (`dmClient.ts`), Skitarii mail's tools and inbox watcher and the
 * `dm_call` tool for every other Dark Mechanicus command (`messaging.ts`), the cult control watcher (`cultControl.ts`) and a cult member's status writer (`cultStatus.ts`). The app loads it for its own OMP chats only, per launch, with `-e <this file>`
 * (`terminalLaunchSpec.ts`); it is never installed into the person's OMP folder. OMP runs it with its bundled Bun, which
 * reads the TypeScript and the JSON import directly. The logic is in `skitarii.ts`, `dmClient.ts` and `messaging.ts`;
 * this file only wires OMP's events.
 */
import frames from '../mascot/frames.json'
import { attachProjectStandards } from './projectStandards'
import { createDmClient, DM_CLIENT_DESCRIPTOR_ENV, nodeDmClientDeps, type DmClient, type DmClientDeps } from './dmClient'
import { cultRoleOf } from './cultTools'
import { cultWakeGate } from './cultWake'
import { attachMessaging, type CultMembership, type MailApi, type MailContext, type MailToolDefinition } from './messaging'
import { worldMailClients } from './worldDmClient'
import { attachWorldMessaging } from './worldMessaging'
import { Skitarii, type MascotFrames, type SkitariiUi, type Timers } from './skitarii'
import { attachHumanWait } from './humanWait'
import { attachCultControl } from './cultControl'
import { attachCultStatus, cultStatusWriter } from './cultStatus'
import { ARTIS_IMAGE_TOOLS, attachArtisImageTools, type ArtisToolDefinition } from './artisTools'

/** The slice of OMP's `ExtensionAPI` this extension uses (`packages/coding-agent/src/extensibility/extensions/types.ts`). */
export interface OmpContext extends MailContext {
  ui: SkitariiUi & MailContext['ui']
  hasUI: boolean
  cwd: string
  agent?: { kind?: string; name?: string }
  /** OMP's read-only session manager; `getEntries()` is the entries loaded so far (`session-manager.ts`). */
  sessionManager?: NonNullable<MailContext['sessionManager']> & { getEntries: () => readonly { type?: string; message?: { role?: string } }[] }
}

type Handler = (event: unknown, ctx: OmpContext) => unknown

export interface OmpApi extends MailApi {
  registerTool?: (tool: MailToolDefinition | ArtisToolDefinition) => void
  on: (event: string, handler: Handler) => void
  getActiveTools?: () => string[]
  setActiveTools: (names: string[]) => Promise<void>
  /** OMP's package exports; `settings` is the scope its setting handles read. */
  pi?: { settings?: unknown }
}

const PROCESS_TIMERS: Timers = { setInterval, clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>) }

/** A setting handle from OMP's registry (`@oh-my-pi/pi-coding-agent/config/registry`, `lookup`). */
interface SettingHandle {
  get: (scope: unknown) => unknown
}

type Lookup = (id: string) => SettingHandle | undefined

async function ompLookup(): Promise<Lookup | null> {
  try {
    const registry = await import('@oh-my-pi/pi-coding-agent/config/registry')
    return registry.lookup
  } catch {
    return null
  }
}

/**
 * Current OMP exposes `tui.motion`; both reduced and none hold the mascot still.
 * Older OMP used `display.shimmer: disabled`, which remains a static opt-out too.
 */
export function reducedMotion(pi: OmpApi, lookup: Lookup | null): boolean {
  try {
    const motion = lookup?.('tui.motion')?.get(pi.pi?.settings)
    return motion === 'reduced' || motion === 'none' || lookup?.('display.shimmer')?.get(pi.pi?.settings) === 'disabled'
  } catch {
    return false
  }
}

/**
 * Whether the session already holds conversation. OMP's `session_start` event carries no reason, but a resumed session
 * is loaded before it fires, so a user or assistant message among the entries (OMP's own test,
 * `hasConversationalHistory`) means resumed. Unreadable counts as new, so the banner shows as it always did.
 */
function isResumed(ctx: OmpContext): boolean {
  try {
    return ctx.sessionManager?.getEntries().some((entry) => {
      if (entry === null || typeof entry !== 'object' || !('type' in entry) || entry.type !== 'message' || !('message' in entry)) return false
      const message = entry.message
      return message !== null && typeof message === 'object' && 'role' in message && (message.role === 'user' || message.role === 'assistant')
    }) === true
  } catch {
    return false
  }
}

interface ProviderMessage {
  role?: string
  content?: string | { type?: string }[]
}

/** Anthropic resumes from the latest compaction block, including any tool calls that follow it. */
function resumeFromCompaction(event: unknown): unknown {
  const { payload } = event as { payload?: { messages?: ProviderMessage[] } }
  if (!Array.isArray(payload?.messages)) return
  const messages = payload.messages
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    const index = message.content.map(block => block?.type).lastIndexOf('compaction')
    if (index < 0) continue
    if (i === 0 && index === 0) return
    return { ...payload, messages: [{ ...message, content: message.content.slice(index) }, ...messages.slice(i + 1)] }
  }
}

function isSummonedArtis(ctx: OmpContext): boolean {
  return ctx.agent?.kind === 'sub' && ctx.agent.name === 'skitarii-artis'
}

/** Registers the extension's handlers; `lookup` and `timers` are OMP's and the process's own unless a test gives them. */
export function attach(pi: OmpApi, lookup: Lookup | null, timers: Timers = PROCESS_TIMERS, confirmStudio?: () => Promise<boolean>): Skitarii {
  const artisTools = ['read', 'write']
  let studio = false
  let imageToolsRegistered = false
  const reviewerFor = (ctx: OmpContext) => isSummonedArtis(ctx) ? 'magos' : ctx.agent?.kind === 'main' && studio ? 'person' : undefined
  // OMP frontmatter restricts built-ins, not inherited extension/MCP tools. Do not expose
  // the parent's DM dispatcher or a tool that can execute commands with the parent's grant.
  pi.on('tool_call', (event, ctx) => {
    if (!isSummonedArtis(ctx)) return
    const { toolName } = event as { toolName: string }
    if (!artisTools.includes(toolName) && !(imageToolsRegistered && ARTIS_IMAGE_TOOLS.some(name => name === toolName))) {
      return { block: true, reason: 'Summoned Artis must return questions to the Magos.' }
    }
  })
  const skitarii = new Skitarii(frames as MascotFrames, { timers, reducedMotion: reducedMotion(pi, lookup) })
  const withUi = (run: (ctx: OmpContext) => void): Handler => (_event, ctx) => {
    if (ctx.hasUI) run(ctx)
  }
  pi.on('before_provider_request', resumeFromCompaction)
  pi.on('session_start', (_event, ctx) => {
    if (isSummonedArtis(ctx)) {
      imageToolsRegistered ||= attachArtisImageTools(pi, reviewerFor)
      return pi.setActiveTools(imageToolsRegistered ? [...artisTools, ...ARTIS_IMAGE_TOOLS] : artisTools)
    }
    if (ctx.hasUI) skitarii.start(ctx.ui, ctx.cwd, isResumed(ctx))
    if (ctx.agent?.kind !== 'main' || !confirmStudio || !pi.getActiveTools) return
    return confirmStudio().then(async (confirmed) => {
      studio = confirmed
      if (!studio) return
      imageToolsRegistered ||= attachArtisImageTools(pi, reviewerFor)
      if (imageToolsRegistered) await pi.setActiveTools([...new Set([...pi.getActiveTools!(), ...ARTIS_IMAGE_TOOLS])])
    })
  })
  pi.on('agent_start', withUi((ctx) => skitarii.workStarted(ctx.ui)))
  pi.on('turn_start', withUi((ctx) => skitarii.turnStarted(ctx.ui)))
  pi.on('tool_execution_start', withUi((ctx) => skitarii.toolStarted(ctx.ui)))
  pi.on('agent_end', withUi((ctx) => skitarii.workEnded(ctx.ui)))
  pi.on('session_shutdown', () => skitarii.shutdown())
  return skitarii
}

/** Registers the mail client: the session's end kills whatever `dm` child it still runs. Returns the client for the tools. */
export function attachDmClient(pi: OmpApi, client: DmClient): DmClient {
  pi.on('session_shutdown', () => {
    void client.cancelAll()
  })
  return client
}

/** A cult member's role and standing-wake gate, from its client descriptor; undefined for any other chat. */
export async function cultMembership(deps: Pick<DmClientDeps, 'env' | 'readFile'>): Promise<CultMembership | undefined> {
  const role = await cultRoleOf(deps.env, deps.readFile)
  const gate = cultWakeGate({ ...deps.env }, deps.readFile)
  return role === undefined || gate === null ? undefined : { role, gate }
}

function studioConfirmation(deps: DmClientDeps, client: DmClient) {
  if (!deps.env[DM_CLIENT_DESCRIPTOR_ENV] || !deps.env.DM_SESSION_TOKEN) return undefined
  // The desktop's live grant, not the model, prompt or chat label, identifies a top-level studio.
  return async () => {
    const result = await client.run('get_capabilities', {}, undefined, { lifetimeMs: 5_000 })
    return result.ok && (result.data as { role?: unknown } | null)?.role === 'artist'
  }
}

export default async function skitariiExtension(pi: OmpApi): Promise<void> {
  const deps = nodeDmClientDeps()
  const client = createDmClient(deps)
  attach(pi, await ompLookup(), PROCESS_TIMERS, studioConfirmation(deps, client))
  const world = await worldMailClients(deps)
  const cult = world === null ? await cultMembership(deps) : undefined
  // The watcher stops before the client cancels its children, so a cancelled poll is dropped, not shown as a failure.
  if (world === null) attachMessaging(pi, client, PROCESS_TIMERS, cult)
  else attachWorldMessaging(pi, world, PROCESS_TIMERS)
  const home = process.env.DARKMECHANICUS_HOME
  attachHumanWait(pi, world === null ? { home, client } : { home, projects: world.projects })
  if (world === null && process.env[DM_CLIENT_DESCRIPTOR_ENV] && process.env.DM_SESSION_TOKEN) attachProjectStandards(pi, client)
  if (world === null) attachCultControl(pi, PROCESS_TIMERS, process.env)
  const status = cult === undefined ? null : cultStatusWriter(process.env)
  if (status !== null) attachCultStatus(pi, status)
  attachDmClient(pi, client)
}
