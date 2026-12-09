import { readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writePrivateFile } from '../terminals/privateFile'
import { EscHookAlreadyOwnedError, startEscHook, type EscHook, type EscKill } from './escHook'
import { startMutexProbe, type MutexProbe, type MutexState } from './mutexProbe'

// One owner per desktop across every DM instance (D §4). The session's named mutex, held by the ESC hook helper, is
// the only source of truth for "locked"; this instance reads it through its mutex probe. The owner record
// (`owner.json`) only names the holder for the lock note: with the mutex free it is stale whatever it contains and is
// removed, and with the mutex held a missing or corrupt record still locks.

/** A probe silent for longer than this after a line reads as held (fail closed): 6 missed 250 ms ticks, above the 1047 ms gap. */
export const PROBE_SILENCE_LIMIT_MS = 1500
/**
 * How long a started probe may take to print its first line. Windows PowerShell compiles the probe's C# (`Add-Type`)
 * before the first tick, which takes seconds on a cold or loaded machine, so the silence limit would decide the first
 * check as failed while the probe is only starting. `held()` reads true until that line either way; past this limit the
 * first check is decided as failed (`firstReport`) and a call waiting on it is refused.
 */
export const PROBE_START_LIMIT_MS = 15_000
/** The first restart delay after the probe exits; it doubles with each exit in a row, up to `PROBE_RESTART_MAX_MS`. */
export const PROBE_RESTART_MS = 500
const PROBE_RESTART_MAX_MS = 30_000
/** Exits in a row, with no line between them, after which the probe is reported failing (logged, `probeFailing()`). */
export const PROBE_FAILING_AFTER = 3
/** The lock note when the mutex is held but no readable owner record names the holder. */
export const ANOTHER_WINDOW = 'another Dark Mechanicus window'

export interface OwnerRecord {
  pid: number
  processStartTime: string
  userData: string
  folder: string
  chatId: string
  since: string
}

/** Who holds control, for the lock note. */
interface MachineHolder {
  owner: OwnerRecord | null
  note: string
}

type AcquireResult = { ok: true; hook: EscHook } | { ok: false; reason: 'already-owned' }

export interface MachineOwner {
  /**
   * Starts the hook helper, which takes the mutex. Refused (`already-owned`) when another process holds it or this
   * instance already owns control; once owned, writes the owner record. `onKill` is the hook's kill decision.
   */
  acquire(owner: { folder: string; chatId: string }, onKill: (kill: EscKill) => void): Promise<AcquireResult>
  /** Deletes this instance's owner record, then stops the hook helper, which releases the mutex. */
  release(): Promise<void>
  /** The probe reads the mutex held, or it is not (yet) reporting: exited, restarting, or silent over the limit. */
  held(): boolean
  /** The probe has exited `PROBE_FAILING_AFTER` times in a row without a line: the lock check keeps failing (held stays true). */
  probeFailing(): boolean
  /**
   * Resolves once the probe's first check is decided: its first line, or the first failure (an exit, no line within
   * `PROBE_START_LIMIT_MS` of its start, dispose). Until then `held()` reads true only because nothing has been checked yet.
   */
  firstReport(): Promise<void>
  /** The holder's record and lock note while `held()`; null (and a stale record removed) while free. */
  holder(): Promise<MachineHolder | null>
  /** Every change of `held()`. Returns the unsubscribe. */
  onChange(listener: (held: boolean) => void): () => void
  /** Stops the probe and its restarts. Call `release()` first: dispose leaves a held hook running. */
  dispose(): Promise<void>
}

interface MachineOwnerOptions {
  /** This instance's profile folder, recorded in the owner record. */
  userData: string
  /** Default `%LOCALAPPDATA%\DarkMechanicus\desktop-control`, per Windows user and outside every profile. */
  ownerDir?: string
  startProbe?: () => MutexProbe
  startHook?: (onKill: (kill: EscKill) => void) => Promise<EscHook>
  /** Reports a probe that keeps failing, and its recovery. */
  log?: (message: string) => void
}

