/**
 * Notices a hosted chat waiting on the person. The Skitarii extension's `openHumanWait` writes
 * `human-questions/active-waits/<wait id>` holding its own pid; the chat that hosts that process gets one
 * `agent_question` notice. The pid is the chat's process, or a child of it when a launcher shim starts the agent (a
 * Windows `.exe` shim, a wrapper script), so an unmatched pid is followed up its parents, reading the process table
 * once for that marker. A pid of no hosted chat gets a generic notice on the folder its question names (the `questions`
 * row with the wait's id, looked for once more on the next scan), else one that names no folder.
 *
 * This is the only source of a wait's notice. The first valid read of a marker is enough: its removal afterwards
 * cancels nothing. A marker written and removed between the folder watch's event and its read is missed.
 *
 * It only reads: nothing here sends input, answers a prompt or removes a marker. Telegram is always skipped: the
 * contact that writes a marker sends the question itself there (`ask_human`), and a marker alone, which an
 * `ask_human` refusal also leaves briefly, authorizes no external message.
 */
import { execFile } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, watch, type FSWatcher } from 'node:fs'
import { join, win32 } from 'node:path'
import { enqueueNotice, noticeStore } from '../../core/notices'
import type { ChatRecord } from '../../shared/agents/chat'
import { chatName } from '../agentChat/agentChatWiring'
import type { ChatRef } from '../agents/chatStore'
import { logger } from '../logger'

/** A rescan covers a change the folder watch missed, and a marker read before its pid was written. */
const POLL_MS = 5000
/** How far up the parents of a marker's pid a hosting chat is looked for. */
const MAX_DEPTH = 8
const UNKNOWN_TITLE = 'An agent is waiting for you'

export interface WaitWatcherDeps {
  /** The Dark Mechanicus home the extension writes its markers under. */
  home: string
  /** The running processes of the hosted chats, terminal and GUI. */
  processes(): readonly { chat: ChatRef; pid: number }[]
  /** The chat's stored record, for its title; null when it is gone. */
  chat(ref: ChatRef): ChatRecord | null
  /** Each process's parent pid; the system's process table by default. */
  parents?(): Promise<ReadonlyMap<number, number>>
}

function readProcessTable(): Promise<string> {
  const windows = process.platform === 'win32'
  const file = windows ? win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/ps'
  const args = windows
    ? ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }']
    : ['-A', '-o', 'pid=,ppid=']
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

async function processParents(): Promise<ReadonlyMap<number, number>> {
  const table = await readProcessTable()
  return new Map(Array.from(table.matchAll(/(\d+)[ \t]+(\d+)/g), ([, pid, parent]) => [Number(pid), Number(parent)]))
}

async function hostingChat(deps: WaitWatcherDeps, pid: number): Promise<ChatRef | null> {
  const hosted = new Map(deps.processes().map(running => [running.pid, running.chat]))
  const direct = hosted.get(pid)
  if (direct !== undefined || hosted.size === 0) return direct ?? null
  const parents = await (deps.parents ?? processParents)()
  let current = parents.get(pid)
  for (let depth = 0; current !== undefined && depth < MAX_DEPTH; depth++) {
    const chat = hosted.get(current)
    if (chat !== undefined) return chat
    current = parents.get(current)
  }
  return null
}

/** The folder of the question that `ask_human` queued under the wait's id; null when there is none yet. */
function questionFolder(home: string, id: string): string | null {
  const db = noticeStore(home)
  try {
    return db.get<{ repo: string }>('SELECT repo FROM questions WHERE id=?', id)?.repo ?? null
  } finally { db.close() }
}

/** One notice per wait id, whatever rescans and restarts read its marker again. */
function noticeWait(deps: WaitWatcherDeps, id: string, ref: ChatRef | null): void {
  const key = `wait:${id}`
  const repo = ref === null ? questionFolder(deps.home, id) : ref.folder
  const title = ref === null ? UNKNOWN_TITLE : `${chatName(deps.chat(ref))} is waiting for you`
  const db = noticeStore(deps.home)
  try {
    db.tx(() => {
      if (db.get("SELECT 1 FROM notices WHERE source='workflow' AND key=?", key)) return
      enqueueNotice(db, {
        repo: repo ?? '', source: 'workflow', category: 'agent_question', key, title, body: '', chatId: ref?.id, telegram: 'skipped'
      })
    })
  } finally { db.close() }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The pid a marker holds, from one read; null for one still empty, revoked, or left by a process that has ended. */
function waitingPid(file: string): number | null {
  try {
    const pid = Number(readFileSync(file, 'utf8'))
    return Number.isSafeInteger(pid) && pid > 0 && alive(pid) ? pid : null
  } catch {
    return null
  }
}

class WaitWatcher {
  private readonly directory: string
  /** Markers noticed or being noticed, forgotten once their file is gone. */
  private readonly taken = new Set<string>()
  /** Waits of no hosted chat and with no question yet, noticed on the next poll whether or not the marker remains. */
  private readonly deferred = new Set<string>()
  private stopped = false
  private failing = false

  constructor(private readonly deps: WaitWatcherDeps) {
    this.directory = join(deps.home, 'human-questions', 'active-waits')
  }

  start(): () => void {
    let watcher: FSWatcher | undefined
    try {
      mkdirSync(this.directory, { recursive: true, mode: 0o700 })
      watcher = watch(this.directory, { persistent: false }, () => this.scan())
      // The periodic scan carries on without the watch.
      watcher.on('error', () => watcher?.close())
    } catch (error) {
      this.fail(error)
    }
    this.scan()
    const timer = setInterval(() => this.poll(), POLL_MS)
    timer.unref()
    return () => {
      this.stopped = true
      clearInterval(timer)
      watcher?.close()
    }
  }

  private scan(): void {
    if (this.stopped) return
    try {
      const ids = new Set(readdirSync(this.directory))
      for (const id of this.taken) if (!ids.has(id) && !this.deferred.has(id)) this.taken.delete(id)
      for (const id of ids) {
        const pid = this.taken.has(id) ? null : waitingPid(join(this.directory, id))
        if (pid !== null) void this.take(id, pid)
      }
    } catch (error) {
      this.fail(error)
    }
  }

  /** The periodic scan: first the waits deferred to it, then whatever the folder watch missed. */
  private poll(): void {
    for (const id of this.deferred) this.attempt(id, () => noticeWait(this.deps, id, null))
    this.deferred.clear()
    this.scan()
  }

  private async take(id: string, pid: number): Promise<void> {
    this.taken.add(id)
    const ref = await hostingChat(this.deps, pid).catch((error: unknown) => {
      // Without the process table the wait is still news; it only loses its chat.
      this.fail(error)
      return null
    })
    if (this.stopped) return
    this.attempt(id, () => {
      if (ref === null && questionFolder(this.deps.home, id) === null) this.deferred.add(id)
      else noticeWait(this.deps, id, ref)
    })
  }

  /** A wait whose notice could not be stored is taken again while its marker remains. */
  private attempt(id: string, notice: () => void): void {
    try {
      notice()
    } catch (error) {
      this.taken.delete(id)
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    if (!this.failing) logger.warn('Could not check for waiting agents.', error)
    this.failing = true
  }
}

/** Watches the wait markers; the returned function stops it, and nothing is queued afterwards. */
export function startWaitWatcher(deps: WaitWatcherDeps): () => void {
  return new WaitWatcher(deps).start()
}
