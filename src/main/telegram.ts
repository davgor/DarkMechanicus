import { app, clipboard, safeStorage, type IpcMain } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { questionStore, publishChannel } from '../core/humanQuestions'
import type { Db } from '../core/db/database'
import { maskedText } from '../core/notices'
import type { TelegramOptions, TelegramStatus } from '../shared/desktop/api'
import { z } from 'zod'
import { createHash, randomBytes } from 'node:crypto'
import { humanWaitCurrent, removeHumanWait } from '../../resources/skitarii/extension/humanWaitLease'

/** A notice still queued after this long is stale news and is not sent. */
const NOTICE_TTL = 60 * 60 * 1000

/** Each stored notice category: the switch that turns it off and all a generic preview says of it. */
const CATEGORIES = new Map<string, { event: keyof TelegramOptions['events']; label: string }>([
  ['checkpoint_ready', { event: 'blocking', label: 'Checkpoint ready' }],
  ['run_failed', { event: 'blocking', label: 'Run failed' }],
  ['retries_exhausted', { event: 'blocking', label: 'Retries exhausted' }],
  ['card_review', { event: 'blocking', label: 'Card ready for review' }],
  ['approval_needed', { event: 'blocking', label: 'Approval needed' }],
  ['question', { event: 'blocking', label: 'Question waiting' }],
  ['agent_question', { event: 'blocking', label: 'Agent waiting' }],
  ['agent_notice', { event: 'agent', label: 'Agent update' }]
])
/** A masked notice's text; one of a chat without a folder ('') names none, and one may have no body. */
function noticeText({ repo, title, body }: { repo: string; title: string; body: string }): string {
  return (repo === '' ? '' : basename(repo).slice(0, 200) + '\n\n') + title + (body === '' ? '' : '\n' + body)
}
const GENERIC_QUESTION = 'An agent needs your answer. Open Dark Mechanicus or reply here.'

const optionsSchema = z.strictObject({
  preview: z.enum(['masked', 'generic']),
  events: z.strictObject({ blocking: z.boolean(), agent: z.boolean() })
})

interface Config {
  token: string
  enabled?: boolean
  chat?: number
  since: string
  offset: number
  preview?: TelegramOptions['preview']
  events?: TelegramOptions['events']
}
interface Update {
  update_id: number
  message?: { chat: { id: number; type: string }; from?: { id: number }; text?: string; reply_to_message?: { message_id: number } }
}

async function call<T>(token: string, method: string, body: object): Promise<T> {
  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000)
    })
    const json = await response.json() as { ok: boolean; result: T }
    if (response.ok && json.ok) return json.result
  } catch { /* Never propagate a URL containing the credential. */ }
  throw new Error('Telegram request failed. Check the token and connection.')
}

function recipientKey(c: Config): string {
  return createHash('sha256').update(c.token + '/' + c.chat).digest('hex')
}

/** A stored config without these fields predates them. A preview value that is not understood discloses the least. */
function optionsOf(c?: Config): TelegramOptions {
  return {
    preview: (c?.preview ?? 'masked') === 'masked' ? 'masked' : 'generic',
    events: { blocking: c?.events?.blocking ?? true, agent: c?.events?.agent ?? true }
  }
}

interface TelegramHandlers {
  status(): unknown
  pair(): Promise<string>
  setEnabled(enabled: boolean): void
  setOptions(options: TelegramOptions): void
}

export function registerTelegramIpc(ipc: Pick<IpcMain, 'handle'>, { status, pair, setEnabled, setOptions }: TelegramHandlers): void {
  ipc.handle('telegram:status', status)
  ipc.handle('telegram:pair', pair)
  ipc.handle('telegram:setEnabled', (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('Expected a boolean.')
    setEnabled(enabled)
  })
  ipc.handle('telegram:setOptions', (_event, options: unknown) => setOptions(optionsSchema.parse(options)))
}

class TelegramHost {
  private file = join(app.getPath('userData'), 'telegram.enc')
  config?: Config
  issue = ''
  stopped = false
  private code = ''
  private expires = 0

  constructor(private db: Db, private home: string) {
    try {
      if (existsSync(this.file)) this.config = JSON.parse(safeStorage.decryptString(readFileSync(this.file)))
    } catch { this.issue = 'Could not read Telegram configuration.' }
  }
  save(value: Config): void {
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('A protected OS credential store is required.')
    }
    writeFileSync(this.file + '.tmp', safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.config = value
    this.heartbeat()
  }

  heartbeat(): void {
    publishChannel(this.db, !!this.config?.chat && this.config.enabled !== false && !this.stopped)
  }

  setEnabled(enabled: boolean): void {
    if (!this.config) throw new Error('Pair Telegram first.')
    this.save({ ...this.config, enabled, since: new Date().toISOString() })
  }

  setOptions(options: TelegramOptions): void {
    if (!this.config) throw new Error('Pair Telegram first.')
    this.save({ ...this.config, ...options })
  }

  status(): TelegramStatus {
    const c = this.config
    return { configured: !!c, paired: !!c?.chat, enabled: !!c && c.enabled !== false, issue: this.issue, ...optionsOf(c) }
  }

  async pair(): Promise<string> {
    const token = clipboard.readText().trim()
    if (typeof token !== 'string' || !/^\d{4,20}:[\w-]{25,100}$/.test(token)) throw new Error('Invalid Telegram token.')
    await call(token, 'getMe', {})
    // Another bot must not loosen what the person chose to disclose.
    this.save({ token, since: new Date().toISOString(), offset: 0, preview: this.config?.preview, events: this.config?.events })
    this.issue = ''
    this.code = randomBytes(12).toString('hex')
    this.expires = Date.now() + 600000
    return this.code

  }

