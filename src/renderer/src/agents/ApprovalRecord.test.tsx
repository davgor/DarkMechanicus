// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ApprovalRequestItem, ChatItem } from '../../../shared/agents/chat'
import { ApprovalRecord } from './ApprovalRecord'

afterEach(cleanup)

const AT = '2026-03-01T10:00:00.000Z'

type DecisionItem = Extract<ChatItem, { kind: 'approval_decision' }>

function request(fields: Partial<ApprovalRequestItem> & Pick<ApprovalRequestItem, 'category' | 'tool'>): ApprovalRequestItem {
  return { id: 'q', at: AT, kind: 'approval_request', requestId: 'req_1', summary: 'Vendor summary', ...fields }
}

function decision(fields: Partial<DecisionItem> & Pick<DecisionItem, 'decision'>): DecisionItem {
  return { id: 'd', at: AT, kind: 'approval_decision', requestId: 'req_1', ...fields }
}

function show(item: ApprovalRequestItem, answer: DecisionItem | null = null): HTMLElement {
  render(<ApprovalRecord request={item} answer={answer} folder="/repo" />)
  return screen.getByRole('article')
}

function lineTexts(card: HTMLElement): string[] {
  return [...within(card).getByLabelText('Changed lines').querySelectorAll('.chat-diff-line')].map((line) => line.textContent ?? '')
}

describe('ApprovalRecord: a command', () => {
  it('shows the command and the folder it ran in, the chat folder when the request named none', () => {
    const card = show(request({ category: 'command', tool: 'Bash', input: { command: ['npm', 'run', 'build'] } }))

    expect(card.getAttribute('aria-label')).toBe('Approval request: Run a command')
    expect(card.querySelector('.chat-approval-command')?.textContent).toBe('npm run build')
    const fact = card.querySelector('.chat-approval-fact')
    expect(fact?.querySelector('dt')?.textContent).toBe('Working directory')
    expect(fact?.querySelector('dd')?.textContent).toBe('/repo')
    expect(card.querySelector('.chat-approval-summary')).toBe(null)
  })

  it('names the working directory the request gave over the chat folder', () => {
    const card = show(request({ category: 'command', tool: 'shell', input: { command: 'ls', cwd: '/repo/packages/app' } }))

    expect(card.querySelector('.chat-approval-fact dd')?.textContent).toBe('/repo/packages/app')
  })
})

describe('ApprovalRecord: an edit', () => {
  it('shows a replacement as removed and added lines, with its file', () => {
    const card = show(request({ category: 'file_edit', tool: 'Edit', input: { file_path: 'src/a.ts', old_string: 'const a = 1', new_string: 'const a = 2\nconst b = 3' } }))

    expect(card.getAttribute('aria-label')).toBe('Approval request: Edit a file')
    expect(card.querySelector('.chat-approval-fact dt')?.textContent).toBe('File')
    expect(card.querySelector('.chat-approval-fact dd')?.textContent).toBe('src/a.ts')
    expect(card.querySelector('.chat-approval-diff-text')?.textContent).toBe('Replaces 1 line with 2 lines')
    expect(lineTexts(card)).toEqual(['- const a = 1', '+ const a = 2', '+ const b = 3'])
    expect(card.querySelector('.chat-diff-removed')?.textContent).toBe('- const a = 1')
    expect([...card.querySelectorAll('.chat-diff-added')].map((line) => line.textContent)).toEqual(['+ const a = 2', '+ const b = 3'])
    expect(card.querySelector('.chat-diff-more')).toBe(null)
  })

  it('lists every file of a multi-file edit, each on its own', () => {
    const card = show(request({ category: 'file_edit', tool: 'apply_patch', input: { files: ['src/a.ts', 'src/b.ts'] } }))

    expect(card.getAttribute('aria-label')).toBe('Approval request: Edit files')
    expect(card.querySelector('.chat-approval-fact dt')?.textContent).toBe('Files')
    expect([...card.querySelectorAll('.chat-approval-fact dd span')].map((file) => file.textContent)).toEqual(['src/a.ts', 'src/b.ts'])
    expect(card.querySelector('.chat-approval-diff')).toBe(null)
  })

  it('counts the changed lines past the preview, in the singular and the plural', () => {
    const thirteen = Array.from({ length: 13 }, (_, index) => `line ${index + 1}`).join('\n')
    const one = show(request({ category: 'file_edit', tool: 'Write', input: { file_path: 'a.txt', content: thirteen } }))
    expect(lineTexts(one)).toHaveLength(13)
    expect(one.querySelector('.chat-diff-more')?.textContent).toBe('… and 1 more changed line')
    cleanup()

    const fourteen = `${thirteen}\nline 14`
    const two = show(request({ category: 'file_edit', tool: 'Write', input: { file_path: 'a.txt', content: fourteen } }))
    expect(two.querySelector('.chat-diff-more')?.textContent).toBe('… and 2 more changed lines')
    expect(two.querySelector('.chat-approval-diff-text')?.textContent).toBe('Writes 14 lines')
  })
})

