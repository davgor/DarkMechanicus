import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../core/db/database'
import { openAppDatabase } from './appDatabase'
import { createFirstLaunch } from './firstLaunch'

const tempDirs: string[] = []
const openDbs: Db[] = []

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function rig(options: { folders?: number; agents?: number; stored?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dm-firstlaunch-test-'))
  tempDirs.push(dir)
  const db = openAppDatabase(dir)
  openDbs.push(db)
  if (options.stored !== undefined) {
    db.run('INSERT INTO app_meta (key, value) VALUES (?, ?)', 'firstLaunch', options.stored)
  }
  const logger = { warn: vi.fn() }
  const list = (count: number) => ({ list: () => Array.from({ length: count }, () => ({})) as never[] })
  const first = createFirstLaunch({
    db,
    folders: list(options.folders ?? 0),
    agents: list(options.agents ?? 0),
    logger,
    now: () => '2027-01-01T00:00:00.000Z'
  })
  return { db, first, logger }
}

describe('firstLaunch', () => {
  it('decides a new profile (no folder, no agent) pending on the first read', () => {
    const { first } = rig()
    expect(first.get().state).toBe('pending')
  })

  it('decides a profile that already has a folder or an agent skipped, and keeps it', () => {
    expect(rig({ folders: 1 }).first.get().state).toBe('skipped')
    expect(rig({ agents: 1 }).first.get().state).toBe('skipped')
  })

  it('keeps the decision once made, even when the profile later gains a folder', () => {
    const { db } = rig()
    const decide = createFirstLaunch({
      db,
      folders: { list: () => [] },
      agents: { list: () => [] },
      logger: { warn: vi.fn() },
      now: () => '2027-01-01T00:00:00.000Z'
    })
    expect(decide.get().state).toBe('pending')
    const later = createFirstLaunch({
      db,
      folders: { list: () => [{}] as never[] },
      agents: { list: () => [] },
      logger: { warn: vi.fn() },
      now: () => '2027-01-02T00:00:00.000Z'
    })
    expect(later.get().state).toBe('pending')
  })

  it('records finish as done or skipped, and a finished record never returns to pending', () => {
    const { first } = rig()
    expect(first.finish('done').state).toBe('done')
    expect(first.finish('skipped').state).toBe('done')
    expect(first.get().state).toBe('done')
  })

  it('reads a damaged row as skipped and logs it', () => {
    const { first, logger } = rig({ stored: '{not json' })
    expect(first.get().state).toBe('skipped')
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('rejects a finish state that is not done or skipped', () => {
    const { first } = rig()
    expect(() => first.finish('pending')).toThrow()
  })
})
