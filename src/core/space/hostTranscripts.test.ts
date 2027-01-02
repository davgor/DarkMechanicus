import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { claimedAttemptId, detectHost, readAntigravityTranscript, readClaudeTranscript, readOmpTranscript } from './hostTranscripts'

const fixture = (path: string): string => readFileSync(new URL(`./fixtures/usage/${path}`, import.meta.url), 'utf8')
const CLAUDE = '6f1c2a4e-9b3d-4c8a-a1e2-3f4b5c6d7e8f'
const CLAUDE_MAIN = { name: `${CLAUDE}.jsonl`, text: fixture(`claude/${CLAUDE}.jsonl`) }
const CLAUDE_SUB = { name: 'agent-a1b2c3.jsonl', text: fixture(`claude/${CLAUDE}/subagents/agent-a1b2c3.jsonl`) }
const CLAUDE_LAST_LINE = Date.parse('2026-11-15T11:06:42.000Z')
const SETTLE = 15 * 60_000

const T0 = Date.parse('2026-11-15T09:00:00.000Z')
const iso = (min: number): string => new Date(T0 + min * 60_000).toISOString()
const jsonl = (lines: unknown[]): string => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
const RUN_A = `rn_${'0'.repeat(25)}a`
const RUN_B = `rn_${'0'.repeat(25)}b`
const ATTEMPT_A = `at_${'0'.repeat(25)}a`
const ATTEMPT_B = `at_${'0'.repeat(25)}b`

/** An OMP main session whose one bash call ran `command` and was answered with `answer`. */
function ompMain(command: string, answer: string, isError = false): string {
  return jsonl([
    { type: 'session', version: 3, id: 'sess-1', timestamp: iso(0) },
    { type: 'message', id: 'e1', timestamp: iso(1), message: { role: 'assistant', model: 'm', usage: { input: 2, output: 8, cacheRead: 0, cacheWrite: 0, totalTokens: 10 }, timestamp: T0 + 50_000, completedAt: T0 + 60_000, content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command } }] } },
    { type: 'message', id: 'e2', timestamp: iso(2), message: { role: 'toolResult', toolCallId: 'c1', isError, content: [{ type: 'text', text: answer }] } }
  ])
}

function mainLinks(command: string, answer: string, isError = false): string[] {
  const transcript = readOmpTranscript({ name: 'main.jsonl', text: ompMain(command, answer, isError) }, [])
  return transcript.threads[0]?.runLinks.map((link) => link.runId) ?? []
}

describe('DM-173 c2: session links drawn from the transcript', () => {
  it('a start_run answer citing another run id links only the run it started', () => {
    const answer = JSON.stringify({ ok: true, data: { id: RUN_A, tickets: [{ body: `continues the work of ${RUN_B}` }] } })
    expect(mainLinks(`dm call start_run '{"epicId":"ep"}'`, answer)).toEqual([RUN_A])
  })

  it('a claim_ticket answer citing another run id links only the run its arguments name', () => {
    const answer = JSON.stringify({ ok: true, data: { ticket: { body: `see run ${RUN_B}` } } })
    expect(mainLinks(`dm call claim_ticket '{"runId":"${RUN_A}"}'`, answer)).toEqual([RUN_A])
  })

  it('a refused run call links nothing', () => {
    expect(mainLinks(`dm call claim_ticket '{"runId":"${RUN_A}"}'`, '{"ok": false, "error": {"code": "conflict"}}')).toEqual([])
    expect(mainLinks(`dm call claim_ticket '{"runId":"${RUN_A}"}'`, '{"ok": true}', true)).toEqual([])
  })

  it('a spawn prompt with one claim token binds its attempt, never keeping the secret; one naming two attempts binds none', () => {
    const sub = (task: string) =>
      readOmpTranscript({ name: 'main.jsonl', text: ompMain('ls', 'ok') }, [
        { name: 'W.jsonl', text: jsonl([{ type: 'session', version: 3, id: 'sess-2', timestamp: iso(3), parentSession: 'C:\\x\\main.jsonl' }, { type: 'session_init', id: 'i', timestamp: iso(3), task }]) }
      ]).threads[1]
    const one = sub(`claimToken ${ATTEMPT_A}.secretValue123`)
    expect(one?.claims).toEqual([{ at: T0 + 3 * 60_000, attemptId: ATTEMPT_A }])
    expect(JSON.stringify(one)).not.toContain('secretValue123')
    expect(sub(`${ATTEMPT_A}.secretValue123 and ${ATTEMPT_B}.otherSecret456`)?.claims).toEqual([])
  })
})

