import { cpSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db } from '../../core/db/database'
import { breakdownOf } from '../../core/space/hostUsage'
import type { ChatRecord } from '../../shared/agents/chat'
import type { AgentView } from '../../shared/desktop/api'
import { removeScratch } from '../../test/removeScratch'
import { scratchFolderPath } from '../agents/scratchFolder'
import { openAppDatabase } from '../desktop/appDatabase'
import { claudeProjectName } from '../terminals/claudeSession'
import { ompFilePaths } from '../terminals/ompSession'
import { readSessionSamples, type SessionSample } from './sessionSamples'
import { createSessionUsage } from './sessionUsage'
import { createUsageLedger } from './usageLedger'

const FIXTURES = fileURLToPath(new URL('../../core/space/fixtures/usage/', import.meta.url))
const CLAUDE = '6f1c2a4e-9b3d-4c8a-a1e2-3f4b5c6d7e8f'
const CLAUDE_LAST_LINE = Date.parse('2026-11-15T11:06:42.000Z')
const OMP = '01a1e0dd-c6d6-7423-927a-00d64802c690'
const OMP_FORK = '01a1e0dd-c6d6-7423-927a-00d64802c691'
const SETTLE = 15 * 60_000
const ATTEMPT = `at_${'0'.repeat(25)}a`
const FOLDER = '/repos/dm'
const T0 = Date.parse('2026-11-15T09:00:00.000Z')
const iso = (min: number): string => new Date(T0 + min * 60_000).toISOString()
const jsonl = (lines: unknown[]): string => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`

const dirs: string[] = []
const dbs: Db[] = []

afterEach(() => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) removeScratch(dir)
})

const chatOf = (overrides: Partial<ChatRecord> = {}): ChatRecord => ({
  id: 'chat_usage', folder: FOLDER, agent: 'claude', role: 'worker', allowSave: false, model: null, title: 'Chat', sessionId: CLAUDE,
  createdAt: iso(0), updatedAt: iso(0), ...overrides
})
const OMP_CHAT = chatOf({ agent: 'omp', sessionId: null })

type Options = Parameters<typeof createSessionUsage>[0]

function setup(overrides: Partial<Options> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'dm-session-usage-'))
  dirs.push(userData)
  const config = join(userData, 'claude-config')
  const db = openAppDatabase(userData)
  dbs.push(db)
  const logged: string[] = []
  const lookups: [string, string][] = []
  const clock = { now: CLAUDE_LAST_LINE + SETTLE }
  const ledger = createUsageLedger({ db, log: { error: () => undefined } })
  const usage = createSessionUsage({
    ledger,
    userData,
    env: { CLAUDE_CONFIG_DIR: config },
    platform: process.platform,
    agentKind: (chat) => chat.agent as AgentView['kind'],
    ticketKeyOfAttempt: async (folder, attemptId) => {
      lookups.push([folder, attemptId])
      return 'DM-1'
    },
    now: () => clock.now,
    log: { warn: (line) => void logged.push(line) },
    ...overrides
  })
  const sessions = (chat = OMP_CHAT): string => ompFilePaths(userData, chat.id).sessionDir
  return {
    userData, clock, ledger, usage, logged, lookups, sessions,
    rows: () => ledger.rows({}),
    keys: () => ledger.rows({}).map((row) => row.dedupeKey).sort(),
    /** Copies the recorded Claude session to where Claude Code keeps the sessions of `folder`. */
    claudeFixture: (folder = FOLDER) => cpSync(join(FIXTURES, 'claude'), join(config, 'projects', claudeProjectName(folder)), { recursive: true }),
    ompFixture: (chat = OMP_CHAT) => cpSync(join(FIXTURES, 'omp'), sessions(chat), { recursive: true }),
    writeClaude: (lines: unknown[]) => write(join(config, 'projects', claudeProjectName(FOLDER), `${CLAUDE}.jsonl`), lines),
    /** Writes one OMP session file below the chat's session folder. */
    writeOmp: (name: string, lines: unknown[]) => write(join(sessions(), name), lines)
  }
}

function write(path: string, lines: unknown[]): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, jsonl(lines))
}

const ompName = (id: string): string => `2026-11-15T09-00-00-000Z_${id}`
const ompHeader = (id: string, min: number, extra: Record<string, unknown> = {}) => ({ type: 'session', version: 3, id, timestamp: iso(min), ...extra })
const ompMessage = (id: string, min: number) => ({
  type: 'message', id, timestamp: iso(min),
  message: { role: 'assistant', model: 'claude-opus-5-5', usage: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0, totalTokens: 10, cost: { total: 0.5 } } }
})

describe('DM-1382 c1, c2: a Claude Code chat', () => {
  it('records each message once, subagents included, and nothing the second time', async () => {
    const t = setup()
    t.claudeFixture()
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 6, skipped: 0 })
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 0, skipped: 6 })
    expect(t.keys()).toEqual([
      `claude:${CLAUDE}:agent-a1b2c3:msg_s1`, `claude:${CLAUDE}:agent-a1b2c3:msg_s2`,
      `claude:${CLAUDE}:main:msg_m1`, `claude:${CLAUDE}:main:msg_m2`, `claude:${CLAUDE}:main:msg_m3`, `claude:${CLAUDE}:main:msg_m4`
    ])
    expect(t.logged).toEqual([])
  })

  it("stores the message's own model, time and counts, with no invented cost", async () => {
    const t = setup()
    t.claudeFixture()
    await t.usage.collect(chatOf())
    expect(t.rows()[0]).toMatchObject({
      at: '2026-11-15T10:00:02.400Z', host: 'claude', source: 'session_file', model: 'claude-opus-4-1', billing: 'unknown',
      inputTokens: 3, cachedInputTokens: 12_000, cacheWriteTokens: 2048, outputTokens: 410, reasoningTokens: null, totalTokens: 14_461,
      // Opus 4.1 per million: 3 x $15 + 12,000 x $1.50 + 2,048 x $18.75 + 410 x $75 = 87,195 millionths of a dollar.
      costUsd: expect.closeTo(0.087195, 10), costSource: 'price_table'
    })
  })

  it('leaves the unsettled last message for the collect after it settles, and then records it once', async () => {
    const t = setup()
    t.claudeFixture()
    t.clock.now = CLAUDE_LAST_LINE + 60_000
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 5, skipped: 0 })
    expect(t.keys()).not.toContain(`claude:${CLAUDE}:main:msg_m4`)
    t.clock.now = CLAUDE_LAST_LINE + SETTLE
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 1, skipped: 5 })
    expect(t.keys()).toContain(`claude:${CLAUDE}:main:msg_m4`)
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 0, skipped: 6 })
  })

  it("records a turn's finished last message at once, and no message Claude Code wrote itself", async () => {
    const t = setup()
    const line = (min: number, id: string, model: string, stop: string) => ({
      type: 'assistant', sessionId: CLAUDE, uuid: id, timestamp: iso(min),
      message: { id, role: 'assistant', model, stop_reason: stop, content: [], usage: { input_tokens: 1, output_tokens: 2 } }
    })
    t.writeClaude([line(1, 'error', '<synthetic>', 'stop_sequence'), line(2, 'real', 'claude-opus', 'end_turn')])
    t.clock.now = Date.parse(iso(2)) + 1000
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 1, skipped: 0 })
    expect(t.keys()).toEqual([`claude:${CLAUDE}:main:real`])
  })
})

describe('DM-1382 c3: whose usage a row is', () => {
  it("carries the chat's folder, epic, run and card, and a subagent's attempt and ticket key from its claim token", async () => {
    const t = setup()
    t.claudeFixture()
    await t.usage.collect(chatOf({ epicId: 'ep_1', runId: 'rn_1', cardId: 'cd_1' }))
    const owner = { folder: FOLDER, chatId: 'chat_usage', epicId: 'ep_1', runId: 'rn_1', cardId: 'cd_1' }
    const subagent = t.rows().filter((row) => row.dedupeKey.includes(':agent-a1b2c3:'))
    const main = t.rows().filter((row) => row.dedupeKey.includes(':main:'))
    expect(subagent).toHaveLength(2)
    expect(main).toHaveLength(4)
    for (const row of subagent) expect(row).toMatchObject({ ...owner, attemptId: ATTEMPT, ticketKey: 'DM-1' })
    for (const row of main) expect(row).toMatchObject({ ...owner, attemptId: null, ticketKey: null })
    expect(JSON.stringify(t.rows())).not.toContain('fixtureSecret')
  })

  it('a chat without epic, run or card has null there, and a cult member chat records under its folder', async () => {
    const t = setup()
    t.claudeFixture()
    await t.usage.collect(chatOf({ cultRunId: 'cr_1', cultRole: 'acolyte' }))
    expect(t.rows()[0]).toMatchObject({ folder: FOLDER, chatId: 'chat_usage', epicId: null, runId: null, cardId: null })
  })
})

describe('DM-1382 c3: the ticket key of an attempt', () => {
  it('follows a worker to its next attempt, and looks each found ticket key up once, in the folder of the chat', async () => {
    const t = setup()
    t.ompFixture()
    await t.usage.collect(OMP_CHAT)
    await t.usage.collect(OMP_CHAT)
    // The worker's claim changes when the server answers its first heartbeat for the next attempt.
    const next = `at_${'0'.repeat(25)}b`
    const attempts = (thread: string) => t.rows().filter((row) => row.dedupeKey.includes(`:${thread}:`)).map((row) => row.attemptId)
    expect(attempts('DM-1Worker')).toEqual([ATTEMPT, ATTEMPT, ATTEMPT, ATTEMPT, next, next])
    expect(attempts('DM-1Helper')).toEqual([ATTEMPT])
    expect(t.lookups).toEqual([[FOLDER, ATTEMPT], [FOLDER, next]])
  })

  it.each([
    ['answers null', () => Promise.resolve(null)],
    ['rejects', () => Promise.reject(new Error('closed'))],
    ['throws', () => { throw new Error('untracked') }]
  ])('a lookup that %s still records the attempt, and is asked again at the next collect', async (_label, answer: () => Promise<string | null>) => {
    let asked = 0
    const t = setup({ ticketKeyOfAttempt: () => { asked += 1; return answer() } })
    t.claudeFixture()
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 6, skipped: 0 })
    expect(t.rows().filter((row) => row.attemptId === ATTEMPT).map((row) => row.ticketKey)).toEqual([null, null])
    expect(asked).toBe(1)
    await t.usage.collect(chatOf())
    expect(asked).toBe(2)
  })

  it('a project-less chat is read from its scratch folder, with a null folder and no ticket lookup', async () => {
    const t = setup()
    const chat = chatOf({ folder: null })
    t.claudeFixture(scratchFolderPath(t.userData, chat.id))
    expect(await t.usage.collect(chat)).toEqual({ recorded: 6, skipped: 0 })
    expect(new Set(t.rows().map((row) => row.folder))).toEqual(new Set([null]))
    expect(t.rows().filter((row) => row.attemptId === ATTEMPT).map((row) => row.ticketKey)).toEqual([null, null])
    expect(t.lookups).toEqual([])
  })
})

describe('DM-1382 c1: an OMP chat', () => {
  it("records every thread with the sample's model and the host's cost", async () => {
    const t = setup()
    t.ompFixture()
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 12, skipped: 0 })
    const row = (thread: string, key: string) => t.rows().find((item) => item.dedupeKey === `omp:${OMP}:${thread}:${key}`)
    expect(row('main', '00000001')).toMatchObject({ host: 'omp', source: 'session_file', model: 'claude-opus-5-5', totalTokens: 33_495, costUsd: 0.27132799999999996, costSource: 'host' })
    expect(row('DM-1Review', '0000001d')).toMatchObject({ model: 'claude-fable-5-2', totalTokens: 71_591, costUsd: 0.0198538, costSource: 'host', attemptId: null })
    // The helper holds no claim of its own: it works for the attempt of the worker that started it.
    expect(row('DM-1Helper', '0000001a')).toMatchObject({ attemptId: ATTEMPT, ticketKey: 'DM-1' })
  })

  it('a forked session counts the shared history once and the new requests of both files', async () => {
    const t = setup()
    const shared = [ompMessage('e1', 1), ompMessage('e2', 2)]
    const worker = [ompHeader('sub', 1, { parentSession: `/x/${ompName(OMP)}.jsonl` }), ompMessage('w1', 2)]
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ...shared, ompMessage('e3', 20)])
    t.writeOmp(`${ompName(OMP)}/Worker.jsonl`, worker)
    t.writeOmp(`${ompName(OMP_FORK)}.jsonl`, [ompHeader(OMP_FORK, 10, { parentSession: `/x/${ompName(OMP)}.jsonl` }), ...shared, ompMessage('f1', 11)])
    t.writeOmp(`${ompName(OMP_FORK)}/Worker.jsonl`, worker)
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 5, skipped: 0 })
    expect(t.keys()).toEqual([`omp:${OMP}:Worker:w1`, `omp:${OMP}:main:e1`, `omp:${OMP}:main:e2`, `omp:${OMP}:main:e3`, `omp:${OMP_FORK}:main:f1`])
  })

  it('records every main session of the chat, and a session folder moved aside without duplicates', async () => {
    const t = setup()
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ompMessage('e1', 1)])
    t.writeOmp(`${ompName(OMP_FORK)}.jsonl`, [ompHeader(OMP_FORK, 0), ompMessage('e1', 2)])
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 2, skipped: 0 })
    renameSync(t.sessions(), `${t.sessions()}.old-5`)
    const fresh = '01a1e0dd-c6d6-7423-927a-00d64802c692'
    t.writeOmp(`${ompName(fresh)}.jsonl`, [ompHeader(fresh, 3), ompMessage('e1', 4)])
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 1, skipped: 2 })
    expect(t.keys()).toEqual([`omp:${OMP}:main:e1`, `omp:${OMP_FORK}:main:e1`, `omp:${fresh}:main:e1`])
  })
})

describe('DM-1382: requests the ledger would refuse', () => {
  it.each([['a name that reads like a credential', 'Secret'], ['a name too long for the ledger', 'W'.repeat(160)]])('%s is stored under a stable hash of it', async (_label, name) => {
    const t = setup()
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ompMessage('e1', 1)])
    t.writeOmp(`${ompName(OMP)}/${name}.jsonl`, [ompHeader('sub', 1, { parentSession: `/x/${ompName(OMP)}.jsonl` }), ompMessage('s1', 2), ompMessage('s2', 3)])
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 3, skipped: 0 })
    const hashed = t.keys().filter((key) => !key.includes(':main:'))
    expect(hashed.map((key) => key.replace(/:[0-9a-f]{16}:/, ':<hash>:'))).toEqual([`omp:${OMP}:<hash>:s1`, `omp:${OMP}:<hash>:s2`])
    expect(new Set(hashed.map((key) => key.split(':')[2])).size).toBe(1)
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 0, skipped: 3 })
    expect(t.logged).toEqual([])
  })

  it('a refused row is skipped and logged once without its text, and the rest is recorded', async () => {
    const t = setup()
    const refused = (id: string, min: number) => {
      const line = ompMessage(id, min)
      return { ...line, message: { ...line.message, model: '/Users/me/model' } }
    }
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ompMessage('e1', 1), refused('e2', 2), refused('e3', 3), ompMessage('e4', 4)])
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 2, skipped: 2 })
    expect(t.keys()).toEqual([`omp:${OMP}:main:e1`, `omp:${OMP}:main:e4`])
    expect(t.logged).toHaveLength(1)
    expect(t.logged[0]).toContain('chat_usage')
    expect(t.logged[0]).not.toContain('/Users/')
  })
})

describe('DM-1382 c5: missing and unreadable session files', () => {
  it.each([
    ['a Claude Code chat whose session has no file', chatOf()],
    ['a Claude Code chat without a session id', chatOf({ sessionId: null })],
    ['an OMP chat without a session folder', OMP_CHAT]
  ])('%s records nothing and logs once', async (_label, chat) => {
    const t = setup()
    expect(await t.usage.collect(chat)).toEqual({ recorded: 0, skipped: 0 })
    expect(await t.usage.collect(chat)).toEqual({ recorded: 0, skipped: 0 })
    expect(t.rows()).toEqual([])
    expect(t.logged).toHaveLength(1)
    expect(t.logged[0]).toContain('chat_usage')
  })

  it('logs again only after a read has succeeded in between', async () => {
    const t = setup()
    await t.usage.collect(OMP_CHAT)
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ompMessage('e1', 1)])
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 1, skipped: 0 })
    expect(t.logged).toHaveLength(1)
    renameSync(t.sessions(), join(t.userData, 'elsewhere'))
    await t.usage.collect(OMP_CHAT)
    await t.usage.collect(OMP_CHAT)
    expect(t.logged).toHaveLength(2)
  })

  it('an unreadable file is logged without its path and does not stop the other sessions of the chat', async () => {
    const t = setup()
    t.writeOmp(`${ompName(OMP)}.jsonl`, [ompHeader(OMP, 0), ompMessage('e1', 1)])
    // A folder of that name: reading it as a file fails on every platform.
    mkdirSync(join(t.sessions(), `${ompName(OMP_FORK)}.jsonl`))
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 1, skipped: 0 })
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 0, skipped: 1 })
    expect(t.logged).toHaveLength(1)
    expect(t.logged[0]).not.toContain(OMP_FORK)
    expect(t.logged[0]).not.toContain(t.userData)
  })

  it('a session folder that cannot be listed records nothing and logs once', async () => {
    const t = setup()
    mkdirSync(dirname(t.sessions()), { recursive: true })
    writeFileSync(t.sessions(), 'not a folder')
    expect(await t.usage.collect(OMP_CHAT)).toEqual({ recorded: 0, skipped: 0 })
    expect(t.logged).toHaveLength(1)
    expect(t.logged[0]).not.toContain(t.userData)
  })
})

describe('DM-1382: chats whose sessions are not read', () => {
  it.each(['codex', 'cursor', 'autonomous', 'antigravity', 'custom'] as const)('a %s chat records nothing and logs nothing', async (kind) => {
    const t = setup({ agentKind: () => kind })
    t.claudeFixture()
    expect(await t.usage.collect(chatOf())).toEqual({ recorded: 0, skipped: 0 })
    expect(t.rows()).toEqual([])
    expect(t.logged).toEqual([])
  })
})

describe('DM-1382: collects of one chat run one after another', () => {
  /** A read step the test answers by hand, in the order it was asked. */
  function heldReads() {
    const held: { file: string; answer: (samples: SessionSample[]) => void; fail: (error: Error) => void }[] = []
    const read = ({ file }: { file: string }) => new Promise<SessionSample[]>((answer, fail) => void held.push({ file, answer, fail }))
    return { held, read }
  }
  const turns = async (): Promise<void> => { await new Promise((done) => setImmediate(done)) }

  it('a second collect of the chat starts after the first, even a failed one, while another chat goes ahead', async () => {
    const { held, read } = heldReads()
    const t = setup({ read })
    const other = chatOf({ id: 'chat_other', agent: 'omp', sessionId: null })
    t.ompFixture()
    t.ompFixture(other)
    const first = t.usage.collect(OMP_CHAT)
    const second = t.usage.collect(OMP_CHAT)
    const third = t.usage.collect(other)
    await turns()
    expect(held.map(({ file }) => file.includes('chat_other'))).toEqual([false, true])
    held[1]?.answer([])
    expect(await third).toEqual({ recorded: 0, skipped: 0 })
    held[0]?.fail(new Error(`cannot read ${t.sessions()}`))
    expect(await first).toEqual({ recorded: 0, skipped: 0 })
    await turns()
    expect(held).toHaveLength(3)
    held[2]?.answer(readSessionSamples({ host: 'omp', file: held[2].file, asOf: t.clock.now }))
    expect(await second).toEqual({ recorded: 12, skipped: 0 })
    expect(t.logged).toHaveLength(1)
    expect(t.logged[0]).not.toContain(t.userData)
  })

  it('a collect that throws does not stop the next one', async () => {
    let calls = 0
    const t = setup({ agentKind: () => { calls += 1; if (calls === 1) throw new Error('no agent'); return 'claude' } })
    t.claudeFixture()
    const first = t.usage.collect(chatOf())
    const second = t.usage.collect(chatOf())
    await expect(first).rejects.toThrow('no agent')
    expect(await second).toEqual({ recorded: 6, skipped: 0 })
  })
})

describe('DM-1393: recording a long chat', () => {
  const sample = (index: number): SessionSample => ({
    host: 'omp', sessionId: OMP, thread: 'main', key: `e${index}`, at: T0, model: null, attemptId: null,
    breakdown: breakdownOf('omp', { input: 1, output: 1 })
  })
  const samples = Array.from({ length: 250 }, (_, index) => sample(index))

  it('yields to the event loop after every 100 rows and records them all', async () => {
    const perTurn = [0]
    const t = setup({ read: () => samples, ledger: { record: () => { perTurn[perTurn.length - 1] = (perTurn.at(-1) ?? 0) + 1; return { recorded: true } } } })
    t.ompFixture()
    let done = false
    const collecting = t.usage.collect(OMP_CHAT).finally(() => { done = true })
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve))
      perTurn.push(0)
    }
    expect(await collecting).toEqual({ recorded: samples.length, skipped: 0 })
    expect(Math.max(...perTurn)).toBe(100)
  })

  it('records no further batch once stopped', async () => {
    let recorded = 0
    const t = setup({ read: () => samples, stopped: () => recorded >= 100, ledger: { record: () => { recorded += 1; return { recorded: true } } } })
    t.ompFixture()
    await t.usage.collect(OMP_CHAT)
    expect(recorded).toBe(100)
  })
})

describe('DM-1382: the read step', () => {
  it('the samples of the read step survive a structured clone, so a worker thread can send them', () => {
    const samples = readSessionSamples({ host: 'claude', file: join(FIXTURES, 'claude', `${CLAUDE}.jsonl`), asOf: CLAUDE_LAST_LINE + SETTLE })
    expect(samples).toHaveLength(6)
    expect(structuredClone(samples)).toEqual(samples)
    expect(JSON.stringify(samples)).not.toContain('fixtureSecret')
  })
})
