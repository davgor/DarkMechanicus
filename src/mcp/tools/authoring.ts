import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { DomainError } from '../../core/errors'
import { criterionInput, epicBranch, LIMITS, ticketInput, workStatus } from '../../core/schemas'
import type { CommandApi } from '../../shared/domain/api'
import { defineArglessTool, defineTool, registerTools } from './define'
import {
  draftRevision,
  epicId,
  expectedRevision,
  idempotencyKey,
  markdown,
  note,
  sprintRef,
  ticketId,
  ticketRef,
  view
} from './params'

/** Client ref given to the ticket that create_ticket adds, so prerequisite edges can point at it. */
const NEW_TICKET_REF = 'new'

const CREATE_TICKET_INPUT = {
  epicId,
  sprint: sprintRef.default('1'),
  ticket: ticketInput,
  requires: z
    .array(ticketRef)
    .max(100)
    .optional()
    .describe('Prerequisite tickets: the new ticket requires each one to be accepted first.'),
  expectedDraftRevision: draftRevision.optional(),
  idempotencyKey
}

async function createTicket(
  api: CommandApi,
  input: z.output<z.ZodObject<typeof CREATE_TICKET_INPUT>>
): Promise<{ ticketId: string; draftRevision: number; validation: unknown }> {
  const prerequisites = (input.requires ?? []).map((from) => ({
    op: 'add_dependency' as const,
    from,
    to: NEW_TICKET_REF
  }))
  const result = await api.updatePlanDraft({
    epicId: input.epicId,
    ops: [
      { op: 'add_ticket', ref: NEW_TICKET_REF, sprint: input.sprint, ticket: input.ticket },
      ...prerequisites
    ],
    expectedDraftRevision: input.expectedDraftRevision,
    idempotencyKey: input.idempotencyKey
  })
  const created = result.refMap[NEW_TICKET_REF]
  if (created === undefined) {
    throw new DomainError('internal', 'The draft update did not report the id of the new ticket.')
  }
  return { ticketId: created, draftRevision: result.draftRevision, validation: result.validation }
}

const UPDATE_TICKET_INPUT = {
  epicId,
  ticket: ticketRef,
  patch: ticketInput
    .partial()
    .refine((patch) => Object.keys(patch).length > 0, 'Provide at least one field to change.')
    .describe('Fields to change; omitted fields keep their value. acceptanceCriteria replaces the whole list.'),
  expectedDraftRevision: draftRevision.optional(),
  idempotencyKey
}

