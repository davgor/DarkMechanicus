/**
 * The first-launch record, stored as JSON under `app_meta.firstLaunch`. The first read decides it once: `pending` only
 * for a new profile (no tracked folder and no connected agent), `skipped` for any other. A damaged row reads as
 * `skipped`. `finish` records `done` or `skipped` and never goes back to `pending`.
 */
import type { IpcMain } from 'electron'
import { z } from 'zod'
import type { Db } from '../../core/db/database'
import { parseInput } from '../../core/schemas'
import { FIRST_LAUNCH_CHANNELS, type FirstLaunchRecord } from '../../shared/desktop/firstLaunch'
import { answer } from '../agents/chatHandlers'
import type { AgentRegistry } from './agentRegistry'
import type { FolderRegistry } from './folderRegistry'

const KEY = 'firstLaunch'

const recordSchema = z.object({
  version: z.literal(1),
  state: z.enum(['pending', 'done', 'skipped']),
  decidedAt: z.string()
})
const finishSchema = z.enum(['done', 'skipped'])

export interface FirstLaunch {
  /** The record, decided on the first read. */
  get(): FirstLaunchRecord
  /** Records `done` or `skipped` while the record is `pending`; otherwise returns the record unchanged. */
  finish(state: unknown): FirstLaunchRecord
}

interface FirstLaunchDeps {
  db: Db
  folders: Pick<FolderRegistry, 'list'>
  agents: Pick<AgentRegistry, 'list'>
  logger: { warn(message: string, ...details: unknown[]): void }
  now?: () => string
}

export function createFirstLaunch(deps: FirstLaunchDeps): FirstLaunch {
  const now = deps.now ?? (() => new Date().toISOString())

  const save = (state: FirstLaunchRecord['state']): FirstLaunchRecord => {
    const record: FirstLaunchRecord = { version: 1, state, decidedAt: now() }
    deps.db.run(
      'INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
      KEY,
      JSON.stringify(record)
    )
    return record
  }

  const get = (): FirstLaunchRecord => {
    const row = deps.db.get<{ value: string }>('SELECT value FROM app_meta WHERE key = ?', KEY)
    if (row !== undefined) {
      const stored = readStored(row.value)
      if (stored !== undefined) return stored
      deps.logger.warn('The stored first-launch record is unreadable; treating this profile as not new.')
      return save('skipped')
    }
    const isNew = deps.folders.list().length === 0 && deps.agents.list().length === 0
    return save(isNew ? 'pending' : 'skipped')
  }

  return {
    get,
    finish: (state) => {
      const next = parseInput(finishSchema, state, 'first-launch state')
      const current = get()
      return current.state === 'pending' ? save(next) : current
    }
  }
}

function readStored(value: string): FirstLaunchRecord | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return undefined
  }
  const result = recordSchema.safeParse(parsed)
  return result.success ? result.data : undefined
}

/** The `firstLaunch:*` channels, answering `{ ok, data }` like the other `*:` channels. */
export function registerFirstLaunchIpc(
  ipc: Pick<IpcMain, 'handle'>,
  first: FirstLaunch,
  onUnexpectedError?: (error: unknown) => void
): void {
  ipc.handle(FIRST_LAUNCH_CHANNELS.get, () => answer({ onUnexpectedError }, () => first.get()))
  ipc.handle(FIRST_LAUNCH_CHANNELS.finish, (_event, state: unknown) => answer({ onUnexpectedError }, () => first.finish(state)))
}
