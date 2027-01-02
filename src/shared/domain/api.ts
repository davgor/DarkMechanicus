/**
 * The single command/query contract. The core Workspace implements it; MCP tools and desktop IPC
 * are thin adapters over it, so both entry points enforce identical rules.
 */
import type { StandardizeProjectWorkInput, StandardizeProjectWorkResult } from './standardization'
import type { DeliveryPolicy, StoredDeliveryPolicy } from './deliveryPolicy'
import type { NameChatArgs } from '../agents/chatNaming'
import type { ToolingRecoveryInput, ToolingRecoveryResult } from '../agents/toolingRecovery'
import type { BrowserActionResult, BrowserArgs, BrowserReadResult, BrowserStatusResult } from '../browser/browserControl'
import type {
  CultAcolytesResult, CultListJobsResult, CultOrderAllResult, CultPetitionArgs, CultRecordFactCheckArgs, CultRecordJobArgs, CultRecordResumeArgs,
  CultRecordSynthesisArgs, CultRecordVerdictArgs, CultRetireWorkerTypeArgs, CultStatusResult, CultSummonArgs, CultSummonResult, CultWorkerTypesResult
} from '../cults/cultControl'
import type { JobState } from '../cults/jobs'
import type { SavePermissionRequestView } from './savePermissions'
import type { CorrectionPlanView, CorrectionsInput, CorrectionsResultView, CreateCorrectionsInput } from './corrections'
import type {
  CapabilityPatch,
  CapabilityProfile,
  CheckpointMode,
  EpicBranch,
  PlanPolicies,
  PlannedTestCase,
  ReasoningEffort,
  RelationKind,
  SprintDelivery,
  TicketBudget,
  TicketKind,
  TicketPriority,
  TicketReference,
  TicketSize
} from './bundle'
import type { AttemptTimelineView, RunTimelineView, TimelineWindow } from './activity'
import type { ExperimentEvent, ExperimentEventInput, ExperimentView } from './experiments'
import type { ContextView, GetContextInput, PushedContext } from './knowledge'
import type { SprintRetroInput } from './retro'
import type { RetroFindingsView } from './retroFindings'
import type {
  RecordTransferItemInput,
  StartedTransferView,
  SubmitTransferReadbackInput,
  TransferActionInput,
  TransferItemView,
  TransferReadbackResult,
  TransferView
} from './transfer'
import type {
  DeleteKanbanCardResultView,
  KanbanAttemptView,
  KanbanBoardView,
  KanbanCardView,
  KanbanMessageView,
  KanbanLearningSubmission,
  KanbanPacket
} from './kanban'
import type { WorkStatus } from './status'
import type {
  AcknowledgeAgentMessagesResult,
  AgentIdentityView,
  AgentInboxPage,
  AgentMailStatusPage,
  AgentMailWindow,
  AgentMessageAcceptanceView,
  AgentPeersPage,
  ListAgentPeersInput,
  ReadAgentInboxInput,
  SendAgentMessageInput
} from './agentMail'
import type {
  LearningDetailView,
  LearningView,
  ListLearningsInput,
  ReplaceLearningInput,
  ReplaceLearningResultView,
  RetireLearningInput,
  StagedLearningDraftsView
} from './learnings'
import type {
  GetPlannedBaselinesInput,
  GetRunMetricsInput,
  PlannedBaselinesView,
  RecordAttemptMetricsInput,
  RecordMetricsResultView,
  RecordRunMetricsInput,
  RunMetricsView
} from './metrics'
import type { RunEfficiencyView } from './efficiency'
import type { EscapedDefectsView, PerformanceAssessmentInput } from './performance'
import type {
  GetReportScorecardInput,
  GradingPolicyView,
  RecordEscapedDefectsInput,
  RecordEscapedDefectsResultView,
  ReportScorecardView,
  SetTicketBudgetInput,
  SetTicketBudgetResultView
} from './scoreReads'
import type { MetricObservation } from './space'
import type { AggregateGradeView, ScorecardReassessment, TicketGradeView } from './spaceGrades'
import type { GetSpaceSignalsInput, RecordHumanFeedbackInput, SpaceSignalsView } from './spaceSignals'
import type { RunTiming } from './timing'
import type {
  ApprovalView,
  ApproveWithRedraftResultView,
  AutoRetryView,
  AttachmentFileView,
  AttachmentPurpose,
  AttachmentView,
  AttemptEvidenceSubmission,
  AttemptFailure,
  AttemptOutputs,
  AttemptView,
  BoardImportView,
  BranchEpicView,
  CapabilitiesView,
  CapabilityMatchView,
  CheckpointView,
  ClaimResultView,
  CommentView,
  CriterionResult,
  DeleteEpicResultView,
  DeliveryCheckView,
  DraftUpdateResultView,
  EpicConflictChoice,
  EpicDetailView,
  EpicSummaryView,
  GetMetricsSummaryInput,
  EventsPage,
  FlushResultView,
  GamedevSetting,
  HostCatalog,
  HostCatalogView,
  InitializeResultView,
  MetricsSummaryView,
  PlanView,
  ProfileView,
  ProjectView,
  ReadinessView,
  RedraftResultView,
  ReconcileResultView,
  RepositoryView,
  ResolveEpicConflictView,
  RetryTicketResult,
  CloseOptionalTicketResult,
  RevisionSummaryView,
  RowCheckView,
  RunView,
  SaveResultView,
  SearchResultView,
  GrantableRole,
  GrantView,
  SessionView,
  SprintReportContent,
  SprintReportView,
  StorageStatusView,
  TicketDetailView,
  TicketSummaryView,
  ValidationReport
} from './views'

export const API_VERSION = 1

/** Criterion input: omit `id` to have one assigned; keep it to preserve evidence mappings. */
export interface CriterionInput {
  id?: string
  text: string
}

/**
 * A ticket criterion input. `covers` names the ticket an acceptance node's criterion verifies, by
 * stable id, display key or client ref; it is stored as the stable id. A patch that repeats a
 * criterion without `covers` keeps the one it had, and `null` clears it.
 */
export interface TicketCriterionInput extends CriterionInput {
  covers?: string | null
}

export interface TicketInput {
  testCases?: PlannedTestCase[]
  title: string
  /** `work` (the default) or `acceptance`. `work` is never stored: it clears the kind. */
  kind?: TicketKind
  body?: string
  acceptanceCriteria?: (TicketCriterionInput | string)[]
  tags?: string[]
  priority?: TicketPriority
  /** `null` in a patch clears the size (the ticket then has no `size` key). */
  size?: TicketSize | null
  /**
   * The repository of a folder of repositories the ticket targets; the server keeps the title prefixed with
   * `<repo> - `. `null` in a patch clears it (the title then keeps only its description).
   */
  repo?: string | null
  capability?: CapabilityPatch
  references?: TicketReference[]
  expectedArtifacts?: string[]
  optional?: boolean
  /**
   * The planned token and active-time budget; a given one replaces the ticket's whole budget and `null` in a patch
   * clears it. Saving the plan freezes it as a new version; a run applies the version saved before first dispatch.
   */
  budget?: TicketBudget | null
  /** Staged image ids (or ones the ticket already owns) to show as references, at most 20; `[]` removes them all. */
  attachments?: string[]
}

