// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { deferred } from '../__mocks__/deferred'
import { ManualScheduler } from '../__mocks__/manualScheduler'
import { FakeBackend, scenario } from '../epic/__mocks__/fakeBackend'
import { NOW, attempt, bundle, execution, projectView, repositoryView, savedPlan, sprint, ticket, ticketDetail } from '../epic/__mocks__/fixtures'
import { allowSlowRendering } from '../epic/__mocks__/testTiming'
import type { ReviewInput } from '../epic/workspaceActions'
import { TicketPanel, type TicketPanelProps } from './TicketPanel'

allowSlowRendering()

afterEach(() => {
  cleanup()
})

interface Recorded {
  edits: number
  closed: number
  deletes: number
  selected: string[]
  reviews: ReviewInput[]
}

function renderPanel(backend: FakeBackend, patch: Partial<TicketPanelProps> = {}, reviewError: string | null = null): Recorded {
  window.dm = backend
  const recorded: Recorded = { edits: 0, closed: 0, deletes: 0, selected: [], reviews: [] }
  render(
    <TicketPanel
      runner={backend.runner}
      folderPath="/repo"
      folderKey="00000000000000000000000000000001"
      activity={null}
      scorecard={null}
      scheduler={new ManualScheduler()}
      epicId="ep_1"
      ticketId="tk_202"
      plan={savedPlan()}
      reloadKey={0}
      now={NOW}
      canEdit
      onEditInDraft={() => {
        recorded.edits += 1
      }}
      onClose={() => {
        recorded.closed += 1
      }}
      onSelectTicket={(id) => recorded.selected.push(id)}
      onReview={(input) => {
        recorded.reviews.push(input)
        return Promise.resolve(reviewError)
      }}
      onOpenChat={() => undefined}
      onDelete={() => {
        recorded.deletes += 1
        return Promise.resolve(null)
      }}
      {...patch}
    />
  )
  return recorded
}

