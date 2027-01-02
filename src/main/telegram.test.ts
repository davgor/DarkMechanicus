import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { openHumanWait } from '../../resources/skitarii/extension/humanWaitLease'
import { askHuman, humanAnswer, publishChannel, questionStore, telegramAvailable } from '../core/humanQuestions'
import { enqueueNotice, noticeStore } from '../core/notices'
import { startTelegram } from './telegram'

const env = vi.hoisted(() => ({ dir: '', token: '', encryption: true }))
vi.mock('electron', () => ({
  clipboard: { readText: () => env.token },
  app: { getPath: () => env.dir },
  safeStorage: { isEncryptionAvailable: () => env.encryption, getSelectedStorageBackend: () => 'test', encryptString: Buffer.from, decryptString: (data: Buffer) => data.toString() }
}))

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); rmSync(env.dir, { recursive: true, force: true }) })

function update(id: number, who: number, text: string, messageId = 81) {
  return {
    update_id: id, message: { chat: { type: 'private', id: who }, from: { id: who }, text, reply_to_message: { message_id: messageId } }
  }
}

async function pairBot(handlers: Map<string, (...args: unknown[]) => unknown>, outbound: unknown[], queue: (update: unknown) => void) {
  env.token = 'invalid'
  await expect(handlers.get('telegram:pair')!()).rejects.toThrow('Invalid Telegram token')
  env.token = '12345:' + 'a'.repeat(32)
  env.encryption = false
  await expect(handlers.get('telegram:pair')!()).rejects.toThrow('protected OS credential store')
  env.encryption = true
  const code = await handlers.get('telegram:pair')!()
  queue(update(0, 18, '/start wrong'))
  await vi.advanceTimersByTimeAsync(5000)
  expect(outbound).toEqual([])
  expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: true, paired: false, issue: '' })
  queue(update(1, 17, '/start ' + code))
  await vi.advanceTimersByTimeAsync(5000)
  expect(outbound).toEqual([])
}

it('pairs one private user and answers a question only from their threaded reply', async () => {
  env.dir = mkdtempSync(join(tmpdir(), 'telegram-test-'))
  vi.useFakeTimers()
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: handlers.set.bind(handlers) } as unknown as IpcMain
  let updates: unknown[] = []
  const outbound: unknown[] = []
  function send(body: string) { outbound.push(JSON.parse(body)); return { message_id: 82 } }
  vi.stubGlobal('fetch', async (url: string, options: { body: string }) => ({
    ok: true, json: async () => ({ ok: true, result: url.endsWith('getUpdates') ? updates.splice(0) : url.endsWith('sendMessage') ? send(options.body) : {} })
  }))
  let stop = startTelegram(ipc, env.dir)
  try {
    await pairBot(handlers, outbound, u => { updates = [u] })
    expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: true, paired: true, issue: '' })
    const { questionId } = askHuman(env.dir, 'another-project', 'Which deployment target should I use?')
    await vi.advanceTimersByTimeAsync(5000)
    expect(outbound).toEqual([{ chat_id: 17, text: 'another-project\n\nWhich deployment target should I use?', reply_markup: { force_reply: true } }])
    expect(humanAnswer(env.dir, 'another-project', questionId).state).toBe('sent')
    expect(() => humanAnswer(env.dir, 'other-project', questionId)).toThrow('Unknown human question')
    updates = [update(5, 18, 'wrong sender', 82), update(6, 17, 'Staging', 82)]
    await vi.advanceTimersByTimeAsync(5000)
    expect(humanAnswer(env.dir, 'another-project', questionId)).toEqual({ state: 'answered', answer: 'Staging' })
    const waiting = askHuman(env.dir, 'another-project', 'Which branch?')
    await handlers.get('telegram:setEnabled')!(undefined, false)
    expect(telegramAvailable(env.dir)).toBe(false)
    expect(humanAnswer(env.dir, 'another-project', waiting.questionId).state).toBe('cancelled')
    expect(() => askHuman(env.dir, 'another-project', 'Which branch?')).toThrow('Telegram is unavailable')
    stop()
    stop = startTelegram(ipc, env.dir)
    expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: false, paired: true, issue: '' })
    await handlers.get('telegram:setEnabled')!(undefined, true)
    expect(telegramAvailable(env.dir)).toBe(true)
  } finally { stop() }
})

