import { randomUUID } from 'node:crypto'
import type { Db } from './db/database'
import { fail } from './errors'
import { noticeAvailable, questionStore } from './humanQuestions'
import { holdsSecretText, maskSecretText } from './storedSecrets'

export const NOTICE_GUIDANCE = 'Send a one-way notice to the person only for a milestone they would want to hear about while away: a release published, an epic or sprint delivered, or a long requested task finished. Never send routine progress, and never a notice that needs an answer; use ask_human for that. Keep routine progress updates in the conversation. A key is used once per 24 hours per repository, even if that notice was not delivered; a repeat answers duplicate. The person cannot reply to a notice.'

const UNAVAILABLE = 'No notification channel is available. Leave the update in the conversation.'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
/** Agent notices per repository in a rolling hour. Workflow notices are exempt. */
const HOURLY_CAP = 6
const TITLE_MAX = 80
const BODY_MAX = 500

// ECMA-48 escapes, tried in order: CSI; the OSC, DCS, SOS, PM and APC strings up to their first control character;
// then any other escape (ESC, intermediates, final byte), which also removes an ESC \ string terminator.
// BEL and the C1 forms of that terminator are controls, removed below. No repeat overlaps what follows it, so it is linear.
// oxlint-disable-next-line no-control-regex -- matches the ESC and C1 introducers of escape sequences themselves
const ANSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\p{Cc}]*|\u001b[ -/]*[0-~]/gu
const LINE_BREAKS = /\r\n|[\t\n\v\f\r]/g
/** Every control character except the line feed `maskedText` keeps when asked to. */
const CONTROL = /(?!\n)\p{Cc}/gu
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g
/**
 * Invisible characters between two printable ASCII characters, where they can only split text a reader sees as whole;
 * beside other characters they may join emoji or shape Persian and Arabic text. The lookbehind rejects every start
 * inside a run, so each run is scanned once and it is linear.
 */
const HIDDEN = /(?<=[ -~])[\p{Cf}\p{Default_Ignorable_Code_Point}]+(?=[ -~])/gu

/**
 * Strips escapes, controls, bidi overrides and invisible characters before masking, so a secret split by them is still
 * masked. Each line break becomes `lineBreak`, and a tab a space.
 */
export function maskedText(text: string, lineBreak: ' ' | '\n'): string {
  const stripped = text.replace(ANSI, '').replace(LINE_BREAKS, found => found === '\t' ? ' ' : lineBreak).replace(CONTROL, '').replace(BIDI, '').replace(HIDDEN, '')
  return maskSecretText(stripped)
}

/** One line of masked text, bounded in length. */
function cleanText(text: string, max: number): string {
  return Array.from(maskedText(text, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('')
}

/** The store that holds notices; `questionStore` creates their table. */
export function noticeStore(home: string): Db {
  return questionStore(home)
}

export interface NoticeRecord {
  repo: string; source: 'agent' | 'workflow'; category: string; key?: string; title: string; body: string
  /** Where a clicked OS alert lands. */
  epicId?: string | null; cardId?: string | null; chatId?: string | null; threadId?: string | null; promptId?: string | null
  /** `skipped` for a notice Telegram must not send. */
  telegram?: 'skipped'
}

/** Sanitizes and inserts a notice. A `repo` of '' means no folder; only a workflow notice may have no body. Callers on the store from `noticeStore` own availability, dedupe and the cap. */
export function enqueueNotice(db: Db, notice: NoticeRecord): string {
  const title = cleanText(notice.title, TITLE_MAX)
  const body = cleanText(notice.body, BODY_MAX)
  if (title === '' || (body === '' && notice.source === 'agent')) fail('invalid_input', 'A notice needs a title and a body after control characters and secrets are removed.')
  const id = randomUUID()
  const ids = [notice.epicId, notice.cardId, notice.chatId, notice.threadId, notice.promptId].map(value => value ?? null)
  db.run('INSERT INTO notices(id,repo,source,category,key,title,body,created,telegram,epicId,cardId,chatId,threadId,promptId) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id, notice.repo, notice.source, notice.category, notice.key ?? null, title, body, Date.now(), notice.telegram ?? 'queued', ...ids)
  return id
}

/**
 * Queues the notice of a chat's waiting prompt once: agents number their own prompts, so the same key in another chat
 * is another prompt.
 */
export function queuePromptNotice(home: string, notice: NoticeRecord & { key: string; chatId: string }): void {
  const db = noticeStore(home)
  try {
    db.tx(() => {
      const queued = db.get("SELECT 1 FROM notices WHERE source='workflow' AND repo=? AND key=? AND chatId=?", notice.repo, notice.key, notice.chatId)
      if (!queued) enqueueNotice(db, notice)
    })
  } finally { db.close() }
}

interface NoticeInput { title: string; body: string; key?: string }

/**
 * Queues a one-way agent notice. Availability, the 24-hour key dedupe and the hourly cap are decided and the row inserted
 * in one transaction. A duplicate key answers with the first notice even when the cap is reached.
 */
export function notifyHuman(home: string, repo: string, input: NoticeInput): { noticeId: string; state: 'queued' | 'duplicate' } {
  // A key is stored as written, and masking it would make different keys collide, so one holding a token is refused.
  if (input.key !== undefined && holdsSecretText(input.key)) fail('invalid_input', 'A notice key cannot hold a claim or grant token.')
  const db = noticeStore(home)
  try {
    return db.tx(() => {
      if (!noticeAvailable(db)) fail('operation_unavailable', UNAVAILABLE)
      const now = Date.now()
      if (input.key !== undefined) {
        const prior = db.get<{ id: string }>('SELECT id FROM notices WHERE repo=? AND key=? AND created>? ORDER BY created DESC LIMIT 1', repo, input.key, now - DAY)
        if (prior) return { noticeId: prior.id, state: 'duplicate' as const }
      }
      const sent = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notices WHERE repo=? AND source='agent' AND created>?", repo, now - HOUR)!.n
      if (sent >= HOURLY_CAP) fail('capacity_exceeded', 'Too many notices were sent this hour. Keep further updates in the conversation.')
      const noticeId = enqueueNotice(db, { repo, source: 'agent', category: 'agent_notice', key: input.key, title: input.title, body: input.body })
      return { noticeId, state: 'queued' as const }
    })
  } finally { db.close() }
}
