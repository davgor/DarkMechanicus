/**
 * Watches the event log of every tracked folder and queues one `workflow` notice for each new event that needs the
 * person: a submitted sprint report, a failed run, a ticket out of attempts and a card ready for review. A folder's
 * cursor starts at its event head, so history is never replayed, and titles are read from the workspace, never from an
 * event's text.
 */
import { basename } from 'node:path'
import { enqueueNotice, noticeStore } from '../../core/notices'
import type { EventView } from '../../shared/domain/views'
import type { ProjectWorkspace } from '../desktop/workspaceClient'
import { logger } from '../logger'

const POLL_MS = 5000
const PAGE = 200
/** How long an event whose title cannot be read holds its folder's cursor before it is skipped. */
const TITLE_RETRY_MS = 60_000
const EXHAUSTED = 'ticket_failed:'

type FeedWorkspace = Pick<ProjectWorkspace, 'getEventHead' | 'listEvents' | 'getEpic' | 'getKanbanCard'>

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
}

interface Cursor {
  seq: number
  /** The event whose title last failed to read, and when it first failed. */
  stuck?: { seq: number; since: number }
}

/** What an event asks the person to look at, or null when it needs no notice. */
function attentionOf(workspace: FeedWorkspace, event: EventView): Attention | null {
  const { kind, runId, payload } = event
  const epicTitle = async (): Promise<string> => (await workspace.getEpic({ epicId: event.epicId! })).title
  if (kind === 'report.submitted') {
    return {
      category: 'checkpoint_ready',
      key: `checkpoint:${runId}:${String(payload['sprintId'])}:${String(payload['reportRevision'])}`,
      title: async () => `Checkpoint ready: ${await epicTitle()}`
    }
  }
  if (kind === 'run.failed') {
    return { category: 'run_failed', key: `run_failed:${runId}`, title: async () => `Run failed: ${await epicTitle()}` }
  }
  const reason = payload['reason']
  if (kind === 'run.paused' && typeof reason === 'string' && reason.startsWith(EXHAUSTED)) {
    const ticket = reason.slice(EXHAUSTED.length)
    return { category: 'retries_exhausted', key: `exhausted:${runId}:${ticket}`, title: async () => `${ticket} used all its attempts: ${await epicTitle()}` }
  }
  if (kind === 'kanban.submitted') {
    return {
      category: 'card_review',
      key: `card_review:${String(payload['attemptId'])}`,
      title: async () => {
        const card = await workspace.getKanbanCard({ cardId: String(payload['cardId']) })
        return `Ready for review: ${card.key} ${card.title}`
      }
    }
  }
  return null
}

/** Starts polling; the returned function stops it, and nothing is read or queued by a poll still in flight. */
export function startAttentionFeed({ folders, workspace, home, now = Date.now }: AttentionFeedOptions): () => void {
  const cursors = new Map<string, Cursor>()
  /** Folders whose last poll failed, so a lasting failure is logged once. */
  const failing = new Set<string>()
  let stopped = false
  let timer: NodeJS.Timeout | undefined

  function queue(folder: string, attention: Attention, title: string): void {
    const db = noticeStore(home)
    try {
      enqueueNotice(db, { repo: folder, source: 'workflow', category: attention.category, key: attention.key, title, body: basename(folder) })
    } finally { db.close() }
  }

  /**
   * Queues the notice an event calls for. An unreadable title throws, so the next poll retries from this event; once
   * it has failed for `TITLE_RETRY_MS` (a deleted epic or card), the event is skipped so later ones still arrive.
   */
  async function notice(folder: string, client: FeedWorkspace, cursor: Cursor, event: EventView): Promise<void> {
    const attention = attentionOf(client, event)
    if (attention === null) return
    let title: string
    try {
      title = await attention.title()
    } catch (error) {
      if (cursor.stuck?.seq !== event.seq) cursor.stuck = { seq: event.seq, since: now() }
      if (now() - cursor.stuck.since < TITLE_RETRY_MS) throw error
      logger.warn(`No notice for ${event.kind} in ${basename(folder)}: its title could not be read.`, error)
      return
    }
    if (!stopped) queue(folder, attention, title)
  }

  /** Reads the events past the folder's cursor, page by page; the cursor moves only past handled events. */
  async function poll(folder: string): Promise<void> {
    const client = workspace(folder)
    const cursor = cursors.get(folder)
    if (cursor === undefined) {
      cursors.set(folder, { seq: await client.getEventHead() })
      return
    }
    let full = true
    while (full && !stopped) {
      const page = await client.listEvents({ sinceSeq: cursor.seq, limit: PAGE })
      for (const event of page.events) {
        if (stopped) return
        await notice(folder, client, cursor, event)
        cursor.seq = event.seq
      }
      cursor.seq = page.cursor
      full = page.events.length === PAGE
    }
  }

  /** One pass over the folders, one at a time; the next is scheduled only when it ends, so passes never overlap. */
  async function pollAll(): Promise<void> {
    try {
      for (const folder of folders()) {
        if (stopped) return
        try {
          await poll(folder)
          failing.delete(folder)
        } catch (error) {
          if (!stopped && !failing.has(folder)) logger.warn(`Could not check ${basename(folder)} for notices.`, error)
          failing.add(folder)
        }
      }
    } catch (error) {
      logger.warn('Could not list the folders to check for notices.', error)
    }
    if (!stopped) timer = setTimeout(() => void pollAll(), POLL_MS).unref()
  }

  void pollAll()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