export interface SprintInput {
  deploymentVerification?: string
  goal: string
  entryCriteria?: (CriterionInput | string)[]
  exitCriteria?: (CriterionInput | string)[]
  concurrencyCap?: number | null
  checkpoint?: { mode: CheckpointMode }
  /** A structured delivery declaration; null clears the sprint's. */
  delivery?: SprintDelivery | null
}

/** A ticket or sprint may be referenced by stable id or by a client-local ref declared in the same request. */
type EntityRef = string

export type DraftOp =
  | {
      op: 'set_epic'
      title?: string
      intent?: string
      successCriteria?: (CriterionInput | string)[]
      ownerRole?: string | null
    }
  | { op: 'add_sprint'; ref?: string; sprint: SprintInput; position?: number }
  | { op: 'update_sprint'; sprint: EntityRef; patch: Partial<SprintInput> }
  | { op: 'remove_sprint'; sprint: EntityRef }
  | { op: 'add_ticket'; ref?: string; sprint: EntityRef; ticket: TicketInput }
  | { op: 'update_ticket'; ticket: EntityRef; patch: Partial<TicketInput> }
  | { op: 'remove_ticket'; ticket: EntityRef }
  | { op: 'move_ticket'; ticket: EntityRef; toSprint: EntityRef; position?: number }
  | { op: 'add_dependency'; from: EntityRef; to: EntityRef }
  | { op: 'remove_dependency'; from: EntityRef; to: EntityRef }
  | { op: 'add_relation'; kind: RelationKind; from: EntityRef; to: EntityRef }
  | { op: 'remove_relation'; kind: RelationKind; from: EntityRef; to: EntityRef }
  | { op: 'set_policies'; patch: Partial<PlanPolicies> }
  | { op: 'set_rationale'; rationale: string }

export interface CreateEpicInput {
  title: string
  intent?: string
  successCriteria?: (CriterionInput | string)[]
  ownerRole?: string | null
  branch?: EpicBranch | null
  provenance?: { sourceEpicId: string; note?: string } | null
  idempotencyKey?: string
}

export interface ClaimTicketInput {
  runId: string
  ticketId: string
  worker: {
    label: string
    modelId?: string | null
    hostId?: string | null
    catalogRevision?: string | null
    rationale?: string | null
    /** The reasoning effort the worker is dispatched at. */
    effort?: ReasoningEffort | null
  }
  leaseSeconds?: number
  idempotencyKey?: string
}

/**
 * The increment a sprint's acceptance node names: the commit that landed the sprint on the epic branch,
 * and the branch it landed on (which must be the epic's integration branch). `commit` is a hash of 7 to 64
 * hex digits. In a folder of repositories, `repo` names the child repository the commit is in.
 */
export interface IncrementRef {
  branch: string
  commit: string
  repo?: string
}

export interface HeartbeatAttemptInput {
  attemptId: string
  claimToken: string
  leaseSeconds?: number
  /** A short working note shown with the attempt; kept locally, never exported with the run history. */
  progress?: { note: string; step?: string }
  /**
   * DM-999: the size of the worktree's diff against the commit the claim started from, as counts only (never paths
   * or contents). The run view flags a live claim that still reports none after the plan's no-diff alert minutes.
   */
  worktree?: WorktreeDiffReport
}

/** Counts of a claim's worktree diff against its start commit: committed, uncommitted and untracked changes. */
export interface WorktreeDiffReport {
  changedFiles: number
  changedLines: number
}

export interface SubmitAttemptInput {
  attemptId: string
  claimToken: string
  outputs: Partial<AttemptOutputs> & { summary: string }
  evidence?: AttemptEvidenceSubmission
  /**
   * Acceptance nodes only. The server verifies the increment when the submission arrives and stores
   * the verdict, whether it passed or not; a work ticket that names one is refused. A single repository only.
   */
  increment?: IncrementRef
  /**
   * Acceptance nodes of a folder of repositories only, instead of `increment`: one increment per repository the
   * sprint touched, each with its `repo`. Each is verified against that repository's history and stored with its
   * verdict; one that fails fails the node's increment.
   */
  increments?: IncrementRef[]
  idempotencyKey?: string
}

/**
 * Names the increment of a sprint acceptance node's standing attempt (accepted, else submitted) that stored none:
 * `increment` for a single repository, `increments` for a folder of repositories. Verified and stored exactly as
 * `submitAttempt` stores one. A stored verdict that failed is replaced; one that passed is refused, never replaced.
 */
export interface NameSprintIncrementInput {
  attemptId: string
  increment?: IncrementRef
  increments?: IncrementRef[]
  idempotencyKey: string
}

export interface StartRunInput {
  epicId: string
  host?: { label: string; type: string } | null
  hostCatalogId?: string | null
  skillVersion?: string | null
  branch?: EpicBranch | null
  carryForward?: { ticketId: string; note: string }[]
  idempotencyKey?: string
}

/** A sprint report as submitted. Its retro names tickets by id or display key; the server stores the ids. */
export type SprintReportInput = Omit<Partial<SprintReportContent>, 'retro'> & { summary: string; retro?: SprintRetroInput | null }

/**
 * An orchestrator's check of one row of a sprint. `row` counts from 1; `commit` is the commit hash the
 * row's combined work was checked at; `checks` lists at least one entry. The check passes only when
 * every entry passed, so a failed or skipped entry holds the row's dependents back.
 */
export interface RecordRowCheckInput {
  runId: string
  sprintId: string
  row: number
  commit: string
  checks: { name: string; status: 'passed' | 'failed' | 'skipped'; detail?: string }[]
  idempotencyKey?: string
}

/**
 * An orchestrator's record of a sprint's delivery: the commit it says carries the sprint's increment onto the delivery
 * target, and the release and installed version it observed. The server verifies every part against the repository;
 * `checks` are the caller's own observations (for example `gh` run results), stored after the server's checks.
 */
export interface RecordDeliveryInput {
  runId: string
  sprintId: string
  commit: string
  releaseTag?: string
  observedInstalledVersion?: string
  checks?: { name: string; status: 'passed' | 'failed' | 'skipped'; detail?: string }[]
  idempotencyKey?: string
}