describe('DM-173 c1: Claude Code recorded fixture', () => {
  it('a message streamed as several lines counts once (3 + 2048 + 12000 + 410 = 14461)', () => {
    const main = readClaudeTranscript(CLAUDE_MAIN, [CLAUDE_SUB], { asOf: CLAUDE_LAST_LINE + 60_000, settleMs: SETTLE }).threads.find((thread) => thread.name === 'main')
    expect(main?.usage[0]?.breakdown.total).toBe(14_461)
    expect(main?.usage.map((item) => item.breakdown.total)).toEqual([14_461, 14_573, 14_445])
  })

  it('the last message still being written waits (pending, 3 samples) until the thread settles (4 samples)', () => {
    const early = readClaudeTranscript(CLAUDE_MAIN, [CLAUDE_SUB], { asOf: CLAUDE_LAST_LINE + 60_000, settleMs: SETTLE }).threads.find((thread) => thread.name === 'main')
    const late = readClaudeTranscript(CLAUDE_MAIN, [CLAUDE_SUB], { asOf: CLAUDE_LAST_LINE + SETTLE, settleMs: SETTLE }).threads.find((thread) => thread.name === 'main')
    expect(early?.pendingUsage).toBe(true)
    expect(early?.usage).toHaveLength(3)
    expect(late?.pendingUsage).toBe(false)
    expect(late?.usage.map((item) => item.breakdown.total)).toEqual([14_461, 14_573, 14_445, 14_457])
  })

  it('the sidechain is its own child thread of main, holding the spawn claim', () => {
    const sub = readClaudeTranscript(CLAUDE_MAIN, [CLAUDE_SUB], { asOf: CLAUDE_LAST_LINE + SETTLE, settleMs: SETTLE }).threads.find((thread) => thread.name === 'agent-a1b2c3')
    expect(sub?.parent).toBe('main')
    expect(sub?.usage.map((item) => item.breakdown.total)).toEqual([5904, 7602])
    expect(new Set(sub?.claims.map((item) => item.attemptId))).toEqual(new Set([`at_${'0'.repeat(25)}a`]))
  })

  it('a tool running past the settle time keeps its span open until its result', () => {
    const line = (s: number, extra: Record<string, unknown>) => ({ sessionId: 's', uuid: `u${s}`, timestamp: new Date(T0 + s * 1000).toISOString(), isSidechain: false, ...extra })
    const lines = [
      line(0, { type: 'user', message: { role: 'user', content: 'Run the tests.' } }),
      line(2, { type: 'assistant', message: { id: 'm1', role: 'assistant', usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 9 }, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use' } })
    ]
    const during = readClaudeTranscript({ name: 's.jsonl', text: jsonl(lines) }, [], { asOf: T0 + 40 * 60_000, settleMs: SETTLE }).threads[0]
    expect(during?.activity).toContainEqual({ start: T0 + 2000, end: null })
    const done = line(45 * 60, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
    const after = readClaudeTranscript({ name: 's.jsonl', text: jsonl([...lines, done]) }, [], { asOf: T0 + 90 * 60_000, settleMs: SETTLE }).threads[0]
    expect(after?.activity.some((interval) => interval.end === null)).toBe(false)
    expect(after?.activity).toContainEqual({ start: T0 + 2000, end: T0 + 45 * 60_000 })
  })
})

describe('DM-1382: finalOnly leaves out a Claude Code message that may still grow', () => {
  const USAGE = { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 9 }
  const line = (s: number, extra: Record<string, unknown>) => ({ sessionId: 's', uuid: `u${s}`, timestamp: new Date(T0 + s * 1000).toISOString(), ...extra })
  const prompt = (s: number, extra: Record<string, unknown> = {}) => line(s, { type: 'user', message: { role: 'user', content: 'go' }, ...extra })
  const answer = (s: number, id: string, stop: string | null, extra: Record<string, unknown> = {}) =>
    line(s, { type: 'assistant', message: { id, role: 'assistant', model: 'claude-opus', usage: USAGE, content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: {} }], stop_reason: stop }, ...extra })
  const result = (s: number, id: string, extra: Record<string, unknown> = {}) =>
    line(s, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: 'ok' }] }, ...extra })
  const SIDE = { isSidechain: true, agentId: 'a1' }

  /** Each thread's counted message keys and whether one waits, read `after` milliseconds past T0. */
  function read(lines: unknown[], after: number, finalOnly?: true) {
    const { threads } = readClaudeTranscript({ name: 's.jsonl', text: jsonl(lines) }, [], { asOf: T0 + after, settleMs: SETTLE, finalOnly })
    return Object.fromEntries(threads.map((thread) => [thread.name, { keys: thread.usage.map((item) => item.key), pending: thread.pendingUsage }]))
  }

  it('a last message that names its stop reason counts at once', () => {
    expect(read([prompt(0), answer(2, 'm1', 'end_turn')], 3000, true)).toEqual({ main: { keys: ['m1'], pending: false } })
  })

  it('a last message without a stop reason waits, and counts once the thread has been quiet for settleMs', () => {
    const lines = [prompt(0), answer(2, 'm1', 'tool_use'), result(3, 'm1'), answer(5, 'm2', null)]
    expect(read(lines, 5000 + SETTLE - 1, true)).toEqual({ main: { keys: ['m1'], pending: true } })
    expect(read(lines, 5000 + SETTLE, true)).toEqual({ main: { keys: ['m1', 'm2'], pending: false } })
  })

  it('a message streamed in several lines is judged by its latest line', () => {
    expect(read([prompt(0), answer(2, 'm1', null), answer(3, 'm1', 'tool_use')], 4000, true)).toEqual({ main: { keys: ['m1'], pending: false } })
  })

  it('a last message without a stop reason still waits when a tool result follows it', () => {
    expect(read([prompt(0), answer(2, 'm1', null), result(3, 'm1')], 4000, true)).toEqual({ main: { keys: [], pending: true } })
  })

  it('in a subagent, only the last message waits for a stop reason', () => {
    const lines = [prompt(0, SIDE), answer(2, 'a', null, SIDE), result(3, 'a', SIDE), answer(4, 'b', null, SIDE)]
    expect(read(lines, 5000, true)).toEqual({ 'agent-a1': { keys: ['a'], pending: true } })
  })

  it('a quiet main thread does not settle a subagent still running', () => {
    const minutes20 = 20 * 60
    const lines = [prompt(0), answer(1, 'm1', null), prompt(2, SIDE), answer(minutes20, 'a', null, SIDE)]
    expect(read(lines, minutes20 * 1000 + 1000, true)).toEqual({ main: { keys: ['m1'], pending: false }, 'agent-a1': { keys: [], pending: true } })
  })

  it('a thread without any assistant message has nothing waiting', () => {
    expect(read([prompt(0)], 1000, true)).toEqual({ main: { keys: [], pending: false } })
  })

  it('without the option the same inputs read as before: a last assistant line waits, a tool result releases it', () => {
    expect(read([prompt(0), answer(2, 'm1', 'end_turn')], 3000)).toEqual({ main: { keys: [], pending: true } })
    expect(read([prompt(0), answer(2, 'm1', null), result(3, 'm1')], 4000)).toEqual({ main: { keys: ['m1'], pending: false } })
    expect(read([prompt(0), answer(2, 'm1', null)], 2000 + SETTLE)).toEqual({ main: { keys: ['m1'], pending: false } })
  })
})

