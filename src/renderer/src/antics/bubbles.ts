/**
 * What the Antics dooders say, and when. Now and then one dooder of the cast says a short line in a bubble over its head
 * (`AnticsBubble.tsx`): a line of its own agent's assistant text, or a line from the joke bank (`jokes.ts`).
 *
 * - **Whose text.** The lead speaks from the chat's own thread (assistant text with no `threadId`), a sub-agent from its
 *   own thread (assistant text whose `threadId` is its thread item's id). Nothing else in the transcript is ever read:
 *   not the person's messages, tool calls or their results, files, approvals or errors. A Techmarine visiting from a
 *   repair has no transcript in the caller's chat, so it has no lines of its own.
 * - **Which lines.** The text is masked first with the same masker main applies to every stored or pushed chat payload
 *   (`maskAgentChatSecretsDeep`), then cut: fenced and indented code, tables and any line holding inline code are
 *   dropped, the rest is split into sentences, and a sentence that names a path, a file or a URL is dropped. Each line
 *   left is cut to `BUBBLE_MAX` code points (never inside a surrogate pair), ending in `…` when it was longer.
 * - **The joke bank.** A dooder with no line of its own says a joke, and one with lines says a joke now and then
 *   (`JOKE_SHARE`). The Techmarine's bank is its own serious set (`TECHMARINE_LINES`); every other dooder's is `JOKES`.
 * - **Rate.** One bubble at a time per stage, shown `BUBBLE_SHOW_MS`, and at least `BUBBLE_GAP_MS` from one bubble's end
 *   to the next one's start; the first comes `BUBBLE_FIRST_MS` after the stage opens.
 */
import type { ChatItem } from '../../../shared/agents/chat'
import { maskAgentChatSecretsDeep } from '../../../shared/agents/secretMask'
import type { DooderSpec } from './engine/behaviors'
import { JOKES, TECHMARINE_LINES } from './jokes'

/** A bubble's longest line, in code points. */
export const BUBBLE_MAX = 60
/** How long a bubble shows. */
export const BUBBLE_SHOW_MS = 4_000
/** The least time from one bubble's end to the next one's start. */
export const BUBBLE_GAP_MS = 15_000
/** When the stage's first bubble comes, after the stage opens. */
export const BUBBLE_FIRST_MS = 6_000
/** The chance a dooder with lines of its own says a joke instead. */
export const JOKE_SHARE = 0.3
/** How many of a thread's latest assistant texts its lines come from. */
const RECENT_TEXTS = 3

/** One shown bubble: who says it (a cast dooder's id), what, and when it began. */
export interface Bubble {
  speaker: string
  text: string
  at: number
}

/** Each speaker's lines: `lead` from the chat's own thread, `threads` by sub-agent thread id. */
export interface BubbleLines {
  lead: readonly string[]
  threads: ReadonlyMap<string, readonly string[]>
}

export const NO_LINES: BubbleLines = { lead: [], threads: new Map() }

/** `text` cut to `BUBBLE_MAX` code points, ending in `…` when it was longer; a surrogate pair is never split. */
export function clipLine(text: string): string {
  const points = Array.from(text)
  return points.length <= BUBBLE_MAX ? text : `${points.slice(0, BUBBLE_MAX - 1).join('')}…`
}

const FENCE = /^\s*(`{3,}|~{3,})/
const INDENTED_CODE = /^(?: {4}|\t)/
const TABLE_ROW = /^\s*\|/
const BLOCK_MARKERS = /^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)*/
const SENTENCE_END = /(?<=[.!?…])\s+/
const EMPHASIS = /\*\*|__|~~/g
/** A path (`src/a`, `C:\x`, `/etc`), a file name with an extension (`notes.md`), a URL or a `www.` host. */
const PATH_LIKE = /[\\/]|:\/\/|\b[\w-]+\.[A-Za-z]\w{0,5}\b/
const LETTERS = /\p{L}{2}/u

/** The prose lines of a Markdown text: fenced code (closed or not), indented code and table rows dropped. */
function proseLines(text: string): string[] {
  const lines: string[] = []
  let fence: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[1]
    if (marker !== undefined) {
      if (fence === null) fence = marker[0]!
      else if (marker[0] === fence) fence = null
      continue
    }
    if (fence === null && !INDENTED_CODE.test(line) && !TABLE_ROW.test(line)) lines.push(line)
  }
  return lines
}

/**
 * The lines fit for a bubble in one assistant text: masked, then cut (see the file header). A line holding inline code
 * (a backtick) is dropped whole, as is any sentence naming a path, file or URL.
 */
export function speakableLines(text: string): string[] {
  const masked = maskAgentChatSecretsDeep(text)
  return proseLines(masked)
    .filter((line) => !line.includes('`'))
    .flatMap((line) => line.replace(BLOCK_MARKERS, '').split(SENTENCE_END))
    .map((sentence) => sentence.replace(EMPHASIS, '').replace(/\s+/g, ' ').trim())
    .filter((sentence) => LETTERS.test(sentence) && !PATH_LIKE.test(sentence))
    .map(clipLine)
}

