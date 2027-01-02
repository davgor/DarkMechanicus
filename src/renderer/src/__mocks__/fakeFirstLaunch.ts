/**
 * `window.dm.firstLaunch` for renderer tests: starts `done` so no wizard shows unless a test sets `state` to `pending`.
 * `finish` records the state it is given, like main does while the record is pending.
 */
import type { CommandResult } from '../../../shared/desktop/api'
import type { DomainErrorShape } from '../../../shared/domain/errors'
import type { Deferred } from './deferred'
import type { FirstLaunchApi, FirstLaunchRecord, FirstLaunchState } from '../../../shared/desktop/firstLaunch'

export class FakeFirstLaunch implements FirstLaunchApi {
  state: FirstLaunchState = 'done'
  /** Answered by every call instead of the record. */
  failure: DomainErrorShape | null = null
  /** Holds `get` or `finish` until resolved. */
  getHold: Deferred | null = null
  finishHold: Deferred | null = null
  finished: ('done' | 'skipped')[] = []

  async get(): Promise<CommandResult<FirstLaunchRecord>> {
    await this.getHold?.promise
    if (this.failure !== null) return { ok: false, error: this.failure }
    return { ok: true, data: this.record() }
  }

  async finish(state: 'done' | 'skipped'): Promise<CommandResult<FirstLaunchRecord>> {
    this.finished.push(state)
    await this.finishHold?.promise
    if (this.failure !== null) return { ok: false, error: this.failure }
    if (this.state === 'pending') this.state = state
    return { ok: true, data: this.record() }
  }

  private record(): FirstLaunchRecord {
    return { version: 1, state: this.state, decidedAt: '2027-01-01T00:00:00.000Z' }
  }
}