const AUTHORING_TOOLS = [
  defineArglessTool({
    name: 'list_epics',
    description:
      'Lists epics with status (backlog, in_progress, completed), saved revision, draft presence, ticket and sprint counts, and the active run summary.',
    kind: 'read',
    run: (api) => api.listEpics()
  }),
  defineTool({
    name: 'create_epic',
    description:
      'Creates an epic in Backlog with a draft plan of one sprint that holds only its acceptance node ("Sprint 1 acceptance", a testing ticket whose criteria you fill in). It has no saved revision until the first save_plan. Write success criteria as checkable statements. To redo or extend completed work, create a NEW epic and set provenance to the source epic; never copy completion state. branch records the epic feature branch.',
    kind: 'write',
    input: {
      title: z.string().min(1).max(LIMITS.title),
      intent: markdown.optional().describe('Markdown: the outcome wanted and why.'),
      successCriteria: z.array(criterionInput).max(LIMITS.criteria).optional(),
      ownerRole: z.string().max(LIMITS.label).nullable().optional(),
      branch: epicBranch.nullable().optional(),
      provenance: z
        .strictObject({ sourceEpicId: epicId, note: note.optional() })
        .nullable()
        .optional()
        .describe('Link to the epic this one redoes or extends.'),
      idempotencyKey
    },
    run: (api, input) => api.createEpic(input)
  }),
  defineTool({
    name: 'get_epic',
    description:
      'Returns one epic: intent, success criteria, owner role, branch, provenance, status, and its recorded outcome once completed.',
    kind: 'read',
    input: { epicId },
    run: (api, input) => api.getEpic(input)
  }),
  defineTool({
    name: 'set_epic_status',
    description:
      'Sets an epic to backlog or in_progress. completed is refused here: an epic completes when its final checkpoint advances (advance_sprint), or when a verified Linear transfer completes it, and completed epics are read-only. in_progress returns to backlog only while no run is active.',
    kind: 'idempotent',
    input: { epicId, status: workStatus, expectedRevision: expectedRevision.optional() },
    run: (api, input) => api.setEpicStatus(input)
  }),
  defineTool({
    name: 'set_epic_branch',
    description:
      'Records the epic feature branch (repository, branch name, start commit). Workers integrate into this branch, never directly into the default branch. Rejected for completed epics. A start commit is checked in the repository increments are verified in: one git does not have fails with start_commit_not_found, and a short id is stored as the full commit id (when git cannot be asked it is stored as given). While a run is active: a first binding (the epic has no branch yet) is allowed; an identical repeat is a no-op; with the same name and repository, a short start commit may be given as its own full commit id, and a recorded start commit the repository does not have may be corrected to one it has; any other change fails with active_run_exists. In a folder of repositories, name the repository to change its binding; a binding naming a branch other than the epic\'s fails with invalid_input.',
    kind: 'idempotent',
    input: { epicId, branch: epicBranch, expectedRevision: expectedRevision.optional() },
    run: (api, input) => api.setEpicBranch(input)
  }),
  defineTool({
    name: 'list_tickets',
    description:
      'Lists an epic\'s tickets with key, title, status, sprint, priority, kind (acceptance nodes only), size (when set), reasoning effort (when set), and tags. view "saved" (default) is what execution uses; "draft" includes unsaved edits.',
    kind: 'read',
    input: { epicId, view: view.default('saved') },
    run: (api, input) => api.listTickets(input)
  }),
  defineTool({
    name: 'get_ticket',
    description:
      'Returns one ticket: Markdown body, kind (acceptance for a sprint acceptance node, absent for work), acceptance criteria (an acceptance node criterion may carry covers, the id of the ticket it verifies), size (when set), capability profile (including reasoning.effort when set), reference images or documents as attachments (open one with get_attachment), prerequisites, dependents, and (saved view) execution state and attempts. ticketId accepts a stable id or a display key such as DM-12.',
    kind: 'read',
    input: { epicId, ticketId: ticketRef, view: view.default('saved') },
    run: (api, input) => api.getTicket(input)
  }),
  defineTool({
    name: 'create_ticket',
    command: 'updatePlanDraft',
    description:
      'Convenience: adds one ticket to the epic DRAFT in a single atomic update. sprint is a sprint number ("1"), id, or client ref. requires lists prerequisites (ids or keys): the new ticket needs their accepted results, and prerequisites must sit in the same or an earlier sprint. Returns the new ticketId, the draftRevision, and validation. Optional ticket.size (micro, small, medium, large) says how big the ticket is, and ticket.capability.reasoning.effort (low, medium, high) how hard the worker should think; neither is defaulted. ticket.kind "acceptance" makes the ticket the acceptance node of its sprint, the one ticket that verifies the sprint (add_sprint and create_epic already create it, so a sprint holds one): it implicitly requires every other required ticket of its sprint and runs last, so do not list those as requires. An acceptance criterion may carry covers, the id, key or ref of the ticket it verifies; the plan warns about each required work ticket no criterion covers. Optional ticket.attachments lists staged image or document ids (from add_attachment, purpose reference; at most 20) shown on the ticket as references; they are claimed when the plan is saved. Nothing executes until save_plan.',
    kind: 'write',
    input: CREATE_TICKET_INPUT,
    run: createTicket
  }),
  defineTool({
    name: 'update_ticket',
    command: 'updatePlanDraft',
    description:
      'Edits a ticket in the DRAFT; only the fields in patch change (capability groups merge one level deep). Keep criterion ids in acceptanceCriteria to preserve evidence mappings. patch.size (micro, small, medium, large) and patch.capability.reasoning.effort (low, medium, high) set the size and the effort of the ticket; a change shows up in the changes of the draft. patch.kind (work or acceptance) changes what the ticket is for. A criterion repeated by id or by text keeps its covers unless it names another ticket, and covers null clears it. patch.attachments replaces the ticket\'s reference images or documents with the listed ids (staged with add_attachment, purpose reference, or already on this ticket; at most 20); [] removes them all and omitting it keeps them. The saved plan is unchanged until save_plan.',
    kind: 'write',
    input: UPDATE_TICKET_INPUT,
    run: (api, input) =>
      api.updatePlanDraft({
        epicId: input.epicId,
        ops: [{ op: 'update_ticket', ticket: input.ticket, patch: input.patch }],
        expectedDraftRevision: input.expectedDraftRevision,
        idempotencyKey: input.idempotencyKey
      })
  }),
  defineTool({
    name: 'set_ticket_status',
    description:
      'Sets a ticket status on the saved plan: backlog or in_progress. completed is accepted only when an accepted attempt or carry-forward exists in the epic\'s active or latest run, so it cannot bypass review.',
    kind: 'idempotent',
    input: { ticketId, status: workStatus, expectedRevision: expectedRevision.optional() },
    run: (api, input) => api.setTicketStatus(input)
  })
]

export function registerAuthoringTools(server: McpServer, api: CommandApi): void {
  registerTools(server, api, AUTHORING_TOOLS)
}
