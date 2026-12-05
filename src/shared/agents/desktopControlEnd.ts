/**
 * How an ended desktop control reads (design D §5.2, §5.4), shared by main's notification and needs-you item and the
 * chat header's Ended line. The person's own acts (Stop, a physical Escape, quitting the app) are theirs to know about;
 * every other end is fail-closed or external (hook helper gone, a lost heartbeat or ping, the OMP process exiting, a
 * failed launch or `/computer status` not confirming) and needs the person.
 */

/** Ends the person caused at the desktop: they raise no notification and no needs-you item. */
const PERSON_ENDS: Readonly<Record<string, true>> = { 'stopped': true, 'physical-esc': true, 'quit': true }

const END_TEXT: Readonly<Record<string, string>> = {
  'stopped': 'you stopped it',
  'physical-esc': 'Escape pressed',
  'quit': 'the app quit',
  'heartbeat-lost': 'the Escape hook stopped answering',
  'ping-lost': 'the Escape hook lost contact',
  'hook-exited': 'the Escape hook exited',
  'process-exited': 'the agent process exited',
  'launch-failed': 'the agent could not start with control',
  'status-unconfirmed': 'computer use was not confirmed'
}

/** True when an end needs the person: anything but their own Stop, Escape or quit, including a reason added later. */
export function desktopEndNeedsPerson(reason: string): boolean {
  return !Object.hasOwn(PERSON_ENDS, reason)
}

/** Why control ended, in words (the header's "Ended: <reason>"); an unknown reason is named as main sent it. */
export function desktopEndReason(reason: string): string {
  return Object.hasOwn(END_TEXT, reason) ? END_TEXT[reason] : reason
}

/** "Desktop control ended: <reason>", the notification's body and the needs-you item's title. */
export function desktopEndText(reason: string): string {
  return `Desktop control ended: ${desktopEndReason(reason)}`
}
