import type { SessionRole } from '../shared/domain/views'
import { fail } from './errors'

export const CAPABILITIES = [
  'tooling.recover',
  'read',
  // Driving a GUI chat's in-app browser over the desktop's browser pipe (`DM_BROWSER_PIPE`); the person never needs it.
  'browser.drive',
  'chat.name', 'human.ask', 'human.notify',
  'repo.init',
  'repo.flush',
  'repo.reconcile',
  'repo.backup',
  'repo.resolve_conflict',
  'repo.switch_storage',
  'epic.create',
  'epic.status',
  'epic.branch',
  'epic.delete',
  'epic.transfer',
  'transfer.queue',
  'draft.edit',
  'plan.save',
  'plan.request_save',
  'plan.decide_save',
  'profile.write',
  'project.definition_of_done',
  'project.gamedev',
  'project.repositories',
  'ticket.status',
  'ticket.retry_grant',
  // The orchestrator's own extra attempt for a ticket at its retry limit (`retry_ticket`), bounded per ticket over
  // every run of its epic by the plan's `autoRetryLimit`. Never the person's grant: `ticket.retry_grant` stays human-only.
  'ticket.auto_retry',
  // The orchestrator closing an optional, undispatched ticket as not needed in its run (`close_optional_ticket`), with
  // a recorded reason. Bookkeeping only: it never accepts the ticket, never passes a gate and grants no human authority.
  'ticket.close_optional',
  // The person marking an orchestrator retry as read. It records seeing it and never gates a claim or the run.
  'ticket.retry_acknowledge',
  'ticket.delete',
  'host.register',
  'run.queue',
  'run.start',
  'run.control',
  'run.takeover',
  'run.adopt',
  'run.redraft',
  'run.authorize_auto',
  'run.pause_signed_out',
  'run.resume_signed_out',
  'run.row_check',
  // Recording a sprint's delivery check (`record_delivery`). A person waives a delivery at the desktop instead
  // (`waiveDelivery`, under the human-only `checkpoint.approve`).
  'run.delivery',
  'attempt.claim',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.review',
  'attempt.fail',
  'attempt.reconcile',
  'attempt.carry_forward',
  'report.submit',
  // Usage of one attempt: a worker's own claimed attempt, or any attempt of a run an orchestrator owns.
  'metrics.report',
  // Run-level overhead (orchestration, review, verification) in the run's own bucket.
  'metrics.report_run',
  // A person's satisfaction rating, rescue time or escaped defect record, entered in the desktop app; never an agent's.
  'feedback.record',
  // Corrective work a retro asks of another project (the Dark Mechanicus source), created there through the desktop.
  'correction.cross_repo',
  'checkpoint.approve',
  'checkpoint.advance',
  'comment.write',
  'attachment.write',
  'kanban.write',
  'kanban.play',
  'kanban.launch',
  'kanban.claim',
  'kanban.report',
  'kanban.review',
  'kanban.delete',
  'grant.issue',
  'grant.revoke',
  // An agent's own desktop-bound mailbox. Holding it is necessary, never sufficient: every mail operation also needs
  // the session's current grant to be bound to an open endpoint on this machine and folder (services/agentMail.ts).
  'mail.use',
  // A cult member's commands over the desktop control pipe (commands/cults.ts). Necessary, never sufficient: main
  // resolves the caller's run and role from its live bound grant and refuses every chat that is not a live member.
  'cult.act',
  // Provisioning, binding, renaming and closing mailboxes, and the person's own inbox, seen cursor and wake credit.
  'mail.manage',
  // Retiring or replacing a published learning: the person decides which guidance future agents receive.
  'learning.manage'
] as const

export type Capability = (typeof CAPABILITIES)[number]

/** Capabilities only a person at the desktop can exercise; no agent role ever receives them. */
export const HUMAN_ONLY_CAPABILITIES: readonly Capability[] = [
  'checkpoint.approve',
  // Granting an agent a role is the person's act: a session that could grant could promote itself.
  'grant.issue',
  'grant.revoke',
  'run.authorize_auto',
  'run.pause_signed_out',
  'run.resume_signed_out',
  'ticket.retry_grant',
  // Acknowledging an orchestrator retry records that the person read it: an agent could mark its own retry as seen.
  'ticket.retry_acknowledge',
  'run.queue',
  'epic.delete',
  'ticket.delete',
  // Sending a plan out to Linear is the person's decision; an agent only carries out a queued transfer.
  'transfer.queue',
  // Settling an epic records conflict drops one side's changes: which survive is the person's call.
  'repo.resolve_conflict',
  'repo.switch_storage',
  // A full SQLite backup copies every private local mailbox (agent mail exists only in the database), so only the
  // person at the desktop takes one. No agent role, grant or MCP tool may: that would be an export-all-mail bypass.
  'repo.backup',
  // Desktop Play starts a chat; external orchestrators queue named cards with the separate launch capability.
  'kanban.play',
  'kanban.review',
  // Removing a card from the board is the person's call; agents create and edit cards but never delete them.
  'kanban.delete',
  // Human feedback is what a person said: a session that could record it could speak for them.
  'feedback.record',
  // Writing into another project's records is the person's act at the desktop: a repository-bound agent writes only in its own.
  'correction.cross_repo',
  // Mailboxes are the person's to create, bind and close: an agent that could would register or rebind itself, or
  // close a peer's. The person's inbox view and the one-shot wake credit it grants are theirs too.
  'mail.manage',
  // Agents may propose and read guidance; only the person retires it or replaces it with new content.
  'learning.manage'
]