it('exports the unchanged historical attempt-id attribution helper', () => {
  expect(claimedAttemptId('no claim')).toBeNull()
  for (const malformed of ['at_short.secretA', `${ATTEMPT_A}.short`, `prefix${ATTEMPT_A}.secretA`, `${ATTEMPT_A}x.secretA`]) {
    expect(claimedAttemptId(malformed)).toBeNull()
  }
  expect(claimedAttemptId(`${ATTEMPT_A}.secretA`)).toBe(ATTEMPT_A)
  expect(claimedAttemptId(`${ATTEMPT_A}.secretA ${ATTEMPT_A}.secretA`)).toBe(ATTEMPT_A)
  expect(claimedAttemptId(`${ATTEMPT_A}.secretA ${ATTEMPT_B}.secretB`)).toBeNull()
  // Historical attribution reads ids, not verification credentials. Private translator claims are stricter.
  expect(claimedAttemptId(`${ATTEMPT_A}.secretA ${ATTEMPT_A}.secretB`)).toBe(ATTEMPT_A)
})

describe('DM-1240: Antigravity transcript (sample from the integration probe, docs/reports/antigravity-integration.md P3)', () => {
  const MAIN = fixture('antigravity/main-session.transcript.jsonl')
  const TEXT_ONLY = fixture('antigravity/text-only-session.transcript.jsonl')
  const main = readAntigravityTranscript(MAIN, [], 'sess-agy').threads[0]
  const sec = (iso: string): number => Date.parse(iso)

  it('c1: one sample per model row, with its tokens and model; total = input + cached input + output (hand-summed)', () => {
    expect(main?.usage.map((item) => item.key)).toEqual(['step-1', 'step-7', 'step-13', 'step-75', 'step-77'])
    expect(main?.usage.map((item) => [item.breakdown.input, item.breakdown.cachedInput, item.breakdown.output])).toEqual([
      [13_169, 0, 570],
      [18_396, 13_170, 1027],
      [22_321, 31_567, 613],
      [7512, 148_855, 486],
      [2683, 154_318, 607]
    ])
    expect(new Set(main?.usage.map((item) => item.model))).toEqual(new Set(['gemini-4-neon-high']))
    expect(main?.usage.map((item) => item.breakdown.total)).toEqual([13_739, 32_593, 54_501, 156_853, 157_608])
    // 64081 input + 347910 cached input + 3303 output
    expect(main?.usage.reduce((sum, item) => sum + (item.breakdown.total ?? 0), 0)).toBe(415_294)
    expect(main?.usage[0]?.at).toBe(sec('2026-12-05T05:09:43Z'))
    expect(main?.usage.at(-1)?.at).toBe(sec('2026-12-05T05:16:40Z'))
  })

  it('a text-only session is one thread with one sample (11995 + 0 + 23)', () => {
    const read = readAntigravityTranscript(TEXT_ONLY, [], 'text-only')
    expect(read).toMatchObject({ host: 'antigravity', sessionId: 'text-only' })
    expect(read.threads).toHaveLength(1)
    expect(read.threads[0]?.usage.map((item) => item.breakdown.total)).toEqual([12_018])
  })

  it('c3: active time covers the steps of a turn and leaves the idle gap before the next user input out', () => {
    const active = (main?.activity ?? []).reduce((sum, span) => sum + ((span.end ?? 0) - span.start), 0)
    // 5 + 1 + 10 + 5 + 30 + 15 + 178 + 165 seconds between steps; the 8 seconds from the final answer (75) to the next input (76) are idle.
    expect(active).toBe(409_000)
    expect(main?.activity.some((span) => span.start === sec('2026-12-05T05:16:32Z'))).toBe(false)
  })

  it('tolerates a torn last line and blank lines, and reads an empty file as an empty thread', () => {
    const torn = readAntigravityTranscript(`${MAIN}\n\n{"step_index":99,"source":"MODEL","type":"PLANNER_RESP`).threads[0]
    expect(torn?.usage).toHaveLength(5)
    expect(readAntigravityTranscript('').threads[0]).toMatchObject({ usage: [], activity: [], startedAt: 0 })
  })

  it('c2: detectHost names the transcript, and OMP and Claude Code files stay as they were', () => {
    expect(detectHost(MAIN)).toBe('antigravity')
    expect(detectHost(TEXT_ONLY)).toBe('antigravity')
    expect(detectHost(jsonl([{ type: 'session', version: 3, id: 's', timestamp: iso(0) }]))).toBe('omp')
    expect(detectHost(CLAUDE_MAIN.text)).toBe('claude_code')
    expect(detectHost('{"hello":1}\nnot json')).toBeNull()
  })
})