const RECORD_FIELDS: Record<keyof OwnerRecord, 'number' | 'string'> = {
  pid: 'number', processStartTime: 'string', userData: 'string', folder: 'string', chatId: 'string', since: 'string'
}

function recordOf(text: string): OwnerRecord | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const fields = value as Record<string, unknown>
  const record: Record<string, unknown> = {}
  for (const [field, kind] of Object.entries(RECORD_FIELDS)) {
    if (typeof fields[field] !== kind) return null
    record[field] = fields[field]
  }
  return record as unknown as OwnerRecord
}

class MachineOwnerState implements MachineOwner {
  private readonly ownerFile: string
  private probe: MutexProbe
  private readonly spawnProbe: () => MutexProbe
  private readonly startHook: (onKill: (kill: EscKill) => void) => Promise<EscHook>
  private readonly listeners = new Set<(held: boolean) => void>()
  private state: MutexState | null = null
  private silent = false
  private probeEnded = false
  private silenceTimer: NodeJS.Timeout | undefined
  private restartTimer: NodeJS.Timeout | undefined
  /** Probe exits since its last line; a line resets it. */
  private exitsInRow = 0
  private failing = false
  private disposed = false
  private lastHeld = true
  private cleanedAtStartup = false
  /** The latest stale-record removal; an acquire waits for it, so it can never delete the record acquire writes. */
  private removal: Promise<void> = Promise.resolve()
  private hook: EscHook | null = null
  private acquiring = false
  // The repository's ES library predates Promise.withResolvers.
  private reportFirst!: () => void
  private readonly firstReported = new Promise<void>((resolve) => { this.reportFirst = resolve })

  constructor(private readonly options: MachineOwnerOptions) {
    const localAppData = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local')
    this.ownerFile = join(options.ownerDir ?? join(localAppData, 'DarkMechanicus', 'desktop-control'), 'owner.json')
    this.startHook = options.startHook ?? ((onKill) => startEscHook({ onKill }))
    this.spawnProbe = options.startProbe ?? (() => startMutexProbe())
    this.probe = this.watchProbe(this.spawnProbe())
  }

  /** Follows one probe until it exits; a line it reports after its exit is ignored. */
  private watchProbe(probe: MutexProbe): MutexProbe {
    let exited = false
    let reported = false
    const started = Date.now()
    probe.onState((state) => {
      if (exited || this.disposed) return
      if (!reported) {
        reported = true
        const ms = Date.now() - started
        if (ms > PROBE_SILENCE_LIMIT_MS) this.options.log?.(`The desktop-control mutex probe took ${ms} ms to report its first check.`)
      }
      this.observe(state)
    })
    probe.onExit(() => {
      if (exited) return
      exited = true
      this.probeExited()
    })
    this.armSilence(PROBE_START_LIMIT_MS)
    return probe
  }

  /** Fail closed until a restarted probe reports again; restart with a doubling delay, and report one that keeps failing. */
  private probeExited(): void {
    this.probeEnded = true
    this.reportFirst()
    this.state = null
    clearTimeout(this.silenceTimer)
    this.changed()
    if (this.disposed) return
    this.exitsInRow += 1
    if (this.exitsInRow >= PROBE_FAILING_AFTER && !this.failing) {
      this.failing = true
      this.options.log?.(`The desktop-control mutex probe exited ${this.exitsInRow} times in a row; desktop control stays locked until it reports.`)
    }
    const delay = Math.min(PROBE_RESTART_MS * 2 ** (this.exitsInRow - 1), PROBE_RESTART_MAX_MS)
    this.restartTimer = setTimeout(() => this.restartProbe(), delay)
  }

  private restartProbe(): void {
    if (this.disposed) return
    this.probeEnded = false
    try {
      this.probe = this.watchProbe(this.spawnProbe())
    } catch (error: unknown) {
      this.options.log?.(`The desktop-control mutex probe could not start: ${error instanceof Error ? error.message : String(error)}`)
      this.probeExited()
    }
  }

