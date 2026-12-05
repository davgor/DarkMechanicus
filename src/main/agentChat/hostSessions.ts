/**
 * Writes a chat's session manifest (`shared/agents/hostSessions.ts`) for `dm usage`: where the chat's own host session
 * file is, and where each child chat's is. Session file paths come from the host's own rule: OMP's newest session file
 * in the chat's session folder, Antigravity's `brain/<session id>/.system_generated/logs/transcript.jsonl`
 * (docs/reports/antigravity-integration.md P3). A file whose session is not known yet is left out (`null`), and the
 * manifest is written again once it is.
 *
 * A child already in the manifest stays when it is not among the live ones (its parent was restarted): its session
 * file is still its usage. The manifest never holds a token or any transcript content.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatRecord } from '../../shared/agents/chat'
import { type HostSessions, type HostSessionsChild, parseHostSessions } from '../../shared/agents/hostSessions'
import { ompFilePaths, ompSessionFileName } from '../terminals/ompSession'
import { hostSessionsPath } from '../terminals/terminalFiles'
import { writePrivateFile } from '../terminals/privateFile'

/** The hosts whose chats have a manifest, or are listed in one. */
export type ManifestHost = 'omp' | 'antigravity'

/** One chat as the manifest sees it. */
export interface ManifestChat {
  chat: Pick<ChatRecord, 'id' | 'sessionId' | 'title'>
  host: ManifestHost
}

export interface HostSessionsInput {
  userData: string
  /** The home folder agy keeps its sessions under (`~/.gemini/antigravity-cli`). */
  home: string
  self: ManifestChat
  children: readonly ManifestChat[]
}

/** agy's session ids name a folder, so only plain ids are used. */
const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/

/** Where agy writes a session's transcript. */
export function antigravityTranscriptPath(home: string, sessionId: string): string | null {
  if (!SESSION_ID.test(sessionId) || sessionId === '.' || sessionId === '..') return null
  return join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl')
}

/** The newest session file in an OMP chat's session folder, or null. */
function ompSessionFile(sessionDir: string): string | null {
  const name = ompSessionFileName(sessionDir)
  return name === null ? null : join(sessionDir, name)
}

function sessionFileOf(input: Pick<HostSessionsInput, 'userData' | 'home'>, { chat, host }: ManifestChat): string | null {
  if (host === 'omp') return ompSessionFile(ompFilePaths(input.userData, chat.id).sessionDir)
  return chat.sessionId === null ? null : antigravityTranscriptPath(input.home, chat.sessionId)
}

function readManifest(path: string): HostSessions | null {
  try {
    return parseHostSessions(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** The manifest of `input.self`'s chat; a child keeps the file it had when its session is not known now. */
export function buildHostSessions(input: HostSessionsInput, held: HostSessions | null): HostSessions {
  const file = sessionFileOf(input, input.self)
  const live = input.children.map((child): HostSessionsChild => ({
    chatId: child.chat.id,
    host: child.host,
    sessionFile: sessionFileOf(input, child) ?? held?.children.find((kept) => kept.chatId === child.chat.id)?.sessionFile ?? null,
    label: child.chat.title.slice(0, 120)
  }))
  const liveIds = new Set(live.map((child) => child.chatId))
  return {
    version: 1,
    self: file === null ? null : { host: input.self.host, sessionFile: file },
    children: [...(held?.children.filter((kept) => !liveIds.has(kept.chatId)) ?? []), ...live].slice(-64)
  }
}

/** Writes the manifest of `input.self` (0600) over the chat's earlier one. */
export async function writeHostSessions(input: HostSessionsInput): Promise<string> {
  const path = hostSessionsPath(input.userData, input.self.chat.id, input.self.host)
  await writePrivateFile(path, `${JSON.stringify(buildHostSessions(input, readManifest(path)), null, 2)}\n`, 0o600)
  return path
}