describe('ticket panel overview', () => {
  it('shows the key, state, title, meta line, Markdown body and criteria progress', async () => {
    renderPanel(new FakeBackend())
    const panel = await screen.findByLabelText('Ticket DM-202')
    expect((await within(panel).findByText('RUNNING · ATTEMPT 2')).textContent).toBe('RUNNING · ATTEMPT 2')
    expect(within(panel).getByRole('heading', { level: 2 }).textContent).toBe('Transactional bundle import')
    expect(within(panel).getByText('Sprint 2 · Authoring through MCP · rev 4 · Read-only while run #2 is active').tagName).toBe('P')
    expect(panel.querySelector('.md code')?.textContent).toBe('save_plan_draft')
    expect(within(panel).getByText('ACCEPTANCE CRITERIA · 1 OF 4 VERIFIED').textContent).toBe('ACCEPTANCE CRITERIA · 1 OF 4 VERIFIED')
    const boxes = within(panel).getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false, false])
  })

  it('shows the capability profile and requires/unlocks links that open other tickets', async () => {
    const recorded = renderPanel(new FakeBackend())
    const profile = await screen.findByLabelText('Capability profile')
    expect(within(profile).getByText('Multi-step').textContent).toBe('Multi-step · transaction and outbox ordering')
    expect(within(profile).getByText('~40k tokens').textContent).toBe('~40k tokens · (estimate)')
    expect(within(profile).getByText('Database design').className).toBe('ew-chip')
    expect(within(profile).getByText('Implementation').textContent).toBe('Implementation')
    const requires = screen.getByLabelText('REQUIRES')
    expect(within(requires).getAllByRole('button').map((item) => item.textContent)).toEqual([
      'DM-102SQLite schema & migrationsACCEPTED',
      'DM-103Portable export outboxACCEPTED'
    ])
    fireEvent.click(within(screen.getByLabelText('UNLOCKS')).getByRole('button'))
    expect(recorded.selected).toEqual(['tk_304'])
  })

  it('offers Edit in draft and close', async () => {
    const recorded = renderPanel(new FakeBackend())
    fireEvent.click(await screen.findByRole('button', { name: 'Edit in draft' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close ticket' }))
    expect([recorded.edits, recorded.closed]).toEqual([1, 1])
  })

  it('hides Edit in draft when editing is not allowed and shows load errors', async () => {
    const backend = new FakeBackend()
    backend.fail('getTicket', 'not_found', 'Ticket tk_202 not found.')
    renderPanel(backend, { canEdit: false })
    expect((await screen.findByRole('alert')).textContent).toBe('Ticket tk_202 not found.')
    expect(screen.queryByRole('button', { name: 'Edit in draft' })).toBe(null)
  })
})

it('shows the planned test cases for the selected ticket', async () => {
  const backend = new FakeBackend()
  backend.state.ticket.ticket.testCases = [{
    startingCondition: 'Two managed repositories', action: 'Edit the first repository',
    expectedResult: 'Only one revision changes', verificationMethod: 'Read back both prompts'
  }]
  renderPanel(backend)
  const cases = await screen.findByRole('region', { name: 'Planned test cases' })
  expect(Array.from(cases.querySelectorAll('dd'), item => item.textContent)).toEqual([
    'Two managed repositories', 'Edit the first repository', 'Only one revision changes', 'Read back both prompts'
  ])
})

describe('ticket panel optional marker', () => {
  it('opens the meta line of an optional ticket with the marker, and marks a required one not at all', async () => {
    const backend = new FakeBackend()
    backend.state.ticket = { ...backend.state.ticket, ticket: { ...backend.state.ticket.ticket, optional: true } }
    renderPanel(backend)
    const panel = await screen.findByLabelText('Ticket DM-202')
    const badge = await within(panel).findByRole('img', { name: 'Optional ticket' })
    expect([badge.textContent, badge.className, badge.parentElement?.className, badge.parentElement?.firstElementChild === badge]).toEqual([
      'Optional',
      'optional-badge tp-optional',
      'tp-meta',
      true
    ])
    expect(badge.parentElement?.textContent).toBe('OptionalSprint 2 · Authoring through MCP · rev 4 · Read-only while run #2 is active')
    cleanup()
    renderPanel(new FakeBackend())
    const plain = await screen.findByLabelText('Ticket DM-202')
    await within(plain).findByRole('heading', { level: 2 })
    expect(within(plain).queryByRole('img', { name: 'Optional ticket' })).toBe(null)
  })
})

describe('ticket panel repository', () => {
  it("shows the ticket's repository next to the key, and none for a ticket without one", async () => {
    const backend = new FakeBackend()
    const content = backend.state.ticket.ticket
    backend.state.ticket = { ...backend.state.ticket, ticket: { ...content, repo: 'alpha', title: `alpha - ${content.title}` } }
    renderPanel(backend)
    const panel = await screen.findByLabelText('Ticket DM-202')
    expect((await within(panel).findByLabelText('Repository')).textContent).toBe('alpha')
    expect(within(panel).getByRole('heading', { level: 2 }).textContent).toBe('alpha - Transactional bundle import')
    cleanup()
    renderPanel(new FakeBackend())
    const plain = await screen.findByLabelText('Ticket DM-202')
    await within(plain).findByRole('heading', { level: 2 })
    expect(within(plain).queryByLabelText('Repository')).toBe(null)
  })
})

async function askToDelete(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Delete ticket…' }))
  return screen.getByRole('alertdialog', { name: 'Delete ticket' })
}

describe('ticket panel delete', () => {
  it('asks before deleting, then shows a refusal inside the question', async () => {
    let asked = 0
    renderPanel(new FakeBackend(), {
      onDelete: () => {
        asked += 1
        return Promise.resolve('The draft has unsaved changes.')
      }
    })
    const question = await askToDelete()
    expect(question.textContent).toContain('Delete DM-202 from the saved plan?')
    expect(asked).toBe(0)
    fireEvent.click(within(question).getByRole('button', { name: 'Delete ticket' }))
    expect((await within(question).findByRole('alert')).textContent).toBe('The draft has unsaved changes.')
    expect(asked).toBe(1)
    fireEvent.click(within(question).getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('alertdialog', { name: 'Delete ticket' })).toBe(null)
  })

  it('holds the confirmation while the delete is in flight and shows no error once it succeeds', async () => {
    const gate = deferred()
    renderPanel(new FakeBackend(), { onDelete: () => gate.promise.then(() => null) })
    const confirm = within(await askToDelete()).getByRole('button', { name: 'Delete ticket' }) as HTMLButtonElement
    expect(confirm.disabled).toBe(false)
    fireEvent.click(confirm)
    expect(confirm.disabled).toBe(true)
    gate.resolve()
    await waitFor(() => expect(confirm.disabled).toBe(false))
    expect(screen.queryByRole('alert')).toBe(null)
  })

  it('offers Delete ticket… only while the epic can be edited', async () => {
    const recorded = renderPanel(new FakeBackend(), { canEdit: false })
    expect((await screen.findByRole('heading', { level: 2 })).textContent).toBe('Transactional bundle import')
    expect(screen.queryByRole('button', { name: 'Delete ticket…' })).toBe(null)
    expect(recorded.deletes).toBe(0)
  })
})

it('cancels a rejection without reviewing the submitted attempt', async () => {
  const submitted = attempt('DM-202', 3, 'submitted')
  const recorded = renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [submitted] }) })))
  fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (1)' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reject…' }))
  fireEvent.change(screen.getByLabelText('Reason for rejecting'), { target: { value: 'Draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByLabelText('Reason for rejecting')).toBeNull()
  expect(screen.getByRole('button', { name: 'Accept' })).toBeTruthy()
  expect(recorded.reviews).toEqual([])
})

describe('ticket panel attempts', () => {
  it('lists attempts with worker, lease and failure details', async () => {
    renderPanel(new FakeBackend())
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (2)' }))
    const cards = screen.getAllByRole('listitem').filter((item) => item.className.startsWith('tp-attempt'))
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Attempt #2', 'Attempt #1'])
    expect(within(cards[0] as HTMLElement).getByText('lease 04:12 left · heartbeat 20s ago').textContent).toBe(
      'lease 04:12 left · heartbeat 20s ago'
    )
    expect(within(cards[1] as HTMLElement).getByText('2 tests failed — idempotency replay returned a new id')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Attempts (2)' }).getAttribute('aria-selected')).toBe('true')
  })

  it('accepts or rejects a submitted attempt with a required reason and abandons an expired one', async () => {
    const submitted = attempt('DM-202', 3, 'submitted')
    const expired = attempt('DM-202', 2, 'lease_expired')
    const backend = new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [submitted, expired] }) }))
    const recorded = renderPanel(backend, {}, 'The attempt is no longer submitted.')
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (2)' }))
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect((await screen.findByText('The attempt is no longer submitted.')).getAttribute('role')).toBe('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Reject…' }))
    const reject = screen.getByRole('button', { name: 'Reject attempt' }) as HTMLButtonElement
    expect(reject.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Reason for rejecting'), { target: { value: ' c2 unmet ' } })
    fireEvent.click(reject)
    fireEvent.click(screen.getByRole('button', { name: 'Mark abandoned' }))
    await screen.findAllByText('The attempt is no longer submitted.')
    expect(recorded.reviews).toEqual([
      { attemptId: 'at_202_3', decision: 'accept' },
      { attemptId: 'at_202_3', decision: 'reject', reason: 'c2 unmet' },
      { attemptId: 'at_202_2', decision: 'abandon' }
    ])
  })

  it('says when there are no attempts yet', async () => {
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [], execution: null }) })))
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (0)' }))
    expect(screen.getByText('No attempts yet.').textContent).toBe('No attempts yet.')
    expect(screen.getByText('IN PROGRESS').textContent).toBe('IN PROGRESS')
  })

  it('labels an optional ticket closed as not needed and shows the recorded reason', async () => {
    const closed = execution('DM-202', 'sp_2', 'not_needed', { attemptCount: 0, notNeededReason: 'Covered by DM-201.' })
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [], execution: closed }) })))
    expect((await screen.findByText('NOT NEEDED')).textContent).toBe('NOT NEEDED')
    expect(screen.getByText(/Closed as not needed: Covered by DM-201\.$/).textContent).toMatch(/· Closed as not needed: Covered by DM-201\.$/)
  })
})

