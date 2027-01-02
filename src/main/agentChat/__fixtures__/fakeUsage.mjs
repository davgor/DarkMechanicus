/**
 * With FAKE_AGENT_USAGE=1 the fake CLIs report usage as the real ones were recorded to: Claude Code's and OMP's session
 * files replay the requests of `src/core/space/fixtures/usage`, `omp usage --json` the OMP 18.18.0 report of
 * `docs/reports/omp-cli.md`, and Codex's goldens their own totals. Only ids, times, folders and message texts are this
 * run's. FAKE_AGENT_USAGE_LOG takes one line per request, total or finished turn, for a check to compare with.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RECORDED = join(HERE, '..', '..', '..', 'core', 'space', 'fixtures', 'usage')
const CLAUDE_SESSION = '6f1c2a4e-9b3d-4c8a-a1e2-3f4b5c6d7e8f'
const OMP_SESSION = '2026-11-15T20-19-53-174Z_01a1e0dd-c6d6-7423-927a-00d64802c690'

export const reportsUsage = (env = process.env) => env.FAKE_AGENT_USAGE === '1'

export function logUsage(entry, env = process.env) {
  if (env.FAKE_AGENT_USAGE_LOG) appendFileSync(env.FAKE_AGENT_USAGE_LOG, `${JSON.stringify({ at: Date.now(), pid: process.pid, ...entry })}\n`)
}

const recorded = (...path) => readFileSync(join(RECORDED, ...path), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
const append = (file, lines) => {
  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
}
const shortId = () => randomUUID().slice(0, 8)

/** The recorded lines of the requests `ids`, as this session's: a request's lines keep sharing one new message id. */
function claudeRequests(lines, ids, { sessionId, agentId }) {
  const fresh = new Map(ids.map((id) => [id, randomUUID()]))
  return lines.filter((line) => fresh.has(line.message?.id)).map((line) => {
    const id = fresh.get(line.message.id)
    // The recorded tool calls name a fixture ticket and claim, which are not this run's.
    const message = { ...line.message, id: `msg_${id}`, content: [{ type: 'text', text: 'Fake agent reply.' }] }
    return { ...line, sessionId, ...(agentId ? { agentId } : {}), cwd: process.cwd(), uuid: randomUUID(), timestamp: new Date().toISOString(), requestId: `req_${id}`, message }
  })
}

/** One Claude Code turn: its final request, or with `subagent` the recorded three, the first over three lines, and its subagent's two. */
export function claudeTurnUsage(file, sessionId, subagent) {
  const main = recorded('claude', `${CLAUDE_SESSION}.jsonl`)
  append(file, claudeRequests(main, subagent ? ['msg_m1', 'msg_m2'] : [], { sessionId }))
  if (subagent) {
    const agentId = shortId()
    const lines = claudeRequests(recorded('claude', CLAUDE_SESSION, 'subagents', 'agent-a1b2c3.jsonl'), ['msg_s1', 'msg_s2'], { sessionId, agentId })
    append(join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agentId}.jsonl`), lines)
    logClaude(sessionId, `agent-${agentId}`, lines)
  }
  const last = claudeRequests(main, ['msg_m3'], { sessionId })
  append(file, last)
  logClaude(sessionId, 'main', readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)).filter((line) => line.type === 'assistant').slice(subagent ? -5 : -1))
}

function logClaude(sessionId, thread, lines) {
  const requests = new Map(lines.map((line) => [line.message.id, line.message]))
  for (const { id, model, usage } of requests.values()) logUsage({ kind: 'request', host: 'claude', sessionId, thread, key: id, model, usage })
}

export const ompHeader = (id) => ({ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: process.cwd() })

/** The recorded requests of one OMP file, as made now. */
function ompRequests(lines) {
  return lines.filter((line) => line.usage ?? line.message?.usage).map((line) => {
    const now = Date.now()
    const made = { ...line, id: shortId(), timestamp: new Date(now).toISOString() }
    if (line.message) made.message = { ...line.message, timestamp: now, completedAt: now, content: [{ type: 'text', text: 'Fake agent reply.' }] }
    return made
  })
}

/** One OMP turn: the recorded session's two replies and its title request, and with `subagent` the recorded helper's one. */
export function ompTurnUsage(file, sessionId, subagent) {
  const write = (path, thread, lines) => {
    append(path, lines)
    for (const line of lines.filter((entry) => entry.type !== 'session')) {
      logUsage({ kind: 'request', host: 'omp', sessionId, thread, key: line.id, model: line.model ?? line.message.model, usage: line.usage ?? line.message.usage })
    }
  }
  write(file, 'main', ompRequests(recorded('omp', `${OMP_SESSION}.jsonl`)))
  if (!subagent) return
  const name = `Helper-${shortId()}`
  const header = { ...ompHeader(randomUUID()), parentSession: file }
  write(join(dirname(file), basename(file, '.jsonl'), `${name}.jsonl`), name, [header, ...ompRequests(recorded('omp', OMP_SESSION, 'DM-1Helper.jsonl'))])
}

/**
 * The recorded `omp usage --json`, as the last whole line of FAKE_AGENT_USAGE_REPORT_FILE says at each call (JSON, every field optional):
 * moved in time as a whole so that it was generated at `reportedAt` (now without it), with `used` percent of Claude's
 * 7-day window; null for `none`, a run that gives no report. Each call is logged.
 */
export function ompUsageReport(env = process.env) {
  const { reportedAt = Date.now(), used, none = false } = env.FAKE_AGENT_USAGE_REPORT_FILE ? JSON.parse(readFileSync(env.FAKE_AGENT_USAGE_REPORT_FILE, 'utf8').split('\n').at(-2)) : {}
  logUsage({ kind: 'report', reportedAt, used, none }, env)
  if (none) return null
  const report = JSON.parse(readFileSync(join(HERE, 'omp', 'usage.json'), 'utf8'))
  const shift = reportedAt - report.generatedAt
  if (used !== undefined) {
    const { amount } = report.reports[0].limits.find(({ id }) => id === 'anthropic:7d')
    Object.assign(amount, { used, remaining: 100 - used, usedFraction: used / 100, remainingFraction: 1 - used / 100 })
  }
  report.generatedAt += shift
  for (const entry of report.reports) {
    entry.fetchedAt += shift
    for (const { window } of entry.limits) window.resetsAt += shift
  }
  return report
}

/**
 * A live Codex `frame` of the recorded `line`: a running total goes on from `base`, the thread's total before this turn
 * (each golden was recorded on a thread of its own), and a reset keeps its recorded distance from the report.
 */
export function codexUsageFrame(frame, line, base) {
  if (frame.method === 'thread/tokenUsage/updated') {
    const { total } = frame.params.tokenUsage
    for (const key of Object.keys(total)) total[key] += base?.[key] ?? 0
  }
  if (frame.method === 'account/rateLimits/updated') {
    const moved = Math.round((Date.now() - JSON.parse(line).emittedAtMs) / 1_000)
    for (const window of [frame.params.rateLimits.primary, frame.params.rateLimits.secondary]) if (window) window.resetsAt += moved
  }
  return frame
}