/** The person's waiver of a sprint's delivery check, with why (1 to 2,000 characters once trimmed). Desktop only. */
export interface WaiveDeliveryInput {
  runId: string
  sprintId: string
  reason: string
  idempotencyKey?: string
}

/** An image from a local path the caller's machine can read. Its size, type and dimensions come from the file itself. */
interface AddAttachmentInput {
  /** Absolute, or relative to the caller's working folder. Must sit in an allowed folder (see the attachments intake). */
  path: string
  label: string
  purpose: AttachmentPurpose
  /** A claim holder's token: the call renews that live claim's lease. */
  claimToken?: string
}

/** An image's or document's bytes sent by the desktop app (never a path). */
interface UploadAttachmentInput {
  /** Plain base64 of a PNG, JPEG, PDF or Markdown file: no `data:` prefix. */
  data: string
  /** Defaults to "Pasted image" ("Pasted document" for Markdown); cut to the label limit. */
  label?: string
  /** Defaults to `reference`. */
  purpose?: AttachmentPurpose
  /** Declares a Markdown document, which has no magic bytes; PNG, JPEG and PDF are typed from their bytes. */
  mime?: 'text/markdown'
}

interface GetAttachmentInput {
  attachmentId: string
  /** `file` writes the bytes to a temporary file and returns its path too. */
  as: 'metadata' | 'file'
}

export interface AddCommentInput {
  epicId: string
  /** A ticket of the epic's saved plan or draft; omit for a comment on the epic itself. */
  ticketId?: string
  /** Markdown, at most 20,000 characters and not blank. */
  body: string
  /** Staged image ids (`addAttachment`) to attach, at most 20; either purpose. */
  attachments?: string[]
  idempotencyKey?: string
  /** A claim holder's token: the call renews that live claim's lease. */
  claimToken?: string
}

export interface AddKanbanMessageInput {
  cardId: string
  /** Markdown, at most 20,000 characters and not blank. */
  body: string
  /** Staged image ids (`addAttachment`) to attach, at most 20; either purpose. */
  attachments?: string[]
  idempotencyKey?: string
  /** A card claim holder's token: the call renews that live claim's lease. */
  claimToken?: string
}

/** A new Kanban card's content. It always starts in Backlog; the key and author come from the server. */
export interface CreateKanbanCardInput {
  title: string
  /** Markdown; empty when omitted. */
  body?: string
  /** Omit a criterion's `id` to have `c<n>` assigned. */
  acceptanceCriteria?: (CriterionInput | string)[]
  expectedArtifacts?: string[]
  references?: TicketReference[]
  /** `normal` when omitted. */
  priority?: TicketPriority
  size?: TicketSize
  /** Staged image ids (`addAttachment`) to attach as references, at most 20; `purpose: 'evidence'` is refused. */
  attachments?: string[]
  idempotencyKey?: string
}

/** An edit of a Backlog card that was never claimed: only the fields given change; `size: null` clears the size. */
export interface UpdateKanbanCardInput extends Partial<Omit<CreateKanbanCardInput, 'size' | 'idempotencyKey'>> {
  cardId: string
  /** The card's current `revision`; another value is refused with `conflict`. */
  expectedRevision: number
  size?: TicketSize | null
  idempotencyKey?: string
}

/** One page of the board: every open card, and Done from `doneCursor` (the start when omitted), `doneLimit` cards at most. */
export interface ListKanbanCardsInput {
  /** 1 to 100; 20 when omitted. */
  doneLimit?: number
  /** A previous page's `doneNextCursor`. */
  doneCursor?: string
}

/** Queues only explicitly named cards for an external orchestrator; duplicates are ignored. */
export interface LaunchKanbanCardsInput {
  /** Nonempty list; use one id for a single-card launch. No implicit launch-all. */
  cardIds: string[]
}

/** Claims a card queued by desktop Play or an authorized orchestrator launch. */
export interface ClaimKanbanCardInput {
  cardId: string
  /** 30 to 86,400 seconds; 3,600 when omitted. */
  leaseSeconds?: number
  idempotencyKey?: string
}

/** Keeps a card's claim alive for another lease of the length it was claimed with. */
export interface HeartbeatKanbanCardInput {
  attemptId: string
  claimToken: string
  /** At most 280 characters, shown with the attempt until the next note; a claim token in it is masked. */
  progressNote?: string
}

/** Reports a card's result, which moves it to Ready for review: the same outputs and evidence as `submitAttempt`. */
export interface SubmitKanbanCardInput {
  attemptId: string
  claimToken: string
  outputs: Partial<AttemptOutputs> & { summary: string }
  evidence?: AttemptEvidenceSubmission
  /** DM-938: required on a sprint learning card (packet `learning`), refused on any other card. */
  learning?: KanbanLearningSubmission
  idempotencyKey?: string
}

export interface FailKanbanCardInput {
  attemptId: string
  /** Workers must provide it; an orchestrator may omit a lost token to release and requeue a live claim. */
  claimToken?: string
  reason: string
  idempotencyKey?: string
}

/** Sends a card in Ready for review back to In progress with a pending Play; the next claim lists the comment. */
export interface KickBackKanbanCardInput {
  cardId: string
  /** Markdown, 1 to 20,000 characters and not blank. */
  comment: string
  idempotencyKey?: string
}