const AGY_MAIN = fixture('antigravity/main-session.transcript.jsonl')
const row = (step: number, sec: number, patch: Record<string, unknown>): Record<string, unknown> => ({ step_index: step, source: 'MODEL', status: 'DONE', created_at: new Date(T0 + sec * 1000).toISOString(), ...patch })
const call = (name: string, args: Record<string, string>) => ({ name, args })
const planner = (step: number, sec: number, calls: unknown[]): Record<string, unknown> => row(step, sec, { type: 'PLANNER_RESPONSE', model: 'm', input_tokens: 1, cache_read_tokens: 0, output_tokens: 1, tool_calls: calls })
const dm = (runId: string): unknown => call('run_command', { CommandLine: JSON.stringify(`dm call claim_ticket '{"runId":"${runId}"}'`) })

describe('DM-1240: Antigravity run links from tool calls', () => {
  it('links a run from a dm call answered by the next step, and not from a refused, errored, running or detached answer', () => {
    const link = (answer: Record<string, unknown> | null, gap = 0): number => {
      const lines = [planner(1, 0, [dm(RUN_A)]), ...(answer === null ? [] : [{ ...answer, step_index: 2 + gap }])]
      return readAntigravityTranscript(jsonl(lines)).threads[0]?.runLinks.length ?? 0
    }
    expect(link(row(0, 5, { type: 'GENERIC', content: '{"ok": true}' }))).toBe(1)
    expect(link(row(0, 5, { type: 'GENERIC', content: '{"ok": false}' }))).toBe(0)
    expect(link(row(0, 5, { type: 'GENERIC', status: 'ERROR' }))).toBe(0)
    expect(link(row(0, 5, { type: 'GENERIC', status: 'RUNNING' }))).toBe(0)
    expect(link(row(0, 5, { type: 'GENERIC', content: '{"ok": true}' }), 3)).toBe(0)
    expect(link(null)).toBe(0)
  })

  it('pairs each call with the row at its own position', () => {
    const lines = [planner(1, 0, [call('read_file', {}), dm(RUN_B)]), row(2, 1, { type: 'GENERIC', content: 'file' }), row(3, 2, { type: 'GENERIC', content: '{"ok": true}' })]
    const thread = readAntigravityTranscript(jsonl(lines)).threads[0]
    expect(thread?.runLinks).toEqual([{ at: T0 + 2000, runId: RUN_B }])
  })
})

