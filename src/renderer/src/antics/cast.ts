/**
 * A chat's Antics lead and seed. The lead comes from the chat's record (`rootCallsignOf`): the Magos of an
 * orchestrator run chat, the Lexmechanic of a planner chat, the Techmarine of a tooling repair chat; any other chat has
 * none. The rest of the cast comes from the chat's live agent state (`useAnticsCast`).
 */
import { rootCallsignOf } from '../../../shared/agents/callsign'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { DooderSpec } from './engine/behaviors'
import type { AnticsRole } from './engine/types'

const LEADS: Readonly<Record<string, AnticsRole>> = { Magos: 'magos', Lexmechanic: 'lexmechanic', Techmarine: 'techmarine' }

/** A Techmarine lead's repair: `fixed` once the repair's fix is available. */
export type LeadRepair = 'repairing' | 'fixed'

export interface StageCast {
  /** The dooders, the lead first. */
  cast: DooderSpec[]
  /** The stage's seed, fixed per chat so a chat's scene plays the same way each time it opens. */
  seed: number
}

/** FNV-1a over the chat's folder and id: a stable non-zero 32-bit seed. */
export function stageSeed(folder: string | null, chatId: string): number {
  const text = `${folder ?? ''}\n${chatId}`
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return hash >>> 0 || 1
}

/**
 * The chat's lead, if its record names one: a Techmarine leads `repairing`, or `fixed` once its repair's fix is
 * available; any other lead is `working`. Its id is fixed (`lead`), one per stage.
 */
export function leadOf(chat: Pick<ChatRecord, 'role' | 'runId' | 'repairIncidentId'>, repair: LeadRepair = 'repairing'): DooderSpec | null {
  const callsign = rootCallsignOf(chat)?.role
  const role = callsign === undefined ? undefined : LEADS[callsign]
  return role === undefined ? null : { id: 'lead', role, state: role === 'techmarine' ? repair : 'working', lead: true }
}