export interface CommandApi {
  /** Selected-agent first-message metadata; target comes only from a live authenticated terminal binding. */
  askHuman(input: { question: string; responseRequired: true; humanEngaged: false; waitId?: string }): Promise<{ questionId: string; state: 'queued' }>
  getHumanAnswer(input: { questionId: string }): Promise<{ state: string; answer: string | null }>
  /** A one-way milestone notice to the person (`human.notify`); a repeated key answers `duplicate` for 24 hours. */
  notifyHuman(input: { title: string; body: string; key?: string }): Promise<{ noticeId: string; state: 'queued' | 'duplicate' }>
  nameChat(input: NameChatArgs): Promise<{ applied: boolean }>
  /** Interrupt a tooling failure and establish an incident-only repair connection, never general Play authority. */
  recoverTooling(input: ToolingRecoveryInput): Promise<ToolingRecoveryResult>
  // The chat's in-app browser, over the desktop's browser pipe (`browser.drive`; workers and orchestrators only)
  browserStatus(input: BrowserArgs<'browser_status'>): Promise<BrowserStatusResult>
  browserNavigate(input: BrowserArgs<'browser_navigate'>): Promise<BrowserActionResult>
  browserClick(input: BrowserArgs<'browser_click'>): Promise<BrowserActionResult>
  browserType(input: BrowserArgs<'browser_type'>): Promise<BrowserActionResult>
  browserPress(input: BrowserArgs<'browser_press'>): Promise<BrowserActionResult>
  /** Page-authored text or AX projection, marked `untrusted`; never a password field's value or its length. */
  browserRead(input: BrowserArgs<'browser_read'>): Promise<BrowserReadResult>
  /** Captures the shown view and stages it as an evidence attachment (also needs `attachment.write`). */
  browserScreenshot(input: BrowserArgs<'browser_screenshot'>): Promise<AttachmentView>
  // Cult members (src/shared/cults/cultControl.ts), relayed to the desktop over the control pipe. The caller's run and
  // role come only from its live bound grant: a chat that is not a live member of a run is refused with `unauthorized`.
  /** Both roles: own name, the Magos, the run's state, time left (null: unlimited), cap and pending petitions. */
  cultStatus(input?: Record<string, never>): Promise<CultStatusResult>
  /** Magos: starts an acolyte, on the cheapest signed-in model unless another is named with a tierReason for a higher tier. */
  cultSummonAcolyte(input: CultSummonArgs): Promise<CultSummonResult>
  /** Magos: ends one of its run's acolytes gracefully. */
  cultDismissAcolyte(input: { name: string }): Promise<{ dismissed: string }>
  /** Magos: the run's acolytes with models, states, worker types and report states, and its missing required slots. */
  cultListAcolytes(input?: Record<string, never>): Promise<CultAcolytesResult>
  /** Magos: asks the person for more acolytes, Allow save, or access to a tracked folder. */
  cultPetition(input: CultPetitionArgs): Promise<{ petitionId: string; kind: CultPetitionArgs['kind']; state: 'pending' }>
  /** Magos: one mailbox message to every live acolyte of its run, under one order id. */
  cultOrderAll(input: { body: string }): Promise<CultOrderAllResult>
  /** Magos: stores the chronicle (at most 32 KiB) and starts the end of the run. */
  cultConcludeRun(input: { chronicle: string }): Promise<{ concluding: 'run' }>
  /** Acolyte: stores its final report (a slot holder's, as its specialist report) and ends its service. */
  cultConcludeService(input: { report: string }): Promise<{ concluding: 'service'; reportStored: boolean }>
  /** Magos: a worker type for this run only, which acolytes may then be summoned as. */
  cultCreateWorkerType(input: { displayName: string; description: string; mission: string; rationale: string; requiredForConclusion: boolean }): Promise<{ workerTypeId: string; displayName: string; requiredForConclusion: boolean }>
  /** Magos: the worker types created for this run, retired ones included, with the acolytes that held each. */
  cultListWorkerTypes(): Promise<CultWorkerTypesResult>
  /** Magos: retires an optional run worker type no acolyte has held, with a reason. */
  cultRetireWorkerType(input: CultRetireWorkerTypeArgs): Promise<{ retired: string }>
  /** Magos (Plan Forge): its synthesis of the reports for its latest draft edit, before it concludes. */
  cultRecordSynthesis(input: CultRecordSynthesisArgs): Promise<{ draftRevision: number; accepted: number; rejected: number }>
  /** Magos or acolyte: shows one png, jpg, jpeg, svg or html file of the run's work dir (at most 10 MiB) on its Shrine. */
  cultPublishShrine(input: { path: string }): Promise<{ shrinePath: string; kind: 'image' | 'html'; revision: string }>
  /** Job hunt, slot `job_hunter`: records a job it found; a URL the run already holds is `job_duplicate`. */
  cultRecordJob(input: CultRecordJobArgs): Promise<{ jobId: string }>
  /** Job hunt, slot `disgruntled_recruiter`: keeps or rejects a job; a reject is final (`job_rejected`), a second keep `verdict_exists`. */
  cultRecordVerdict(input: CultRecordVerdictArgs): Promise<{ jobId: string; verdict: 'keep' | 'reject'; state: JobState }>
  /** Job hunt, Magos: takes a job off the board with a reason. */
  cultWithdrawJob(input: { jobId: string; reason: string }): Promise<{ jobId: string; state: 'withdrawn' }>
  /** Job hunt, any member: the board with each job's state and latest verdicts, or the jobs in one state. */
  cultListJobs(input: { state?: JobState }): Promise<CultListJobsResult>
  /** Job hunt, slot `outsourcing_recruiter`: records the next targeted resume revision of a kept job from a work-dir .md file. */
  cultRecordResume(input: CultRecordResumeArgs): Promise<{ revision: number; sha256: string }>
  /** Job hunt, slot `fact_checker`: verifies or refutes the job's latest resume revision, named by its sha256 (`resume_stale` else). */
  cultRecordFactCheck(input: CultRecordFactCheckArgs): Promise<{ jobId: string; verdict: 'verified' | 'refuted'; state: JobState }>
  // Discovery and repository lifecycle
  getCapabilities(): Promise<CapabilitiesView>
  getProject(): Promise<ProjectView>
  /**
   * Replaces the project's Definition of Done in `.darkmechanicus/project.json` (an empty list removes it)
   * and answers with the project as getProject shows it. Planner and desktop only; never commits. In a folder
   * of repositories `repo` is required and names the repository whose checks these are; a single repository refuses it.
   */
  standardizeProjectWork(input: StandardizeProjectWorkInput): Promise<StandardizeProjectWorkResult>
  setDeliveryStandards(input: { expectedRevision: number; policy: DeliveryPolicy }): Promise<StoredDeliveryPolicy>
  setDefinitionOfDone(input: {
    checks: { name: string; command: string; description?: string }[]
    repo?: string
  }): Promise<ProjectView>
  /** Planner or desktop: writes the project's override (or one child's, with `repo`). Auto removes the override. */
  setGamedevSkills(input: { setting: GamedevSetting; repo?: string }): Promise<ProjectView>
  initializeRepository(input: {
    name?: string
    keyPrefix?: string
    /** `repo` (default) keeps records in the repository; `db` keeps them only in the home directory. */
    mode?: 'repo' | 'db'
    /**
     * `multi_repo` sets up a folder whose immediate children are Git repositories: db mode only (the default for
     * it), refused when the folder sits inside a Git repository or holds none. The children are recorded.
     */
    layout?: 'single' | 'multi_repo'
  }): Promise<InitializeResultView>
  /**
   * Re-detects the child repositories of a folder of repositories: appends new ones, marks vanished ones missing
   * (never removing them), and answers with the whole list. Refused for a single-repository project.
   */
  rescanRepositories(): Promise<RepositoryView[]>
  getStorageStatus(): Promise<StorageStatusView>
  /** Person-confirmed desktop-only migration; never exposed as an agent MCP tool. */
  switchStorageMode(input: { mode: 'repo' | 'db'; confirmed: true }): Promise<{ mode: 'repo' | 'db'; projectDir: string; cleanupPending: boolean }>
  flushPortableState(): Promise<FlushResultView>
  reconcileRepository(): Promise<ReconcileResultView>
  /**
   * Desktop only; no MCP tool offers it. Settles an epic whose tracked records changed (another machine's save or
   * state change, pulled or checked out) while this machine's changes to it wait to be exported, which neither a
   * reconcile nor a flush will apply over the other. `tracked` drops the epic's waiting state export and any waiting
   * save (its revision is marked failed; the draft stays), then imports the tracked records; `local` writes this
   * machine's records over them. Refused (`conflict`) when there is no such conflict, during a Linear transfer hold,
   * or when the chosen side cannot be applied, leaving everything as it was. Never commits.
   */
  resolveEpicConflict(input: { epicId: string; keep: EpicConflictChoice }): Promise<ResolveEpicConflictView>
  searchHistory(input: { query: string; limit?: number; epicId?: string }): Promise<SearchResultView[]>
  listBranchEpics(): Promise<BranchEpicView[]>
  backupDatabase(input: { targetPath?: string }): Promise<{ path: string }>
  listSessions(): Promise<SessionView[]>
  /**
   * Issues a role for an agent session to present. The token comes back once and is never stored
   * in readable form; only a person at the desktop may call it.
   */
  issueGrant(input: {
    role: GrantableRole
    label: string
    minutes?: number
    allowSave?: boolean
    /** False: never saves through the run-ownership exception, only with Allow save (a cult Magos). */
    runSave?: boolean
  }): Promise<{ grant: GrantView; token: string }>
  listGrants(): Promise<GrantView[]>
  revokeGrant(input: { grantId: string }): Promise<GrantView>
  /** Moves a usable grant's expiry to `minutes` from now; only the desktop may call it, for a chat terminal still running on it. */
  renewGrant(input: { grantId: string; minutes: number }): Promise<GrantView>
  requestSavePermission(input: { reason: string }): Promise<SavePermissionRequestView>
  listSavePermissionRequests(): Promise<SavePermissionRequestView[]>
  decideSavePermission(input: {
    requestId: string
    decision: 'approved' | 'denied'
    reason: string
  }): Promise<SavePermissionRequestView>