describe('ticket panel evidence and history', () => {
  it('shows checks, criteria results and notes of the latest evidence', async () => {
    renderPanel(new FakeBackend())
    fireEvent.click(await screen.findByRole('tab', { name: 'Evidence' }))
    const checks = screen.getByLabelText('Checks')
    expect(within(checks).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '✗Unit tests2 failed',
      '✓Typecheck0 errors',
      '–Lintnot configured'
    ])
    expect(screen.getByText('FROM ATTEMPT #1').textContent).toBe('FROM ATTEMPT #1')
    expect(screen.getByText('flaky').tagName).toBe('STRONG')
  })

  it('renders inline Markdown in criterion text on the Overview and Evidence tabs', async () => {
    const base = ticketDetail()
    const criteria = [{ id: 'c1', text: 'Import sends `{ mode }` **once**' }]
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ ticket: { ...base.ticket, acceptanceCriteria: criteria } }) })))
    const overview = await screen.findByLabelText('Acceptance criteria')
    expect(within(overview).getByText('{ mode }').tagName).toBe('CODE')
    fireEvent.click(screen.getByRole('tab', { name: 'Evidence' }))
    const results = screen.getByLabelText('Criteria results')
    expect(within(results).getByText('{ mode }').tagName).toBe('CODE')
    expect(within(results).getByText('once').tagName).toBe('STRONG')
  })

  it('says when no evidence exists', async () => {
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [] }) })))
    fireEvent.click(await screen.findByRole('tab', { name: 'Evidence' }))
    expect(screen.getByText('No evidence recorded yet.').textContent).toBe('No evidence recorded yet.')
  })

  it("lists the ticket's events newest first", async () => {
    renderPanel(new FakeBackend())
    fireEvent.click(await screen.findByRole('tab', { name: 'History' }))
    const items = await screen.findAllByRole('listitem')
    expect(items.map((item) => item.textContent)).toEqual(['Attempt failed · 2m ago2 tests failed', 'Attempt claimed · 1m ago'])
    expect(document.querySelectorAll('.tp-history-detail').length).toBe(1)
  })

  it('reports empty and failing history', async () => {
    const empty = new FakeBackend(scenario({ events: [] }))
    renderPanel(empty)
    fireEvent.click(await screen.findByRole('tab', { name: 'History' }))
    expect((await screen.findByText('No events for this ticket yet.')).textContent).toBe('No events for this ticket yet.')
    cleanup()
    const failing = new FakeBackend()
    failing.fail('listEvents', 'internal', 'Event log unavailable.')
    renderPanel(failing)
    fireEvent.click(await screen.findByRole('tab', { name: 'History' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Event log unavailable.')
  })
})

describe('ticket panel attempt details', () => {
  it('shows outputs, decisions, carry-forward and supersession details only when present', async () => {
    const files = Array.from({ length: 14 }, (_, index) => `src/file${index}.ts`)
    const decided = attempt('DM-202', 4, 'rejected', {
      kind: 'carry_forward',
      superseded: true,
      outputs: { summary: 'Reworked the importer.', artifacts: [], commits: ['0123456789', 'abcdef9999'], changedFiles: files, branch: null },
      decision: { outcome: 'rejected', notes: 'Retry with tests', reasons: ['c2 unmet'], decidedBy: 'reviewer' }
    })
    const plain = attempt('DM-202', 3, 'canceled', {
      worker: { sessionId: null, label: 'w', modelId: null, hostId: null, catalogRevision: null, rationale: null }
    })
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [decided, plain] }) })))
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (2)' }))
    const [rich, bare] = screen.getAllByRole('listitem').filter((item) => item.className.startsWith('tp-attempt'))
    expect(rich?.className).toBe('tp-attempt is-superseded')
    const richText = within(rich as HTMLElement)
    expect(richText.getByText('Reworked the importer.').className).toBe('tp-attempt-summary')
    expect(richText.getByText('0123456 · abcdef9').textContent).toBe('0123456 · abcdef9')
    expect(richText.getByText('and 2 more').textContent).toBe('and 2 more')
    expect(within(richText.getByLabelText('Changed files')).getAllByRole('listitem').length).toBe(13)
    expect(richText.getByText('Rejected by reviewer: Retry with tests').textContent).toBe('Rejected by reviewer: Retry with tests')
    expect(richText.getByText('c2 unmet').tagName).toBe('LI')
    expect(richText.getByText('carried forward').className).toBe('ew-chip')
    expect(richText.getByText('superseded').className).toBe('ew-chip')
    expect(bare?.className).toBe('tp-attempt')
    expect(bare?.querySelectorAll('p').length).toBe(1)
    expect(bare?.querySelectorAll('.ew-chip, ul').length).toBe(0)
  })

  it('lists changed files without an overflow line when there are few', async () => {
    const small = attempt('DM-202', 1, 'accepted', {
      outputs: { summary: '', artifacts: [], commits: [], changedFiles: ['a.ts'], branch: null }
    })
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [small] }) })))
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (1)' }))
    expect(within(screen.getByLabelText('Changed files')).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['a.ts'])
    expect(document.querySelectorAll('.tp-attempt-summary').length).toBe(0)
    expect(screen.getByText('Needs multi-step reasoning').textContent).toBe('Needs multi-step reasoning')
  })
})

