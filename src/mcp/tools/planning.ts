import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { draftOps } from '../../core/schemas'
import type { CommandApi } from '../../shared/domain/api'
import { defineTool, registerTools } from './define'
import { draftRevision, epicId, idempotencyKey, revisionId, view } from './params'

const PLANNING_TOOLS = [
  defineTool({
    name: 'get_plan',
    description:
      'Returns the plan bundle: epic, tickets, sprints, dependency edges, policies, rationale. view is required. "saved" is the immutable revision execution uses (optionally a specific revisionId). "draft" is the editable working copy, with its changes since the base and the draftRevision to pass on edits. Configured projects return deliveryStandards with the current revision and prompts. Follow Planned standards when drafting, and Sprint standards when choosing deployable results. For large plans prefer list_tickets and get_ticket.',
    kind: 'read',
    input: { epicId, view, revisionId: revisionId.optional() },
    run: (api, input) => api.getPlan(input)
  }),
  defineTool({
    name: 'open_plan_draft',
    command: 'openDraft',
    description:
      'Ensures the epic has a draft, creating it from the current saved plan if none exists, and returns it with its draftRevision. update_plan_draft also creates the draft implicitly. Not allowed for completed epics.',
    kind: 'idempotent',
    input: { epicId },
    run: (api, input) => api.openDraft(input)
  }),
  defineTool({
    name: 'update_plan_draft',
    description:
      'Applies edit operations to the epic DRAFT atomically: every op succeeds or none does, and a rejected op returns a concrete reason. Ops: set_epic, add_sprint, update_sprint, remove_sprint, add_ticket, update_ticket, remove_ticket, move_ticket, add_dependency, remove_dependency, add_relation, remove_relation, set_policies, set_rationale. Give add_ticket or add_sprint a client ref to refer to it later in the same call; refMap in the result maps refs to stable ids. A dependency {from, to} means `to` requires the accepted result of `from`; a prerequisite must be in the same or an earlier sprint. Pass expectedDraftRevision to detect concurrent edits. add_ticket and update_ticket also take an optional size (micro, small, medium, large) and capability.reasoning.effort (low, medium, high), and a kind (work, acceptance). Configured projects require testCases (startingCondition, action, expectedResult, verificationMethod) on each implementation ticket and deploymentVerification on each sprint. They also take attachments: staged image or document ids (from add_attachment, purpose reference; at most 20) shown on the ticket as references; on update_ticket the list replaces the ticket\'s, and [] removes them all. The attachments are claimed when the plan is saved. add_sprint also creates the acceptance node of the new sprint ("Sprint N acceptance"), which stays last in its sprint; remove_sprint removes a sprint that holds only its node together with it. An acceptance node implicitly requires every other required ticket of its sprint: it cannot move to another sprint, and a ticket of its own sprint cannot require it. A criterion of an acceptance node may carry covers, the ticket it verifies. The saved plan changes only on save_plan.',
    kind: 'write',
    input: { epicId, ops: draftOps, expectedDraftRevision: draftRevision.optional(), idempotencyKey },
    run: (api, input) => api.updatePlanDraft(input)
  }),
  defineTool({
    name: 'validate_plan',
    description:
      'Validates the whole plan graph and content. Errors block save_plan (duplicate ids, cycles, a prerequisite in a later sprint, unknown references, invalid policies, a second acceptance node in a sprint, a ticket of its own sprint required by the acceptance node, a criterion covering an unknown ticket). Warnings do not (isolated tickets, empty sprints, missing acceptance or success criteria, a large ticket that should be split, a micro ticket that needs deep reasoning, a sprint with work tickets but no acceptance node, a required work ticket that no acceptance criterion covers, a redundant dependency into an acceptance node). view is required: validate "draft" before saving.',
    kind: 'read',
    input: { epicId, view },
    run: (api, input) => api.validatePlan(input)
  }),
  defineTool({
    name: 'save_plan',
    description:
      'Validates the whole draft and replaces the saved plan. Requires the session to be launched with --allow-save, except that an orchestrator may save the plan of an epic whose active run this machine owns (to fix the sprint it runs, then adopt_revision with a reason); otherwise ask the user to press Save in the desktop app. Pass the draftRevision you last read. Result status: saved (durable), pending (still being written; the draft is kept, check get_storage_status), or unchanged. Fails with `invalid_plan`, `stale_draft`, `conflict`, or `branch_changed`.',
    kind: 'write',
    input: { epicId, expectedDraftRevision: draftRevision, idempotencyKey },
    run: (api, input) => api.savePlan(input)
  }),
  defineTool({
    name: 'discard_plan_draft',
    description:
      'Discards the epic\'s unsaved draft and restores the last saved plan (a never-saved epic resets to its initial plan: one sprint holding only its acceptance node). Saved revisions are never affected.',
    kind: 'idempotent',
    input: { epicId, expectedDraftRevision: draftRevision.optional() },
    run: (api, input) => api.discardPlanDraft(input)
  }),
  defineTool({
    name: 'list_revisions',
    description:
      'Lists the epic\'s saved revisions: number, state (pending, saved, failed), content hash, ticket count, and which one is current.',
    kind: 'read',
    input: { epicId },
    run: (api, input) => api.listRevisions(input)
  })
]

export function registerPlanningTools(server: McpServer, api: CommandApi): void {
  registerTools(server, api, PLANNING_TOOLS)
}