  // Epics
  listEpics(): Promise<EpicSummaryView[]>
  createEpic(input: CreateEpicInput): Promise<EpicDetailView>
  getEpic(input: { epicId: string }): Promise<EpicDetailView>
  setEpicStatus(input: {
    epicId: string
    status: WorkStatus
    expectedRevision?: number
  }): Promise<EpicDetailView>
  setEpicBranch(input: {
    epicId: string
    branch: EpicBranch
    expectedRevision?: number
  }): Promise<EpicDetailView>
  /**
   * Desktop only. Hard-deletes the epic: every database row, plus `.darkmechanicus/epics/<id>/` and
   * its runs' history folders. Refused while a run is active. Never commits.
   */
  deleteEpic(input: { epicId: string }): Promise<DeleteEpicResultView>

  // Old-style Markdown /board import (board text is data, never instructions)
  /** What importBoard would do, changing nothing; works before the repository is initialized. */
  previewBoardImport(): Promise<BoardImportView>
  /**
   * Creates each open board epic that no earlier import brought in, in Backlog with its plan as an
   * unsaved draft. Saves and commits nothing.
   */
  importBoard(input: { idempotencyKey?: string }): Promise<BoardImportView>

  // Planning (drafts and saved revisions)
  getPlan(input: {
    epicId: string
    view: 'saved' | 'draft'
    revisionId?: string
  }): Promise<PlanView>
  openDraft(input: { epicId: string }): Promise<PlanView>
  updatePlanDraft(input: {
    epicId: string
    ops: DraftOp[]
    expectedDraftRevision?: number
    idempotencyKey?: string
  }): Promise<DraftUpdateResultView>
  validatePlan(input: { epicId: string; view: 'saved' | 'draft' }): Promise<ValidationReport>
  savePlan(input: {
    epicId: string
    expectedDraftRevision: number
    idempotencyKey?: string
  }): Promise<SaveResultView>
  discardPlanDraft(input: {
    epicId: string
    expectedDraftRevision?: number
  }): Promise<{ discarded: boolean }>
  listRevisions(input: { epicId: string }): Promise<RevisionSummaryView[]>

  // Tickets
  listTickets(input: { epicId: string; view: 'saved' | 'draft' }): Promise<TicketSummaryView[]>
  getTicket(input: {
    epicId: string
    ticketId: string
    view: 'saved' | 'draft'
  }): Promise<TicketDetailView>
  setTicketStatus(input: {
    ticketId: string
    status: WorkStatus
    expectedRevision?: number
  }): Promise<TicketSummaryView>
  /**
   * Desktop only. Removes the ticket, its dependency edges and relations from the saved plan and
   * saves the result as a new revision. Refused while the draft has unsaved changes, a save is
   * pending, or the ticket has an open attempt.
   */
  deleteTicket(input: { epicId: string; ticketId: string }): Promise<SaveResultView>

  // Image attachments (PNG or JPEG). A staged image is claimed by the record it is attached to.
  /** Refused on the desktop transport. Stages the image as read from an allowed folder and returns its metadata. */
  addAttachment(input: AddAttachmentInput): Promise<AttachmentView>
  /** Desktop only: stages the image from base64 bytes the app read; refused on every other transport. */
  uploadAttachment(input: UploadAttachmentInput): Promise<AttachmentView>
  getAttachment(input: GetAttachmentInput): Promise<AttachmentView | AttachmentFileView>

  // Comments (append-only; the author is the calling session)
  addComment(input: AddCommentInput): Promise<CommentView>
  /** Oldest first. Without ticketId: every comment of the epic, epic-level and ticket-level. */
  listComments(input: { epicId: string; ticketId?: string }): Promise<CommentView[]>

