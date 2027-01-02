import { existsSync, mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { openDatabase, type Db } from './db/database'
import { fail } from './errors'
import { enqueueNotice } from './notices'
import { humanWaitCurrent } from '../../resources/skitarii/extension/humanWaitLease'

export const HUMAN_QUESTION_GUIDANCE = 'Ask in the conversation while the human is engaging with you. Use ask_human only when you need a human response to proceed AND the human is currently not engaging with you in this conversation. When both conditions hold and Telegram is enabled and paired, send the question once and use get_human_answer to read the reply. A normal pause between turns does not establish disengagement. Keep progress and completion updates in the conversation. If Telegram is unavailable, leave the question in the conversation. Disengagement is never consent.'

interface HumanAnswer { state: string; answer: string | null }
const directory = 'human-questions'
const filename = 'questions.sqlite'
export function questionStore(home: string): Db {
  mkdirSync(join(home, directory), { recursive: true, mode: 0o700 })
  const db = openDatabase(join(home, directory, filename))
  db.exec(`CREATE TABLE IF NOT EXISTS channel (id INTEGER PRIMARY KEY, available INTEGER, heartbeat INTEGER);
    CREATE TABLE IF NOT EXISTS questions (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, question TEXT NOT NULL, state TEXT NOT NULL,
      recipient TEXT, message INTEGER, answer TEXT, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notices (
      id TEXT PRIMARY KEY, repo TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('agent','workflow')),
      category TEXT NOT NULL, key TEXT, title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
      telegram TEXT NOT NULL DEFAULT 'queued', message INTEGER,
      os TEXT NOT NULL DEFAULT 'queued', epicId TEXT, cardId TEXT, chatId TEXT, threadId TEXT, promptId TEXT
    );`)
  upgradeNotices(db)
  return db
}

/** The notice columns v0.137.0 did not have. Its processes name their columns on insert, so they keep working. */
const ADDED_NOTICE_COLUMNS = [['os', "TEXT NOT NULL DEFAULT 'queued'"], ['epicId', 'TEXT'], ['cardId', 'TEXT'], ['chatId', 'TEXT'], ['threadId', 'TEXT'], ['promptId', 'TEXT']] as const

/**
 * Adds the missing notice columns under the write lock, looking again once it is held, so racing openers add each one
 * once. Notices already stored when `os` arrives were never meant for an OS alert, so they start skipped.
 */
export function upgradeNotices(db: Db): void {
  const missing = (): Array<(typeof ADDED_NOTICE_COLUMNS)[number]> => {
    const present = new Set(db.all<{ name: string }>("SELECT name FROM pragma_table_info('notices')").map(column => column.name))
    return ADDED_NOTICE_COLUMNS.filter(([name]) => !present.has(name))
  }
  if (missing().length === 0) return
  db.tx(() => {
    for (const [name, type] of missing()) {
      db.exec(`ALTER TABLE notices ADD COLUMN ${name} ${type}`)
      if (name === 'os') db.run("UPDATE notices SET os='skipped'")
    }
  })
}

/** Channel rows: 1 is Telegram, 2 the desktop's OS notifications. A heartbeat older than a minute is a stopped app. */
function live(db: Db, ids: '1' | '1,2'): boolean {
  return !!db.get(`SELECT 1 FROM channel WHERE id IN (${ids}) AND available=1 AND heartbeat>?`, Date.now() - 60000)
}

/** Telegram alone: the only channel that takes a question. */
function available(db: Db): boolean {
  return live(db, '1')
}

/** Either channel: both take a one-way notice. */
export function noticeAvailable(db: Db): boolean {
  return live(db, '1,2')
}

function stored(home: string, check: (db: Db) => boolean): boolean {
  if (!existsSync(join(home, directory, filename))) return false
  const db = questionStore(home)
  try { return check(db) } finally { db.close() }
}

export function telegramAvailable(home: string): boolean {
  return stored(home, available)
}

export function noticesAvailable(home: string): boolean {
  return stored(home, noticeAvailable)
}

/** Queued notices are left alone: the desktop shows them when it next runs, or expires them. */
export function publishOsChannel(db: Db, supported: boolean): void {
  db.run('INSERT OR REPLACE INTO channel VALUES (2,?,?)', supported ? 1 : 0, Date.now())
}

export function publishChannel(db: Db, enabled: boolean): void {
  db.tx(() => {
    db.run('INSERT OR REPLACE INTO channel VALUES (1,?,?)', Number(enabled), Date.now())
    if (!enabled) {
      db.run("UPDATE questions SET state='cancelled' WHERE state IN ('queued','wait_queued')")
      db.run("UPDATE notices SET telegram='cancelled' WHERE telegram='queued'")
    }
  })
}

export function askHuman(home: string, repo: string, question: string, waitId?: string): { questionId: string; state: 'queued' } {
  const db = questionStore(home)
  try {
    return db.tx(() => {
      if (!available(db)) fail('operation_unavailable', 'Telegram is unavailable. Ask in the conversation.')
      if (waitId !== undefined && !humanWaitCurrent(home, waitId)) fail('operation_unavailable', 'This human wait has ended; do not send a reminder.')
      const id = waitId ?? randomUUID()
      const row = db.run('INSERT OR IGNORE INTO questions(id,repo,question,state,created) VALUES (?,?,?,?,?)',
        id, repo, question, waitId === undefined ? 'queued' : 'wait_queued', Date.now())
      if (!row.changes) fail('conflict', 'This human wait already has a contact attempt. Do not send another.')
      if (waitId === undefined) alertQuestion(db, repo, id)
      return { questionId: id, state: 'queued' as const }
    })
  } finally { db.close() }
}

/**
 * The OS alert of a queued question; Telegram sends the question itself. A terminal wait's contact (`waitId`) gets
 * none here: the desktop's wait watcher notices that wait, on its chat.
 */
function alertQuestion(db: Db, repo: string, id: string): void {
  enqueueNotice(db, {
    repo, source: 'workflow', category: 'agent_question', key: `question:${id}`, telegram: 'skipped',
    title: 'An agent needs your answer', body: basename(repo)
  })
}

export function humanAnswer(home: string, repo: string, id: string): HumanAnswer {
  const db = questionStore(home)
  try {
    return db.get<HumanAnswer>("SELECT CASE state WHEN 'wait_queued' THEN 'queued' ELSE state END AS state,answer FROM questions WHERE id=? AND repo=?", id, repo)
      ?? fail('not_found', 'Unknown human question.')
  } finally { db.close() }
}
