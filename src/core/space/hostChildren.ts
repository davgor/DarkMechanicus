/**
 * A child chat's session as threads of its parent's transcript, so one attribution pass (`hostAttribution.ts`) covers
 * both. A child chat is a separate session file, possibly of the other host; it works for the attempt whose claim token
 * its first user input held (`HostThread.openingClaim`), the same rule a subagent's spawn prompt follows. A child
 * whose first input held no claim token, or several, has no claim: the attribution reports it as the run's
 * unattributed overhead, never charged to a guessed attempt. The child's own subagents keep their own claims.
 */
import type { HostThread, HostTranscript } from './hostTranscripts'

export interface ChildSession {
  chatId: string
  transcript: HostTranscript
}

/** The thread name a child chat's thread takes in its parent's transcript. */
export function childThreadName(chatId: string): string {
  return `chat-${chatId}`
}

function rename(chatId: string, name: string): string {
  return name === 'main' ? childThreadName(chatId) : `${childThreadName(chatId)}/${name}`
}

/** One thread of a child's transcript as a thread of the parent's: renamed under the child, its main thread parented on the parent's main. */
function adopt(child: ChildSession, thread: HostThread): HostThread {
  const { chatId, transcript } = child
  const isMain = thread.name === 'main'
  return {
    ...thread,
    name: rename(chatId, thread.name),
    parent: thread.parent === null ? 'main' : rename(chatId, thread.parent),
    host: transcript.host,
    // The child chat's main thread works for the claim of its first input alone; a claim it presented later does not move it.
    claims: isMain ? (thread.openingClaim == null ? [] : [{ at: thread.startedAt, attemptId: thread.openingClaim }]) : thread.claims,
    runLinks: []
  }
}

/** `parent` with each child's threads added. */
export function withChildSessions(parent: HostTranscript, children: readonly ChildSession[]): HostTranscript {
  return { ...parent, threads: [...parent.threads, ...children.flatMap((child) => child.transcript.threads.map((thread) => adopt(child, thread)))] }
}
