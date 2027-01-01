/**
 * The cult contract: what a cult definition, a run, its named members, petitions, specialist reports, run-scoped
 * worker types and events are, as main stores them and as IPC will carry them. Inputs are zod schemas (validated
 * at the store boundary); views are plain data. No Node imports, so the renderer can share it.
 *
 * Cults are app-level, not per folder: a `sanctum` cult has no folder at all. A cult's roster slots are
 * materialized from its archetype when it is founded (`materializeRoster`), so later catalog changes never rewrite
 * it. Run-scoped worker types belong to one run only: they stay in that run's history and never join the reusable
 * definition.
 */
import { z } from 'zod'
import {
  CULT_ARCHETYPES,
  CUSTOM_WORKER_TYPE,
  type CultArchetype,
  type RosterSlot,
  STANDARD_WORKER_TYPES,
  type WorkerType
} from './archetypes'
import {
  DEFAULT_ACOLYTE_GRACE_MS,
  DEFAULT_CAP,
  DEFAULT_MAGOS_WINDOW_MS,
  type EndReason,
  MAX_CAP,
  MAX_SHUTDOWN_TIMING_MS,
  MIN_CAP,
  MIN_SHUTDOWN_TIMING_MS,
  MIN_TIME_LIMIT_MS,
  type PetitionState,
  type RunState
} from './runState'

const CULT_SCOPES = ['folder', 'sanctum'] as const
/** The hosts a cult's members run on: Skitarii (`omp`, the default) or Antigravity; fixed when the cult is founded. */
export const CULT_AGENTS = ['omp', 'antigravity'] as const
export type CultAgent = (typeof CULT_AGENTS)[number]
export type CultScope = (typeof CULT_SCOPES)[number]

const MEMBER_ROLES = ['magos', 'acolyte'] as const
export type MemberRole = (typeof MEMBER_ROLES)[number]

/** `joining` and `active` members are live; the rest have left the run, which is when their `leftAt` is set. */
const MEMBER_STATES = ['joining', 'active', 'concluded', 'dismissed', 'left'] as const
export type MemberState = (typeof MEMBER_STATES)[number]
export const LIVE_MEMBER_STATES: readonly MemberState[] = ['joining', 'active']

export const PETITION_KINDS = ['acolytes', 'allow_save', 'folder_access'] as const
export type PetitionKind = (typeof PETITION_KINDS)[number]

/** What the cult pipeline shows, one row per event, in sequence order. */
const CULT_EVENT_KINDS = [
  'summoned',
  'dismissed',
  'concluded',
  'left',
  'petition_created',
  'petition_approved',
  'petition_denied',
  'paused',
  'resumed',
  'shutdown_started',
  /** A step of the graceful shutdown: the Magos window opened, or the backstop ended what was left. */
  'shutdown_step',
  'ended',
  'shrine_published',
  'report_submitted',
  'worker_type_created',
  'worker_type_retired',
  'worker_type_assigned',
  /** One order the Magos sent every live acolyte (`cult_order_all`), with its mailbox message ids. */
  'order_all',
  /** The Job hunt board (`src/main/cults/cultJobs.ts`): a job recorded, a recruiter keep or reject, a withdrawal. */
  'job_recorded',
  'job_kept',
  'job_rejected',
  'job_withdrawn',
  /** A targeted resume revision recorded for a kept job, and a Fact Checker's verdict on the latest one. */
  'resume_recorded',
  'fact_check_verified',
  'fact_check_refuted'
] as const
export type CultEventKind = (typeof CULT_EVENT_KINDS)[number]

/** A specialist report is inert text of at most 32 KiB (UTF-8). */
export const MAX_REPORT_BYTES = 32 * 1024
/** An event summary is inert, one-line-ish text. */
export const MAX_EVENT_SUMMARY_CHARS = 2000
const MAX_EVENT_PAGE = 500