  // Kanban cards (isolated tickets on the folder's board)
  /** Adds a card to Backlog with the next key of the project's ticket sequence. Person, planner and orchestrator. */
  createKanbanCard(input: CreateKanbanCardInput): Promise<KanbanCardView>
  /** Edits a card in Backlog that has never been claimed; otherwise `invalid_state`. */
  updateKanbanCard(input: UpdateKanbanCardInput): Promise<KanbanCardView>
  /**
   * The board: slim summaries of each lane, never a body, criteria or evidence. Open lanes by priority, then
   * age; Done newest first and paged.
   */
  listKanbanCards(input: ListKanbanCardsInput): Promise<KanbanBoardView>
  /** Exact number of cards in the three open lanes, without card summaries. */
  getKanbanOpenCount(): Promise<number>
  /** The full card, with its body, criteria and every attempt. */
  getKanbanCard(input: { cardId: string }): Promise<KanbanCardView>
  /** Adds an append-only card message authored by the calling session, in any lane. */
  addKanbanMessage(input: AddKanbanMessageInput): Promise<KanbanMessageView>
  /** Every message on the card, oldest first. */
  listKanbanMessages(input: { cardId: string }): Promise<KanbanMessageView[]>
  /**
   * The person presses Play: a pending play an orchestrator's claim consumes. Backlog, or In progress with no
   * open attempt; pressing it again changes nothing. Human-only.
   */
  playKanbanCard(input: { cardId: string }): Promise<KanbanCardView>
  /** Atomically queues named playable cards without spawning chats. Orchestrator only; pending retries are no-ops. */
  launchKanbanCards(input: LaunchKanbanCardsInput): Promise<KanbanCardView[]>
  /**
   * Claims a card with a pending Play (`play_required` without one, `already_claimed` while an attempt is open) and
   * moves it to In progress. The packet's claim token is returned once. Orchestrator only.
   */
  claimKanbanCard(input: ClaimKanbanCardInput): Promise<KanbanPacket & PushedContext>
  heartbeatKanbanCard(input: HeartbeatKanbanCardInput): Promise<KanbanAttemptView>
  /** Moves the card to Ready for review. */
  submitKanbanCard(input: SubmitKanbanCardInput): Promise<KanbanAttemptView>
  /** Fails the attempt. An orchestrator's tokenless recovery requeues it; normal failure needs Play or launch again. */
  failKanbanCard(input: FailKanbanCardInput): Promise<KanbanAttemptView>
  /** Moves a card in Ready for review to Done with its compact summary. Human-only. */
  approveKanbanCard(input: { cardId: string; idempotencyKey?: string }): Promise<KanbanCardView>
  /** Rejects the submission with the comment (see `KickBackKanbanCardInput`). Human-only. */
  kickBackKanbanCard(input: KickBackKanbanCardInput): Promise<KanbanCardView>
  /**
   * Permanently removes a card, its attempts and events, and its tracked folder. Refused while an attempt is
   * claimed, running or submitted. Human-only.
   */
  deleteKanbanCard(input: { cardId: string }): Promise<DeleteKanbanCardResultView>

  // Named capability profiles (reusable presets tickets can start from)
  listProfiles(): Promise<ProfileView[]>
  getProfile(input: { name: string }): Promise<ProfileView>
  /** Creates (no or 0 expectedRevision) or replaces (the current revision) the whole profile. */
  saveProfile(input: {
    name: string
    description?: string
    capability: CapabilityProfile
    expectedRevision?: number
    idempotencyKey?: string
  }): Promise<ProfileView>

  // Execution
  registerHost(input: HostCatalog): Promise<HostCatalogView>
  matchCapabilities(input: { ticketId: string; runId: string }): Promise<CapabilityMatchView>
  queueRun(input: { epicId: string }): Promise<RunView>
  startRun(input: StartRunInput): Promise<RunView & PushedContext>
  getRun(input: { runId?: string; epicId?: string }): Promise<RunView | null>
  getReadyTickets(input: { runId: string }): Promise<ReadinessView>
  claimTicket(input: ClaimTicketInput): Promise<ClaimResultView & PushedContext>
  heartbeatAttempt(input: HeartbeatAttemptInput): Promise<AttemptView>
  submitAttempt(input: SubmitAttemptInput): Promise<AttemptView>
  acceptAttempt(input: {
    integration?: import('./views').AttemptDecision['integration']
    attemptId: string
    notes?: string
    criteria?: CriterionResult[]
    idempotencyKey?: string
  }): Promise<AttemptView & PushedContext>
  rejectAttempt(input: {
    attemptId: string
    reasons: string[]
    notes?: string
    idempotencyKey?: string
  }): Promise<AttemptView & PushedContext>
  failAttempt(input: {
    attemptId: string
    claimToken?: string
    failure: Partial<AttemptFailure> & { reason: string }
    idempotencyKey?: string
  }): Promise<AttemptView & PushedContext>
  reconcileAttempt(input: {
    attemptId: string
    resolution: 'abandon' | 'resubmit'
    outputs?: Partial<AttemptOutputs> & { summary: string }
    evidence?: AttemptEvidenceSubmission
    notes?: string
    /** `resubmit` of a sprint's acceptance node only: verified and stored as `submitAttempt` stores it. */
    increment?: IncrementRef
    increments?: IncrementRef[]
  }): Promise<AttemptView>
  nameSprintIncrement(input: NameSprintIncrementInput): Promise<AttemptView>
  carryForwardTicket(input: { runId: string; ticketId: string; note: string }): Promise<AttemptView>
  /** Carries `context` (for an orchestrator) only when the check did not pass. */
  recordRowCheck(input: RecordRowCheckInput): Promise<RowCheckView & PushedContext>
  /** Verifies a sprint's delivery and stores the verdict; a failed verdict is stored, not thrown. */
  recordDelivery(input: RecordDeliveryInput): Promise<DeliveryCheckView>
  /** Desktop only: the person waives a sprint's delivery check with a reason, releasing its `delivery_pending` hold. */
  waiveDelivery(input: WaiveDeliveryInput): Promise<DeliveryCheckView>
  pauseRun(input: { runId: string; reason?: string }): Promise<RunView>
  resumeRun(input: { runId: string }): Promise<RunView>
  cancelRun(input: { runId: string; reason?: string }): Promise<RunView>
  takeoverRun(input: { runId: string }): Promise<RunView & PushedContext>
  adoptRevision(input: {
    runId: string
    revisionId: string
    carryForward?: string[]
    /** Why the run adopts: what failed and what the revision changes. Required of every session but the desktop's. */
    reason?: string
  }): Promise<RunView & PushedContext>

  // Metric ingestion and reads (the SPACE observation ledger)
  /**
   * Records token, time and other agent- or host-reported usage of one attempt. A worker presents its live claim
   * token and reports only that attempt (`stale_claim`/`expired_claim` otherwise); an orchestrator may report any
   * attempt of a run it owns. Human and server metrics are refused (`unauthorized`). Repeated deliveries are no-ops.
   */
  recordAttemptMetrics(input: RecordAttemptMetricsInput): Promise<RecordMetricsResultView>
  /** Records orchestration, review or verification overhead in the run's (or one of its sprints') own bucket. */
  recordRunMetrics(input: RecordRunMetricsInput): Promise<RecordMetricsResultView>
  /** A run's usage per attempt and overhead bucket, the totals with their coverage, and optionally the observations. */
  getRunMetrics(input: GetRunMetricsInput): Promise<RunMetricsView>
  /** Each ticket's planned budget versions, the one pinned for the run, later prospective ones and unsaved draft edits. */
  getPlannedBaselines(input: GetPlannedBaselinesInput): Promise<PlannedBaselinesView>

