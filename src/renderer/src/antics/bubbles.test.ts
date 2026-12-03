import { describe, expect, it } from 'vitest'
import { CLAIM_TOKEN_MASK } from '../../../core/claimTokenMask'
import { GRANT_TOKEN_MASK } from '../../../core/storedSecrets'
import type { ChatItem } from '../../../shared/agents/chat'
import {
  BUBBLE_FIRST_MS, BUBBLE_GAP_MS, BUBBLE_MAX, BUBBLE_SHOW_MS, JOKE_SHARE, bankOf, bubbleLines, bubblePlacement, clipLine,
  pickBubble, pickLine, seededRandom, speakableLines, startClock, tickBubbles, wakeAt, type BubbleClock, type BubbleLines
} from './bubbles'
import type { DooderSpec } from './engine/behaviors'
import { JOKES, TECHMARINE_LINES } from './jokes'

const AT = '2026-12-01T00:00:00.000Z'
const ATTEMPT = 'at_' + '0'.repeat(26) + '.' + 's'.repeat(32)
const KANBAN = 'ka_' + '1'.repeat(26) + '.' + 'k'.repeat(32)
const GRANT = 'dmg_' + 'a1'.repeat(16)
const points = (text: string): number => Array.from(text).length

const LEAD: DooderSpec = { id: 'lead', role: 'magos', state: 'working', lead: true }
const ACOLYTE: DooderSpec = { id: 'th-acolyte', role: 'acolyte', state: 'working' }
const VISITOR: DooderSpec = { id: 'techmarine-inc_1', role: 'techmarine', state: 'repairing' }

const user = (id: string, text: string, threadId?: string): ChatItem => ({ id, at: AT, kind: 'user_message', text, threadId })
const said = (id: string, text: string, threadId?: string): ChatItem => ({ id, at: AT, kind: 'assistant_text', text, threadId })
const tool = (id: string, result: string, threadId?: string): ChatItem => ({
  id, at: AT, kind: 'tool_call', name: 'Read', input: { path: 'src/secret.ts' }, status: 'completed', resultSummary: result, threadId
})

describe('the lines a bubble may say', () => {
  it('takes only the assistant line, masked and clipped to 60, from a thread with a user message and a file in a tool result', () => {
    const line = `The claim token ${ATTEMPT} is stored now and the rite of verification is under way for this ticket`
    const lines = bubbleLines([
      user('u1', 'Please read the config, my token is at_' + '9'.repeat(26) + '.' + 'x'.repeat(32)),
      tool('t1', 'export const SECRET = "hunter2"\nexport const NAME = "dm"'),
      said('a1', line)
    ])
    const masked = `The claim token ${CLAIM_TOKEN_MASK} is stored now and the rite of verification is under way for this ticket`
    expect(lines.lead).toEqual([`${Array.from(masked).slice(0, BUBBLE_MAX - 1).join('')}…`])
    expect(points(lines.lead[0]!)).toBe(BUBBLE_MAX)
    expect(lines.lead.join(' ')).not.toMatch(/at_0|hunter2|SECRET|config/)
    expect(lines.threads.size).toBe(0)
  })

  it('masks at_, ka_ and dmg_ tokens before cutting, so no token prefix survives a cut', () => {
    expect(speakableLines(`Grant ${GRANT} done`)).toEqual([`Grant ${GRANT_TOKEN_MASK} done`])
    expect(speakableLines(`Card ${KANBAN} claimed`)).toEqual([`Card ${CLAIM_TOKEN_MASK} claimed`])
    // A token straddling the 60th code point is masked whole first, never cut into a partial token.
    const lead = 'x'.repeat(50) + ' '
    const [line] = speakableLines(`Checking ${lead}${ATTEMPT} now`)
    expect(line).not.toMatch(/at_0/)
    expect(line).toBe(clipLine(`Checking ${lead}${CLAIM_TOKEN_MASK} now`))
  })

  it('gives each sub-agent its own thread’s lines and the lead the chat’s own; never a user item in either', () => {
    const lines = bubbleLines([
      said('a1', 'Sprint plan is ready for review.'),
      user('u2', 'Acolyte, say this line.', 'th-acolyte'),
      said('a2', 'The retry banner works now.', 'th-acolyte'),
      said('a3', 'Diff reviewed, two findings.', 'th-inquisitor')
    ])
    expect(lines.lead).toEqual(['Sprint plan is ready for review.'])
    expect(lines.threads.get('th-acolyte')).toEqual(['The retry banner works now.'])
    expect(lines.threads.get('th-inquisitor')).toEqual(['Diff reviewed, two findings.'])
    const random = seededRandom(3)
    for (let index = 0; index < 50; index++) {
      expect(pickLine(LEAD, lines, random)).not.toMatch(/retry banner|Diff reviewed|say this line/)
      expect(pickLine(ACOLYTE, lines, random)).not.toMatch(/Sprint plan|Diff reviewed|say this line/)
    }
  })
})

