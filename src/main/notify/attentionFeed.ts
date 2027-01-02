/**
 * Watches the event log of every tracked folder and queues one `workflow` notice for each new event that needs the
 * person: a submitted sprint report, a failed run, a ticket out of attempts and a card ready for review. Each pass
 * looks at a folder's store read-only and opens its workspace only when such an event is new, so an idle folder never
 * starts a workspace owner. A store is first seen at its event head, so history is never replayed, and titles are read
 * from the workspace, never from an event's text.
 */
import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { enqueueNotice, noticeStore } from '../../core/notices'
import type { EventView } from '../../shared/domain/views'
import { projectStoreLayout } from '../desktop/projectStore'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { logger } from '../logger'
import { ATTENTION_KINDS, EXHAUSTED_REASON, probeEvents } from './eventProbe'

const POLL_MS = 5000
const PAGE = 200
/** How long an event whose title cannot be read holds its folder's cursor before it is skipped. */
const TITLE_RETRY_MS = 60_000

type FeedWorkspace = Pick<ProjectWorkspace, 'listEvents' | 'getEpic' | 'getKanbanCard'>

interface AttentionFeedOptions {
  folders: () => string[]
  workspace: (folder: string) => FeedWorkspace
  home: string
  now?: () => number
}

interface Attention {
  category: string
  key: string
  title: () => Promise<string>
  /** The card a review notice lands on; the other notices land by the event's epic. */
  cardId?: string
}

interface Found {
  event: EventView
  attention: Attention
}

interface Cursor {
  /** The database `seq` counts in. */
  dbFile: string
  seq: number
  /** The event whose title last failed to read, and when it first failed. */
  stuck?: { seq: number; since: number }
}

interface Feed extends Required<AttentionFeedOptions> {
  cursors: Map<string, Cursor>
  /** Folders whose last check failed, so a lasting failure is logged once. */
  failing: Set<string>
  stopped: boolean
  timer?: NodeJS.Timeout
}

/** What an event asks the person to look at, or null when it needs no notice. */
function attentionOf(workspace: FeedWorkspace, event: EventView): Attention | null {
  const { kind, runId, payload } = event
  const epicTitle = async (): Promise<string> => (await workspace.getEpic({ epicId: event.epicId! })).title
  if (kind === ATTENTION_KINDS.report) {
    return {
      category: 'checkpoint_ready',
      key: `checkpoint:${runId}:${String(payload['sprintId'])}:${String(payload['reportRevision'])}`,
      title: async () => `Checkpoint ready: ${await epicTitle()}`
    }
  }
  if (kind === ATTENTION_KINDS.runFailed) {
    return { category: 'run_failed', key: `run_failed:${runId}`, title: async () => `Run failed: ${await epicTitle()}` }
  }
  const exhausted = (ticket: string): Attention =>
    ({ category: 'retries_exhausted', key: `exhausted:${runId}:${ticket}`, title: async () => `${ticket} used all its attempts: ${await epicTitle()}` })
  if (kind === ATTENTION_KINDS.ticketExhausted) return exhausted(String(payload['key']))
  const reason = payload['reason']
  if (kind === ATTENTION_KINDS.runPaused && typeof reason === 'string' && reason.startsWith(EXHAUSTED_REASON)) {
    return exhausted(reason.slice(EXHAUSTED_REASON.length))
  }
  if (kind === ATTENTION_KINDS.card) {
    return {
      category: 'card_review',
      key: `card_review:${String(payload['attemptId'])}`,
      cardId: String(payload['cardId']),
      title: async () => {
        const card = await workspace.getKanbanCard({ cardId: String(payload['cardId']) })
        return `Ready for review: ${card.key} ${card.title}`
      }
    }
  }
  return null
}

/**
 * Queues the notice an event calls for. An unreadable title throws, so the next pass retries from this event; once it
 * has failed for `TITLE_RETRY_MS` (a deleted epic or card), the event is skipped so later ones still arrive.
 */
