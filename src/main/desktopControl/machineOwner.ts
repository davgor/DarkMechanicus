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

/** A probe silent for longer than this reads as held (fail closed): 6 missed 250 ms ticks, above the 1047 ms gap. */
export const PROBE_SILENCE_LIMIT_MS = 1500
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
export interface MachineHolder {
  owner: OwnerRecord | null
  note: string
}

export type AcquireResult = { ok: true; hook: EscHook } | { ok: false; reason: 'already-owned' }

export interface MachineOwner {
  /**
   * Starts the hook helper, which takes the mutex. Refused (`already-owned`) when another process holds it or this
   * instance already owns control; once owned, writes the owner record. `onKill` is the hook's kill decision.
   */
  acquire(owner: { folder: string; chatId: string }, onKill: (kill: EscKill) => void): Promise<AcquireResult>
  /** Deletes this instance's owner record, then stops the hook helper, which releases the mutex. */
  release(): Promise<void>
  /** The probe reads the mutex held, or it is not (yet) reporting: exited, or silent over the limit. */
  held(): boolean
  /** The holder's record and lock note while `held()`; null (and a stale record removed) while free. */
  holder(): Promise<MachineHolder | null>
  /** Every change of `held()`. Returns the unsubscribe. */
  onChange(listener: (held: boolean) => void): () => void
  /** Stops the probe. */
  dispose(): Promise<void>
}

interface MachineOwnerOptions {
  /** This instance's profile folder, recorded in the owner record. */
  userData: string
  /** Default `%LOCALAPPDATA%\DarkMechanicus\desktop-control`, per Windows user and outside every profile. */
  ownerDir?: string
  startProbe?: () => MutexProbe
  startHook?: (onKill: (kill: EscKill) => void) => Promise<EscHook>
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
  private readonly probe: MutexProbe
  private readonly startHook: (onKill: (kill: EscKill) => void) => Promise<EscHook>
  private readonly listeners = new Set<(held: boolean) => void>()
  private state: MutexState | null = null
  private silent = false
  private probeEnded = false
  private silenceTimer: NodeJS.Timeout | undefined
  private lastHeld = true
  private cleanedAtStartup = false
  /** The latest stale-record removal; an acquire waits for it, so it can never delete the record acquire writes. */
  private removal: Promise<void> = Promise.resolve()
  private hook: EscHook | null = null
  private acquiring = false

  constructor(private readonly options: MachineOwnerOptions) {
    const localAppData = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local')
    this.ownerFile = join(options.ownerDir ?? join(localAppData, 'DarkMechanicus', 'desktop-control'), 'owner.json')
    this.startHook = options.startHook ?? ((onKill) => startEscHook({ onKill }))
    this.probe = (options.startProbe ?? (() => startMutexProbe()))()
    this.probe.onState((state) => this.observe(state))
    this.probe.onExit(() => {
      this.probeEnded = true
      clearTimeout(this.silenceTimer)
      this.changed()
    })
    this.armSilence()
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
    clearTimeout(this.silenceTimer)
    this.listeners.clear()
    await this.probe.stop()
  }

  private observe(state: MutexState): void {
    this.state = state
    this.silent = false
    this.armSilence()
    if (state === 'free' && !this.cleanedAtStartup) {
      this.cleanedAtStartup = true
      void this.removeStale()
    }
    this.changed()
  }

  /** Silence counts from creation until the first line, and from each line after; "over" the limit, so limit + 1. */
  private armSilence(): void {
    clearTimeout(this.silenceTimer)
    this.silenceTimer = setTimeout(() => {
      this.silent = true
      this.changed()
    }, PROBE_SILENCE_LIMIT_MS + 1)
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
