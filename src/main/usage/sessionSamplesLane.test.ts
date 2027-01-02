import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { DomainError } from '../../core/errors'
import { openSessionSamplesLane, type SessionSamplesLane } from './sessionSamplesLane'

/**
 * A stand-in reader thread speaking the reader's message protocol: it answers by the session's `file`, so each test
 * scripts the reply (samples, a domain error, a crash or an exit) without reading any session.
 */
const SCRIPT = `
const { parentPort } = require('node:worker_threads')
parentPort.on('message', ({ id, session }) => {
  if (session.file === 'crash') setImmediate(() => { throw new Error('reader crashed') })
  else if (session.file === 'exit') process.exit(3)
  else if (session.file === 'refuse') parentPort.postMessage({ id, ok: false, error: { code: 'internal', message: 'Unreadable.', details: { file: session.file } } })
  else parentPort.postMessage({ id, ok: true, samples: [{ host: session.host, sessionId: 's1', thread: 'main', key: session.file, at: session.asOf, model: null, breakdown: {}, attemptId: null }] })
})
`

let dir = ''
let entry = ''
const lanes: SessionSamplesLane[] = []
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'dm-session-samples-'))
  entry = join(dir, 'reader.cjs')
  writeFileSync(entry, SCRIPT)
})
afterEach(async () => {
  for (const lane of lanes.splice(0)) await lane.close()
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function lane(): SessionSamplesLane {
  const opened = openSessionSamplesLane(entry)
  lanes.push(opened)
  return opened
}

it('answers each read with the samples its session yields, in order', async () => {
  const reader = lane()
  const first = reader.read({ host: 'claude', file: 'a.jsonl', asOf: 1 })
  const second = reader.read({ host: 'omp', file: 'b.jsonl', asOf: 2 })
  expect((await first).map((sample) => sample.key)).toEqual(['a.jsonl'])
  expect((await second).map((sample) => sample.host)).toEqual(['omp'])
})

it('rejects a read the reader refused with the reader’s error code', async () => {
  const error = await lane().read({ host: 'claude', file: 'refuse', asOf: 1 }).catch((thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(DomainError)
  expect((error as DomainError).code).toBe('internal')
})

it('rejects a read caught by a reader crash and reads again on a fresh thread', async () => {
  const reader = lane()
  await expect(reader.read({ host: 'claude', file: 'crash', asOf: 1 })).rejects.toThrow()
  const recovered = await reader.read({ host: 'claude', file: 'after', asOf: 2 })
  expect(recovered.map((sample) => sample.key)).toEqual(['after'])
})

it('rejects a read caught by the reader stopping and reads again on a fresh thread', async () => {
  const reader = lane()
  await expect(reader.read({ host: 'claude', file: 'exit', asOf: 1 })).rejects.toThrow()
  const recovered = await reader.read({ host: 'omp', file: 'after', asOf: 2 })
  expect(recovered.map((sample) => sample.key)).toEqual(['after'])
})