async function notice(feed: Feed, folder: string, cursor: Cursor, { event, attention }: Found): Promise<void> {
  let title: string
  try {
    title = await attention.title()
  } catch (error) {
    if (cursor.stuck?.seq !== event.seq) cursor.stuck = { seq: event.seq, since: feed.now() }
    if (feed.now() - cursor.stuck.since < TITLE_RETRY_MS) throw error
    logger.warn(`No notice for ${event.kind} in ${basename(folder)}: its title could not be read.`, error)
    return
  }
  if (feed.stopped) return
  const db = noticeStore(feed.home)
  try {
    enqueueNotice(db, {
      repo: folder, source: 'workflow', category: attention.category, key: attention.key, title, body: basename(folder),
      epicId: event.epicId, cardId: attention.cardId
    })
  } finally { db.close() }
}

/** Reads the events past the cursor through the workspace, page by page; the cursor moves only past handled events. */
async function drain(feed: Feed, folder: string, cursor: Cursor): Promise<void> {
  const client = feed.workspace(folder)
  let full = true
  while (full && !feed.stopped) {
    const page = await client.listEvents({ sinceSeq: cursor.seq, limit: PAGE })
    for (const event of page.events) {
      if (feed.stopped) return
      const attention = attentionOf(client, event)
      if (attention !== null) await notice(feed, folder, cursor, { event, attention })
      cursor.seq = event.seq
    }
    cursor.seq = page.cursor
    full = page.events.length === PAGE
  }
}

/**
 * One folder's check. `seen` holds the databases this pass already read: a Forge member and its source share one, and
 * its events queue once. A folder without a database, or sharing one already read, keeps no cursor, so it starts at
 * the head when it next has a database to itself.
 */
async function check(feed: Feed, folder: string, seen: Set<string>): Promise<void> {
  const { dbFile } = projectStoreLayout(folder, feed.home)
  if (seen.has(dbFile) || !existsSync(dbFile)) {
    feed.cursors.delete(folder)
    return
  }
  seen.add(dbFile)
  const cursor = feed.cursors.get(folder)
  const known = cursor?.dbFile === dbFile
  const { head, pending } = probeEvents(dbFile, known ? cursor.seq : Number.MAX_SAFE_INTEGER)
  // A first sight, another database, or one replaced by a shorter log: its history is not news.
  if (!known || head < cursor.seq) feed.cursors.set(folder, { dbFile, seq: head })
  else if (pending) await drain(feed, folder, cursor)
  else cursor.seq = head
}

/** A folder's failure is logged and skipped, so it never stops the others. */
async function checkIsolated(feed: Feed, folder: string, seen: Set<string>): Promise<void> {
  try {
    await check(feed, folder, seen)
    feed.failing.delete(folder)
  } catch (error) {
    if (!feed.stopped && !feed.failing.has(folder)) logger.warn(`Could not check ${basename(folder)} for notices.`, error)
    feed.failing.add(folder)
  }
}

/** One pass over the folders, one at a time; the next is scheduled only when it ends, so passes never overlap. */
async function pass(feed: Feed): Promise<void> {
  try {
    const seen = new Set<string>()
    for (const folder of feed.folders()) {
      if (feed.stopped) return
      await checkIsolated(feed, folder, seen)
    }
  } catch (error) {
    logger.warn('Could not list the folders to check for notices.', error)
  }
  if (!feed.stopped) feed.timer = setTimeout(() => void pass(feed), POLL_MS).unref()
}

/** Starts polling; the returned function stops it, and nothing is queued by a pass still in flight. */
export function startAttentionFeed(options: AttentionFeedOptions): () => void {
  const feed: Feed = { now: Date.now, ...options, cursors: new Map(), failing: new Set(), stopped: false }
  void pass(feed)
  return () => {
    feed.stopped = true
    clearTimeout(feed.timer)
  }
}