describe('ticket panel conversation', () => {
  it('labels the former Comments tab Conversation and loads this ticket\'s messages', async () => {
    const backend = new FakeBackend()
    renderPanel(backend)
    const tab = await screen.findByRole('tab', { name: 'Conversation' })
    expect(screen.queryByRole('tab', { name: 'Comments' })).toBeNull()
    fireEvent.click(tab)
    await waitFor(() => expect(backend.inputs('listComments')).toEqual([{ epicId: 'ep_1', ticketId: 'tk_202' }]))
    expect(tab.getAttribute('aria-selected')).toBe('true')
  })
})

/** DM-202 sized micro, with an effort and an inherited quality and cost. */
function intenseDetail(): ReturnType<typeof ticketDetail> {
  const base = ticketDetail()
  const capability = {
    ...base.ticket.capability,
    reasoning: { ...base.ticket.capability.reasoning, effort: 'high' as const },
    preferences: { ...base.ticket.capability.preferences, quality: 'high' as const, cost: 'low' as const }
  }
  return { ...base, ticket: { ...base.ticket, size: 'micro' as const, capability } }
}

function profileRows(profile: HTMLElement): [string, string][] {
  return [...profile.querySelectorAll('.tp-profile-row')].map((row) => [
    row.querySelector('dt')?.textContent ?? '',
    row.querySelector('dd')?.textContent ?? ''
  ])
}