describe('what a line may hold', () => {
  it('drops code blocks, inline code, tables and lines naming a path, a file or a URL', () => {
    const text = [
      'I fixed the banner. See src/renderer/App.tsx for details.',
      '```ts',
      'const banner = "Retry soon, please wait for it"',
      '```',
      '    indented code holds a line too',
      '| col | value |',
      'Run `npm test` before you push.',
      'Docs live at https://example.com/docs today.',
      'Edited C:\\work\\notes for you.',
      'The README.md is updated.',
      '## All rites complete',
      '- **Two** findings remain.'
    ].join('\n')
    expect(speakableLines(text)).toEqual(['I fixed the banner.', 'All rites complete', 'Two findings remain.'])
  })

  it('keeps an unclosed fence closed to the end, so its code never becomes a line', () => {
    expect(speakableLines('Here is the patch:\n```\nrm -rf everything now please')).toEqual(['Here is the patch:'])
  })

  it('cuts every line to 60 code points, never splitting an astral emoji', () => {
    const at59 = 'a'.repeat(58) + '🛠' + 'b'.repeat(10)
    expect(clipLine(at59)).toBe('a'.repeat(58) + '🛠…')
    const at60 = 'a'.repeat(59) + '🛠' + 'b'.repeat(10)
    expect(clipLine(at60)).toBe('a'.repeat(59) + '…')
    const exactly = 'a'.repeat(59) + '🛠'
    expect(clipLine(exactly)).toBe(exactly)
    for (const line of [clipLine(at59), clipLine(at60), clipLine(exactly)]) {
      expect(points(line)).toBeLessThanOrEqual(BUBBLE_MAX)
      expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
    }
    const long = Array.from({ length: 200 }, (_, index) => (index % 7 === 0 ? '🛠' : 'word ')).join('')
    for (const line of speakableLines(long)) expect(points(line)).toBeLessThanOrEqual(BUBBLE_MAX)
  })

  it('reads only each thread’s latest three assistant texts', () => {
    const items = Array.from({ length: 6 }, (_, index) => said(`a${index}`, `Step ${index} is done.`))
    expect(bubbleLines(items).lead).toEqual(['Step 5 is done.', 'Step 4 is done.', 'Step 3 is done.'])
  })
})

