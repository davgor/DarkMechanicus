import type { IpcMainInvokeEvent } from 'electron'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DomainError } from '../../core/errors'
import type { Db } from '../../core/db/database'
import type { AgentView, TrackedFolderView } from '../../shared/desktop/api'
import { openAppDatabase } from './appDatabase'
import { createFirstLaunch, registerFirstLaunchIpc, type FirstLaunch } from './firstLaunch'

const tempDirs: string[] = []
const openDbs: Db[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A real app database in a temp folder, with mutable folder and agent lists the test can change. */
function rig(options: { folders?: number; agents?: number; stored?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dm-firstlaunch-test-'))
  tempDirs.push(dir)
  const db = openAppDatabase(dir)
  openDbs.push(db)
  if (options.stored !== undefined) {
    db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'firstLaunch', options.stored)
  }
  const folders = Array.from({ length: options.folders ?? 0 }, () => ({}) as TrackedFolderView)
  const agents = Array.from({ length: options.agents ?? 0 }, () => ({}) as AgentView)
  const logger = { warn: vi.fn() }
  const first = createFirstLaunch({
    db,
    folders: { list: () => folders },
    agents: { list: () => agents },
    logger
  })
  return { db, first, logger, folders }
}

/** The row as stored in `app_meta`, parsed. */
function storedRecord(db: Db): unknown {
  const row = db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', 'firstLaunch')
  return row === undefined ? undefined : JSON.parse(row.value)
}

describe('firstLaunch', () => {
  it('decides a new profile (no folder, no agent) pending on the first read, and stores it', () => {
    const { first, db } = rig()
    expect(first.get().state).toBe('pending')
    expect(storedRecord(db)).toMatchObject({ state: 'pending' })
  })

  it('stores decidedAt as an ISO time, for the decision and for the finish', () => {
    const { first, db } = rig()
    for (const decide of [() => first.get(), () => first.finish('done')]) {
      const before = Date.now()
      decide()
      const { decidedAt } = storedRecord(db) as { decidedAt: string }
      const time = Date.parse(decidedAt)
      expect(new Date(time).toISOString()).toBe(decidedAt)
      expect(time).toBeGreaterThanOrEqual(before)
      expect(time).toBeLessThanOrEqual(Date.now())
    }
  })

  it('decides a profile that already has a folder or an agent skipped, and keeps it', () => {
    expect(rig({ folders: 1 }).first.get().state).toBe('skipped')
    const withAgent = rig({ agents: 1 })
    expect(withAgent.first.get().state).toBe('skipped')
  })

  it('keeps the decision once made, even when the profile later gains a folder', () => {
    const { first, folders } = rig()
    expect(first.get().state).toBe('pending')
    folders.push({} as TrackedFolderView)
    expect(first.get().state).toBe('pending')
  })

  it('an existing profile with one tracked folder and no record reads skipped, and finish done leaves it skipped', () => {
    const { first, db } = rig({ folders: 1 })
    expect(first.get().state).toBe('skipped')
    expect(first.finish('done').state).toBe('skipped')
    expect(storedRecord(db)).toMatchObject({ state: 'skipped' })
  })

  it('keeps skipped after the tracked folders are removed', () => {
    const { first, folders } = rig({ folders: 1 })
    expect(first.get().state).toBe('skipped')
    folders.splice(0)
    expect(first.get().state).toBe('skipped')
    expect(first.finish('done').state).toBe('skipped')
    expect(first.finish('skipped').state).toBe('skipped')
    expect(first.get().state).toBe('skipped')
  })
})

describe('firstLaunch: finishing and damaged rows', () => {
  it('records finish as done or skipped while pending, and a finished record never changes', () => {
    const done = rig().first
    expect(done.finish('done').state).toBe('done')
    expect(done.finish('skipped').state).toBe('done')
    expect(done.get().state).toBe('done')

    const skipped = rig().first
    expect(skipped.get().state).toBe('pending')
    expect(skipped.finish('skipped').state).toBe('skipped')
    expect(skipped.finish('done').state).toBe('skipped')
  })

  it('reads a damaged row as skipped, logs it and stores skipped', () => {
    const { first, logger, db } = rig({ stored: '{not json' })
    expect(first.get().state).toBe('skipped')
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(storedRecord(db)).toMatchObject({ state: 'skipped' })
  })

  it('reads a row of the wrong shape as damaged, so skipped', () => {
    const { first, logger } = rig({ stored: '{"state":"maybe"}' })
    expect(first.get().state).toBe('skipped')
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('rejects a finish state that is not done or skipped, and keeps the pending record', () => {
    const { first } = rig()
    expect(() => first.finish('pending')).toThrow(DomainError)
    expect(first.get().state).toBe('pending')
  })
})

describe('registerFirstLaunchIpc', () => {
  function channels(first: FirstLaunch, onUnexpectedError?: (error: unknown) => void) {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    registerFirstLaunchIpc({ handle: (channel, listener) => void handlers.set(channel, listener) }, first, onUnexpectedError)
    // The handlers never read the event, so a bare stand-in for it is enough.
    const event = {} as IpcMainInvokeEvent
    return {
      get: () => handlers.get('firstLaunch:get')?.(event),
      finish: (state: unknown) => handlers.get('firstLaunch:finish')?.(event, state)
    }
  }

  it('answers get with the decided record, finish done with done, and finish pending with invalid_input', async () => {
    const ipc = channels(rig().first)
    expect(await ipc.get()).toMatchObject({ ok: true, data: { state: 'pending' } })
    expect(await ipc.finish('done')).toMatchObject({ ok: true, data: { state: 'done' } })
    expect(await ipc.get()).toMatchObject({ ok: true, data: { state: 'done' } })
    expect(await ipc.finish('pending')).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
  })

  it('reports an unexpected failure to the logger, and answers it as internal', async () => {
    const broken = new Error('database disk image is malformed')
    const logged = vi.fn()
    const fail = (): never => { throw broken }
    const ipc = channels({ get: fail, finish: fail }, logged)
    expect(await ipc.get()).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(await ipc.finish('done')).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(logged.mock.calls).toEqual([[broken], [broken]])
  })
})
