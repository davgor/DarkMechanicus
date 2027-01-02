/**
 * Where a host session's files are on disk, and how they are read whole into a transcript (`hostTranscripts.ts`): the
 * main file and every subagent's. `dm usage` and the app's usage ledger read sessions through this one module.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { detectHost, type HostTranscript, readClaudeTranscript, readOmpTranscript, type TranscriptFile } from './hostTranscripts'

/** How long a thread must be quiet, with nothing running, before its last span (or Claude message) counts. */
export const SETTLE_MS = 15 * 60_000

export function readText(path: string): string {
  return readFileSync(path, 'utf8')
}

/** Every `.jsonl` file under `folder`, nested folders included (a subagent's own subagents). */
function jsonlFiles(folder: string): TranscriptFile[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.toLowerCase().endsWith('.jsonl'))
    .map((name) => ({ name: basename(name), text: readText(join(folder, name)) }))
}

/** Whether an OMP session file is a subagent's: its `session` header names the session that started it. */
function isOmpSubagent(text: string): boolean {
  for (const line of text.split(/\r?\n/, 20)) {
    if (!line.includes('"session"')) continue
    try {
      const header: unknown = JSON.parse(line)
      if (header !== null && typeof header === 'object' && 'type' in header && header.type === 'session') {
        return 'parentSession' in header && typeof header.parentSession === 'string' && header.parentSession !== ''
      }
    } catch {
      return false
    }
  }
  return false
}

/**
 * An OMP session from any of its files. OMP keeps a session's subagent files in the folder named after the file of the
 * session that started them (`<parent>/<name>.jsonl`), so the main file is found by walking up that layout; the
 * absolute `parentSession` paths are not followed, so a session folder read where it was copied still reads whole.
 */
export function ompSession(path: string): HostTranscript {
  let main = path
  while (isOmpSubagent(readText(main)) && existsSync(`${dirname(main)}.jsonl`)) {
    main = `${dirname(main)}.jsonl`
  }
  const folder = main.replace(/\.jsonl$/i, '')
  const subagents = jsonlFiles(folder).filter((file) => detectHost(file.text) === 'omp')
  return readOmpTranscript({ name: basename(main), text: readText(main) }, subagents)
}

/**
 * A Claude Code session from its main file (or a subagent's, under `<session>/subagents/`). `finalOnly` leaves out a
 * message that may still grow, as `readClaudeTranscript` describes it.
 */
export function claudeSession(path: string, asOf: number, finalOnly?: true): HostTranscript {
  const inSubagents = basename(dirname(path)) === 'subagents'
  const main = inSubagents ? `${dirname(dirname(path))}.jsonl` : path
  const subagents = jsonlFiles(join(main.replace(/\.jsonl$/i, ''), 'subagents'))
  return readClaudeTranscript({ name: basename(main), text: readText(main) }, subagents, { asOf, settleMs: SETTLE_MS, finalOnly })
}