describe('the joke bank', () => {
  it('holds at least 40 jokes and 12 Techmarine lines, each at most 60 code points, the two sets apart', () => {
    expect(JOKES.length).toBeGreaterThanOrEqual(40)
    expect(TECHMARINE_LINES.length).toBeGreaterThanOrEqual(12)
    for (const line of [...JOKES, ...TECHMARINE_LINES]) expect(points(line)).toBeLessThanOrEqual(BUBBLE_MAX)
    expect(new Set(JOKES).size).toBe(JOKES.length)
    expect(new Set(TECHMARINE_LINES).size).toBe(TECHMARINE_LINES.length)
    expect(JOKES.filter((line) => TECHMARINE_LINES.includes(line))).toEqual([])
    expect(JOKES.some((line) => /Necron/.test(line))).toBe(true)
  })

  it('falls back to a joke when a dooder has no line of its own', () => {
    const random = seededRandom(11)
    for (let index = 0; index < 30; index++) expect(JOKES).toContain(pickLine(ACOLYTE, { lead: [], threads: new Map() }, random))
  })

  it('mixes jokes in with a dooder’s own lines', () => {
    const lines: BubbleLines = { lead: ['Plan saved.'], threads: new Map() }
    const random = seededRandom(5)
    const said = Array.from({ length: 200 }, () => pickLine(LEAD, lines, random))
    const jokes = said.filter((line) => JOKES.includes(line)).length
    expect(said.filter((line) => line === 'Plan saved.').length + jokes).toBe(200)
    expect(jokes / 200).toBeGreaterThan(JOKE_SHARE / 2)
    expect(jokes / 200).toBeLessThan(JOKE_SHARE * 2)
  })

  it('lets a Techmarine visitor in a Magos chat say only its own serious lines, never a gremlin joke', () => {
    const lines = bubbleLines([said('a1', 'Herd the gremlins to cogitator B.'), said('a2', 'Acolyte work.', 'th-acolyte')])
    const random = seededRandom(42)
    const picked = Array.from({ length: 50 }, () => pickLine(VISITOR, lines, random))
    for (const line of picked) {
      expect(TECHMARINE_LINES).toContain(line)
      expect(JOKES).not.toContain(line)
      expect(points(line)).toBeLessThanOrEqual(BUBBLE_MAX)
    }
  })

  it('lets a Techmarine lead say its own text, with its serious set (never the jokes) as the fallback', () => {
    const lead: DooderSpec = { id: 'lead', role: 'techmarine', state: 'repairing', lead: true }
    const random = seededRandom(9)
    const picked = Array.from({ length: 100 }, () => pickLine(lead, { lead: ['Fault found in the shim.'], threads: new Map() }, random))
    expect(picked).toContain('Fault found in the shim.')
    for (const line of picked) expect(['Fault found in the shim.', ...TECHMARINE_LINES]).toContain(line)
    expect(bankOf(lead)).toBe(TECHMARINE_LINES)
    expect(bankOf(LEAD)).toBe(JOKES)
  })

  it('never gives the serious set to any other dooder', () => {
    const random = seededRandom(17)
    for (const role of ['magos', 'lexmechanic', 'acolyte', 'inquisitor', 'servitor'] as const) {
      for (let index = 0; index < 40; index++) expect(TECHMARINE_LINES).not.toContain(pickLine({ id: role, role, state: 'working' }, { lead: [], threads: new Map() }, random))
    }
  })
})

describe('who speaks', () => {
  it('picks a dooder of the cast, never one arriving, leaving or failed; nobody when none may speak', () => {
    const random = seededRandom(1)
    const cast: DooderSpec[] = [LEAD, { ...ACOLYTE, state: 'arrive' }, { id: 'gone', role: 'servitor', state: 'leave' },
      { id: 'broke', role: 'inquisitor', state: 'failed' }]
    for (let index = 0; index < 30; index++) expect(pickBubble(cast, { lead: [], threads: new Map() }, random)?.speaker).toBe('lead')
    expect(pickBubble(cast.slice(1), { lead: [], threads: new Map() }, random)).toBeNull()
  })
})