it('4/5. sends the actionable guarded wait once, skips a stale queued reminder and resolves a paired reply', async () => {
  env.dir = mkdtempSync(join(tmpdir(), 'telegram-guarded-wait-'))
  vi.useFakeTimers()
  writeFileSync(join(env.dir, 'telegram.enc'), JSON.stringify({ token: 'test-only', enabled: true, chat: 17, offset: 0, since: '' }))
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const outbound: unknown[] = []
  let updates: unknown[] = []
  vi.stubGlobal('fetch', async (url: string, options: { body: string }) => {
    if (url.endsWith('sendMessage')) outbound.push(JSON.parse(options.body))
    return { ok: true, json: async () => ({ ok: true, result: url.endsWith('getUpdates') ? updates.splice(0) : { message_id: 82 } }) }
  })
  const stop = startTelegram({ handle: handlers.set.bind(handlers) } as unknown as IpcMain, env.dir)
  const stale = randomUUID()
  const current = randomUUID()
  let reengaged: (() => void) | undefined
  const replyObserved = new Promise<void>(resolve => { reengaged = resolve })
  const closeStale = openHumanWait(env.dir, stale, () => {})
  const closeCurrent = openHumanWait(env.dir, current, () => reengaged?.())
  try {
    const body = 'Approve the blue fixture rollout?\n\nWhy this is blocking progress: Deployment may not start until you approve the target.'
    askHuman(env.dir, 'fixture-project', 'Do not send this stale request', stale)
    closeStale()
    expect(() => askHuman(env.dir, 'fixture-project', 'Old wake', stale)).toThrow('This human wait has ended')
    expect(askHuman(env.dir, 'fixture-project', body, current)).toEqual({ state: 'queued', questionId: current })
    expect(() => askHuman(env.dir, 'fixture-project', body, current)).toThrow('already has a contact attempt')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(humanAnswer(env.dir, 'fixture-project', stale).state).toBe('cancelled')
    expect(outbound).toEqual([{ chat_id: 17, text: `fixture-project\n\n${body}`, reply_markup: { force_reply: true } }])
    updates = [update(1, 17, 'Not approved', 82)]
    await vi.advanceTimersByTimeAsync(5_000)
    await replyObserved
    expect(humanAnswer(env.dir, 'fixture-project', current)).toEqual({ state: 'answered', answer: 'Not approved' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(outbound).toHaveLength(1)
  } finally {
    closeStale()
    closeCurrent()
    stop()
  }
})

/** A paired bot whose stored config still carries the removed card reply routes. */
function pairedBot(failing: (text: string) => boolean | Promise<boolean> = () => false) {
  env.dir = mkdtempSync(join(tmpdir(), 'telegram-notice-'))
  vi.useFakeTimers()
  writeFileSync(join(env.dir, 'telegram.enc'), JSON.stringify({
    token: 'test-only', enabled: true, chat: 17, offset: 0, since: '',
    routes: { 77: { folder: 'folder', cardId: 'card', question: 'question' } }
  }))
  const bot = { outbound: [] as { text: string }[], methods: new Set<string>(), updates: [] as unknown[], messageId: 77 }
  vi.stubGlobal('fetch', async (url: string, options: { body: string }) => {
    const method = url.slice(url.lastIndexOf('/') + 1)
    bot.methods.add(method)
    if (method !== 'sendMessage') return Response.json({ ok: true, result: bot.updates.splice(0) })
    const message = JSON.parse(options.body) as { text: string }
    bot.outbound.push(message)
    return Response.json({ ok: !await failing(message.text), result: { message_id: bot.messageId } })
  })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: handlers.set.bind(handlers) } as unknown as IpcMain
  return { bot, handlers, start: () => startTelegram(ipc, env.dir) }
}

function queueNotice(title: string): string {
  const db = noticeStore(env.dir)
  try {
    return enqueueNotice(db, { repo: join('repos', 'demo'), source: 'workflow', category: 'run_failed', title, body: 'Open the epic.' })
  } finally { db.close() }
}

function notice(id: string): { telegram: string; message: number | null } {
  const db = noticeStore(env.dir)
  try { return db.get<{ telegram: string; message: number | null }>('SELECT telegram,message FROM notices WHERE id=?', id)! } finally { db.close() }
}

it('sends a queued notice once, without force_reply, and ignores replies to it', async () => {
  const { bot, handlers, start } = pairedBot()
  const stop = start()
  try {
    const { questionId } = askHuman(env.dir, 'demo', 'Which branch?')
    bot.messageId = 76
    await vi.advanceTimersByTimeAsync(5_000)
    bot.messageId = 77
    const id = queueNotice('Run failed')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.slice(1)).toEqual([{ chat_id: 17, text: 'demo\n\nRun failed\nOpen the epic.' }])
    expect(notice(id)).toEqual({ telegram: 'sent', message: 77 })

    bot.updates = [update(1, 17, 'Thanks', 77)]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(humanAnswer(env.dir, 'demo', questionId)).toEqual({ state: 'sent', answer: null })
    expect(notice(id)).toEqual({ telegram: 'sent', message: 77 })
    expect(bot.outbound).toHaveLength(2)
    expect([...bot.methods].sort()).toEqual(['getUpdates', 'sendMessage'])
    expect(await handlers.get('telegram:status')!()).toMatchObject({ paired: true, issue: '' })
  } finally { stop() }
})