describe('ticket panel size, effort, quality and cost', () => {
  it('shows the size, reasoning level, effort, quality and cost in the capability profile', async () => {
    renderPanel(new FakeBackend(scenario({ ticket: intenseDetail() })))
    const rows = profileRows(await screen.findByLabelText('Capability profile'))
    expect(rows).toContainEqual(['Size', 'Micro'])
    expect(rows).toContainEqual(['Reasoning', 'Multi-step · transaction and outbox ordering'])
    expect(rows).toContainEqual(['Effort', 'High'])
    expect(rows).toContainEqual(['Quality', 'High'])
    expect(rows).toContainEqual(['Cost', 'Low'])
  })

  it('shows nothing extra for a ticket without a size, effort, quality or cost', async () => {
    renderPanel(new FakeBackend())
    const labels = profileRows(await screen.findByLabelText('Capability profile')).map(([label]) => label)
    expect(labels).toEqual(['Work type', 'Reasoning', 'Tools', 'Modalities', 'Context'])
  })

  it('shows the model and effort each attempt was claimed with', async () => {
    const first = attempt('DM-202', 1, 'submitted')
    const second = attempt('DM-202', 2, 'failed')
    const claimed = { ...first, worker: { ...first.worker, effort: 'medium' as const } }
    const unrecorded = { ...second, worker: { ...second.worker, effort: null } }
    renderPanel(new FakeBackend(scenario({ ticket: ticketDetail({ attempts: [claimed, unrecorded] }) })))
    fireEvent.click(await screen.findByRole('tab', { name: 'Attempts (2)' }))
    const cards = screen.getAllByRole('listitem').filter((item) => item.className.startsWith('tp-attempt'))
    expect(within(cards[1] as HTMLElement).getByText(/^worker-a · model model-large/).textContent).toBe(
      'worker-a · model model-large · host claude-code · effort medium'
    )
    expect(within(cards[0] as HTMLElement).getByText(/^worker-a · model model-large/).textContent).toBe(
      'worker-a · model model-large · host claude-code'
    )
  })
})

