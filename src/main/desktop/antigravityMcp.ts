/**
 * The global `darkmechanicus` entry of Antigravity's own MCP configuration (`docs/reports/antigravity-integration.md`,
 * P8): the agy terminal has no flag for MCP servers, but it starts every global server with the environment it inherited,
 * and the chat bridge takes its identity (descriptor path and grant) only from that environment. One static entry
 * therefore serves every Dark Mechanicus chat, and any other agy session finds no descriptor and offers no tools.
 *
 * Only agy's own commands change the configuration, never a hand-written file and never a workspace file:
 * `agy mcp add -e ELECTRON_RUN_AS_NODE=1 darkmechanicus -- <runtime> <bridge script>`, `agy mcp list`, `agy mcp remove
 * darkmechanicus`, each run without a shell on the connected agent's own executable. Changing the file takes one native
 * confirmation (Cancel by default); declining is remembered, so a terminal start asks once.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { MCP_SERVER_NAME } from '../../core/version'
import { planCliLaunch, type AgentProbeDeps, type ProcessOutcome, type ProcessRunner } from './agentProbe'

/** How long one agy command may take. */
const COMMAND_TIMEOUT_MS = 15_000
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g')

/** What the entry is: the entry point of the bridge, as `mcpConfig.ts` chooses the runtime of the MCP server. */
export interface BridgeCommand {
  command: string
  args: readonly string[]
}

/** `registered`: the entry runs this app's bridge; `stale`: it names another command; `absent`: there is none. */
export type McpEntryState = 'registered' | 'stale' | 'absent'

export interface AntigravityMcpView {
  state: McpEntryState
  /** The person declined the terminal's registration; it is not asked again. */
  declined: boolean
}

export interface AntigravityMcpDeps {
  /** The connected Antigravity agent's executable; null when none is connected. */
  agyPath(): string | null
  probe: Pick<AgentProbeDeps, 'platform' | 'inspect' | 'comspec'>
  run: ProcessRunner
  bridge(): BridgeCommand
  /** The file agy changes, as the confirmation names it. */
  configFile: string
  /** The one native confirmation: true only for a click on the first button. */
  confirm(detail: string): Promise<boolean>
  consent: { declined(): boolean; setDeclined(value: boolean): void }
  onError(error: unknown): void
}

export interface AntigravityMcp {
  status(): Promise<AntigravityMcpView>
  /** Whether the entry is registered and current, as the launches decide their tools; an unreadable list says no. */
  registered(): Promise<boolean>
  /** Confirms with the person and registers; a Cancel changes nothing. */
  register(): Promise<AntigravityMcpView>
  unregister(): Promise<AntigravityMcpView>
  /**
   * The terminal start's rule: true when the entry is registered or the person confirms it now; false when they declined
   * (now or before) or the entry cannot be made, in which case the terminal keeps the `dm` CLI instructions.
   */
  ensureForTerminal(): Promise<boolean>
}

/** The native confirmation's text: the file agy will change and what the entry does. */
export function registrationDetail(configFile: string, bridge: BridgeCommand): string {
  return [
    `Dark Mechanicus will run agy's own command "agy mcp add" to add one global MCP server named "${MCP_SERVER_NAME}" to ${configFile}.`,
    `The entry starts ${[bridge.command, ...bridge.args].join(' ')} and gives chats in the agy terminal the dm_call, mail, wait and recovery tools.`,
    'It holds no secret: a chat\'s grant reaches it only through that chat\'s environment, and in any other agy session it offers no tools.',
    'No file in any repository is created or changed. Remove undoes it under Agents.'
  ].join('\n\n')
}

function failure(what: string, outcome: ProcessOutcome): Error {
  if (outcome.kind === 'timed_out') return new Error(`${what} did not finish in time.`)
  if (outcome.kind === 'spawn_failed') return new Error(`${what} did not start${outcome.code === null ? '' : ` (${outcome.code})`}.`)
  const first = outcome.output.replace(ANSI_ESCAPE, '').split(/\r?\n/).map(line => line.trim()).find(line => line !== '')
  return new Error(`${what} failed (exit code ${outcome.exitCode})${first === undefined ? '' : `: ${first.slice(0, 200)}`}`)
}