it('expires a notice queued more than an hour ago and sends the next one', async () => {
  const { bot, start } = pairedBot()
  const stop = start()
  try {
    const now = Date.now()
    vi.setSystemTime(now - 2 * 60 * 60 * 1000)
    const old = queueNotice('Old news')
    vi.setSystemTime(now)
    const fresh = queueNotice('Fresh news')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(notice(old)).toEqual({ telegram: 'expired', message: null })
    expect(notice(fresh).telegram).toBe('sent')
    expect(bot.outbound.map(message => message.text)).toEqual(['demo\n\nFresh news\nOpen the epic.'])
  } finally { stop() }
})

it('cancels queued notices when Telegram is disabled, so enabling it again sends nothing', async () => {
  const { bot, handlers, start } = pairedBot()
  const stop = start()
  try {
    const id = queueNotice('Checkpoint ready')
    await handlers.get('telegram:setEnabled')!(undefined, false)
    await handlers.get('telegram:setEnabled')!(undefined, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(notice(id).telegram).toBe('cancelled')
    expect(bot.outbound).toEqual([])
  } finally { stop() }
})

it('disables the channel on a store that has never held a notice', () => {
  env.dir = mkdtempSync(join(tmpdir(), 'telegram-fresh-'))
  const db = questionStore(env.dir)
  try { expect(() => publishChannel(db, false)).not.toThrow() } finally { db.close() }
})

it('recovers a notice left sending at startup as delivery_unknown and never resends it', async () => {
  const { bot, start } = pairedBot()
  const id = queueNotice('Run failed')
  const db = noticeStore(env.dir)
  try { db.run("UPDATE notices SET telegram='sending' WHERE id=?", id) } finally { db.close() }
  const stop = start()
  try {
    await vi.advanceTimersByTimeAsync(5_000)
    expect(notice(id).telegram).toBe('delivery_unknown')
    expect(bot.outbound).toEqual([])
  } finally { stop() }
})

it('marks only the failed notice unknown, and a failing question does not hold notices back', async () => {
  const { bot, handlers, start } = pairedBot(text => text.includes('Lost') || text.includes('Which'))
  const stop = start()
  try {
    const lost = queueNotice('Lost')
    const next = queueNotice('Delivered')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(notice(lost).telegram).toBe('delivery_unknown')
    expect(notice(next).telegram).toBe('queued')
    expect(await handlers.get('telegram:status')!()).toMatchObject({ issue: 'Notification sync failed. Retrying.' })

    const { questionId } = askHuman(env.dir, 'demo', 'Which branch?')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(humanAnswer(env.dir, 'demo', questionId).state).toBe('delivery_unknown')
    expect(notice(next).telegram).toBe('sent')
    expect(bot.outbound).toHaveLength(3)
  } finally { stop() }
})

it('sends no notice through the previous bot when Telegram is paired again mid-delivery', async () => {
  let queued = ''
  const { bot, handlers, start } = pairedBot(async () => {
    env.token = '12345:' + 'b'.repeat(32)
    await handlers.get('telegram:pair')!()
    queued = queueNotice('Run failed')
    return false
  })
  const stop = start()
  try {
    askHuman(env.dir, 'demo', 'Which branch?')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound).toHaveLength(1)
    expect(notice(queued).telegram).toBe('queued')
  } finally { stop() }
})