  private current(c: Config): boolean { return this.config === c && !this.stopped }

  private acceptPairing(c: Config, chatId: number, text: string): void {
      if (Date.now() < this.expires && text === '/start ' + this.code) {
        c.chat = chatId
        this.code = ''
      }
  }

  private receive(c: Config, update: Update): void {
    const m = update.message
    if (!m || m.chat.type !== 'private' || m.chat.id !== m.from?.id || !m.text) return
    if (!c.chat) {
      this.acceptPairing(c, m.chat.id, m.text)
      return
    }
    if (m.chat.id !== c.chat || !m.reply_to_message || c.enabled === false) return
    this.answer(c, m.reply_to_message.message_id, m.text)
  }

  /** Only a sent question takes a reply; a reply to anything else, such as a notice, is ignored. */
  private answer(c: Config, messageId: number, text: string): void {
    const answered = this.db.get<{ id: string }>(
      "UPDATE questions SET state='answered', answer=? WHERE recipient=? AND message=? AND state='sent' RETURNING id",
      text, recipientKey(c), messageId)
    if (answered) removeHumanWait(this.home, answered.id)
  }

  private async deliverQuestion(c: Config): Promise<void> {
    const pending = this.db.tx(() => {
      for (;;) {
        const row = this.db.get<{ id: string; repo: string; question: string; state: string }>(
          "SELECT id,repo,question,state FROM questions WHERE state IN ('queued','wait_queued') ORDER BY created LIMIT 1")
        if (!row) return undefined
        const current = row.state === 'queued' || humanWaitCurrent(this.home, row.id)
        this.db.run('UPDATE questions SET state=? WHERE id=?', current ? 'sending' : 'cancelled', row.id)
        if (current) return row
      }
    })
    if (!pending) return
    try {
      const sent = await call<{ message_id: number }>(c.token, 'sendMessage', {
        chat_id: c.chat,
        text: optionsOf(c).preview === 'generic' ? GENERIC_QUESTION : basename(pending.repo).slice(0, 200) + '\n\n' + maskedText(pending.question, '\n'),
        reply_markup: { force_reply: true }
      })
      this.db.run("UPDATE questions SET state='sent', recipient=?, message=? WHERE id=?",
        recipientKey(c), sent.message_id, pending.id)
    } catch (error) {
      this.db.run("UPDATE questions SET state='delivery_unknown' WHERE id=?", pending.id)
      throw error
    }
  }

  private async deliverNotice(c: Config): Promise<void> {
    if (!this.current(c)) return
    const { preview, events } = optionsOf(c)
    const pending = this.db.tx(() => {
      this.db.run("UPDATE notices SET telegram='expired' WHERE telegram='queued' AND created<?", Date.now() - NOTICE_TTL)
      for (;;) {
        const row = this.db.get<{ id: string; repo: string; category: string; title: string; body: string }>(
          "SELECT id,repo,category,title,body FROM notices WHERE telegram='queued' ORDER BY created LIMIT 1")
        if (!row) return undefined
        // A switched-off or unknown category is never sent, and does not use up the tick.
        const category = CATEGORIES.get(row.category)
        const wanted = category !== undefined && events[category.event]
        this.db.run('UPDATE notices SET telegram=? WHERE id=?', wanted ? 'sending' : 'skipped', row.id)
        if (wanted) return { ...row, label: category.label }
      }
    })
    if (!pending) return
    try {
      const sent = await call<{ message_id: number }>(c.token, 'sendMessage', {
        chat_id: c.chat,
        text: preview === 'generic' ? 'Dark Mechanicus: ' + pending.label : noticeText(pending)
      })
      this.db.run("UPDATE notices SET telegram='sent', message=? WHERE id=?", sent.message_id, pending.id)
    } catch (error) {
      this.db.run("UPDATE notices SET telegram='delivery_unknown' WHERE id=?", pending.id)
      throw error
    }
  }

  async tick(c: Config): Promise<void> {
    const updates = await call<Update[]>(c.token, 'getUpdates', { offset: c.offset, allowed_updates: ['message'] })
    for (const update of updates) {
      if (!this.current(c)) return
      this.receive(c, update)
      c.offset = update.update_id + 1
      this.save(c)
    }
    if (!c.chat || !this.current(c) || c.enabled === false) return
    // A question that fails to send must not hold notices back.
    try { await this.deliverQuestion(c) } finally { await this.deliverNotice(c) }
  }
}

export function startTelegram(ipc: Pick<IpcMain, 'handle'>, home: string): () => void {
  const db = questionStore(home)
  db.run("UPDATE questions SET state='delivery_unknown' WHERE state='sending'")
  db.run("UPDATE notices SET telegram='delivery_unknown' WHERE telegram='sending'")
  const host = new TelegramHost(db, home)
  host.heartbeat()
  registerTelegramIpc(ipc, {
    status: () => host.status(), pair: () => host.pair(),
    setEnabled: enabled => host.setEnabled(enabled), setOptions: options => host.setOptions(options)
  })
  let busy = false
  const timer = setInterval(async () => {
    host.heartbeat()
    if (!host.config || host.config.enabled === false || busy) return
    busy = true
    try { await host.tick(host.config); host.issue = '' } catch { host.issue = 'Notification sync failed. Retrying.' }
    finally { busy = false; if (host.stopped) db.close() }
  }, 5000)
  timer.unref()
  return () => { host.stopped = true; clearInterval(timer); host.heartbeat(); if (!busy) db.close() }
}
