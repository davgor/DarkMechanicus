/**
 * What one screen asks of the screen it opens. The shell holds one request at a time (`ShellModel.landing`),
 * hands it to the view that was opened for it, and forgets it once that view took it (`landed`), so going back
 * to the same chat or epic later does not repeat it. Each request is a new object; the views tell one from the
 * next by identity.
 */

import { sameFolder } from '../../../shared/git/paths'
import type { SettingsSectionId } from '../settings/SettingsView'

/** Open a ticket in its epic's workspace, on its Activity tab for the attempt when one is named. */
export interface TicketLanding {
  kind: 'ticket'
  epicId: string
  ticketId: string
  attemptId: string | null
}

/** Open a ticket in its epic's workspace on its Scorecard tab, reading `runId`'s grade (null: the newest attempt's run). */
export interface TicketScorecardLanding {
  kind: 'ticketScorecard'
  epicId: string
  ticketId: string
  runId: string | null
  /** The ticket's key as the link showed it, for the message when the plan shown no longer holds the ticket. */
  ticketKey: string | null
}

/** Open an epic's workspace on its Scorecard. */
interface EpicScorecardLanding {
  kind: 'epicScorecard'
  epicId: string
}

/**
 * Open an epic's workspace on its Agent tab with the chat that holds a card selected. Never at a thread: a worker's
 * pending prompt lives in its owning chat, and a thread view has no prompt card.
 */
interface EpicAgentLanding {
  kind: 'epicAgent'
  epicId: string
  chatId: string
}

/** Open an epic's workspace on its checkpoint panel. */
interface EpicCheckpointLanding {
  kind: 'epicCheckpoint'
  epicId: string
}

/** What an epic's workspace can be asked to open. */
export type EpicLanding = TicketLanding | TicketScorecardLanding | EpicScorecardLanding | EpicAgentLanding | EpicCheckpointLanding

/** Open a chat with one of its threads (a `thread` item's id) expanded and scrolled into view. */
interface ThreadLandingRequest {
  kind: 'thread'
  chatId: string
  threadId: string
}

/** Open Source control at a file already reported by Git. */
interface SourceFileLanding {
  kind: 'sourceFile'
  folderPath: string
  absolutePath: string
}

/** Open the Settings screen scrolled to one of its sections. */
export interface SettingsLanding {
  kind: 'settings'
  section: SettingsSectionId
}

export type Landing = EpicLanding | ThreadLandingRequest | SourceFileLanding | SettingsLanding

/** The request for the epic that is shown: only an epic request that names that epic. The same object, so views tell requests apart by identity. */
export function epicLandingFor(landing: Landing | null, epicId: string): EpicLanding | null {
  return landing !== null && 'epicId' in landing && landing.epicId === epicId ? landing : null
}

/** The request for the chat that is shown: only a thread request that names that chat. */
export function threadLandingFor(landing: Landing | null, chatId: string): ThreadLandingRequest | null {
  return landing?.kind === 'thread' && landing.chatId === chatId ? landing : null
}

/** The source request for this folder, retaining its identity until the view takes it. */
export function sourceFileLandingFor(landing: Landing | null, folderPath: string): SourceFileLanding | null {
  return landing?.kind === 'sourceFile' && sameFolder(landing.folderPath, folderPath) ? landing : null
}

/** The request for the Settings screen: the section to show. */
export function settingsLandingFor(landing: Landing | null): SettingsLanding | null {
  return landing?.kind === 'settings' ? landing : null
}
