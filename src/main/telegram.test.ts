import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

const DEFAULTS = { preview: 'masked', events: { blocking: true, agent: true } }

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
  expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: true, paired: false, issue: '', ...DEFAULTS })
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
    expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: true, paired: true, issue: '', ...DEFAULTS })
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
    expect(await handlers.get('telegram:status')!()).toEqual({ configured: true, enabled: false, paired: true, issue: '', ...DEFAULTS })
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
function pairedBot(failing: (text: string) => boolean | Promise<boolean> = () => false, stored: object = {}) {
  env.dir = mkdtempSync(join(tmpdir(), 'telegram-notice-'))
  vi.useFakeTimers()
  writeFileSync(join(env.dir, 'telegram.enc'), JSON.stringify({
    token: 'test-only', enabled: true, chat: 17, offset: 0, since: '',
    routes: { 77: { folder: 'folder', cardId: 'card', question: 'question' } },
    ...stored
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

function queueNotice(title: string, category = 'run_failed'): string {
  const db = noticeStore(env.dir)
  try {
    return enqueueNotice(db, { repo: join('repos', 'demo'), source: 'workflow', category, title, body: 'Open the epic.' })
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

it('names no folder for a notice of a chat that has none, and no body when it has none', async () => {
  const { bot, start } = pairedBot()
  const stop = start()
  try {
    const db = noticeStore(env.dir)
    try { enqueueNotice(db, { repo: '', source: 'workflow', category: 'question', title: 'Magos needs you', body: '' }) } finally { db.close() }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.map(message => message.text)).toEqual(['Magos needs you'])
  } finally { stop() }
})

it('sends an asked question once: its OS notice is never sent', async () => {
  const { bot, start } = pairedBot()
  const stop = start()
  try {
    const { questionId } = askHuman(env.dir, 'demo', 'Which branch?')
    await vi.advanceTimersByTimeAsync(5_000)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.map(message => message.text)).toEqual(['demo\n\nWhich branch?'])
    const db = noticeStore(env.dir)
    try {
      expect(db.all('SELECT category, key, telegram, os FROM notices')).toEqual([{ category: 'agent_question', key: `question:${questionId}`, telegram: 'skipped', os: 'queued' }])
    } finally { db.close() }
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

const GENERIC = { preview: 'generic', events: { blocking: true, agent: true } }

function storedConfig(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(env.dir, 'telegram.enc'), 'utf8'))
}

it('sends only the category label in generic mode, and a generic question still takes a reply', async () => {
  const { bot, start } = pairedBot(undefined, { preview: 'generic' })
  const stop = start()
  try {
    for (const category of ['checkpoint_ready', 'run_failed', 'retries_exhausted', 'card_review', 'agent_notice', 'approval_needed', 'question', 'agent_question']) {
      queueNotice('Secret title', category)
      await vi.advanceTimersByTimeAsync(5_000)
    }
    expect(bot.outbound.map(message => message.text)).toEqual(['Checkpoint ready', 'Run failed', 'Retries exhausted', 'Card ready for review', 'Agent update',
      'Approval needed', 'Question waiting', 'Agent waiting']
      .map(label => 'Dark Mechanicus: ' + label))
    bot.messageId = 90
    const { questionId } = askHuman(env.dir, 'secret-project', 'Secret question?')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.at(-1)).toEqual({ chat_id: 17, text: 'An agent needs your answer. Open Dark Mechanicus or reply here.', reply_markup: { force_reply: true } })
    bot.updates = [update(1, 17, 'Yes', 90)]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(humanAnswer(env.dir, 'secret-project', questionId)).toEqual({ state: 'answered', answer: 'Yes' })
  } finally { stop() }
})

it.each([
  { off: 'agent', events: { blocking: true, agent: false }, skipped: ['agent_notice'], sent: 'run_failed' },
  { off: 'blocking', events: { blocking: false, agent: true }, skipped: ['checkpoint_ready', 'run_failed', 'retries_exhausted', 'card_review', 'approval_needed', 'question', 'agent_question'], sent: 'agent_notice' },
  { off: 'no', events: { blocking: true, agent: true }, skipped: ['unheard_of', 'constructor'], sent: 'run_failed' }
])('skips notices with $off category off or unknown and sends the next one in the same tick', async ({ events, skipped, sent }) => {
  const { bot, start } = pairedBot(undefined, { events })
  const stop = start()
  try {
    const ids = skipped.map(category => queueNotice('Hidden', category))
    vi.advanceTimersByTime(1)
    const next = queueNotice('Wanted', sent)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(ids.map(id => notice(id).telegram)).toEqual(skipped.map(() => 'skipped'))
    expect(notice(next).telegram).toBe('sent')
    expect(bot.outbound.map(message => message.text)).toEqual(['demo\n\nWanted\nOpen the epic.'])
  } finally { stop() }
})

it('masks a token in a question after removing controls, keeping line breaks and the stored question', async () => {
  const { bot, start } = pairedBot()
  const stop = start()
  try {
    const token = 'dmg_' + 'ab'.repeat(32)
    const question = `Use \u001b[31m${token.slice(0, 20)}\u0007\u202e${token.slice(20)}\u001b[0m?\r\nSecond\tline\nThird`
    askHuman(env.dir, 'demo', question)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.map(message => message.text)).toEqual(['demo\n\nUse [grant token masked]?\nSecond line\nThird'])
    const db = questionStore(env.dir)
    try { expect(db.get<{ question: string }>('SELECT question FROM questions')!.question).toBe(question) } finally { db.close() }
  } finally { stop() }
})

it('masks a token in a question that invisible characters split, and keeps a family emoji', async () => {
  const { bot, start } = pairedBot()
  const stop = start()
  try {
    const token = 'dmg_' + 'ab'.repeat(32)
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'
    askHuman(env.dir, 'demo', `Use ${token.slice(0, 3)}\u200b${token.slice(3, 20)}\u00ad\u2060${token.slice(20)}? ${family}`)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(bot.outbound.map(message => message.text)).toEqual([`demo\n\nUse [grant token masked]? ${family}`])
  } finally { stop() }
})

it('refuses options with extra keys or bad values, and any options before pairing', async () => {
  const { handlers, start } = pairedBot()
  const stop = start()
  try {
    const set = (value: unknown) => () => handlers.get('telegram:setOptions')!(undefined, value)
    for (const bad of [undefined, null, {}, { preview: 'generic' }, { ...GENERIC, extra: 1 }, { ...GENERIC, preview: 'full' },
      { ...GENERIC, events: { blocking: true } }, { ...GENERIC, events: { blocking: 'yes', agent: true } },
      { ...GENERIC, events: { blocking: true, agent: true, extra: true } }]) {
      expect(set(bad)).toThrow()
    }
    expect(await handlers.get('telegram:status')!()).toMatchObject(DEFAULTS)
    expect(storedConfig()).not.toHaveProperty('preview')
  } finally { stop() }
  rmSync(join(env.dir, 'telegram.enc'))
  const stopUnpaired = start()
  try {
    expect(() => handlers.get('telegram:setOptions')!(undefined, GENERIC)).toThrow('Pair Telegram first.')
    expect(() => handlers.get('telegram:setEnabled')!(undefined, true)).toThrow('Pair Telegram first.')
    expect(() => handlers.get('telegram:setEnabled')!(undefined, 'yes')).toThrow('Expected a boolean.')
  } finally { stopUnpaired() }
})

it('reports a stored configuration it cannot read, with the default options', async () => {
  const { handlers, start } = pairedBot()
  writeFileSync(join(env.dir, 'telegram.enc'), 'not a config')
  const stop = start()
  try {
    expect(await handlers.get('telegram:status')!()).toEqual({ configured: false, paired: false, enabled: false, issue: 'Could not read Telegram configuration.', ...DEFAULTS })
  } finally { stop() }
})

it('treats a stored preview it does not understand as generic', async () => {
  const { handlers, start } = pairedBot(undefined, { preview: 'full' })
  const stop = start()
  try {
    expect(await handlers.get('telegram:status')!()).toMatchObject({ preview: 'generic' })
  } finally { stop() }
})

it('keeps the chosen options through disabling, offset saves, a restart and pairing another bot', async () => {
  const { bot, handlers, start } = pairedBot()
  let stop = start()
  try {
    const chosen = { preview: 'generic', events: { blocking: true, agent: false } }
    handlers.get('telegram:setOptions')!(undefined, chosen)
    handlers.get('telegram:setEnabled')!(undefined, false)
    handlers.get('telegram:setEnabled')!(undefined, true)
    bot.updates = [update(4, 17, 'hello')]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(storedConfig()).toMatchObject({ offset: 5, ...chosen })
    stop()
    stop = start()
    env.token = '12345:' + 'b'.repeat(32)
    await handlers.get('telegram:pair')!()
    expect(storedConfig()).toMatchObject({ token: env.token, ...chosen })
    expect(await handlers.get('telegram:status')!()).toMatchObject({ paired: false, ...chosen })
  } finally { stop() }
})

it('keeps options set while a poll is in flight and goes on delivering with them', async () => {
  const { bot, handlers, start } = pairedBot()
  const respond = globalThis.fetch
  let change = true
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (change && url.endsWith('getUpdates')) {
      change = false
      handlers.get('telegram:setOptions')!(undefined, GENERIC)
    }
    return respond(url, options)
  })
  const stop = start()
  try {
    const id = queueNotice('Secret title')
    bot.updates = [update(4, 17, 'hello')]
    await vi.advanceTimersByTimeAsync(5_000)
    bot.updates = [update(4, 17, 'hello')]
    await vi.advanceTimersByTimeAsync(5_000)
    expect(notice(id).telegram).toBe('sent')
    expect(bot.outbound.map(message => message.text)).toEqual(['Dark Mechanicus: Run failed'])
    expect(storedConfig()).toMatchObject({ offset: 5, ...GENERIC })
  } finally { stop() }
})
