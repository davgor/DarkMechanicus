/**
 * Structured error codes returned by every command path (MCP tools and desktop IPC alike).
 * Messages are human-readable; `code` is the stable contract.
 */
export const DOMAIN_ERROR_CODES = [
  'desktop_unavailable',
  'timeout',
  'cancelled',
  'invalid_request',
  'busy',
  /** Another surface owns this chat's live process or its cleanup. */
  'busy_elsewhere',
  /** A cult member's chat stays on the surface its supervisor started it on (`src/main/cults/cultMemberHost.ts`). */
  'cult_member_surface',
  /** The selected agent kind has no protocol for the requested surface. */
  'unsupported',
  /** The request needs another agent kind: switching a chat's model is for Skitarii (OMP) chats only. */
  'unsupported_agent',
  /** No connected agent is signed in to start the chat with. */
  'no_agent',
  'response_too_large',
  /** An agent-chat turn's encoded images exceed what the agent CLI reassembles in one line. */
  'image_too_large',
  'operation_unavailable',
  'internal_error',
  /** A summoned agent tried a child-chat operation, or named a child its chat did not summon (`childChatControl.ts`). */
  'child_caller',
  'not_your_child',
  /** Main refused a computer operation, or the desktop helper could not do it (`src/shared/desktop/desktopActions.ts`). */
  'computer_off',
  'no_screenshot',
  'outside_image',
  'no_window',
  'desktop_blocked',
  'computer_failed',
  'not_found',
  'invalid_input',
  'conflict',
  'stale_draft',
  /** The held agent question or approval has already been answered or replaced. */
  'stale_prompt',
  /** Desktop control is on in some Dark Mechanicus window: the person's decisions are locked until it ends (D §5.6). */
  'desktop_control_active',
  /** The in-app browser refused an agent's `browser_*` operation (`src/shared/browser/browserControl.ts`). */
  'browser_disabled',
  'origin_blocked',
  'paused_by_person',
  'stopped',
  'no_tab',
  'stale_ref',
  'invalid_url',
  'secret_refused',
  'password_field',
  'navigation_failed',
  'view_hidden',
  'invalid_graph',
  'invalid_plan',
  'unmet_prerequisite',
  'unauthorized',
  'unauthorized_transition',
  'expired_claim',
  'stale_claim',
  'already_claimed',
  'capacity_exceeded',
  'retry_limit_reached',
  /** `retry_ticket` found the plan's orchestrator retry budget for the ticket used up: only the person's grant adds attempts. */
  'retry_escalation_required',
  'unsupported_capability',
  'completed_epic',
  'active_run_exists',
  /** `set_epic_branch` named a start commit the epic branch's repository does not have (git found no such commit). */
  'start_commit_not_found',
  'run_not_active',
  'run_not_owned',
  'approval_required',
  'gate_blocked',
  'needs_reconciliation',
  'branch_changed',
  'not_initialized',
  'already_initialized',
  'incompatible_schema',
  'project_mismatch',
  'idempotency_mismatch',
  'import_rejected',
  'unsafe_path',
  'save_pending',
  /** The entity is not in a state that allows the change, such as editing a Kanban card that has left Backlog. */
  'invalid_state',
  /** A Kanban card was claimed without a pending Play: only a person starts a card, by pressing Play. */
  'play_required',
  /** A report on a Kanban card attempt that another computer claimed; only that computer reports on it. */
  'card_not_owned',
  /** A recipient mailbox is at its pending or retained message quota; pending mail is never evicted to make room. */
  'mailbox_full',
  /** A sender holds the maximum number of unexpired send receipts; no unexpired receipt is ever dropped to make room. */
  'receipt_quota_full',
  /** A reply names a message that is not (or no longer) in the replier's own inbox. */
  'reply_unavailable',
  // Cult commands (`src/shared/cults/cultControl.ts`): refusals the Magos or an acolyte can act on.
  'cap_reached',
  'model_unavailable',
  'tier_reason_required',
  'run_paused',
  'run_ending',
  'name_taken',
  'folder_not_tracked',
  'no_acolytes',
  'slot_unknown',
  'slot_occupied',
  'reports_missing',
  'target_stale',
  'plan_invalid',
  'synthesis_missing',
  'worker_type_name_taken',
  'worker_type_limit',
  'worker_type_required',
  'worker_type_assigned',
  'worker_type_unknown',
  'shrine_refused',
  /** The Job hunt board (`src/main/cults/cultJobs.ts`): a URL already recorded in the run, a verdict after a reject, a second keep. */
  'job_duplicate',
  'job_rejected',
  'verdict_exists',
  /** A targeted resume that is no UTF-8 .md file of the work dir, one for a job never kept, a fact check of an older revision. */
  'resume_refused',
  'job_not_kept',
  'resume_stale',
  /** A Job hunt conclusion while a job is candidate, resume_pending, fact_check_pending or refuted (`jobHuntCouncil.ts`). */
  'jobs_unsettled',
  // Cult founding documents (`src/main/cults/cultDocuments.ts`).
  'document_type',
  'document_too_large',
  'document_limit',
  'document_unreadable',
  'portfolio_refused',
  /** A cult's documents or portfolio folders cannot change while it has an active run. */
  'run_active',
  /** A Job hunt cult must keep at least one founding document, its resume (`src/shared/cults/cult.ts`). */
  'resume_required',
  /** A Job hunt job a saved export already holds (`src/main/cults/cultJobExport.ts`); details name that epic. */
  'already_exported',
  'internal'
] as const

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number]

export interface DomainErrorShape {
  code: DomainErrorCode
  message: string
  details?: Record<string, unknown>
}