  // SPACE scorecards: the core read models, returned unchanged (see `scoreReads.ts`), and the person's measurement controls
  /** One ticket's grade in a run as of `cutoff` (default now, never later), with its input and the read models behind it. */
  getTicketGrade(input: { runId: string; ticketId: string; cutoff?: string }): Promise<TicketGradeView>
  /** A sprint's grade in a run as of `cutoff`, recomputed from the sprint's own measures (never averaged from tickets). */
  getSprintGrade(input: { runId: string; sprintId: string; cutoff?: string }): Promise<AggregateGradeView>
  /** A run's grade as of `cutoff`, recomputed from the run's own measures. */
  getRunGrade(input: { runId: string; cutoff?: string }): Promise<AggregateGradeView>
  /** An epic's grade across its runs as of `cutoff`, recomputed from the epic's own measures. */
  getEpicGrade(input: { epicId: string; cutoff?: string }): Promise<AggregateGradeView>
  /** The scorecard frozen with one sprint report revision (never live data), or `legacy` for a report without one. */
  getReportScorecard(input: GetReportScorecardInput): Promise<ReportScorecardView>
  /** A dated reassessment of a report revision's scorecard; the approved snapshot is returned untouched. */
  reassessReportScorecard(input: GetReportScorecardInput & { cutoff?: string }): Promise<ScorecardReassessment>
  /** The S, A and C signals of a ticket or sprint (in a run), a run or an epic, with the records behind each number. */
  getSpaceSignals(input: GetSpaceSignalsInput): Promise<SpaceSignalsView>
  /** A ticket's P input in a run: its independent review decisions and the escaped defects charged to it. */
  getTicketPerformance(input: { runId: string; ticketId: string; cutoff?: string }): Promise<PerformanceAssessmentInput>
  /** An epic's escaped defects as of `cutoff`, with their reports, reassessments, fixes and withdrawals. */
  getEscapedDefects(input: { epicId: string; cutoff?: string }): Promise<EscapedDefectsView>
  /** A run's E, T and K inputs as of `cutoff`: per ticket with its baselines, per sprint and for the run. */
  getRunEfficiency(input: { runId: string; cutoff?: string; ticketId?: string }): Promise<RunEfficiencyView>
  /**
   * A run's timing as of `cutoff` (`projectRunTiming`, unchanged): attempt elapsed and classified time, ticket cycle,
   * lead, active and wait times, sprint and run totals. `ticketId` keeps only that ticket's entry.
   */
  getRunTiming(input: { runId: string; ticketId?: string; cutoff?: string }): Promise<RunTiming>
  /**
   * The project metrics summary: per-epic grades and raw token and time measures, totals recomputed from raw
   * measures, the grade-status distribution, the sprint trend with comparability, top gaps and data coverage.
   */
  getMetricsSummary(input: GetMetricsSummaryInput): Promise<MetricsSummaryView>
  /** The balanced policy new grades are computed under, with each rule's formula, the composite and the bands. Read-only. */
  getGradingPolicy(): Promise<GradingPolicyView>
  /** Desktop only: a person's rating, rescue time or planned review/playtesting time, recorded as source `human` with the desktop session and machine. */
  recordHumanFeedback(input: RecordHumanFeedbackInput): Promise<MetricObservation>
  /** Desktop only: escaped defect records a person entered, stored all or none in call order. */
  recordEscapedDefects(input: RecordEscapedDefectsInput): Promise<RecordEscapedDefectsResultView>
  /**
   * Sets or clears a ticket's prospective budget in the epic's draft (a stale `expectedDraftRevision` is a `conflict`);
   * `savePlan` freezes it. No MCP tool offers it: agents edit budgets with `update_plan_draft`.
   */
  setTicketBudget(input: SetTicketBudgetInput): Promise<SetTicketBudgetResultView>

  // Checkpoints
  /**
   * At a checkpoint (the run is awaiting it), rewrites the epic's draft from the retro of the run's latest report
   * for the active sprint: each retro leftover moves to the next sprint (a sprint is added after a final one),
   * together with the tickets that require it, and each discovery becomes an unsized ticket there. Only the draft
   * changes: save it and adopt the revision to put it into the run. A second call over the same retro adds nothing.
   */
  redraftNextSprint(input: { runId: string }): Promise<RedraftResultView>
  /**
   * Read only: what creating the corrective work for selected experiments of a report revision would add (each
   * experiment's state, the target sprint or follow-up epic, the sized tickets with criteria and dependencies, the
   * Fireguard ticket and the acceptance node's covers, and the draft's validation).
   */
  previewCorrections(input: CorrectionsInput): Promise<CorrectionPlanView>
  /**
   * Creates that corrective work as DRAFT work: a future (or appended) sprint of an unfinished epic's draft, or a new
   * follow-up epic of a completed one. A repeat adds nothing; nothing is saved, adopted, started or approved.
   */
  createCorrections(input: CreateCorrectionsInput): Promise<CorrectionsResultView>
  submitSprintReport(input: {
    runId: string
    sprintId: string
    report: SprintReportInput
    idempotencyKey?: string
  }): Promise<SprintReportView & PushedContext>
  getSprintReport(input: { runId: string; sprintId?: string }): Promise<SprintReportView | null>
  /**
   * The ranked, measured gaps of the scorecard frozen with a report revision (delivery gaps, failed verification,
   * coordination problems, concentrated corrective effort, budget overruns, missing instrumentation), each with its
   * magnitude, coverage, originating records and hypotheses; derived on read, never stored. `conflict` for a report
   * submitted before scorecards.
   */
  getRetroFindings(input: GetReportScorecardInput): Promise<RetroFindingsView>
  /**
   * An improvement experiment of a sprint retro: its latest definition, status, events, why it cannot be scheduled yet,
   * and its outcome (corrective tickets and where they landed, each result compared with the frozen baseline, target
   * and guardrails, classified improved / unchanged / regressed / insufficient_evidence; derived on read).
   */
  getExperiment(input: { experimentId: string }): Promise<ExperimentView>
  /** Records a later status or measured result of an experiment as an append-only event (no report changes). */
  recordExperimentEvent(input: { experimentId: string; event: ExperimentEventInput; idempotencyKey?: string }): Promise<ExperimentEvent>
  getCheckpoint(input: { runId: string }): Promise<CheckpointView>
  approveCheckpoint(input: { runId: string; reportId: string }): Promise<ApprovalView>
  advanceSprint(input: { runId: string; idempotencyKey?: string }): Promise<RunView & PushedContext>
  approveAndAdvance(input: {
    runId: string
    reportId: string
    idempotencyKey?: string
  }): Promise<RunView>
  /**
   * Desktop only: the person approves the sprint's retro and the redraft of the next sprint in one step. In order
   * it saves the epic's draft, adopts the saved revision into the run, recomputes the gates on it, approves the
   * current report (`reportId`, when given, must still be the latest) and advances. A refusal stops the steps after
   * it and names the step in `details.step`; the save commits on its own, the rest is all or nothing, so a refusal
   * after the save leaves the saved revision in place with adoption still needed.
   */
  approveWithRedraft(input: {
    runId: string
    expectedDraftRevision: number
    reportId?: string
  }): Promise<ApproveWithRedraftResultView>
  authorizeAutoContinue(input: { runId: string; enabled: boolean }): Promise<RunView>
  grantRetry(input: { runId: string; ticketId: string }): Promise<RunView>
  /**
   * Orchestrator only: one more attempt for a ticket its retry limit holds, saying why it failed and what changes
   * this time; bounded per ticket over every run of the epic by the plan's `autoRetryLimit` (then `retry_escalation_required`).
   */
  retryTicket(input: { runId: string; ticketId: string; failureReason: string; newApproach: string }): Promise<RetryTicketResult>
  /** Orchestrator only: closes an optional, undispatched ticket as not needed in the run, with a reason; never acceptance. */
  closeOptionalTicket(input: { runId: string; ticketId: string; reason: string }): Promise<CloseOptionalTicketResult>
  /** Desktop only: records that the person read an orchestrator retry; it never gates a claim or the run. */
  acknowledgeAutoRetry(input: { runId: string; ticketId: string; number: number }): Promise<AutoRetryView>