/** The lines of `agy mcp list` that belong to the entry: its own line and the indented lines after it. */
function entryBlock(output: string): string | null {
  const lines = output.replace(ANSI_ESCAPE, '').split(/\r?\n/)
  const start = lines.findIndex(line => new RegExp(`^[\\s*•-]*${MCP_SERVER_NAME}(?![\\w-])`).test(line))
  if (start < 0) return null
  const block = [lines[start]!]
  for (const line of lines.slice(start + 1)) {
    if (!/^\s+\S/.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

function names(block: string, bridge: BridgeCommand, windows: boolean): boolean {
  // A listing may escape backslashes as JSON does, and Windows paths read without case.
  const text = block.replaceAll('\\\\', '\\')
  const fold = (value: string): string => (windows ? value.toLowerCase() : value)
  return [bridge.command, ...bridge.args].every(part => fold(text).includes(fold(part)))
}

class Registration implements AntigravityMcp {
  #pending: Promise<unknown> | undefined

  constructor(private readonly deps: AntigravityMcpDeps) {}

  /** One agy command at a time: two callers never interleave a list, an add and a remove. */
  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = (this.#pending ?? Promise.resolve()).catch(() => undefined).then(task)
    this.#pending = run
    return run
  }

  async #agy(args: readonly string[], what: string): Promise<string> {
    const path = this.deps.agyPath()
    if (path === null) throw new Error('Antigravity is not connected.')
    const plan = planCliLaunch(path, args, this.deps.probe)
    if ('ok' in plan) throw new Error(`${what} could not run: ${plan.reason}`)
    const outcome = await this.deps.run(plan.launch, COMMAND_TIMEOUT_MS)
    if (outcome.kind !== 'exited' || outcome.exitCode !== 0) throw failure(what, outcome)
    return outcome.output
  }

  async #state(): Promise<McpEntryState> {
    const block = entryBlock(await this.#agy(['mcp', 'list'], 'agy mcp list'))
    if (block === null) return 'absent'
    return names(block, this.deps.bridge(), this.deps.probe.platform === 'win32') ? 'registered' : 'stale'
  }

  async #view(): Promise<AntigravityMcpView> {
    return { state: await this.#state(), declined: this.deps.consent.declined() }
  }

  status(): Promise<AntigravityMcpView> { return this.#serial(() => this.#view()) }

  async registered(): Promise<boolean> {
    try { return (await this.status()).state === 'registered' } catch (error) { this.deps.onError(error); return false }
  }

  /** Adds or replaces the entry (agy's `mcp add` updates a name it has); nothing runs when it is already current. */
  async #add(): Promise<void> {
    if (await this.#state() === 'registered') return
    const { command, args } = this.deps.bridge()
    await this.#agy(['mcp', 'add', '-e', 'ELECTRON_RUN_AS_NODE=1', MCP_SERVER_NAME, '--', command, ...args], 'agy mcp add')
  }

  register(): Promise<AntigravityMcpView> {
    return this.#serial(async () => {
      const state = await this.#state()
      if (state !== 'registered' && await this.deps.confirm(registrationDetail(this.deps.configFile, this.deps.bridge()))) {
        await this.#add()
        this.deps.consent.setDeclined(false)
      }
      return this.#view()
    })
  }

  unregister(): Promise<AntigravityMcpView> {
    return this.#serial(async () => {
      if (await this.#state() !== 'absent') await this.#agy(['mcp', 'remove', MCP_SERVER_NAME], 'agy mcp remove')
      return this.#view()
    })
  }

  ensureForTerminal(): Promise<boolean> {
    return this.#serial(async () => {
      try {
        if (await this.#state() === 'registered') return true
        if (this.deps.consent.declined()) return false
        if (!await this.deps.confirm(registrationDetail(this.deps.configFile, this.deps.bridge()))) {
          this.deps.consent.setDeclined(true)
          return false
        }
        await this.#add()
        return true
      } catch (error) {
        this.deps.onError(error)
        return false
      }
    })
  }
}

export function createAntigravityMcp(deps: AntigravityMcpDeps): AntigravityMcp {
  return new Registration(deps)
}

/** The remembered decline, in a small file of the app's own data. */
export function fileConsent(file: string): AntigravityMcpDeps['consent'] {
  return {
    declined: () => {
      try {
        const stored: unknown = JSON.parse(readFileSync(file, 'utf8'))
        return typeof stored === 'object' && stored !== null && 'declined' in stored && stored.declined === true
      } catch { return false }
    },
    setDeclined: value => writeFileSync(file, `${JSON.stringify({ declined: value })}\n`, { mode: 0o600 })
  }
}
