import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getRunMetrics, recordAttemptMetrics, recordRunMetrics } from '../core/services/metricReports'
import { HOST_USAGE_SUPPORT } from '../shared/domain/hostUsage'
import type { RunMetricsView, UsageMetric } from '../shared/domain/metrics'
import { makeBundle } from '../test/bundles'
import { claim, startedRun } from '../test/execution'
import { removeScratch } from '../test/removeScratch'
import { createTestClock, createTestCtx, type TestCtx, withRole } from '../test/testContext'
import type { UsageMode } from './args'
import { reportHostUsage } from './usage'

const T0 = Date.parse('2026-12-05T10:00:00.000Z')
/** Long after every activity: each thread has settled, so its numbers are final. */
const NOW = Date.parse('2026-12-06T00:00:00.000Z')
const iso = (sec: number): string => new Date(T0 + sec * 1000).toISOString()
const jsonl = (lines: unknown[]): string => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`

const scratches: string[] = []
afterEach(() => {
  for (const folder of scratches.splice(0)) removeScratch(folder)
})

function write(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  return path
}

function api(ctx: TestCtx) {
  const orchestrator = withRole(ctx, 'orchestrator')
  return {
    getRunMetrics: async (input: Parameters<typeof getRunMetrics>[1]) => getRunMetrics(orchestrator, input),
    recordAttemptMetrics: async (input: Parameters<typeof recordAttemptMetrics>[1]) => recordAttemptMetrics(orchestrator, input),
    recordRunMetrics: async (input: Parameters<typeof recordRunMetrics>[1]) => recordRunMetrics(orchestrator, input)
  }
}

const cellOf = (view: RunMetricsView, bucket: string, metric: UsageMetric) =>
  (bucket.startsWith('at_') ? view.attempts.find((item) => item.attemptId === bucket)?.usage : view.overheadByKind.find((item) => item.overhead === bucket)?.usage)?.find((item) => item.metric === metric)

const agyRow = (step: number, sec: number, patch: Record<string, unknown>): Record<string, unknown> => ({ step_index: step, source: 'MODEL', status: 'DONE', created_at: iso(sec), ...patch })

/** An Antigravity Magos session that claimed a ticket of `runId` (so it is linked to it) and used 2 x (100 + 50 + 20) tokens. */
function magosTranscript(runId: string): string {
  const planner = (step: number, sec: number, calls: unknown[]) => agyRow(step, sec, { type: 'PLANNER_RESPONSE', model: 'm', input_tokens: 100, cache_read_tokens: 50, output_tokens: 20, tool_calls: calls })
  const call = { name: 'run_command', args: { CommandLine: JSON.stringify(`dm call claim_ticket '{"runId":"${runId}"}'`) } }
  return jsonl([
    agyRow(0, 0, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'orchestrate' }),
    planner(1, 1, [call]),
    agyRow(2, 3, { type: 'GENERIC', content: '{"ok": true}' }),
    planner(3, 5, [])
  ])
}

/** An OMP child chat's session of `total` tokens whose first user input is `prompt`. */
function ompChild(prompt: string, total: number): string {
  return jsonl([
    { type: 'session', version: 3, id: 'child-session', timestamp: iso(10) },
    { type: 'message', id: 'u1', timestamp: iso(11), message: { role: 'user', content: [{ type: 'text', text: prompt }] } },
    { type: 'message', id: 'a1', timestamp: iso(12), message: { role: 'assistant', model: 'm', usage: { input: 1, output: total - 1, cacheRead: 0, cacheWrite: 0, totalTokens: total }, timestamp: T0 + 12_000, completedAt: T0 + 20_000, content: [] } }
  ])
}

interface Child {
  chatId: string
  host: 'omp' | 'antigravity'
  sessionFile: string | null
  label: string
}

/** A started run with one claimed attempt, and a scratch folder for the sessions. */
function startRun() {
  const ctx = createTestCtx({ clock: createTestClock('2026-12-05T09:59:00.000Z') })
  const { runId } = startedRun(ctx, { bundle: makeBundle([[1]]) })
  const attempt = claim(ctx, runId, 1, { leaseSeconds: 7200 })
  const folder = mkdtempSync(join(tmpdir(), 'dm-usage-hosts-'))
  scratches.push(folder)
  return { ctx, runId, attempt, folder }
}

function world(children: (folder: string, tokens: { attempt: string; claimToken: string }) => Child[]) {
  const { ctx, runId, attempt, folder } = startRun()
  const self = write(join(folder, '.gemini', 'antigravity-cli', 'brain', 'agy-session-1', '.system_generated', 'logs', 'transcript.jsonl'), magosTranscript(runId))
  const manifest = write(
    join(folder, 'host-sessions.json'),
    JSON.stringify({ version: 1, self: { host: 'antigravity', sessionFile: self }, children: children(folder, { attempt: attempt.attempt.id, claimToken: attempt.packet.claimToken }) })
  )
  const mode = (dryRun = false): UsageMode => ({ kind: 'usage', runId, sessionFile: null, hostSessions: manifest, billing: 'subscription', dryRun, unavailable: null })
  return { ctx, runId, attemptId: attempt.attempt.id, mode, folder, manifest }
}

describe('DM-1241: dm usage finds the session through DM_HOST_SESSIONS', () => {
  it("reads the manifest's Antigravity self and records host usage for the run's orchestration, not host_unavailable", async () => {
    const { ctx, runId, mode } = world(() => [])
    const methods = api(ctx)
    const dry = await reportHostUsage(methods, mode(true), NOW)
    expect([dry.host, dry.sessionId, dry.support, dry.dryRun, dry.created]).toEqual(['antigravity', 'agy-session-1', HOST_USAGE_SUPPORT.antigravity, true, 0])
    expect(dry.threads).toMatchObject([{ bucket: { kind: 'overhead', overhead: 'orchestration' }, tokensTotal: 340, settled: true }])
    const real = await reportHostUsage(methods, mode(), NOW)
    expect(real.created).toBeGreaterThan(0)
    expect(cellOf(await methods.getRunMetrics({ runId }), 'orchestration', 'tokens_total')).toMatchObject({ value: 340, coverage: 'observed' })
  })

  it("attributes a child chat's tokens to the attempt whose claim token its first input held, and records a second run once", async () => {
    const { ctx, runId, attemptId, mode } = world((folder, token) => [
      { chatId: 'ch_worker', host: 'omp', sessionFile: write(join(folder, 'omp', 'worker', '2026-12-05T10-00-10-000Z_01a1e0dd-c6d6-7423-927a-00d64802c690.jsonl'), ompChild(`Do the ticket. ${token.claimToken}`, 1000)), label: 'worker' }
    ])
    const methods = api(ctx)
    const first = await reportHostUsage(methods, mode(), NOW)
    const view = await methods.getRunMetrics({ runId })
    expect(cellOf(view, attemptId, 'tokens_total')).toMatchObject({ value: 1000 })
    expect(cellOf(view, attemptId, 'active_ms')?.value).toBe(8000)
    expect(cellOf(view, 'orchestration', 'tokens_total')?.value).toBe(340)
    expect(first.created).toBeGreaterThan(0)
    const again = await reportHostUsage(methods, mode(), NOW)
    expect([again.created, again.unchanged]).toEqual([0, first.created])
    expect(JSON.stringify(await methods.getRunMetrics({ runId }))).toBe(JSON.stringify(view))
  })
})

describe('DM-1241: child chats of other hosts and their edge cases', () => {
  it('reports a child without exactly one claim token as unattributed overhead of the run', async () => {
    const { ctx, runId, attemptId, mode } = world((folder, token) => [
      { chatId: 'ch_none', host: 'omp', sessionFile: write(join(folder, 'omp', 'none', '2026-12-05T10-00-10-000Z_01a1e0dd-c6d6-7423-927a-00d64802c691.jsonl'), ompChild('Do something.', 500)), label: 'no token' },
      { chatId: 'ch_two', host: 'omp', sessionFile: write(join(folder, 'omp', 'two', '2026-12-05T10-00-10-000Z_01a1e0dd-c6d6-7423-927a-00d64802c692.jsonl'), ompChild(`${token.claimToken} and at_${'0'.repeat(25)}z.abcdefgh`, 200)), label: 'two tokens' }
    ])
    const methods = api(ctx)
    await reportHostUsage(methods, mode(), NOW)
    const view = await methods.getRunMetrics({ runId })
    expect(cellOf(view, 'unattributed', 'tokens_total')?.value).toBe(700)
    expect(cellOf(view, attemptId, 'tokens_total')?.coverage).toBe('unreported')
  })

  it('reads an Antigravity child of an Antigravity Magos from its transcript path rule', async () => {
    const { ctx, runId, attemptId, mode } = world((folder, token) => {
      const row = (step: number, sec: number, patch: Record<string, unknown>) => agyRow(step, sec, patch)
      const child = jsonl([
        row(0, 10, { source: 'USER_EXPLICIT', type: 'USER_INPUT', content: `<USER_REQUEST>${token.claimToken}</USER_REQUEST>` }),
        row(1, 12, { type: 'PLANNER_RESPONSE', model: 'm', input_tokens: 10, cache_read_tokens: 5, output_tokens: 2, tool_calls: [] })
      ])
      return [{ chatId: 'ch_agy', host: 'antigravity', sessionFile: write(join(folder, '.gemini', 'antigravity-cli', 'brain', 'agy-child', '.system_generated', 'logs', 'transcript.jsonl'), child), label: 'agy worker' }]
    })
    const methods = api(ctx)
    await reportHostUsage(methods, mode(), NOW)
    expect(cellOf(await methods.getRunMetrics({ runId }), attemptId, 'tokens_total')?.value).toBe(17)
  })

  it('notes a child whose session file is not known or not there yet, and records the rest', async () => {
    const { ctx, runId, mode } = world((folder) => [
      { chatId: 'ch_new', host: 'antigravity', sessionFile: null, label: 'just started' },
      { chatId: 'ch_gone', host: 'omp', sessionFile: join(folder, 'missing.jsonl'), label: 'gone' }
    ])
    const methods = api(ctx)
    const report = await reportHostUsage(methods, mode(), NOW)
    expect(report.notes.filter((note) => note.startsWith('Child chat'))).toHaveLength(2)
    expect(cellOf(await methods.getRunMetrics({ runId }), 'orchestration', 'tokens_total')?.value).toBe(340)
  })

  it('prefers --session-file over the manifest self but still reads the manifest children', async () => {
    const { ctx, runId, attemptId, mode, folder } = world((dir, token) => [
      { chatId: 'ch_worker', host: 'omp', sessionFile: write(join(dir, 'omp', 'worker', '2026-12-05T10-00-10-000Z_01a1e0dd-c6d6-7423-927a-00d64802c690.jsonl'), ompChild(token.claimToken, 1000)), label: 'worker' }
    ])
    const own = write(join(folder, 'own', 'transcript.jsonl'), magosTranscript(runId))
    const methods = api(ctx)
    const report = await reportHostUsage(methods, { ...mode(), sessionFile: own }, NOW)
    expect(report.sessionId).toBe('own')
    expect(cellOf(await methods.getRunMetrics({ runId }), attemptId, 'tokens_total')?.value).toBe(1000)
  })
})

describe('DM-1241: refusals', () => {
  it('a manifest without a session of its own yet names it, and a file no host wrote names Antigravity', async () => {
    const { ctx, mode, manifest, folder } = world(() => [])
    const methods = api(ctx)
    writeFileSync(manifest, JSON.stringify({ version: 1, self: null, children: [] }))
    await expect(reportHostUsage(methods, mode(), NOW)).rejects.toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/has not started one/) as unknown })
    const foreign = write(join(folder, 'foreign.jsonl'), '{"hello":1}\n')
    await expect(reportHostUsage(methods, { ...mode(), hostSessions: null, sessionFile: foreign }, NOW)).rejects.toMatchObject({ message: expect.stringMatching(/Antigravity/) as unknown })
    await expect(reportHostUsage(methods, { ...mode(), hostSessions: null }, NOW)).rejects.toMatchObject({ message: expect.stringMatching(/DM_HOST_SESSIONS/) as unknown })
  })

  it('a missing or malformed manifest is refused', async () => {
    const { ctx, mode, manifest, folder } = world(() => [])
    const methods = api(ctx)
    writeFileSync(manifest, '{"version":2}')
    await expect(reportHostUsage(methods, mode(), NOW)).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(reportHostUsage(methods, { ...mode(), hostSessions: join(folder, 'absent.json') }, NOW)).rejects.toMatchObject({ code: 'not_found' })
  })
})