  // Events
  /** The newest event sequence, or zero for an empty log. */
  getEventHead(): Promise<number>
  listEvents(input: {
    sinceSeq?: number
    limit?: number
    epicId?: string
    runId?: string
    /** Only this ticket's events (the ticket History tab). */
    ticketId?: string
  }): Promise<EventsPage>

  // Activity timelines
  /**
   * One attempt's story in time order: the claim, its alive span (heartbeats collapsed), progress notes, comments
   * made while it was open, submission, decision, failure, lease expiry and reconciliation. `sinceSeq` is the
   * `cursor` of the previous page (0 or absent: everything). Keep polling while `isLive`; the alive span comes
   * again by id while the attempt holds a lease, so the client replaces it.
   */
  getAttemptTimeline(input: { attemptId: string } & TimelineWindow): Promise<AttemptTimelineView>
  /** A run's story grouped by the session that did each thing; paged with `sinceSeq` like an attempt timeline. */
  getRunTimeline(input: { runId: string } & TimelineWindow): Promise<RunTimelineView>
  /**
   * The knowledge facts scoped to the session's role and the given event or topics, ranked and trimmed to a token
   * budget, from the built-in, overall and repository layers. A ticket's `file` references join the path boost.
   */
  getContext(input: GetContextInput): Promise<ContextView>

  // Linear transfer of a saved epic
  /**
   * Desktop only: the person authorizes the transfer of the epic's current saved revision to a Linear project.
   * Refused for a completed epic, an active run, a never-saved plan, unsaved draft changes and an open transfer.
   */
  queueTransfer(input: TransferActionInput): Promise<TransferView>
  /** Desktop only: withdraws the authorization; the recorded items are cleared, what is in Linear stays. */
  cancelTransfer(input: TransferActionInput): Promise<TransferView>
  /** Starts a queued transfer or resumes one in progress: the stored packet, what is recorded and what remains. */
  startTransfer(input: TransferActionInput): Promise<StartedTransferView>
  /** Records the Linear item created (or adopted) for one packet ref; the same values again change nothing. */
  recordTransferItem(input: RecordTransferItemInput): Promise<TransferItemView>
  /** Where the epic's transfer stands; `not_started` with the packet the saved revision builds when none exists. */
  getTransfer(input: { epicId: string }): Promise<TransferView>
  /**
   * One part of the Linear read-back; parts accumulate until `final`, which compares them with the packet and
   * completes the epic on a full match or stores and returns the mismatches.
   */
  submitTransferReadback(input: SubmitTransferReadbackInput): Promise<TransferReadbackResult>

  // Agent mail (src/shared/domain/agentMail.ts). The mailbox is always the one the session's own desktop-bound grant
  // speaks for: a session without one (an ungranted reader, an MCP stdio session, an unbound grant) is refused with
  // `unauthorized`. Run them through the `dm` CLI; over MCP they are listed but never usable.
  /** This session's own mailbox. */
  getAgentIdentity(input?: Record<string, never>): Promise<AgentIdentityView>
  /** Other open mailboxes of this project, a page of at most 50 at a time. */
  listAgentPeers(input: ListAgentPeersInput): Promise<AgentPeersPage>
  /** Durably accepts a direct message or reply into the recipient's mailbox; retries replay by clientMessageId. */
  sendAgentMessage(input: SendAgentMessageInput): Promise<AgentMessageAcceptanceView>
  /** One ascending page of the caller's inbox with bodies. Reading never acknowledges. */
  readAgentInbox(input: ReadAgentInboxInput): Promise<AgentInboxPage>
  /** Acknowledges 1 to 100 of the caller's own messages, all or none; acknowledging again keeps the first time. */
  acknowledgeAgentMessages(input: { messageIds: string[] }): Promise<AcknowledgeAgentMessagesResult>
  /** The pending count and one ascending page of unacknowledged message metadata, without bodies. */
  getAgentMailStatus(input: AgentMailWindow): Promise<AgentMailStatusPage>

  // Published learnings (src/shared/domain/learnings.ts). Every role reads; retiring and replacing are the person's.
  /** Stored learnings, newest first: active by default; `query` searches content, source links and history. */
  listLearnings(input: ListLearningsInput): Promise<LearningView[]>
  /** One learning with its append-only history. */
  getLearning(input: { learningId: string }): Promise<LearningDetailView>
  /** DM-943: the drafts a learning card's attempt staged for review, their hash and the evidence they cite verbatim. */
  getStagedLearningDrafts(input: { attemptId: string }): Promise<StagedLearningDraftsView>
  /** Human-only: retires an active learning at `expectedRevision` with a reason; a stale revision fails with `conflict`. */
  retireLearning(input: RetireLearningInput): Promise<LearningView>
  /**
   * Human-only: a new active learning with the given content, the predecessor's evidence and source and a link to it;
   * the predecessor is retired with the reason and a link to its successor. A stale revision fails with `conflict`.
   */
  replaceLearning(input: ReplaceLearningInput): Promise<ReplaceLearningResultView>
}

export type CommandName = keyof CommandApi


