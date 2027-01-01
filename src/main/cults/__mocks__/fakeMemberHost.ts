/**
 * The cult member host (`cultMemberHost.ts`) with no processes, for the cult rig: a start issues the member's grant
 * through the real chat grants (bound to the launch's generation, stored on the chat record), writes its rules, and runs
 * a fake member with a pid, a generation and the command line the GUI host launches (OMP rpc-ui, or `agy acp` for an
 * Antigravity chat). It records every start, graceful end, kill, resume and control action main applied (an Antigravity
 * member's: `shutdown` ends it gracefully, as `CultMemberHost.applyControl` does); a test ends a member with `exit`.
 * Not shipped.
 */
import { DomainError } from '../../../core/errors'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { CultAgent } from '../../../shared/cults/cult'
import type { ChatGrants } from '../../agents/chatGrants'
import { mailboxChat } from '../../agents/chatMailboxOperations'
import type { ChatStore } from '../../agents/chatStore'
import type { FakeClock } from '../../terminals/__mocks__/terminalSessionsRig'
import { ompFilePaths } from '../../terminals/ompSession'
import type { CultControlRequest } from '../cultControl'
import type { CultMemberHost, CultMemberLaunch } from '../cultMemberHost'
import { writeCultRules } from '../cultRules'

/** How often a running member renews its grants, as the GUI host does. */
const GRANT_RENEW_MS = 60 * 60_000

/** One launch of a member: what it started with and what was done to it. */
export interface FakeMember {
  chatId: string
  pid: number
  generation: string
  /** The launch: the OMP rpc-ui command line (`agentChatLaunch.ts`), its working folder and its grant's environment. */
  spec: { args: string[]; cwd: string; env: Record<string, string> }
  /** The first prompt, role and rules it started with. */
  start: Parameters<CultMemberHost['start']>[1]
  grantIds: string[]
  /** How many graceful ends and kills it was given while it ran. */
  ended: number
  kills: number
  exited: boolean
  /** A member that ignores a graceful end runs on until it is killed. */
  deaf: boolean
  exit(result?: { exitCode: number; signal: number | null }): void
}

interface FakeMemberHostDeps {
  userData: string
  store: Pick<ChatStore, 'getChat' | 'updateChat'>
  grants: Pick<ChatGrants, 'issueChatCli' | 'bindChatGrant' | 'revokeChatGrant' | 'renewChatGrant'>
  clock: Pick<FakeClock, 'repeat'>
  /** Every grant revocation and renewal, by grant id, in order. */
  revoked: string[]
  renewed: string[]
}

type Live = FakeMember & { stopRenewal: () => void }

export class FakeMemberHost implements CultMemberHost {
  /** Every launch, in order; a chat started again has one per launch. */
  readonly members: FakeMember[] = []
  /** Every chat id each call was asked for, running or not. */
  readonly starts: string[] = []
  readonly ended: string[] = []
  readonly killed: string[] = []
  readonly resumed: string[] = []
  /** Every control action main applied to an Antigravity member, in order. */
  readonly applied: { chatId: string; action: CultControlRequest['action'] }[] = []
  /** The host each started chat runs on. */
  private readonly agents = new Map<string, CultAgent>()
  /** Runs right after each start, as the program starting; a test plays a CLI that exits at once with it. */
  onStart: (member: FakeMember) => void = () => {}
  private failure: string | null = null
  private held: Promise<void> | null = null
  private readonly live = new Map<string, Live>()
  private readonly exits = new Set<(chatId: string) => void>()
  private readonly launches = new Set<(chatId: string) => void>()

  constructor(private readonly deps: FakeMemberHostDeps) {}

  /** Makes the next start fail with `message`, as a process that cannot spawn. */
  failNextStart(message: string): void {
    this.failure = message
  }

  /** Holds the next start before it launches, as a start that hangs, until the returned release is called. */
  holdNextStart(): () => void {
    let release: () => void = () => {}
    // The lib target predates `Promise.withResolvers`.
    this.held = new Promise<void>((resolve) => {
      release = resolve
    })
    return release
  }

  /** The member's latest launch. */
  memberOf(chatId: string): FakeMember {
    const member = [...this.members].reverse().find((candidate) => candidate.chatId === chatId)
    if (member === undefined) throw new Error(`No member was started for ${chatId}.`)
    return member
  }

  /** Ends the member's running launch as its process exiting would, telling every exit listener. */
  exit(chatId: string, code = 0): void {
    const live = this.live.get(chatId)
    if (live === undefined) return
    live.exit({ exitCode: code, signal: null })
  }

  async start(chat: ChatRecord, input: Parameters<CultMemberHost['start']>[1]): Promise<CultMemberLaunch> {
    if (chat.cultRunId === undefined || chat.cultRole !== input.cultRole) {
      throw new DomainError('invalid_input', `The chat is not a ${input.cultRole} of a cult run.`)
    }
    this.starts.push(chat.id)
    const agent: CultAgent = chat.agent === 'antigravity' ? 'antigravity' : 'omp'
    this.agents.set(chat.id, agent)
    await writeCultRules(this.deps.userData, chat.id, input.rules, agent)
    const held = this.held
    this.held = null
    if (held !== null) await held
    if (this.failure !== null) {
      const message = this.failure
      this.failure = null
      return { state: 'failed', message }
    }
    const member = await this.launch(chat, input)
    for (const listener of this.launches) listener(chat.id)
    this.onStart(member)
    return { state: 'running', pid: member.pid }
  }

