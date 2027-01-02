/**
 * How an ended desktop control reads (design D §5.2, §5.4), shared by main's notification and needs-you item and the
 * chat header's Ended line. The reasons are main's `DesktopControlEndReason`s. The person's own acts (Stop, stopping,
 * deleting or untracking the chat, removing its agent, quitting the app, a physical Escape) are theirs to know about;
 * every other end is fail-closed or external (hook or desktop helper gone, a lost heartbeat or ping, the overlay lost, the
 * agent process exiting, a failed launch or `/computer status` not confirming) and needs the person.
 */

/** Ends the person caused: they raise no notification and no needs-you item. */
export const PERSON_DESKTOP_ENDS = ['stop', 'chat-stop', 'chat-delete', 'untrack', 'agent-removed', 'quit', 'physical-esc'] as const

/** Fail-closed or external ends: each raises one notification and one needs-you item. */
export const FAIL_CLOSED_DESKTOP_ENDS = ['omp-exited', 'helper-exited', 'heartbeat-lost', 'ping-lost', 'hook-exited', 'overlay-lost', 'status-unconfirmed', 'launch-failed'] as const

const PERSON_ENDS: ReadonlySet<string> = new Set(PERSON_DESKTOP_ENDS)

const END_TEXT: Readonly<Record<(typeof PERSON_DESKTOP_ENDS)[number] | (typeof FAIL_CLOSED_DESKTOP_ENDS)[number], string>> = {
  'stop': 'you stopped it',
  'chat-stop': 'you stopped the chat',
  'chat-delete': 'you deleted the chat',
  'untrack': 'you untracked the folder',
  'agent-removed': 'you removed the agent',
  'quit': 'the app quit',
  'physical-esc': 'Escape pressed',
  'omp-exited': 'the agent process exited',
  'helper-exited': 'the desktop helper exited',
  'heartbeat-lost': 'the Escape hook stopped answering',
  'ping-lost': 'the Escape hook lost contact',
  'hook-exited': 'the Escape hook exited',
  'overlay-lost': 'the control overlay was lost',
  'status-unconfirmed': 'computer use was not confirmed',
  'launch-failed': 'the agent could not start with control'
}

/** True when an end needs the person: anything but their own act, including a reason added later. */
export function desktopEndNeedsPerson(reason: string): boolean {
  return !PERSON_ENDS.has(reason)
}

/** Why control ended, in words (the header's "Ended: <reason>"); an unknown reason is named as main sent it. */
export function desktopEndReason(reason: string): string {
  return Object.hasOwn(END_TEXT, reason) ? END_TEXT[reason as keyof typeof END_TEXT] : reason
}

/** "Desktop control ended: <reason>", the notification's body and the needs-you item's title. */
export function desktopEndText(reason: string): string {
  return `Desktop control ended: ${desktopEndReason(reason)}`
}