/** Each speaker's lines from the chat's items: only `assistant_text`, from each thread's latest `RECENT_TEXTS` texts. */
export function bubbleLines(items: readonly ChatItem[]): BubbleLines {
  const texts = new Map<string, string[]>()
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    if (item.kind !== 'assistant_text') continue
    const key = item.threadId ?? ''
    const latest = texts.get(key) ?? []
    if (latest.length < RECENT_TEXTS) texts.set(key, [...latest, item.text])
  }
  const lines = (key: string): string[] => (texts.get(key) ?? []).flatMap(speakableLines)
  const threads = new Map([...texts.keys()].filter((key) => key !== '').map((key) => [key, lines(key)] as const))
  return { lead: lines(''), threads }
}

/** The joke bank a dooder draws on: the Techmarine's serious set for a Techmarine, `JOKES` for everyone else. */
export function bankOf(speaker: Pick<DooderSpec, 'role'>): readonly string[] {
  return speaker.role === 'techmarine' ? TECHMARINE_LINES : JOKES
}

/**
 * A line for `speaker`: one of its own (the lead's from the chat's thread, a sub-agent's from its thread; a visitor has
 * none), or, with none or `JOKE_SHARE` of the time, one from its bank.
 */
export function pickLine(speaker: DooderSpec, lines: BubbleLines, random: () => number): string {
  const own = speaker.lead ? lines.lead : lines.threads.get(speaker.id) ?? []
  const pool = own.length > 0 && random() >= JOKE_SHARE ? own : bankOf(speaker)
  return pool[Math.floor(random() * pool.length)]!
}

/** Dooders walking in, leaving or failing say nothing. */
const SILENT: Partial<Record<DooderSpec['state'], true>> = { arrive: true, leave: true, failed: true }

/** The next bubble's speaker and line, from the dooders that may speak; null when none may. */
export function pickBubble(cast: readonly DooderSpec[], lines: BubbleLines, random: () => number): Omit<Bubble, 'at'> | null {
  const speakers = cast.filter((spec) => !SILENT[spec.state])
  if (speakers.length === 0) return null
  const speaker = speakers[Math.floor(random() * speakers.length)]!
  return { speaker: speaker.id, text: pickLine(speaker, lines, random) }
}

/** A stage's bubble timing: the bubble shown (or null) and, with none shown, when the next may start. */
export interface BubbleClock {
  bubble: Bubble | null
  nextAt: number
}

/** A newly opened stage's clock: no bubble, the first one `BUBBLE_FIRST_MS` on. */
export function startClock(now: number): BubbleClock {
  return { bubble: null, nextAt: now + BUBBLE_FIRST_MS }
}

/** When the clock next changes: the shown bubble's end, else the next bubble's start. */
export function wakeAt(clock: BubbleClock): number {
  return clock.bubble === null ? clock.nextAt : clock.bubble.at + BUBBLE_SHOW_MS
}

/**
 * The clock at `now`: a bubble past its `BUBBLE_SHOW_MS` ends and the next may start `BUBBLE_GAP_MS` after; once that
 * time comes, `pick` names the next (with nobody to speak, the clock waits another gap). Before `wakeAt` nothing changes.
 */
export function tickBubbles(clock: BubbleClock, now: number, pick: () => Omit<Bubble, 'at'> | null): BubbleClock {
  if (now < wakeAt(clock)) return clock
  const nextAt = clock.bubble === null ? clock.nextAt : clock.bubble.at + BUBBLE_SHOW_MS + BUBBLE_GAP_MS
  if (now < nextAt) return { bubble: null, nextAt }
  const next = pick()
  return next === null ? { bubble: null, nextAt: now + BUBBLE_GAP_MS } : { bubble: { ...next, at: now }, nextAt }
}

/** A seeded xorshift32 generator in [0, 1), so a chat's stage says the same things in the same order each time. */
export function seededRandom(seed: number): () => number {
  let state = (seed | 0) || 0x2545f491
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4_294_967_296
  }
}

/** Room between a bubble and the head it belongs to, and between a bubble and the edges it is kept inside. */
const BUBBLE_GAP_PX = 6
const BUBBLE_EDGE_PX = 8
/** The tail keeps at least this far from either end of the bubble, clear of its rounded corners. */
const TAIL_INSET = 14

/** Where a bubble goes: its box's top left, whether it hangs below the head (flipped), and its tail's x in the bubble. */
interface BubblePlacement {
  left: number
  top: number
  below: boolean
  tailX: number
}

/**
 * A bubble of `size` over the head at (`x`, `head`), kept inside `bounds` (the scene column, so never under a rail, and
 * the stage's height): centred over the head and shifted sideways when that would cross an edge; hung below the head
 * instead when there is no room above it. The tail points at the head wherever the bubble shifted.
 */
export function bubblePlacement(anchor: { x: number; head: number }, size: { width: number; height: number },
  bounds: { left: number; right: number; top: number; bottom: number }): BubblePlacement {
  const minLeft = bounds.left + BUBBLE_EDGE_PX
  const maxLeft = Math.max(minLeft, bounds.right - BUBBLE_EDGE_PX - size.width)
  const left = Math.min(maxLeft, Math.max(minLeft, anchor.x - size.width / 2))
  const above = anchor.head - BUBBLE_GAP_PX - size.height
  const below = above < bounds.top + BUBBLE_EDGE_PX
  const lowest = Math.max(bounds.top + BUBBLE_EDGE_PX, bounds.bottom - BUBBLE_EDGE_PX - size.height)
  const top = below ? Math.min(lowest, anchor.head + BUBBLE_GAP_PX) : above
  const tailX = Math.min(Math.max(TAIL_INSET, size.width - TAIL_INSET), Math.max(TAIL_INSET, anchor.x - left))
  return { left, top, below, tailX }
}
