import { openDatabase } from '../../core/db/database'

/** The event kinds that can call for a notice. The attention feed maps them; the probe looks for them. */
export const ATTENTION_KINDS = {
  report: 'report.submitted',
  runFailed: 'run.failed',
  runPaused: 'run.paused',
  ticketExhausted: 'ticket.retries_exhausted',
  card: 'kanban.submitted'
} as const

/** The `run.paused` reason prefix of a ticket out of attempts; a pause for any other reason calls for nothing. */
export const EXHAUSTED_REASON = 'ticket_failed:'

/** The probe runs on the main process, so it gives up on a locked database quickly and the next pass asks again. */
const BUSY_TIMEOUT_MS = 100

interface EventProbe {
  /** The store's newest event, 0 when it has none. */
  head: number
  /** Whether an event past the cursor can call for a notice. */
  pending: boolean
}

/** Reads a project database without opening its workspace: a read-only connection, closed before returning. */
export function probeEvents(dbFile: string, since: number): EventProbe {
  const db = openDatabase(dbFile, { readOnly: true, busyTimeoutMs: BUSY_TIMEOUT_MS })
  try {
    const { report, runFailed, runPaused, ticketExhausted, card } = ATTENTION_KINDS
    const row = db.get<{ head: number; pending: number }>(
      `SELECT COALESCE(MAX(seq), 0) AS head, EXISTS(
         SELECT 1 FROM events WHERE seq > ? AND (kind IN (?, ?, ?, ?)
           OR (kind = ? AND instr(json_extract(payload_json, '$.reason'), ?) = 1))
       ) AS pending FROM events`,
      since, report, runFailed, ticketExhausted, card, runPaused, EXHAUSTED_REASON
    )!
    return { head: row.head, pending: row.pending === 1 }
  } finally {
    db.close()
  }
}
