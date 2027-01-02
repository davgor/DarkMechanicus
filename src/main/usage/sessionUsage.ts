/**
 * Records a Claude Code or OMP chat's usage in the app's usage ledger from the session files its CLI writes: one row
 * per model request, subagents included, whichever surface (GUI or terminal) the chat ran in.
 *
 * The work is in two steps. `readSessionSamples` reads and parses one session and answers plain data, so it can run on
 * another thread; `createSessionUsage` finds the chat's files, names the ticket each sample worked for and records it.
 * A row is stored once and never updated, so only a request that can no longer change is read (`finalOnly`), and a
 * session can be collected again at any time: its key keeps each request to one row.
 */
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { textProblem } from '../../core/space/ledger'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentView } from '../../shared/desktop/api'
import { type UsageRecordInput, usageFieldsOf } from '../../shared/usage/usage'
import { scratchFolderPath } from '../agents/scratchFolder'
import { claudeSessionFiles } from '../terminals/claudeSession'
import { ompFilePaths } from '../terminals/ompSession'
import type { UsageLedger } from './usageLedger'
import { readSessionSamples, type SessionHost, type SessionRead, type SessionSample } from './sessionSamples'

interface SessionUsageOptions {
  ledger: Pick<UsageLedger, 'record'>
  userData: string
  /** The environment the chats' CLIs are started with (main's own). */
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  agentKind: (chat: ChatRecord) => AgentView['kind']
  /** The ticket key of an attempt, read in the chat's folder; null when it cannot be told. */
  ticketKeyOfAttempt: (folder: string, attemptId: string) => Promise<string | null>
  now: () => number
  log: { warn: (line: string) => void }
  /** Reads one session. Default: `readSessionSamples`, in this thread. */
  read?: (session: SessionRead) => SessionSample[] | Promise<SessionSample[]>
  /** True once nothing more may be recorded (the app is quitting); the next collect finds the rest again. */
  stopped?: () => boolean
}

interface CollectResult {
  /** Rows this collect stored. */
  recorded: number
  /** Finished requests it did not store: recorded by an earlier collect, or refused by the ledger. */
  skipped: number
}

interface SessionUsage {
  /** Records the chat's finished requests that are not in the ledger yet. Collects of one chat run one after another. */
  collect: (chat: ChatRecord) => Promise<CollectResult>
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return []
  }
}

/** Every main session file of an OMP chat, in its session folder and in those a fresh start moved aside (`writeOmpFiles`). */
function ompMainFiles(userData: string, chatId: string): string[] {
  const { sessionDir } = ompFilePaths(userData, chatId)
  const root = dirname(sessionDir)
  const current = basename(sessionDir)
  return namesIn(root)
    .filter((name) => name === current || name.startsWith(`${current}.old-`))
    .flatMap((folder) => namesIn(join(root, folder)).filter((name) => name.toLowerCase().endsWith('.jsonl')).map((name) => join(root, folder, name)))
}

function mainFiles(options: SessionUsageOptions, host: SessionHost, chat: ChatRecord): string[] {
  if (host === 'omp') return ompMainFiles(options.userData, chat.id)
  if (chat.sessionId === null) return []
  const folder = chat.folder ?? scratchFolderPath(options.userData, chat.id)
  return claudeSessionFiles({ env: options.env, platform: options.platform, folder, sessionId: chat.sessionId })
}

/**
 * The request's identity in the ledger. A subagent's name is free text: one that makes the key unfit to store (it reads
 * like a credential, or is too long) is replaced by its hash, so its usage still counts.
 */
function dedupeKeyOf({ host, sessionId, thread, key }: SessionSample): string {
  const named = `${host}:${sessionId}:${thread}:${key}`
  if (textProblem(named) === null) return named
  return `${host}:${sessionId}:${createHash('sha256').update(thread).digest('hex').slice(0, 16)}:${key}`
}

function rowOf(chat: ChatRecord, sample: SessionSample, ticketKeys: ReadonlyMap<string, string>): UsageRecordInput {
  return {
    ...usageFieldsOf(sample.breakdown),
    at: new Date(sample.at).toISOString(),
    folder: chat.folder,
    chatId: chat.id,
    epicId: chat.epicId ?? null,
    runId: chat.runId ?? null,
    attemptId: sample.attemptId,
    ticketKey: sample.attemptId === null ? null : (ticketKeys.get(sample.attemptId) ?? null),
    cardId: chat.cardId ?? null,
    host: sample.host,
    source: 'session_file',
    model: sample.model,
    billing: 'unknown',
    dedupeKey: dedupeKeyOf(sample)
  }
}

