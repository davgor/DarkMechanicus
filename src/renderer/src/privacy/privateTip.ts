/** The one tooltip that says what the bar under the pointer hides. */
import type { ScreenDetailKind } from './screenDetails'

const WORDS: Record<ScreenDetailKind, string> = {
  email: 'Hidden email address. Click to show it.',
  token: 'Hidden key. Click to show it.',
  path: 'Hidden path in your home folder. Click to show it.',
  user: 'Hidden user name. Click to show it.',
  ip: 'Hidden network address. Click to show it.',
  cut: 'Hidden word that was cut short. Click to show it.',
  unread: 'Hidden text: it could not be checked for private details.'
}
/** Kept between the tooltip and the bar, and the window's edges. */
const GAP = 6

let tip: HTMLElement | null = null

export function hideTip(): void {
  tip?.remove()
  tip = null
}

/** Shows the tooltip under `box`, or above it at the window's bottom. */
export function showTip(kind: ScreenDetailKind, box: DOMRect): void {
  if (tip === null) {
    tip = document.createElement('div')
    tip.className = 'private-tip'
    tip.setAttribute('role', 'tooltip')
    tip.setAttribute('data-private-own', '')
    document.body.append(tip)
  }
  if (tip.textContent !== WORDS[kind]) tip.textContent = WORDS[kind]
  const { offsetWidth: width, offsetHeight: height } = tip
  const below = box.bottom + GAP
  tip.style.left = `${Math.max(GAP, Math.min(box.left, innerWidth - width - GAP))}px`
  tip.style.top = `${below + height > innerHeight ? box.top - height - GAP : below}px`
}
