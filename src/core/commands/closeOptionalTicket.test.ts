import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dropAcceptanceNodes } from '../../test/acceptanceNodes'
import { createHarness, type Harness } from '../../test/workspaceHarness'
import type { Workspace } from '../workspace'

let harness: Harness
let agent: Workspace

beforeEach(async () => {
  harness = createHarness()
  agent = harness.open('orchestrator')
  await agent.initializeRepository({ name: 'close-repo' })
})

afterEach(() => {
  harness.cleanup()
})

describe('close_optional_ticket through the workspace', () => {
  it('takes a closed optional ticket out of get_ready_tickets and shows its reason, leaving acceptance counts alone', async () => {
    const epic = await agent.createEpic({ title: 'Close epic' })
    const start = await dropAcceptanceNodes(agent, epic.id)
    const draft = await agent.updatePlanDraft({
      epicId: epic.id,
      expectedDraftRevision: start,
      ops: [
        { op: 'add_ticket', ref: 'needed', sprint: '1', ticket: { title: 'Needed' } },
        { op: 'add_ticket', ref: 'polish', sprint: '1', ticket: { title: 'Polish', optional: true } }
      ]
    })
    const last = await dropAcceptanceNodes(agent, epic.id)
    await agent.savePlan({ epicId: epic.id, expectedDraftRevision: last })
    const polish = draft.refMap.polish ?? ''
    const run = await agent.startRun({ epicId: epic.id })
    expect((await agent.getReadyTickets({ runId: run.id })).ready.map((ticket) => ticket.ticketId)).toContain(polish)

    const reason = 'The needed ticket already covers the polish.'
    const closed = await agent.closeOptionalTicket({ runId: run.id, ticketId: polish, reason })
    expect(closed.ticket).toMatchObject({ ticketId: polish, state: 'not_needed', notNeededReason: reason })
    expect(closed.run.tickets.find((ticket) => ticket.ticketId === polish)).toMatchObject({ state: 'not_needed', notNeededReason: reason })
    expect(closed.run.counts.accepted).toBe(run.counts.accepted)

    const readiness = await agent.getReadyTickets({ runId: run.id })
    const listed = [...readiness.ready, ...readiness.blocked, ...readiness.inFlight].map((ticket) => ticket.ticketId)
    expect(listed).not.toContain(polish)
    expect(readiness.ready.map((ticket) => ticket.ticketId)).toEqual([draft.refMap.needed])
  })
})