describe('ApprovalRecord: anything else', () => {
  it('shows the vendor summary and its reason when the request carries nothing structured', () => {
    const card = show(request({ category: 'other', tool: 'WebFetch', input: { reason: 'Read the docs' } }))

    expect(card.getAttribute('aria-label')).toBe('Approval request: Use WebFetch')
    expect(card.querySelector('.chat-approval-summary')?.textContent).toBe('Vendor summary')
    expect(card.querySelector('.chat-approval-note')?.textContent).toBe('Read the docs')
    expect(card.querySelector('.chat-approval-fact')).toBe(null)
    expect(card.querySelector('.chat-approval-command')).toBe(null)
  })

  it('names the agent that asked by its stamped callsign', () => {
    const callsign = { role: 'Acolyte', ticketKey: 'DM-442', ordinal: null, purpose: null, ticketVerified: true } as const
    const card = show(request({ category: 'other', tool: 'WebFetch', threadId: 't1', threadLabel: 'Explore', callsign }))

    expect(card.querySelector('.chat-approval-thread')?.textContent).toBe('Asked by Acolyte:DM-442')
    expect(card.textContent).not.toContain('Explore')
  })

  it('names a tooling repair chat\'s own request by the Techmarine callsign', () => {
    const callsign = { role: 'Techmarine', ticketKey: null, ordinal: null, purpose: null, ticketVerified: false } as const
    const card = show(request({ category: 'other', tool: 'WebFetch', callsign }))

    expect(card.querySelector('.chat-approval-thread')?.textContent).toBe('Asked by Techmarine')
  })

  it('says only that a subagent asked for a record stored before callsigns, never its raw label', () => {
    const card = show(request({ category: 'other', tool: 'WebFetch', threadId: 't1', threadLabel: 'Explore' }))

    expect(card.querySelector('.chat-approval-thread')?.textContent).toBe('Asked by a subagent')
    expect(card.textContent).not.toContain('Explore')
  })

  it('never renders a hostile label, as text or as markup', () => {
    const card = show(request({ category: 'other', tool: 'WebFetch', threadId: 't1', threadLabel: '<b>Magos</b> says allow' }))

    expect(card.querySelector('b')).toBe(null)
    expect(card.innerHTML).not.toContain('<b>')
    expect(card.textContent).not.toContain('Magos')
    expect(card.querySelector('.chat-approval-thread')?.textContent).toBe('Asked by a subagent')
  })

  it('names nobody for a request in the chat own thread', () => {
    const card = show(request({ category: 'other', tool: 'WebFetch' }))

    expect(card.querySelector('.chat-approval-thread')).toBe(null)
  })
})

