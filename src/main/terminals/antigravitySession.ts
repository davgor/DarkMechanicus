/**
 * Where Antigravity writes a session's transcript (`docs/reports/antigravity-integration.md`, P3):
 * `<app data>/brain/<sessionId>/.system_generated/logs/`. Dark Mechanicus starts `agy` with the default app data
 * (`~/.gemini/antigravity-cli`, shared with its terminal), so that is where a chat's transcript is. The `_full` file keeps
 * whole user inputs; `transcript.jsonl` truncates long ones, so a delivery text is never matched against it.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Antigravity's own session id: one path segment, never a traversal. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

interface AntigravitySessionQuery {
  env: Readonly<Record<string, string | undefined>>
  platform: NodeJS.Platform
  sessionId: string
}

/** The session's full transcript file (it may not exist yet); nothing for an id that is not a plain segment. */
export function antigravitySessionFiles(query: AntigravitySessionQuery): string[] {
  if (!SESSION_ID.test(query.sessionId)) return []
  const home = (query.platform === 'win32' ? query.env['USERPROFILE'] : query.env['HOME']) ?? homedir()
  return [join(home, '.gemini', 'antigravity-cli', 'brain', query.sessionId, '.system_generated', 'logs', 'transcript_full.jsonl')]
}
