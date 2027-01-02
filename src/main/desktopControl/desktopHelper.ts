/**
 * The desktop helper process (`desktopHelper.cs`): what sees the screen and sends mouse and keyboard input for an
 * Antigravity chat that holds desktop control. Main starts one each time control is turned on, and ends it by
 * terminating the process itself, which stops its input within milliseconds (docs/reports/antigravity-desktop-backend.md,
 * K5). It obeys every request: who may act is decided before one is made (`desktopActions.ts`).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { NamingControlError } from '../../shared/agents/chatNaming'
import { assemblyFrame, assemblyHost } from '../agentChat/assemblyHost'

// Compiled at build time from desktopHelper.cs (scripts/desktopHelperAssembly.mjs); empty in a build made off Windows.
declare const __DM_DESKTOP_HELPER_ASSEMBLY__: string

const READY_TIMEOUT_MS = 30_000

/** A rectangle or a point in physical pixels of the virtual screen, whose origin may be negative. */
export interface ScreenRect { x: number; y: number; width: number; height: number }
interface InFront { window: { title: string; process: string } | null }

/** A physical mouse button, whatever the person has set it up to do. */
export type HeldButton = 'left' | 'right'

/** Each command's arguments and the data of its reply. */
interface HelperCalls {
  screenshot: {
    args: { area: 'window' | 'desktop'; maxEdge: number; maxBytes: number }
    /** `png` is base64; `screen` is what the image shows. */
    data: InFront & { png: string; width: number; height: number; screen: ScreenRect }
  }
  tree: { args: { maxElements: number; maxMs: number }; data: InFront & { elements: (ScreenRect & { name: string; type: string })[]; truncated: boolean } }
  click: { args: { x: number; y: number; button: 'left' | 'right' | 'middle'; count: number }; data: InFront }
  type: { args: { text: string }; data: InFront }
  /** Windows virtual-key codes, held down in order and released in reverse. */
  key: { args: { codes: number[] }; data: InFront }
  scroll: { args: { x: number; y: number; dx: number; dy: number }; data: InFront }
  drag: { args: { x: number; y: number; toX: number; toY: number }; data: InFront }
  /** Lets go of a button that a helper terminated in the middle of a drag left pressed; nothing when it is already up. */
  release: { args: { button: HeldButton }; data: Record<string, never> }
}

export interface DesktopHelper {
  readonly pid: number
  /** Resolves once it takes requests; rejects, leaving no process, when it cannot start. */
  readonly ready: Promise<void>
  /** Sends one command; rejects with a `NamingControlError`, `computer_off` once the process has ended. */
  request<C extends keyof HelperCalls>(cmd: C, args: HelperCalls[C]['args']): Promise<HelperCalls[C]['data']>
  /** Tells `listener` once when the process ends, however it ended; the returned function stops that. */
  onExit(listener: () => void): () => void
  /**
   * Ends the process at once, in the middle of an action too. Resolves once it has exited and can send no more input,
   * with the mouse button a drag had pressed and not released: it stays pressed until another process releases it.
   */
  terminate(): Promise<HeldButton | null>
}

interface Pending { resolve(data: unknown): void; reject(error: Error): void }
type HelperMessage = { ready: true } | { held: HeldButton | null } | HelperReply
type HelperReply = { id: number; ok: true; data: unknown } | { id: number; ok: false; code: 'no_window' | 'desktop_blocked' | 'computer_failed' }

class HelperProcess implements DesktopHelper {
  readonly pid: number
  readonly ready: Promise<void>
  private readonly pending = new Map<number, Pending>()
  private readonly listeners = new Set<() => void>()
  private readonly exited: Promise<HeldButton | null>
  private held: HeldButton | null = null
  private ended = false
  private nextId = 1

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    this.pid = child.pid ?? 0
    let stderr = ''
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-500) })
    child.stdin.on('error', () => { /* The process is gone; its exit says so. */ })
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`The desktop helper was not ready within ${READY_TIMEOUT_MS} ms`))
        void this.terminate()
      }, READY_TIMEOUT_MS)
      const settled = (): void => clearTimeout(timer)
      createInterface({ input: child.stdout }).on('line', (line) => {
        let message: HelperMessage
        // Terminated in the middle of a reply: its exit answers the request.
        try { message = JSON.parse(line) as typeof message } catch { return }
        if ('ready' in message) { settled(); resolve() } else if ('held' in message) this.held = message.held
        else this.settle(message)
      })
      child.once('error', (error) => { settled(); reject(error) })
      // `close` follows the exit once stderr is read, so a failed start says why.
      child.once('close', (code) => { settled(); reject(new Error(`The desktop helper ended before it was ready (exit ${code}): ${stderr.trim()}`)) })
    })
    // A start that failed is told through `onExit` too, so nobody has to await it.
    this.ready.catch(() => undefined)
    this.exited = new Promise((resolve) => {
      child.once('exit', () => this.end())
      // `close` follows once all it wrote is read: only then is it known whether it held a button.
      child.once('close', () => resolve(this.held))
      child.once('error', () => { if (child.pid === undefined) { this.end(); resolve(null) } })
    })
  }

  request<C extends keyof HelperCalls>(cmd: C, args: HelperCalls[C]['args']): Promise<HelperCalls[C]['data']> {
    if (this.ended) return Promise.reject(new NamingControlError('computer_off'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject })
      this.child.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`)
    })
  }

  onExit(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  terminate(): Promise<HeldButton | null> {
    this.ended = true
    this.child.kill('SIGKILL')
    return this.exited
  }

  private settle(reply: HelperReply): void {
    const pending = this.pending.get(reply.id)
    this.pending.delete(reply.id)
    if (reply.ok) pending?.resolve(reply.data)
    else pending?.reject(new NamingControlError(reply.code))
  }

  private end(): void {
    this.ended = true
    for (const { reject } of this.pending.values()) reject(new NamingControlError('computer_off'))
    this.pending.clear()
    for (const listener of this.listeners) listener()
  }
}

function spawnHost(): ChildProcessWithoutNullStreams {
  const { file, args } = assemblyHost('DmDesktopHelper', 'desktop helper')
  return spawn(file, args, { stdio: 'pipe', windowsHide: true })
}

/**
 * Starts the helper, which takes requests once it is `ready`; it can be terminated before that. Windows only:
 * `spawnHelper` is a test's stand-in for its PowerShell host.
 */
export function startDesktopHelper(spawnHelper: () => ChildProcessWithoutNullStreams = spawnHost): DesktopHelper {
  const child = spawnHelper()
  const helper = new HelperProcess(child)
  child.stdin.write(assemblyFrame(__DM_DESKTOP_HELPER_ASSEMBLY__))
  return helper
}