const text = (max: number) => z.string().trim().min(1).max(max)
const timingSchema = z.number().int().min(MIN_SHUTDOWN_TIMING_MS).max(MAX_SHUTDOWN_TIMING_MS)
const capSchema = z.number().int().min(MIN_CAP).max(MAX_CAP)
/** Null: unlimited. Otherwise at least one minute, with no upper bound. */
const timeLimitSchema = z.number().int().min(MIN_TIME_LIMIT_MS).max(Number.MAX_SAFE_INTEGER).nullable()

const rosterSlotSchema = z.object({
  id: text(80),
  workerType: z.enum([...STANDARD_WORKER_TYPES, CUSTOM_WORKER_TYPE]),
  label: text(80),
  mission: text(4000),
  required: z.boolean()
})

/** A founding document id (`cd_<ulid>`), the staged id main handed out before the cult kept it. */
const CULT_DOCUMENT_ID = /^cd_[0-9a-z]{26}$/
/** A cult keeps at most 20 documents and 20 portfolio folders. */
export const MAX_CULT_DOCUMENTS = 20
export const MAX_PORTFOLIO_FOLDERS = 20

/** The types a founding document may be, sniffed from its bytes. */
const CULT_DOCUMENT_MIMES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'image/png',
  'image/jpeg'
] as const
export type CultDocumentMime = (typeof CULT_DOCUMENT_MIMES)[number]

/** A founding document as the renderer sees it: never its path. */
export interface CultDocumentView {
  id: string
  name: string
  mime: CultDocumentMime
  bytes: number
}

/**
 * A Job hunt cult works from the person's resume, so its definition always lists at least one founding document (an
 * edit too). The store answers this refusal with the `resume_required` code rather than `invalid_input`.
 */
export const RESUME_REQUIRED = 'A Job hunt cult needs at least one founding document: your resume.'

/** Founding or editing a cult. `slots` replaces an editable archetype's defaults, or is a Custom cult's council. */
export const cultInputSchema = z
  .object({
    name: text(120),
    charter: text(32_000),
    scope: z.enum(CULT_SCOPES),
    folderPath: z.string().min(1).nullable(),
    archetype: z.enum(CULT_ARCHETYPES),
    targetEpicId: z.string().min(1).nullable().default(null),
    magosName: text(80),
    magosModelId: z.string().min(1).nullable(),
    agent: z.enum(CULT_AGENTS).default('omp'),
    defaultTimeLimitMs: timeLimitSchema,
    defaultCap: capSchema.default(DEFAULT_CAP),
    acolyteGraceMs: timingSchema.default(DEFAULT_ACOLYTE_GRACE_MS),
    magosWindowMs: timingSchema.default(DEFAULT_MAGOS_WINDOW_MS),
    slots: z.array(rosterSlotSchema).max(MAX_CAP).optional(),
    /** Ids of the cult's kept or newly staged documents, in order; omitted keeps them on an edit. */
    documents: z.array(z.string().regex(CULT_DOCUMENT_ID)).max(MAX_CULT_DOCUMENTS).optional(),
    /** Portfolio folders, in order; main keeps each as its realpath. Omitted keeps them on an edit. */
    portfolioFolders: z.array(z.string().min(1).max(4096)).max(MAX_PORTFOLIO_FOLDERS).optional()
  })
  .superRefine((cult, ctx) => {
    if ((cult.scope === 'folder') !== (cult.folderPath !== null))
      ctx.addIssue({ code: 'custom', path: ['folderPath'], message: 'A folder cult has a folder; a sanctum cult has none.' })
    if (cult.archetype === 'plan_forge' && cult.scope !== 'folder')
      ctx.addIssue({ code: 'custom', path: ['scope'], message: 'A Plan Forge cult works in a folder.' })
    if (cult.archetype === 'plan_forge' && cult.targetEpicId === null)
      ctx.addIssue({ code: 'custom', path: ['targetEpicId'], message: 'A Plan Forge cult needs a target epic.' })
    if (cult.archetype === 'job_hunt' && (cult.documents ?? []).length === 0)
      ctx.addIssue({ code: 'custom', path: ['documents'], message: RESUME_REQUIRED, params: { code: 'resume_required' } })
  })
