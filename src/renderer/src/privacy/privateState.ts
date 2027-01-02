/** Whether the window hides private details now, and which ones a click showed. One per window, as the window has one document. */
import { useSyncExternalStore } from 'react'
import type { PrivacyContext } from '../../../shared/privacy/privateDetails'
import { coverAll, screenFinder, type FindDetails, type ScreenDetailKind } from './screenDetails'

/** `unread`: whether to hide, or whose details, is not known yet or could not be read, so all text is covered. */
export type PrivateMode = { state: 'off' } | { state: 'unread' } | { state: 'on'; context: PrivacyContext }

const findNothing: FindDetails = () => []

let state: PrivateMode['state'] = 'off'
let find = findNothing
/** The covers failed, so the whole window is hidden instead. */
let failed = false
const revealed = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version += 1
  for (const listener of listeners) listener()
}

export const privateState = (): PrivateMode['state'] => state

export const coversFailed = (): boolean => failed

/** Finds what the mode covers: nothing while it is off. */
export const findCovered: FindDetails = (text) => find(text)

/** Whether `text`, a detail of `kind`, is covered now. */
export function isCovered(text: string, kind: ScreenDetailKind): boolean {
  return state !== 'off' && (kind === 'unread' || !revealed.has(text))
}

/** Changes the mode and hides every detail a click showed. */
export function setState(mode: PrivateMode, coversFail = false): void {
  state = mode.state
  failed = coversFail
  if (mode.state === 'on') find = screenFinder(mode.context)
  else find = mode.state === 'off' ? findNothing : coverAll
  revealed.clear()
  changed()
}

/** Shows `text` wherever it is drawn, with the details inside it. */
export function addRevealed(text: string): void {
  revealed.add(text)
  for (const { start, end } of find(text)) revealed.add(text.slice(start, end))
  changed()
}

/** Hides every detail a click showed; false when there was none. */
export function clearRevealed(): boolean {
  if (revealed.size === 0) return false
  revealed.clear()
  changed()
  return true
}

function subscribePrivate(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Renders again on each change to what is hidden. */
export function usePrivateVersion(): number {
  return useSyncExternalStore(subscribePrivate, () => version)
}
