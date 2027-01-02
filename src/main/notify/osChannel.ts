/**
 * The OS side of the notice queue: while the app runs it publishes the `os` channel heartbeat and hands each notice
 * with `os='queued'` to the notifier, once. The row records what the notifier did with it; the notifier alone decides
 * on focus and settings. The Telegram side of a row is separate (`telegram.ts`).
 */
import { publishOsChannel } from '../../core/humanQuestions'
import type { Db } from '../../core/db/database'
import { noticeStore } from '../../core/notices'
import { NOTIFICATION_EVENTS } from '../../shared/desktop/notificationSettings'
import type { NavigateTarget } from '../../shared/desktop/notifications'
import { logger } from '../logger'
import type { NotificationEvent, NotifyOutcome } from './notifier'

const POLL_MS = 5000
/** A notice still queued after this long is stale news and is not shown. */
const NOTICE_TTL = 60 * 60 * 1000

const STATES: Record<NotifyOutcome, string> = { shown: 'sent', duplicate: 'skipped', skipped: 'skipped', unsupported: 'unsupported' }

interface Notice {
  id: string
  repo: string
  category: string
  title: string
  body: string
  epicId: string | null
  cardId: string | null
}

interface OsNotifier {
  notify(event: NotificationEvent): NotifyOutcome
  supported(): boolean
}

/** A notice without the id its category lands by (an older process wrote it) lands on its folder. */
function targetOf({ repo: folder, category, epicId, cardId }: Notice): NavigateTarget {
  if (category === 'card_review' && cardId !== null) return { kind: 'card', folder, cardId }
  if (epicId !== null) {
    if (category === 'checkpoint_ready') return { kind: 'checkpoint', folder, epicId }
    if (category === 'run_failed' || category === 'retries_exhausted') return { kind: 'epic', folder, epicId }
  }
  return { kind: 'folder', folder }
}

function show(db: Db, notifier: OsNotifier, notice: Notice): void {
  const kind = NOTIFICATION_EVENTS.find(event => event === notice.category)
  // A category a newer process queued has no switch here, so it is not shown.
  const outcome = kind === undefined ? 'skipped' : notifier.notify({
    // Each queued notice is one alert: the queue decides what is a duplicate, not the notifier's 10 minute memory.
    kind, key: `notice:${notice.id}`, title: notice.title, body: notice.body, target: targetOf(notice)
  })
  db.run('UPDATE notices SET os=? WHERE id=?', STATES[outcome], notice.id)
}

/** Takes the queued notices oldest first, each claimed in one statement so that it is handed over at most once. */
function deliver(db: Db, notifier: OsNotifier): void {
  db.run("UPDATE notices SET os='expired' WHERE os='queued' AND created<?", Date.now() - NOTICE_TTL)
  for (;;) {
    const notice = db.get<Notice>(`UPDATE notices SET os='sending'
      WHERE id=(SELECT id FROM notices WHERE os='queued' ORDER BY created LIMIT 1)
      RETURNING id,repo,category,title,body,epicId,cardId`)
    if (!notice) return
    show(db, notifier, notice)
  }
}

/** Runs one pass now and then every few seconds; the returned function stops it and withdraws the heartbeat. */
export function startOsChannel(home: string, notifier: OsNotifier): () => void {
  const db = noticeStore(home)
  // Claimed by a run that ended before it recorded the outcome: it may have been shown, so it is not shown again.
  db.run("UPDATE notices SET os='delivery_unknown' WHERE os='sending'")
  let failing = false
  const tick = (): void => {
    try {
      publishOsChannel(db, notifier.supported())
      deliver(db, notifier)
      failing = false
    } catch (error) {
      if (!failing) logger.warn('Could not deliver OS notifications.', error)
      failing = true
    }
  }
  tick()
  const timer = setInterval(tick, POLL_MS)
  timer.unref()
  return () => {
    clearInterval(timer)
    try { publishOsChannel(db, false) } finally { db.close() }
  }
}