  async acquire(owner: { folder: string; chatId: string }, onKill: (kill: EscKill) => void): Promise<AcquireResult> {
    if (this.hook || this.acquiring) return { ok: false, reason: 'already-owned' }
    this.acquiring = true
    try {
      await this.removal
      let hook: EscHook
      try {
        hook = await this.startHook(onKill)
      } catch (error: unknown) {
        if (error instanceof EscHookAlreadyOwnedError) return { ok: false, reason: 'already-owned' }
        throw error
      }
      this.hook = hook
      const record: OwnerRecord = {
        pid: process.pid,
        processStartTime: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        userData: this.options.userData,
        folder: owner.folder,
        chatId: owner.chatId,
        since: new Date().toISOString()
      }
      try {
        await writePrivateFile(this.ownerFile, `${JSON.stringify(record)}\n`, 0o600)
      } catch (error: unknown) {
        await this.release()
        throw error
      }
      return { ok: true, hook }
    } finally {
      this.acquiring = false
    }
  }

  async release(): Promise<void> {
    const hook = this.hook
    this.hook = null
    if (!hook) return
    // Only this instance's own record: after its helper died another instance may already own control and its record.
    const record = await this.readRecord()
    if (record && record.pid === process.pid && record.userData === this.options.userData) await rm(this.ownerFile, { force: true })
    await hook.stop()
  }

  held(): boolean {
    return this.probeEnded || this.silent || this.state !== 'free'
  }

  probeFailing(): boolean {
    return this.failing
  }

  firstReport(): Promise<void> {
    return this.firstReported
  }

  async holder(): Promise<MachineHolder | null> {
    if (!this.held()) {
      await this.removeStale()
      return null
    }
    const owner = await this.readRecord()
    return { owner, note: owner ? `chat ${owner.chatId} in ${owner.folder}` : ANOTHER_WINDOW }
  }

  onChange(listener: (held: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.reportFirst()
    clearTimeout(this.silenceTimer)
    clearTimeout(this.restartTimer)
    this.listeners.clear()
    await this.probe.stop()
  }

  private observe(state: MutexState): void {
    this.state = state
    this.reportFirst()
    this.silent = false
    this.exitsInRow = 0
    if (this.failing) {
      this.failing = false
      this.options.log?.('The desktop-control mutex probe reports again.')
    }
    this.armSilence(PROBE_SILENCE_LIMIT_MS)
    if (state === 'free' && !this.cleanedAtStartup) {
      this.cleanedAtStartup = true
      void this.removeStale()
    }
    this.changed()
  }

  /** Silence counts from a probe's start until its first line (`limitMs` the start limit), and from each line after; "over" the limit, so limit + 1. */
  private armSilence(limitMs: number): void {
    clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => {
      this.silent = true
      this.reportFirst()
      this.changed()
    }, limitMs + 1)
  }

  private changed(): void {
    const held = this.held()
    if (held === this.lastHeld) return
    this.lastHeld = held
    for (const listener of this.listeners) listener(held)
  }

  /** With the mutex free the record is stale whatever it contains; this instance's own record is kept while it owns. */
  private removeStale(): Promise<void> {
    if (this.hook || this.acquiring) return this.removal
    // A record that cannot be removed now (EBUSY while another reader has it open) only names a stale holder and never
    // locks; the next reader removes it.
    this.removal = rm(this.ownerFile, { force: true }).catch(() => {})
    return this.removal
  }

  private async readRecord(): Promise<OwnerRecord | null> {
    try {
      return recordOf(await readFile(this.ownerFile, 'utf8'))
    } catch {
      return null
    }
  }
}

/** Starts this instance's mutex probe; `held()` reads true until its first `free` line. */
export function createMachineOwner(options: MachineOwnerOptions): MachineOwner {
  return new MachineOwnerState(options)
}