describe('DM-1240: Antigravity claims and subagent threads', () => {
  it('binds a claim token from user input, once per attempt, and none when two attempts are named', () => {
    const user = (step: number, sec: number, content: string): Record<string, unknown> => row(step, sec, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content })
    const one = readAntigravityTranscript(jsonl([user(0, 0, `<USER_REQUEST>claim ${ATTEMPT_A}.secretA</USER_REQUEST>`), user(1, 10, `again ${ATTEMPT_A}.secretA`)])).threads[0]
    expect(one?.claims).toEqual([{ at: T0, attemptId: ATTEMPT_A }])
    const two = readAntigravityTranscript(jsonl([user(0, 0, `${ATTEMPT_A}.secretA ${ATTEMPT_B}.secretB`)])).threads[0]
    expect(two?.claims).toEqual([])
  })

  it('reads a subagent conversation as a thread of main, named by its file; an open step keeps the last span open; ask_question is waiting', () => {
    const sub = jsonl([row(0, 0, { type: 'USER_INPUT', source: 'USER_EXPLICIT', content: `${ATTEMPT_A}.secretA` }), planner(1, 1, [call('ask_question', {})]), row(2, 100, { type: 'GENERIC', status: 'RUNNING' })])
    const read = readAntigravityTranscript(AGY_MAIN, [{ name: 'worker-1.jsonl', text: sub }])
    expect(read.threads.map((thread) => [thread.name, thread.parent])).toEqual([['main', null], ['worker-1', 'main']])
    const worker = read.threads[1]
    expect(worker?.claims).toEqual([{ at: T0, attemptId: ATTEMPT_A }])
    expect(worker?.activity).toEqual([{ start: T0, end: T0 + 1000 }, { start: T0 + 100_000, end: null }])
  })
})
