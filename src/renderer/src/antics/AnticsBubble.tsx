import { useEffect, useMemo, useRef, useState } from 'react'
import {
  bubblePlacement, pickBubble, seededRandom, startClock, tickBubbles, wakeAt, type Bubble, type BubbleClock, type BubbleLines
} from './bubbles'
import type { DooderSpec } from './engine/behaviors'

/**
 * The Antics speech bubble: one short line over a dooder's head. The bubble layer (`.antics-bubbles`) is the stage's next
 * sibling, part of the scene behind the panes' glass (a pane over a bubble covers it as it covers a dooder), and it is
 * decoration like the stage: `aria-hidden`, no pointer events, so it never takes a click or reaches a screen reader. The
 * line is plain React text: no Markdown, link, HTML or image is ever made of it.
 */

/** How far down a dooder's drawn box its head starts: the atlas cells keep transparent room over every character. */
const HEAD_INSET = 0.2

/** The stage's bubble now, if any, from its cast and their lines, on the `bubbles.ts` clock while `running`. */
export function useBubble(cast: readonly DooderSpec[], lines: BubbleLines, seed: number, running: boolean): Bubble | null {
  const random = useMemo(() => seededRandom(seed), [seed])
  const [state, setState] = useState<{ seed: number; clock: BubbleClock }>(() => ({ seed, clock: startClock(Date.now()) }))
  // A new seed is another chat's stage: its clock starts afresh.
  const clock = state.seed === seed ? state.clock : startClock(Date.now())
  if (state.seed !== seed) setState({ seed, clock })
  const pick = useRef(() => pickBubble(cast, lines, random))
  pick.current = () => pickBubble(cast, lines, random)
  useEffect(() => {
    if (!running) return undefined
    const due = wakeAt(clock)
    const timer = setTimeout(() => {
      // A timer may fire a moment early by the clock; it was set for `due`.
      setState({ seed, clock: tickBubbles(clock, Math.max(Date.now(), due), pick.current) })
    }, Math.max(0, due - Date.now()))
    return () => clearTimeout(timer)
  }, [clock, running, seed])
  return clock.bubble
}

/** Parses a px length the stage wrote into an inline style. */
const px = (value: string): number => Number.parseFloat(value) || 0

/**
 * Places the shown `bubble` over its speaker's head, inside the scene column and the surface (`bubblePlacement`), from
 * the boxes the stage drew (each actor's `data-left`/`data-top` and size: it is moved by a transform); hides it while its
 * speaker is not drawn. The stage runs it after each drawn frame while a bubble is shown, and when one appears.
 */
export function placeBubble(stage: HTMLElement, bubble: HTMLElement): void {
  const layer = bubble.parentElement!
  const actor = stage.querySelector<HTMLElement>(`.antics-actor[data-id="${CSS.escape(bubble.dataset.speaker ?? '')}"]`)
  if (actor === null || actor.style.display === 'none') {
    bubble.style.visibility = 'hidden'
    return
  }
  const scene = stage.querySelector<HTMLElement>('.antics-scene')!
  const sceneLeft = px(scene.style.left)
  const anchor = {
    x: sceneLeft + px(actor.dataset.left ?? '') + px(actor.style.width) / 2,
    head: px(actor.dataset.top ?? '') + px(actor.style.height) * HEAD_INSET
  }
  const place = bubblePlacement(anchor, { width: bubble.offsetWidth, height: bubble.offsetHeight },
    { left: sceneLeft, right: sceneLeft + px(scene.style.width), top: 0, bottom: layer.clientHeight })
  Object.assign(bubble.style, { left: `${Math.round(place.left)}px`, top: `${Math.round(place.top)}px`, visibility: '' })
  bubble.style.setProperty('--antics-tail-x', `${Math.round(place.tailX)}px`)
  bubble.dataset.placement = place.below ? 'below' : 'above'
}

/** One bubble: its line as plain text, tagged with its speaker for placement; hidden until it is placed. */
export function AnticsBubble({ speaker, text }: { speaker: string; text: string }): JSX.Element {
  return <div className="antics-bubble" data-speaker={speaker} data-placement="above" style={{ visibility: 'hidden' }}>{text}</div>
}

/** The stage's bubble layer, behind the glass: empty, or the one bubble shown. */
export function AnticsBubbles({ bubble }: { bubble: Bubble | null }): JSX.Element {
  return (
    <div className="antics-bubbles" aria-hidden="true" data-antics-bubble={bubble?.speaker ?? 'none'}>
      {bubble !== null && <AnticsBubble key={bubble.at} speaker={bubble.speaker} text={bubble.text} />}
    </div>
  )
}