/** An error's code only: its message can hold a path or a text of the session. */
function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown error'
}

/** The chat's session files, and why there are none (null when there are). */
function locate(options: SessionUsageOptions, host: SessionHost, chat: ChatRecord): { files: string[]; problem: string | null } {
  try {
    const files = mainFiles(options, host, chat)
    return { files, problem: files.length === 0 ? 'no session file' : null }
  } catch (error) {
    return { files: [], problem: codeOf(error) }
  }
}

/** The chat's finished requests, and why some could not be read (null when all were). */
async function samplesOf(options: SessionUsageOptions, host: SessionHost, chat: ChatRecord): Promise<{ samples: SessionSample[]; problem: string | null }> {
  const { now, read = readSessionSamples } = options
  const located = locate(options, host, chat)
  const sessions: SessionSample[][] = []
  let { problem } = located
  for (const file of located.files) {
    try {
      sessions.push(await read({ host, file, asOf: now() }))
    } catch (error) {
      problem = codeOf(error)
    }
  }
  return { samples: sessions.flat(), problem }
}

/** Adds the ticket keys of the samples' attempts to `known`. One that is not found is asked for again at the next collect. */
async function resolveTicketKeys(options: SessionUsageOptions, known: Map<string, string>, folder: string | null, samples: readonly SessionSample[]): Promise<void> {
  if (folder === null) return
  for (const attemptId of new Set(samples.map((sample) => sample.attemptId))) {
    if (attemptId === null || known.has(attemptId)) continue
    try {
      const ticketKey = await options.ticketKeyOfAttempt(folder, attemptId)
      if (ticketKey !== null) known.set(attemptId, ticketKey)
    } catch {
      // The row keeps its attempt id, which names the ticket; its key is only a convenience.
    }
  }
}

/** Rows recorded between two yields to the event loop: about 13 ms of ledger work each on a typical machine. */
const RECORD_BATCH = 100

/** Records every sample, yielding to the event loop between batches so one long chat does not hold the main thread; one the ledger refuses does not stop the rest. */
async function recordAll({ ledger, log, stopped }: SessionUsageOptions, ticketKeys: ReadonlyMap<string, string>, chat: ChatRecord, samples: readonly SessionSample[]): Promise<CollectResult> {
  let recorded = 0
  let refused = 0
  let refusal = ''
  for (const [index, sample] of samples.entries()) {
    if (index > 0 && index % RECORD_BATCH === 0) await new Promise(resolve => setImmediate(resolve))
    if (stopped?.()) break
    try {
      if (ledger.record(rowOf(chat, sample, ticketKeys)).recorded) recorded += 1
    } catch (error) {
      refused += 1
      refusal = codeOf(error)
    }
  }
  if (refused > 0) log.warn(`The usage ledger refused ${refused} of ${samples.length} requests of chat ${chat.id} (${refusal}).`)
  return { recorded, skipped: samples.length - recorded }
}

export function createSessionUsage(options: SessionUsageOptions): SessionUsage {
  const chains = new Map<string, Promise<unknown>>()
  const ticketKeys = new Map<string, string>()
  /** The chats whose missing or unreadable files were logged, until all their files read again. */
  const reported = new Set<string>()

  function report(chat: ChatRecord, problem: string | null): void {
    if (problem === null) {
      reported.delete(chat.id)
    } else if (!reported.has(chat.id)) {
      reported.add(chat.id)
      options.log.warn(`Usage of chat ${chat.id} could not be read from its session files (${problem}).`)
    }
  }

  async function collectNow(chat: ChatRecord): Promise<CollectResult> {
    const kind = options.agentKind(chat)
    // A collect can run after the chat moved from Skitarii to Antigravity: the requests OMP finished before the move are still in its files.
    const host = kind === 'antigravity' && chat.hostSessions?.omp !== undefined ? 'omp' : kind
    if (host !== 'claude' && host !== 'omp') return { recorded: 0, skipped: 0 }
    const { samples, problem } = await samplesOf(options, host, chat)
    report(chat, problem)
    await resolveTicketKeys(options, ticketKeys, chat.folder, samples)
    return await recordAll(options, ticketKeys, chat, samples)
  }

  return {
    collect(chat) {
      const next = (chains.get(chat.id) ?? Promise.resolve()).catch(() => undefined).then(() => collectNow(chat))
      chains.set(chat.id, next)
      return next.finally(() => {
        if (chains.get(chat.id) === next) chains.delete(chat.id)
      })
    }
  }
}
