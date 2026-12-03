import { randomUUID } from 'node:crypto'
import { vi } from 'vitest'
import type * as AgentProcessModule from '../../agentChat/agentProcess'
import type { AgentProcess, AgentProcessExit } from '../../agentChat/agentProcess'

type ProcessSpec = Parameters<typeof AgentProcessModule.startAgentProcess>[0]

let nextPid = 60_000

/**
 * An OMP `--mode rpc-ui` GUI process played in this process: it answers the start's protocol handshake and each prompt
 * with an empty completed turn, and ends only when the desktop stops it or the test ends it. No program, network or
 * provider is involved; the launch spec (its environment carries the chat's grant and desktop pipe) is kept for the test.
 */
export class OfflineOmpProcess implements AgentProcess {
  readonly pid = (nextPid += 1)
  /** Every frame the desktop wrote, parsed. */
  readonly frames: Record<string, unknown>[] = []
  exited = false
  private readonly lines = new Set<(line: string) => void>()
  private readonly exits = new Set<(exit: AgentProcessExit) => void>()
  private readonly sessionId = randomUUID()
  private result: AgentProcessExit | undefined

  constructor(readonly spec: ProcessSpec) {
    queueMicrotask(() => this.emit({
      type: 'ready', protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1_048_576, maxReassembledFrameBytes: 67_108_864
    }))
  }

  write(line: string): boolean {
    if (this.exited) return false
    const frame = JSON.parse(line) as Record<string, unknown>
    this.frames.push(frame)
    queueMicrotask(() => this.answer(frame))
    return true
  }

  onLine(cb: (line: string) => void): () => void {
    this.lines.add(cb)
    return () => { this.lines.delete(cb) }
  }

  onStderr(): () => void {
    return () => undefined
  }

  onExit(cb: (exit: AgentProcessExit) => void): () => void {
    if (this.result) cb(this.result)
    else this.exits.add(cb)
    return () => { this.exits.delete(cb) }
  }

  stop(options: { force?: boolean } = {}): Promise<void> {
    this.exit(options.force ? null : 0)
    return Promise.resolve()
  }

  /** The program ends: 0 as a graceful exit, null as killed. */
  exit(code: number | null = 0): void {
    if (this.exited) return
    this.exited = true
    this.result = { code, signal: code === null ? 'SIGKILL' : null, stderr: '' }
    for (const cb of this.exits) cb(this.result)
  }

  /** Test-only: the program prints `frame` on its stdout, as OMP would (a thread's progress, an extension request). */
  send(frame: Record<string, unknown>): void {
    this.emit(frame)
  }

  private emit(frame: Record<string, unknown>): void {
    if (this.exited) return
    const line = JSON.stringify(frame)
    for (const cb of this.lines) cb(line)
  }

  private answer(frame: Record<string, unknown>): void {
    const { type, id } = frame
    if (typeof type !== 'string' || typeof id !== 'string') return
    if (type === 'get_state') {
      this.emit({ type: 'response', command: type, id, success: true, data: {
        model: null, thinkingLevel: 'off', isStreaming: false, isCompacting: false, steeringMode: 'all', followUpMode: 'all',
        sessionFile: null, sessionId: this.sessionId, sessionName: null, autoCompactionEnabled: false, messageCount: 0,
        pendingMessageCount: 0, todoPhases: []
      } })
      return
    }
    this.emit({ type: 'response', command: type, id, success: true })
    if (type === 'prompt' || type === 'follow_up') this.emit({ type: 'prompt_result', id, agentInvoked: true, status: 'completed' })
  }
}

/** The GUI processes the desktop started, in order. */
export class OfflineOmpHost {
  readonly spawns: OfflineOmpProcess[] = []

  readonly start = (spec: ProcessSpec): AgentProcess => {
    const child = new OfflineOmpProcess(spec)
    this.spawns.push(child)
    return child
  }

  last(): OfflineOmpProcess {
    const child = this.spawns.at(-1)
    if (child === undefined) throw new Error('No GUI process was started')
    return child
  }
}

/**
 * Replaces the GUI chats' process transport for the next bridge start (`bridgeFixture` re-imports its modules), so every
 * GUI chat runs as an `OfflineOmpProcess`. Returns the host and its undo.
 */
export function installOfflineOmpGui(): { host: OfflineOmpHost; restore: () => void } {
  const host = new OfflineOmpHost()
  vi.doMock('../../agentChat/agentProcess', async (original) => ({
    ...await original<typeof AgentProcessModule>(), startAgentProcess: host.start
  }))
  return { host, restore: () => { vi.doUnmock('../../agentChat/agentProcess') } }
}