/** Sprint 1: DM-1, DM-2, a required DM-4 nothing covers, and the node DM-91 whose criteria cover DM-1 and DM-2. */
/** `repos`: in a folder of repositories, the repository each work ticket (by key) targets. */
function nodePlan(repos: Record<string, string> = {}) {
  const node = ticket('DM-91', 'Sprint 1 acceptance', {
    kind: 'acceptance',
    acceptanceCriteria: [
      { id: 'c1', text: 'Row 1 check passes', covers: 'tk_1' },
      { id: 'c2', text: 'No regression in row checks', covers: 'tk_1' },
      { id: 'c3', text: 'Increment is one commit', covers: 'tk_2' },
      { id: 'c4', text: 'Demo works end to end' }
    ]
  })
  return savedPlan({
    bundle: bundle({
      tickets: [ticket('DM-1', 'Row checks'), ticket('DM-2', 'Increments'), ticket('DM-4', 'Docs'), node].map((item) =>
        repos[item.key] === undefined ? item : { ...item, repo: repos[item.key] }
      ),
      sprints: [sprint(1, 'Build', ['tk_1', 'tk_2', 'tk_4', 'tk_91'])],
      edges: []
    })
  })
}

function nodeBackend(
  patch: Partial<Parameters<typeof scenario>[0]> = {},
  attempts: ReturnType<typeof attempt>[] = [],
  plan = nodePlan()
): FakeBackend {
  const content = plan.bundle.tickets.find((item) => item.id === 'tk_91')
  return new FakeBackend(
    scenario({
      saved: plan,
      ticket: ticketDetail({
        ticket: content,
        sprintId: 'sp_1',
        sprintOrdinal: 1,
        prerequisites: [],
        dependents: [],
        execution: null,
        attempts
      }),
      ...patch
    })
  )
}

function renderNode(backend: FakeBackend): Recorded {
  return renderPanel(backend, { ticketId: 'tk_91', plan: nodePlan() })
}

describe('ticket panel of an acceptance node', () => {
  it('groups its criteria by the ticket each one covers, each group headed by a link to that ticket', async () => {
    const recorded = renderNode(nodeBackend())
    const criteria = await screen.findByLabelText('Acceptance criteria')
    const groups = within(criteria).getAllByRole('group')
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      'Covers DM-1 Row checks',
      'Covers DM-2 Increments',
      'Covers DM-4 Docs',
      'The sprint as a whole'
    ])
    expect(within(groups[0] as HTMLElement).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual([
      'Row 1 check passes',
      'No regression in row checks'
    ])
    expect(within(groups[1] as HTMLElement).getAllByRole('checkbox')).toHaveLength(1)
    expect(within(groups[3] as HTMLElement).getByRole('checkbox').getAttribute('aria-label')).toBe('Demo works end to end')
    fireEvent.click(within(groups[0] as HTMLElement).getByRole('button', { name: /DM-1/ }))
    expect(recorded.selected).toEqual(['tk_1'])
  })

  it('says so when a required ticket of the sprint is covered by no criterion', async () => {
    renderNode(nodeBackend())
    const group = await screen.findByLabelText('Covers DM-4 Docs')
    expect(group.textContent).toContain('No criterion covers this ticket yet.')
  })

  it('shows how many criteria the latest evidence verifies', async () => {
    const evidence = attempt('DM-91', 1, 'submitted', {
      evidence: { checks: [], criteria: [{ criterionId: 'c1', met: true, note: 'row test' }], notes: '' }
    })
    renderNode(nodeBackend({}, [evidence]))
    const criteria = await screen.findByLabelText('Acceptance criteria')
    expect(within(criteria).getByText('ACCEPTANCE CRITERIA · 1 OF 4 VERIFIED')).toBeTruthy()
    const boxes = within(criteria).getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.map((box) => box.checked)).toEqual([true, false, false, false])
  })

})

