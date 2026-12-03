import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createRecoveryStore, type RecoveryIncident } from './toolingRecoveryStore'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function userData(): string {
  const root = mkdtempSync(join(tmpdir(), 'dm1112-store-')); roots.push(root)
  return root
}

/** An incident as stores wrote it before incidents could close: no `closed` field at all. */
function legacy(id: string): Omit<RecoveryIncident, 'closed'> {
  return { id, callerIncidentId: 'fixture', caller: { folder: null, id: 'caller-chat' }, version: '0.89.0',
    diagnostic: { command: 'get_ticket', code: 'internal_error', message: 'Fixture failure', reproduction: 'Read it', expected: 'Return it' },
    sourceFolder: 'C:/source', sourceIdentity: '{}', cardId: 'kc_fixture', repairChatId: 'repair-chat', startup: 'running',
    startAttempted: true, problem: null, messages: [], available: null }
}

function seed(root: string, records: unknown): string {
  const file = join(root, 'agents', 'tooling-recovery.json')
  mkdirSync(join(root, 'agents'), { recursive: true })
  writeFileSync(file, typeof records === 'string' ? records : JSON.stringify(records))
  return file
}

it('loads a stored incident without a closed field as open, and keeps it open when written back', () => {
  const root = userData()
  const file = seed(root, [legacy('60acbf72')])
  const store = createRecoveryStore({ userData: root })
  expect(store.get('60acbf72')).toMatchObject({ id: '60acbf72', closed: null, startAttempted: true })
  store.put(store.get('60acbf72')!)
  expect(JSON.parse(readFileSync(file, 'utf8'))[0]).toMatchObject({ id: '60acbf72', closed: null })
})

it('lists every incident as copies the caller cannot change, with closes persisted across a new store', () => {
  const root = userData()
  seed(root, [legacy('first'), legacy('second')])
  const store = createRecoveryStore({ userData: root })
  const listed = store.list()
  expect(listed.map(incident => incident.id)).toEqual(['first', 'second'])
  listed[0]!.closed = { at: '2026-11-29T00:00:00.000Z', reason: 'card_done' }
  expect(store.get('first')?.closed).toBeNull()
  store.put({ ...store.get('second')!, closed: { at: '2026-11-29T00:00:00.000Z', reason: 'caller_resumed' } })
  expect(createRecoveryStore({ userData: root }).list().map(incident => [incident.id, incident.closed?.reason ?? null])).toEqual([['first', null], ['second', 'caller_resumed']])
})

it('lists nothing when no incident was ever stored', () => {
  expect(createRecoveryStore({ userData: userData() }).list()).toEqual([])
})

it.each([
  ['corrupt JSON', 'not json'],
  ['an unknown close reason', [{ ...legacy('bad'), closed: { at: '2026-11-29T00:00:00.000Z', reason: 'model_said_so' } }]]
])('fails closed on %s instead of becoming an empty journal', (_name, records) => {
  const root = userData()
  seed(root, records)
  expect(() => createRecoveryStore({ userData: root })).toThrow()
})