describe('the bubble clock', () => {
  const speak = (): { speaker: string; text: string } => ({ speaker: 'lead', text: 'Hi.' })

  it('shows one bubble for 4 s, then waits 15 s before the next, on an injected clock', () => {
    let clock: BubbleClock = startClock(0)
    expect(wakeAt(clock)).toBe(BUBBLE_FIRST_MS)
    expect(tickBubbles(clock, BUBBLE_FIRST_MS - 1, speak)).toBe(clock)
    clock = tickBubbles(clock, BUBBLE_FIRST_MS, speak)
    expect(clock.bubble).toEqual({ speaker: 'lead', text: 'Hi.', at: BUBBLE_FIRST_MS })
    expect(BUBBLE_SHOW_MS).toBe(4_000)
    expect(BUBBLE_GAP_MS).toBe(15_000)
    // Still shown until 4 s are up; then gone, and the next waits a whole gap.
    expect(tickBubbles(clock, BUBBLE_FIRST_MS + BUBBLE_SHOW_MS - 1, speak)).toBe(clock)
    clock = tickBubbles(clock, BUBBLE_FIRST_MS + BUBBLE_SHOW_MS, speak)
    expect(clock).toEqual({ bubble: null, nextAt: BUBBLE_FIRST_MS + BUBBLE_SHOW_MS + BUBBLE_GAP_MS })
    expect(tickBubbles(clock, clock.nextAt - 1, speak)).toBe(clock)
    clock = tickBubbles(clock, clock.nextAt, speak)
    expect(clock.bubble?.at).toBe(BUBBLE_FIRST_MS + BUBBLE_SHOW_MS + BUBBLE_GAP_MS)
  })

  it('never shows two bubbles at once nor starts one within 15 s of the last ending, however often it is ticked', () => {
    let clock = startClock(0)
    const shown: Array<{ at: number; end: number }> = []
    for (let now = 0; now <= 300_000; now += 250) {
      const next = tickBubbles(clock, now, speak)
      if (next.bubble !== null && next.bubble !== clock.bubble) shown.push({ at: next.bubble.at, end: next.bubble.at + BUBBLE_SHOW_MS })
      clock = next
    }
    expect(shown.length).toBeGreaterThan(5)
    for (let index = 1; index < shown.length; index++) expect(shown[index]!.at - shown[index - 1]!.end).toBeGreaterThanOrEqual(BUBBLE_GAP_MS)
  })

  it('catches up after a long sleep (a hidden stage) with one bubble, not a burst', () => {
    let clock = tickBubbles(startClock(0), BUBBLE_FIRST_MS, speak)
    clock = tickBubbles(clock, 600_000, speak)
    expect(clock.bubble?.at).toBe(600_000)
    expect(tickBubbles(clock, 600_000 + BUBBLE_SHOW_MS - 1, speak)).toBe(clock)
    expect(tickBubbles(clock, 600_000 + BUBBLE_SHOW_MS, speak).bubble).toBeNull()
  })

  it('waits another gap when nobody may speak', () => {
    const clock = tickBubbles(startClock(0), BUBBLE_FIRST_MS, () => null)
    expect(clock).toEqual({ bubble: null, nextAt: BUBBLE_FIRST_MS + BUBBLE_GAP_MS })
  })
})

describe('where a bubble goes', () => {
  const bounds = { left: 0, right: 800, top: 0, bottom: 600 }
  const size = { width: 120, height: 40 }

  it('centres over the head with the tail under it', () => {
    expect(bubblePlacement({ x: 400, head: 300 }, size, bounds)).toEqual({ left: 340, top: 254, below: false, tailX: 60 })
  })

  it('shifts inside the scene column near either edge (the rail side included), the tail still pointing at the head', () => {
    const left = bubblePlacement({ x: 20, head: 300 }, size, bounds)
    expect(left.left).toBe(8)
    expect(left.tailX).toBe(14)
    const right = bubblePlacement({ x: 790, head: 300 }, size, { ...bounds, left: 100, right: 800 })
    expect(right.left).toBe(800 - 8 - 120)
    expect(right.tailX).toBe(120 - 14)
  })

  it('flips below the head when there is no room above it, and stays inside the stage', () => {
    const placed = bubblePlacement({ x: 400, head: 20 }, size, bounds)
    expect(placed).toMatchObject({ below: true, top: 26 })
    const low = bubblePlacement({ x: 400, head: 590 }, { width: 120, height: 700 }, bounds)
    expect(low.top).toBe(8)
  })
})