  async endGracefully(chatId: string): Promise<void> {
    this.ended.push(chatId)
    const live = this.live.get(chatId)
    if (live === undefined) return
    live.ended += 1
    if (!live.deaf) live.exit({ exitCode: 0, signal: null })
  }

  async kill(chatId: string): Promise<void> {
    this.killed.push(chatId)
    const live = this.live.get(chatId)
    if (live === undefined) return
    live.kills += 1
    live.exit({ exitCode: 137, signal: 9 })
  }

  /** As the real host: an Antigravity member's action is applied by main (recorded; `shutdown` ends it gracefully). */
  async applyControl(chatId: string, request: CultControlRequest): Promise<boolean> {
    if (this.agents.get(chatId) !== 'antigravity') return false
    if (!this.live.has(chatId)) return true
    this.applied.push({ chatId, action: request.action })
    if (request.action === 'shutdown') await this.endGracefully(chatId)
    return true
  }

  agentOf(chatId: string): CultAgent {
    return this.agents.get(chatId) ?? 'omp'
  }

  isBusy(): boolean {
    return false
  }

  async resume(chatId: string): Promise<boolean> {
    this.resumed.push(chatId)
    return this.live.has(chatId)
  }

  onExit(listener: (chatId: string) => void): () => void {
    this.exits.add(listener)
    return () => this.exits.delete(listener)
  }

  onLaunch(listener: (chatId: string) => void): () => void {
    this.launches.add(listener)
    return () => this.launches.delete(listener)
  }

  isRunning(chatId: string): boolean {
    return this.live.has(chatId)
  }

  generationOf(chatId: string): string | null {
    return this.live.get(chatId)?.generation ?? null
  }

  pidOf(chatId: string): number | null {
    return this.live.get(chatId)?.pid ?? null
  }

  attachGrant(chatId: string, grantId: string): boolean {
    const live = this.live.get(chatId)
    if (live === undefined) return false
    if (!live.grantIds.includes(grantId)) live.grantIds.push(grantId)
    return true
  }

  detachGrant(chatId: string, grantId: string): boolean {
    const live = this.live.get(chatId)
    const index = live?.grantIds.indexOf(grantId) ?? -1
    if (index < 0) return false
    live!.grantIds.splice(index, 1)
    return true
  }

  /** Every member still running ends, as at quit. */
  dispose(): void {
    // A Map's iteration skips what `exit` deletes and goes on with the rest.
    for (const chatId of this.live.keys()) this.exit(chatId)
  }

  /** Issues and binds the member's grant as the GUI host does (`agentChatSessions.ts` `issue`, `bind`), then runs it. */
  private async launch(chat: ChatRecord, input: FakeMember['start']): Promise<Live> {
    const folder = chat.folder!
    const grant = {
      role: chat.role, allowSave: chat.allowSave, label: `${chat.agent === 'antigravity' ? 'Antigravity' : 'Skitarii'} · ${chat.title}`.slice(0, 120), cultMember: true,
      ...(chat.cultRole === 'magos' ? { runSave: false } : {})
    }
    const issued = await this.deps.grants.issueChatCli(folder, grant, { ...mailboxChat(chat), kind: this.agentOf(chat.id) })
    const index = this.members.length + 1
    const generation = `generation-${index}`
    await this.deps.grants.bindChatGrant(issued.grantId, { folder, chatId: chat.id, generation })
    this.deps.store.updateChat(chat, { grantIds: [issued.grantId], ...(issued.endpointId === null ? {} : { endpointId: issued.endpointId }) })
    const args = this.agentOf(chat.id) === 'antigravity' ? ['acp'] : ['--mode', 'rpc-ui', '--cwd', folder, '--session-dir', ompFilePaths(this.deps.userData, chat.id).sessionDir,
      ...(chat.model === null ? [] : ['--model', chat.model])]
    const live: Live = {
      chatId: chat.id, pid: 40_000 + index, generation, spec: { args, cwd: folder, env: issued.cli.env }, start: input,
      grantIds: [issued.grantId], ended: 0, kills: 0, exited: false, deaf: false,
      stopRenewal: this.deps.clock.repeat(() => this.renew(live), GRANT_RENEW_MS),
      exit: () => this.exited(live)
    }
    this.members.push(live)
    this.live.set(chat.id, live)
    return live
  }

  private renew(live: Live): void {
    for (const grantId of live.grantIds) {
      this.deps.renewed.push(grantId)
      void this.deps.grants.renewChatGrant(grantId)
    }
  }

  /** The process ended: its grants are revoked, and every exit listener is told once. */
  private exited(live: Live): void {
    if (live.exited) return
    live.exited = true
    live.stopRenewal()
    if (this.live.get(live.chatId) === live) this.live.delete(live.chatId)
    for (const grantId of live.grantIds.splice(0)) {
      this.deps.revoked.push(grantId)
      void this.deps.grants.revokeChatGrant(grantId)
    }
    for (const listener of this.exits) listener(live.chatId)
  }
}