export type CultInput = z.input<typeof cultInputSchema>
/** A cult definition after validation and defaults. */
export type CultDefinition = z.output<typeof cultInputSchema>

/** Starting a run: the cult's defaults apply to whatever is not given. */
export const runStartSchema = z.object({
  workDir: z.string().min(1),
  timeLimitMs: timeLimitSchema.optional(),
  cap: capSchema.optional(),
  acolyteGraceMs: timingSchema.optional(),
  magosWindowMs: timingSchema.optional()
})
export type RunStartInput = z.input<typeof runStartSchema>

/** A member joins as the Magos, or as an acolyte of a roster slot, of a run worker type, or of neither. */
export const memberInputSchema = z
  .object({
    chatId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
    role: z.enum(MEMBER_ROLES),
    /** Generated with `cultistName` when absent. Unique per run, case-insensitively. */
    displayName: text(80).optional(),
    mission: z.string().trim().max(4000).default(''),
    model: z.string().min(1).nullable().default(null),
    tier: z.string().min(1).nullable().default(null),
    tierReason: z.string().trim().max(1000).nullable().default(null),
    slotId: z.string().min(1).nullable().default(null),
    runWorkerTypeId: z.string().min(1).nullable().default(null)
  })
  .superRefine((member, ctx) => {
    if (member.slotId !== null && member.runWorkerTypeId !== null)
      ctx.addIssue({ code: 'custom', path: ['runWorkerTypeId'], message: 'A member holds a slot or a run worker type, not both.' })
    if (member.role === 'magos' && (member.slotId !== null || member.runWorkerTypeId !== null))
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'The Magos holds no slot or worker type.' })
  })
export type MemberInput = z.input<typeof memberInputSchema>
/** A member after validation and defaults. */
export type MemberDefinition = z.output<typeof memberInputSchema>

export const memberUpdateSchema = z.object({
  state: z.enum(MEMBER_STATES).optional(),
  mission: z.string().trim().max(4000).optional(),
  model: z.string().min(1).nullable().optional(),
  tier: z.string().min(1).nullable().optional(),
  tierReason: z.string().trim().max(1000).nullable().optional()
})
export type MemberUpdate = z.input<typeof memberUpdateSchema>
/** A member change after validation. */
export type MemberChange = z.output<typeof memberUpdateSchema>

export const petitionInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('acolytes'), additional: z.number().int().min(1).max(MAX_CAP), reason: text(2000) }),
  z.object({ kind: z.literal('allow_save'), reason: text(2000) }),
  z.object({ kind: z.literal('folder_access'), folderPath: z.string().min(1), reason: text(2000) })
])
export type PetitionInput = z.input<typeof petitionInputSchema>

/** Approving an acolytes petition may grant fewer than asked (`granted`, default all); the run's cap rises by it. */
export const petitionDecisionSchema = z.object({
  approve: z.boolean(),
  granted: z.number().int().min(1).max(MAX_CAP).optional()
})
export type PetitionDecisionInput = z.input<typeof petitionDecisionSchema>

export const eventInputSchema = z.object({
  kind: z.enum(CULT_EVENT_KINDS),
  memberName: z.string().min(1).nullable().default(null),
  summary: text(MAX_EVENT_SUMMARY_CHARS)
})
export type CultEventInput = z.input<typeof eventInputSchema>

export const eventPageSchema = z.object({
  afterSeq: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(MAX_EVENT_PAGE).default(100)
})
export type CultEventPageRequest = z.input<typeof eventPageSchema>