describe('ticket panel of an acceptance node in a folder of repositories', () => {
  it('in a folder of repositories, groups the checks under each touched repository and reads `<repo>: <check>` evidence', async () => {
    const plan = nodePlan({ 'DM-1': 'web', 'DM-2': 'api', 'DM-4': 'api' })
    const check = { name: 'Unit tests', command: 'npm test', description: '' }
    const project = projectView({
      repositories: [
        repositoryView('api', { definitionOfDone: [check, { ...check, name: 'Lint', command: 'npm run lint' }] }),
        repositoryView('web')
      ]
    })
    const evidence = attempt('DM-91', 1, 'submitted', {
      evidence: { checks: [{ name: 'api: unit tests', status: 'passed', detail: '' }, { name: 'Lint', status: 'passed', detail: '' }], criteria: [], notes: '' }
    })
    renderPanel(nodeBackend({ project }, [evidence], plan), { ticketId: 'tk_91', plan })
    const dod = await screen.findByLabelText('Definition of Done')
    // The section shows before the project is read: wait for the loaded checks, never assert on the loading notice.
    const api = await within(dod).findByRole('group', { name: 'api' })
    await within(api).findByText('PASSED')
    expect(within(dod).getByText('DEFINITION OF DONE · 2 CHECKS')).toBeTruthy()
    expect(within(api).getAllByRole('listitem').map((row) => [row.querySelector('.tp-dod-name')?.textContent, row.querySelector('.tp-dod-state')?.textContent])).toEqual([
      ['Unit tests', 'PASSED'],
      ['Lint', 'NOT REPORTED']
    ])
    expect(within(dod).getByRole('group', { name: 'web' }).textContent).toContain('This repository has no Definition of Done.')
  })
})

describe('ticket panel of an acceptance node: Definition of Done', () => {

  it('lists the project Definition of Done: each check with its command and description', async () => {
    const backend = nodeBackend()
    renderNode(backend)
    const dod = await screen.findByLabelText('Definition of Done')
    const rows = await within(dod).findAllByRole('listitem')
    expect(within(dod).getByText('DEFINITION OF DONE · 2 CHECKS')).toBeTruthy()
    expect(rows.map((row) => row.textContent)).toEqual([
      'Unit testsnpm testEvery unit test passes.',
      'Typechecknpm run typecheckNo type errors in any project.'
    ])
    expect(backend.names().filter((name) => name === 'getProject')).toHaveLength(1)
  })

  it('shows how the latest evidence reports each check of the Definition of Done', async () => {
    const evidence = attempt('DM-91', 1, 'submitted', {
      evidence: { checks: [{ name: 'unit tests', status: 'passed', detail: '' }], criteria: [], notes: '' }
    })
    renderNode(nodeBackend({}, [evidence]))
    const dod = await screen.findByLabelText('Definition of Done')
    await within(dod).findByText('PASSED')
    const states = within(dod).getAllByRole('listitem').map((row) => row.querySelector('.tp-dod-state')?.textContent)
    expect(states).toEqual(['PASSED', 'NOT REPORTED'])
  })

  it('says so when the project has no Definition of Done', async () => {
    renderNode(nodeBackend({ project: projectView({ definitionOfDone: [] }) }))
    const dod = await screen.findByLabelText('Definition of Done')
    expect(await within(dod).findByText('This project has no Definition of Done.')).toBeTruthy()
    expect(within(dod).queryAllByRole('listitem')).toHaveLength(0)
  })

  it('keeps the criteria when the project cannot be read, and says why', async () => {
    const backend = nodeBackend()
    backend.fail('getProject', 'not_found', 'No project here.')
    renderNode(backend)
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load the Definition of Done. No project here.')
    expect(screen.getByLabelText('Acceptance criteria')).toBeTruthy()
  })

  it('leaves a work ticket as it was: a flat checklist, no Definition of Done, no project read', async () => {
    const backend = new FakeBackend()
    renderPanel(backend)
    const criteria = await screen.findByLabelText('Acceptance criteria')
    expect(within(criteria).queryAllByRole('group')).toHaveLength(0)
    expect(screen.queryByLabelText('Definition of Done')).toBe(null)
    expect(backend.names()).not.toContain('getProject')
  })
});
