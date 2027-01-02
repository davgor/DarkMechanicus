/**
 * The first-launch record: whether this profile gets the first-launch wizard. Main decides once, on the first read,
 * and stores it in `app_meta`; the renderer only reads it and reports the wizard's finish. `pending` is the only state
 * that shows the wizard, and nothing returns to it.
 */
import type { CommandResult } from './api'

export const FIRST_LAUNCH_STATES = ['pending', 'done', 'skipped'] as const
export type FirstLaunchState = (typeof FIRST_LAUNCH_STATES)[number]

export interface FirstLaunchRecord {
  version: 1
  state: FirstLaunchState
  /** When main decided the state (first read) or the wizard finished. */
  decidedAt: string
}

export const FIRST_LAUNCH_CHANNELS = {
  get: 'firstLaunch:get',
  finish: 'firstLaunch:finish'
} as const

/** `window.dm.firstLaunch`: one invoke per method, each answering `{ ok, data }` or `{ ok: false, error }`. */
export interface FirstLaunchApi {
  get(): Promise<CommandResult<FirstLaunchRecord>>
  /** Records `done` or `skipped`; a record that is no longer `pending` is returned unchanged. */
  finish(state: 'done' | 'skipped'): Promise<CommandResult<FirstLaunchRecord>>
}
