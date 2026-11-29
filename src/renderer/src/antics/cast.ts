/**
 * Who a chat's Antics stage shows. The chat's lead comes from its record (`rootCallsignOf`): the Magos of an
 * orchestrator run chat, the Lexmechanic of a planner chat, the Techmarine of a tooling repair chat. Until the live
 * binding (`s6-binding`) casts the chat's own sub-agents, the horde is the fixture's three dooders.
 */
import { rootCallsignOf } from '../../../shared/agents/callsign'
import type { ChatRecord } from '../../../shared/agents/chat'
import type { DooderSpec } from './engine/behaviors'
import type { AnticsRole } from './engine/types'

/** The fixture horde: one Acolyte, one Inquisitor and one Servitor, all at work. */
export const FIXTURE_HORDE: readonly DooderSpec[] = [
  { id: 'fixture-acolyte', role: 'acolyte', state: 'working' },
  { id: 'fixture-inquisitor', role: 'inquisitor', state: 'working' },
  { id: 'fixture-servitor', role: 'servitor', state: 'working' }
]

const LEADS: Readonly<Record<string, AnticsRole>> = { Magos: 'magos', Lexmechanic: 'lexmechanic', Techmarine: 'techmarine' }

export interface StageCast {
  /** The dooders, the lead first. */
  cast: DooderSpec[]
  /** The stage's seed, fixed per chat so a chat's scene plays the same way each time it opens. */
  seed: number
}

/** FNV-1a over the text: a stable non-zero 32-bit seed. */
function seedOf(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
  return hash >>> 0 || 1
}

/**
 * A chat's stage in `folder`: its lead, if its record names one, then the horde. A Techmarine leads `repairing`, or
 * `fixed` once its repair's fix is available; any other lead is `working`.
 */
export function chatCast(folder: string | null, chatId: string, chat: Pick<ChatRecord, 'role' | 'runId' | 'repairIncidentId'>,
  repair: 'repairing' | 'fixed' = 'repairing'): StageCast {
  const callsign = rootCallsignOf(chat)?.role
  const role = callsign === undefined ? undefined : LEADS[callsign]
  const lead: DooderSpec[] = role === undefined ? []
    : [{ id: `lead-${chatId}`, role, state: role === 'techmarine' ? repair : 'working', lead: true }]
  return { cast: [...lead, ...FIXTURE_HORDE], seed: seedOf(`${folder ?? ''}\n${chatId}`) }
}
