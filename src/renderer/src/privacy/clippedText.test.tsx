// @vitest-environment jsdom
/** Text shortened before it is drawn: what is left of a detail the cut fell in stays covered. */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PendingPrompt } from '../../../shared/agents/agentChat'
import type { ChatItem } from '../../../shared/agents/chat'
import { PendingPromptCard } from '../agentChat/PendingPromptCard'
import { failureDetail } from '../agents/actionMarkers'
import { answerView, approvalDetail } from '../agents/approvalModel'
import { callSummary } from '../agents/chatViewModel'
import { cleanTitle } from '../agents/useTerminal'
import { covered, installHighlights } from './__mocks__/fakeHighlights'
import { setPrivateMode } from './privateOnScreen'

let highlights: Map<string, Set<AbstractRange>>
const DETAILS = ['jo@example.com', `ghp_${'madeup0'.repeat(5)}`, '/Users/sam/notes', 'sam', '%2FUsers%2Fsam']

beforeEach(() => {
  highlights = installHighlights()
})
afterEach(() => {
  act(() => setPrivateMode({ state: 'off' }))
  cleanup()
  vi.unstubAllGlobals()
})

/** What is readable of `text` with its bars drawn. */
function readable(text: string): string {
  const { container, unmount } = render(<p>{text}</p>)
  act(() => setPrivateMode({ state: 'on', context: { homeDir: '/Users/sam', userName: 'sam' } }))
  const left = covered(highlights).reduceRight((rest, bar) => {
    const at = rest.lastIndexOf(bar)
    return `${rest.slice(0, at)}|${rest.slice(at + bar.length)}`
  }, container.textContent ?? '')
  act(() => setPrivateMode({ state: 'off' }))
  unmount()
  return left
}

const call = (resultSummary: string): Parameters<typeof failureDetail>[0] =>
  ({ id: 'c', at: '2026-03-01T10:00:00.000Z', kind: 'tool_call', name: 'Bash', input: {}, status: 'failed', resultSummary })
const request = (input: Record<string, string>): Extract<ChatItem, { kind: 'approval_request' }> =>
  ({ id: 'r', at: '2026-03-01T10:00:00.000Z', kind: 'approval_request', requestId: 'q', category: 'file_edit', tool: 'Write', summary: '', input })
const decision = (reason: string): Parameters<typeof answerView>[0] =>
  ({ id: 'd', at: '2026-03-01T10:00:00.000Z', kind: 'approval_decision', requestId: 'q', decision: 'deny', decidedBy: 'magos', reason })

it.each<[string, number, (text: string) => string]>([
  ['a changed line', 159, (text) => approvalDetail(request({ file_path: 'a', content: text }), '/work').diff!.lines[0]!.text],
  ["the Magos's reason", 499 - 'The Magos decided: '.length, (text) => answerView(decision(text)).detail!],
  ['a tool call', 159, (text) => callSummary({ command: text })],
  ['a failure', 139, (text) => failureDetail(call(text))!],
  ['a terminal title', 79, cleanTitle]
])('leaves nothing readable of a detail cut anywhere in %s', (_name, cut, shorten) => {
  for (const detail of DETAILS) {
    for (let kept = 1; kept < detail.length; kept++) {
      const before = `${'x '.repeat(cut).slice(0, cut - kept - 1)} `
      const shown = shorten(`${before}${detail} and more ${'words '.repeat(20)}`)
      expect(shown).toContain(detail.slice(0, kept))
      expect(readable(shown), `${detail} cut after ${kept}`).toMatch(/x? +\|…?$/)
    }
  }
})

it('covers a cut detail in the heading and detail of a pending prompt', () => {
  const prompt: PendingPrompt = {
    id: 'a', kind: 'approval', title: 'Run', detail: `${'x '.repeat(297)}T=ghp_madeup0madeup0`, threadId: null, attributed: false, callsign: null,
    arbitration: { state: 'off', reason: null }, tool: { name: 'Bash', input: { command: `${'x '.repeat(75)}mail jo@example.com` } }, options: []
  }
  render(<PendingPromptCard prompt={prompt} />)
  act(() => setPrivateMode({ state: 'on', context: { homeDir: '/Users/sam', userName: 'sam' } }))
  const bars = covered(highlights)
  expect(bars.some((bar) => bar.startsWith('jo@'))).toBe(true)
  expect(bars.some((bar) => bar.startsWith('T=ghp'))).toBe(true)
})

it('covers the start of a full name or home folder that was cut at its space', () => {
  const shown = (text: string) => {
    render(<p>{text}</p>)
    act(() => setPrivateMode({ state: 'on', context: { homeDir: 'C:\\Users\\Ada Marsh', userName: 'amarsh', fullName: 'Ada Marsh' } }))
    return covered(highlights)
  }
  expect(shown('signed by Ada …')).toEqual(['Ada '])
  cleanup()
  expect(shown('signed by Ada Ma…')).toEqual(['Ada Ma'])
  cleanup()
  expect(shown('in C:\\Users\\Ada …')).toEqual(['C:\\Users\\Ada '])
  cleanup()
  expect(shown('signed by Canada …')).toEqual([])
})

it('leaves a short label and an ellipsis inside a sentence alone', () => {
  expect(readable('Loading…')).toBe('Loading…')
  const sentence = `${'word '.repeat(20)}and then… it went on`
  expect(readable(sentence)).toBe(sentence)
})
