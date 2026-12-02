/** `window.dm.recovery` for renderer tests that are not about Techmarine repairs: no folder has an open repair. */
import type { RecoveryApi } from '../../../shared/agents/toolingRecovery'

export function idleRecovery(): RecoveryApi {
  return {
    openRepairs: () => Promise.resolve({ ok: true, data: [] }),
    onEvent: () => () => {}
  }
}