/** A specialist report: of a roster slot or of a run worker type the member holds, never both. */
export const reportInputSchema = z
  .object({
    memberChatId: z.string().min(1),
    slotId: z.string().min(1).nullable().default(null),
    runWorkerTypeId: z.string().min(1).nullable().default(null),
    text: z
      .string()
      .min(1)
      .refine((value) => new TextEncoder().encode(value).length <= MAX_REPORT_BYTES, 'A report is at most 32 KiB.'),
    targetRevision: z.string().min(1).nullable().default(null)
  })
  .refine((report) => (report.slotId === null) !== (report.runWorkerTypeId === null), 'A report is of one slot or one run worker type.')
export type SpecialistReportInput = z.input<typeof reportInputSchema>

export interface CultView {
  id: string
  name: string
  charter: string
  scope: CultScope
  folderPath: string | null
  archetype: CultArchetype
  targetEpicId: string | null
  magosName: string
  magosModelId: string | null
  /** The host every member of the cult runs on. */
  agent: CultAgent
  defaultTimeLimitMs: number | null
  defaultCap: number
  acolyteGraceMs: number
  magosWindowMs: number
  /** The materialized roster, in order. */
  slots: RosterSlot[]
  /** Founding documents, in order. */
  documents: CultDocumentView[]
  /** Portfolio folders (realpaths), in order. */
  portfolioFolders: string[]
  createdAt: string
  updatedAt: string
}

export interface CultRunView {
  id: string
  cultId: string
  state: RunState
  endReason: EndReason | null
  timeLimitMs: number | null
  acolyteGraceMs: number
  magosWindowMs: number
  accumulatedRunningMs: number
  runningSince: string | null
  cap: number
  workDir: string
  chronicle: string | null
  shrinePath: string | null
  shrineRevision: string | null
  startedAt: string
  endedAt: string | null
}

export interface CultMemberView {
  runId: string
  chatId: string
  role: MemberRole
  displayName: string
  mission: string
  model: string | null
  tier: string | null
  tierReason: string | null
  slotId: string | null
  /** The slot's worker type; null for the Magos and for members without a slot. */
  workerType: WorkerType | null
  runWorkerTypeId: string | null
  state: MemberState
  joinedAt: string
  leftAt: string | null
}

export interface CultPetitionView {
  id: string
  runId: string
  kind: PetitionKind
  /** Acolytes asked for (`acolytes` only). */
  additional: number | null
  /** Tracked folder asked for (`folder_access` only). */
  folderPath: string | null
  reason: string
  state: PetitionState
  /** Acolytes granted (an approved `acolytes` petition only). */
  granted: number | null
  createdAt: string
  decidedAt: string | null
}

/** What an `order_all` event records: the order, its one mailbox message per recipient, and the recipients by name. */
export interface CultOrderData {
  orderId: string
  messageIds: string[]
  recipients: string[]
  /** A world run has no single work-folder inbox for the pipeline to read. Keep its accepted order text once. */
  routedBody?: string
}

export interface CultEventView {
  runId: string
  seq: number
  at: string
  memberName: string | null
  kind: CultEventKind
  summary: string
  /** Structured data of the event: an `order_all` event's order; null for every other kind. */
  data: CultOrderData | null
}

export interface CultEventPage {
  events: CultEventView[]
  /** Pass back as `afterSeq`; null when this page reached the end. */
  nextAfterSeq: number | null
}

export interface SpecialistReportView {
  id: number
  runId: string
  memberChatId: string
  /** The roster slot reported on; null for a run worker type's report. */
  slotId: string | null
  /** The run worker type (a Magos-created specialist) reported on; null for a slot's report. */
  runWorkerTypeId: string | null
  text: string
  targetRevision: string | null
  submittedAt: string
}

/** One roster slot's coverage in a run: who holds it now and how many reports it has. */
export interface SlotCoverage {
  slotId: string
  workerType: WorkerType
  label: string
  required: boolean
  liveMemberChatIds: string[]
  reportCount: number
  lastReportAt: string | null
}