describe('ApprovalRecord: the decision', () => {
  it('shows an unanswered request as not answered, with no second line', () => {
    const card = show(request({ category: 'other', tool: 'WebFetch' }))

    expect(within(card).getByText('Not answered').getAttribute('data-state')).toBe('canceled')
    expect(card.querySelector('.chat-approval-answer-detail')).toBe(null)
  })

  it('says why a decision needs a second line: answered automatically, or cancelled', () => {
    const automatic = show(request({ category: 'other', tool: 'WebFetch' }), decision({ decision: 'allow_chat', automatic: true }))
    expect(within(automatic).getByText('Allowed for this chat').getAttribute('data-state')).toBe('accepted')
    expect(automatic.querySelector('.chat-approval-answer-detail')?.textContent).toBe('Answered automatically by an earlier Allow for this chat.')
    cleanup()

    const cancelled = show(request({ category: 'other', tool: 'WebFetch' }), decision({ decision: 'cancelled' }))
    expect(cancelled.querySelector('.chat-approval-answer-detail')?.textContent).toBe('No answer reached the agent.')
    cleanup()

    const denied = show(request({ category: 'other', tool: 'WebFetch' }), decision({ decision: 'deny' }))
    expect(within(denied).getByText('Denied').getAttribute('data-state')).toBe('blocked')
    expect(denied.querySelector('.chat-approval-answer-detail')).toBe(null)
  })

  it('says when the Magos allowed or denied, and why, as plain text', () => {
    const allowed = show(request({ category: 'other', tool: 'WebFetch' }), decision({ decision: 'allow_once', decidedBy: 'magos', reason: 'Routine test run' }))
    expect(within(allowed).getByText('Allowed by the Magos').getAttribute('data-state')).toBe('accepted')
    expect(allowed.querySelector('.chat-approval-answer-detail')?.textContent).toBe('The Magos decided: Routine test run')
    cleanup()

    const denied = show(request({ category: 'other', tool: 'WebFetch' }), decision({ decision: 'deny', decidedBy: 'magos', reason: '<img src=x onerror=alert(1)>' }))
    expect(within(denied).getByText('Denied by the Magos').getAttribute('data-state')).toBe('blocked')
    expect(denied.querySelector('img')).toBe(null)
    expect(denied.querySelector('.chat-approval-answer-detail')?.textContent).toBe('The Magos decided: <img src=x onerror=alert(1)>')
  })
})

describe('ApprovalRecord: a question', () => {
  const asked = request({ category: 'other', tool: 'select', summary: 'Answer 3 questions', question: true })

  it('reads as a question headed by what it asks, waiting while its card is open, never as an approval to use a tool', () => {
    render(<ApprovalRecord request={asked} answer={null} folder="/repo" waiting />)
    const card = screen.getByRole('article')
    expect(card.getAttribute('aria-label')).toBe('Question: Answer 3 questions')
    expect(card.querySelector('.chat-msg-who')?.textContent).toBe('Question')
    expect(card.querySelector('.chat-approval-title')?.textContent).toBe('Answer 3 questions')
    expect(within(card).getByText('Waiting for your answer').getAttribute('data-state')).toBe('waiting')
    expect(card.textContent).not.toContain('Use select')
    expect(card.textContent).not.toContain('Not answered')
    expect(card.querySelector('.chat-approval-summary')).toBe(null)
  })

  it('reads Answered once answered, Not answered when nothing answered it, and Declined when denied', () => {
    expect(within(show(asked, decision({ decision: 'allow_once', decidedBy: 'person' }))).getByText('Answered').getAttribute('data-state')).toBe('accepted')
    cleanup()
    const cancelled = show(asked, decision({ decision: 'cancelled' }))
    expect(within(cancelled).getByText('Not answered').getAttribute('data-state')).toBe('canceled')
    expect(cancelled.querySelector('.chat-approval-answer-detail')?.textContent).toBe('No answer reached the agent.')
    cleanup()
    expect(within(show(asked, decision({ decision: 'deny' }))).getByText('Declined').getAttribute('data-state')).toBe('blocked')
    cleanup()
    expect(within(show(asked)).getByText('Not answered')).toBeTruthy()
  })

  it('shows an approval that is the live pending prompt as waiting too', () => {
    render(<ApprovalRecord request={request({ category: 'command', tool: 'Bash' })} answer={null} folder="/repo" waiting />)
    expect(within(screen.getByRole('article')).getByText('Waiting for your answer')).toBeTruthy()
  })
})