/** What a planner and an orchestrator both hold. */
const PLANNER_SHARED: Capability[] = [
  'tooling.recover',
  'read',
  'chat.name', 'human.ask', 'human.notify',
  'repo.init',
  'repo.flush',
  'repo.reconcile',
  'epic.create',
  'draft.edit',
  'comment.write',
  // Attaching an image from a local path (evidence or a reference), the same for both planning roles.
  'attachment.write',
  // Adding or editing a Kanban card; review remains human-only.
  'kanban.write',
  'profile.write',
  // Re-detecting a folder's repositories only records what is on disk, so both planning roles may do it.
  'project.repositories',
  // Direct messages between Skitarii chats; usable only through a desktop-bound grant.
  'mail.use'
]

/**
 * What a planner holds that an orchestrator does not. The Definition of Done is the standard the orchestrator's
 * reviews hold work to, so the session that accepts work cannot also redefine what done means: a planner or the
 * person at the desktop does. An orchestrator still reads it (getProject, and the acceptance node's packet).
 */
const PLANNER_ONLY: Capability[] = ['project.definition_of_done', 'project.gamedev']

const PLANNER: Capability[] = [...PLANNER_SHARED, ...PLANNER_ONLY]

const ORCHESTRATOR: Capability[] = [
  ...PLANNER_SHARED,
  'epic.status',
  'epic.branch',
  'epic.transfer',
  'ticket.status',
  'ticket.auto_retry',
  'ticket.close_optional',
  'host.register',
  'run.start',
  'run.control',
  'run.takeover',
  'run.adopt',
  'run.redraft',
  'run.row_check',
  'run.delivery',
  'attempt.claim',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.review',
  'attempt.fail',
  'attempt.reconcile',
  'attempt.carry_forward',
  'report.submit',
  'checkpoint.advance',
  'kanban.launch',
  'kanban.claim',
  'kanban.report',
  'metrics.report',
  'metrics.report_run',
  'plan.request_save',
  'browser.drive',
  // A cult's Magos holds an orchestrator grant.
  'cult.act',
]

/** What the desktop never holds: claiming and reporting on work belong to the agents that execute it. */
const AGENT_ONLY: readonly Capability[] = [
  // A one-way notice to the person through the shared notice queue; the desktop never sends one.
  'human.notify',
  'attempt.claim',
  'attempt.heartbeat',
  'attempt.submit',
  'attempt.fail',
  'attempt.carry_forward',
  'report.submit',
  'run.start',
  'run.row_check',
  'run.delivery',
  'host.register',
  'kanban.launch',
  'kanban.claim',
  'kanban.report',
  // The desktop grants a person's retry with `ticket.retry_grant`; a retry recorded as the orchestrator's is the agent's.
  'ticket.auto_retry',
  'ticket.close_optional',
  // Agent and host usage is reported by the sessions that did the work; human feedback is a separate desktop input.
  'metrics.report',
  'metrics.report_run',
  // A mailbox speaks for an agent's chat; the person reads and manages mail through `mail.manage` instead.
  'mail.use',
  // The desktop is the person's window onto the browser, never an agent driving it over the browser pipe.
  'browser.drive',
  // Only a cult member's own chat acts in its run; the person controls runs through the desktop's cult IPC.
  'cult.act'
]

const DESKTOP: Capability[] = CAPABILITIES.filter((capability) => !AGENT_ONLY.includes(capability))

const ROLE_CAPABILITIES: Record<SessionRole, Capability[]> = {
  desktop: DESKTOP,
  reader: ['read'],
  planner: PLANNER,
  orchestrator: ORCHESTRATOR,
  worker: [
    'read',
    'chat.name', 'human.ask',
    'attempt.heartbeat',
    'attempt.submit',
    'attempt.fail',
    'comment.write',
    'attachment.write',
    'kanban.report',
    'browser.drive',
    'metrics.report',
    'mail.use',
    // A cult's acolytes hold worker grants.
    'cult.act'
  ],
  reviewer: ['read', 'chat.name', 'human.ask', 'attempt.review', 'comment.write', 'attachment.write', 'metrics.report_run', 'mail.use']
}

interface RoleOptions {
  /** Explicit user authorization (launch flag) for an agent session to save plans. */
  allowSave?: boolean
}

export function capabilitiesForRole(role: SessionRole, options: RoleOptions = {}): Capability[] {
  const base = [...ROLE_CAPABILITIES[role]]
  const canAuthor = role === 'planner' || role === 'orchestrator'
  if (options.allowSave === true && canAuthor && !base.includes('plan.save')) {
    base.push('plan.save')
  }
  if (options.allowSave === true && role === 'orchestrator') base.push('plan.decide_save')
  return base
}

export interface SessionContext {
  id: string
  role: SessionRole
  label: string
  capabilities: ReadonlySet<Capability>
  /** Internal ephemeral peer-reader authority, derived only from an authenticated CLI token; never an input field. */
  readonly mailRead?: { readonly grantId: string }
}

/** Throws `unauthorized` unless the session holds the capability; `message` replaces the default sentence when the caller can say more. */
export function requireCapability(session: SessionContext, capability: Capability, message?: string): void {
  if (!session.capabilities.has(capability)) {
    fail(
      'unauthorized',
      message ?? `This ${session.role} session is not permitted to perform "${capability}".`,
      { role: session.role, capability }
    )
  }
}
