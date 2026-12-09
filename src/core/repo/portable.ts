/**
 * Git-tracked record formats under `.darkmechanicus/`. Every file is parsed as untrusted input
 * (size bound, merge-marker check, JSON, strict schema); builders produce the same validated shapes
 * from local database rows, so the finalizer never writes a record the importer would reject.
 */
import { appliedStandards, encodeStandards, readStandards } from '../services/workStandards'
import { storedDeliveryPolicy } from '../deliveryPolicySchema'
import { z } from 'zod'
import { REASONING_EFFORTS, TICKET_PRIORITIES, TICKET_SIZES } from '../../shared/domain/bundle'
import { KANBAN_EDITABLE_FIELDS } from '../../shared/domain/kanban'
import { TIER_VERDICTS } from '../../shared/domain/retro'
import { ATTEMPT_STATES, OPEN_ATTEMPT_STATES, RUN_STATES } from '../../shared/domain/status'
import { LINEAR_IDENTIFIER_PATTERN } from '../../shared/domain/transfer'
import type { ExperimentEvent } from '../../shared/domain/experiments'
import type { ScorecardSnapshot } from '../../shared/domain/spaceGrades'
import type { SessionRole } from '../../shared/domain/views'
import { contentHash, prettyJson } from '../canonical'
import { CLAIM_TOKEN_MASK, maskWholeClaimTokens } from '../claimTokenMask'
import { type Db, parseJson } from '../db/database'
import { fail } from '../errors'
import { type IdKind, isStableId, STABLE_ID_PATTERN } from '../ids'
import {
  artifactRef,
  attachmentRef,
  capabilityProfile,
  checkResult,
  commentBody,
  commitHash,
  criterion,
  criterionResult,
  definitionOfDoneChecks,
  epicBranch,
  LIMITS,
  planBundle,
  profileName,
  rowCheckEntries,
  ticketKey,
  ticketReference,
  workStatus
} from '../schemas'
import { experimentEventSchema, experimentHash, retroExperimentsSchema } from '../plan/experiments'
import { listAttachmentRefs } from '../services/attachments'
import { metricObservationSchema } from '../space/contract'
import { parseScorecardSnapshot } from '../space/snapshot'
import { ledgerProblem } from '../space/ledger'
import { assertContained, displayPath } from './paths'
import { createdKey, storedMoves } from './kanbanKeys'
// DM-935: learning records
import {
  LEARNING_EVIDENCE_KINDS,
  LEARNING_HISTORY_KINDS,
  LEARNING_INTEGRATION_STATES,
  LEARNING_LIMITS,
  learningIntegrationFailureSchema,
  learningIntegrationManifestSchema,
  type LearningDraft,
  type LearningRecord,
  learningRecordSchema,
  type LearningSourceKind
} from '../../shared/domain/learnings'
import { LEARNING_DISPOSITIONS } from '../../shared/domain/kanban'
import { loadRow as loadLearningRow, toLearningView } from '../services/learnings'
import type { FsAdapter, RepoLayout } from './types'

export const MAX_RECORD_BYTES = 8 * 1024 * 1024
/** A comment file holds at most 20,000 characters of Markdown; anything far larger is not a comment. */
export const MAX_COMMENT_RECORD_BYTES = 256 * 1024
/** An observation file is a few hundred bytes; even 500 evidence references stay far below this. */
export const MAX_OBSERVATION_RECORD_BYTES = 256 * 1024
export const KEY_PREFIX_PATTERN = /^[A-Z][A-Z0-9]{0,11}$/
/**
 * A Git conflict marker at the start of a line. Only `\n` (with an optional `\r`) ends a line: no `m`
 * flag, whose `^`/`$` would also split at U+2028/U+2029, which JSON leaves unescaped in text.
 */
const MERGE_MARKER_PATTERN = /(?:^|\n)(?:<{7} |>{7} |\|{7} |={7}\r?(?:\n|$))/
const MAX_ATTEMPTS = 10_000
const MAX_REPORTS = 5_000
const MAX_CHECKPOINTS = 1_000
const MAX_ROW_CHECKS = 5_000
const MAX_DELIVERY_CHECKS = 5_000
const MAX_EXPERIMENT_EVENTS = 10_000

const idOf = (kind: IdKind) => z.string().refine((value) => isStableId(value, kind), { message: `Expected a ${kind} id` })
const anyStableId = z.string().regex(STABLE_ID_PATTERN)
const isoTime = z.iso.datetime({ offset: true })
const sha256 = z.string().regex(/^sha256:[0-9a-f]{64}$/)
const opaqueHash = z.string().min(1).max(200)
const label = z.string().max(LIMITS.label)
const shortText = z.string().max(LIMITS.shortText)
const markdown = z.string().max(LIMITS.markdown)
const textList = z.array(shortText).max(LIMITS.listItems)
const positiveInt = z.number().int().min(1)
const criterionResults = z.array(criterionResult).max(LIMITS.criteria)

/** A child repository's folder name: one path segment, never `.` or `..`. */
export const repositoryName = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => !/[/\\\0]/.test(name) && name !== '.' && name !== '..', {
    message: 'A repository name is one folder name, without "/", "\\" or NUL, and not "." or ".."'
  })

/**
 * One child repository. `definitionOfDone` is that repository's own checks (absent when it has none): a folder of
 * repositories has no folder-level list, and a sprint's acceptance node reports each touched repository's checks.
 */
const repositoryEntry = z.strictObject({
  name: repositoryName,
  missing: z.literal(true).optional(),
  definitionOfDone: definitionOfDoneChecks.optional(),
  gamedevSkills: z.enum(['on', 'off']).optional()
})
export type RepositoryEntry = z.infer<typeof repositoryEntry>

const repositoryEntries = z
  .array(repositoryEntry)
  .refine((entries) => new Set(entries.map((entry) => entry.name)).size === entries.length, {
    message: 'Repository names must be unique'
  })

/** The epic branch as bound in each repository of a folder of repositories: one entry per repository. */
const repositoryBranches = z
  .array(epicBranch.extend({ repository: repositoryName }))
  .refine((branches) => new Set(branches.map((branch) => branch.repository)).size === branches.length, {
    message: 'Each repository is bound once'
  })

export const projectRecord = z.strictObject({
  format: z.literal('darkmechanicus.project'),
  deliveryStandards: storedDeliveryPolicy.optional(),
  formatVersion: z.literal(1),
  projectId: idOf('project'),
  name: z.string().min(1).max(200),
  keyPrefix: z.string().regex(KEY_PREFIX_PATTERN),
  createdAt: isoTime,
  /**
   * The repository folder this project belongs to, recorded only by a database-only project, whose
   * record sits outside that folder and is keyed by its path. It is a note for a person reading
   * the home directory — and the one way to tell which folder an orphaned project came from after
   * that folder is moved or renamed. Nothing resolves a project through it.
   */
  repoRoot: z.string().min(1).max(4096).optional(),
  // No default: a project record written before the Definition of Done existed must parse and re-serialize unchanged.
  definitionOfDone: definitionOfDoneChecks.optional(),
  // No default: Auto is absence, preserving existing project records and their hashes.
  gamedevSkills: z.enum(['on', 'off']).optional(),
  /**
   * The child repositories of a folder of repositories, in the order they were found. Present (even when every
   * one is missing) only for such a folder; no default, so a single-repository record re-serializes unchanged.
   */
  repositories: repositoryEntries.optional()
})
export type ProjectRecord = z.infer<typeof projectRecord>

export const epicPointerRecord = z.strictObject({
  format: z.literal('darkmechanicus.epic-pointer'),
  formatVersion: z.literal(1),
  epicId: idOf('epic'),
  revisionId: idOf('revision'),
  revisionNumber: positiveInt,
  contentHash: sha256,
  generation: positiveInt,
  updatedAt: isoTime
})
export type EpicPointerRecord = z.infer<typeof epicPointerRecord>

/** The verified Linear transfer that completed an epic: where it went and the Linear identifier of every issue. */
const transferOutcome = z.strictObject({
  target: z.literal('linear'),
  projectUrl: z.string().min(1).max(LIMITS.shortText),
  revisionId: idOf('revision'),
  packetHash: sha256,
  items: z
    .array(
      z.strictObject({
        key: ticketKey,
        identifier: z.string().regex(LINEAR_IDENTIFIER_PATTERN),
        url: z.string().max(LIMITS.shortText).nullable()
      })
    )
    .max(LIMITS.tickets)
})

export const epicOutcome = z.strictObject({
  summary: markdown,
  successCriteria: criterionResults,
  recordedAt: isoTime.nullable().default(null),
  runId: idOf('run').nullable().default(null),
  // No default: an outcome recorded before Linear transfers must parse and re-export byte for byte.
  transfer: transferOutcome.optional()
})

/** `<assessment report>/<experiment>/from:<source project>/to:<target project>` (`CorrectionProvenance.key`). */
const CORRECTION_KEY_PATTERN = /^rp_[0-9a-hjkmnp-tv-z]{26}\/xp_[0-9a-hjkmnp-tv-z]{26}\/from:pj_[0-9a-hjkmnp-tv-z]{26}\/to:pj_[0-9a-hjkmnp-tv-z]{26}$/

/**
 * An epic another project asked of this one (`CorrectionProvenance`): identities and hashes only, no machine path. Its
 * key names the target project, which must be the one its `target` names.
 */
export const correctionProvenance = z
  .strictObject({
    kind: z.literal('cross_repo_correction'),
    key: z.string().regex(CORRECTION_KEY_PATTERN),
    payloadHash: sha256,
    source: z.strictObject({
      projectId: idOf('project'),
      projectName: z.string().min(1).max(200),
      epicId: idOf('epic'),
      runId: idOf('run'),
      sprintId: idOf('sprint'),
      reportId: idOf('report'),
      reportRevision: positiveInt,
      reportHash: sha256,
      experimentId: idOf('experiment'),
      assessment: z.strictObject({ reportId: idOf('report'), assessmentId: idOf('assessment'), snapshotId: idOf('assessment'), policyHash: sha256 })
    }),
    target: z.strictObject({ projectId: idOf('project') }),
    note: shortText
  })
  .refine((value) => value.key === `${value.source.assessment.reportId}/${value.source.experimentId}/from:${value.source.projectId}/to:${value.target.projectId}`, {
    message: 'A correction key names its assessment report, its experiment, its source project and its target project',
    path: ['key']
  })

export const epicStateRecord = z.strictObject({
  format: z.literal('darkmechanicus.epic-state'),
  standards: appliedStandards.optional(),
  formatVersion: z.literal(1),
  epicId: idOf('epic'),
  title: z.string().min(1).max(LIMITS.title),
  status: workStatus,
  branch: epicBranch.nullable(),
  // No default: an epic state written before repositories were bound (or of a single repository) re-serializes unchanged.
  repositoryBranches: repositoryBranches.optional(),
  // An earlier epic of this project, or (no default, so older records re-serialize unchanged) another project's correction.
  provenance: z.union([z.strictObject({ sourceEpicId: anyStableId, note: shortText }), correctionProvenance]).nullable(),
  outcome: epicOutcome.nullable(),
  createdAt: isoTime,
  completedAt: isoTime.nullable(),
  ticketStatuses: z
    .record(idOf('ticket'), workStatus)
    .refine((statuses) => Object.keys(statuses).length <= LIMITS.tickets, {
      message: `At most ${LIMITS.tickets} ticket statuses`
    }),
  generation: positiveInt,
  updatedAt: isoTime
})
export type EpicStateRecord = z.infer<typeof epicStateRecord>

export const snapshotRecord = z
  .strictObject({
    format: z.literal('darkmechanicus.plan-snapshot'),
    formatVersion: z.literal(1),
    epicId: idOf('epic'),
    revisionId: idOf('revision'),
    number: positiveInt,
    baseRevisionId: idOf('revision').nullable(),
    contentHash: sha256,
    createdAt: isoTime,
    savedAt: isoTime,
    bundle: planBundle
  })
  .refine((record) => contentHash(record.bundle) === record.contentHash, {
    message: 'Snapshot contentHash does not match its bundle',
    path: ['contentHash']
  })
export type SnapshotRecord = z.infer<typeof snapshotRecord>

const workerInfo = z.strictObject({
  sessionId: z.string().max(64).nullable().default(null),
  label,
  modelId: label.nullable().default(null),
  hostId: label.nullable().default(null),
  catalogRevision: label.nullable().default(null),
  rationale: shortText.nullable().default(null),
  // No default: run history written before efforts existed must parse and re-export byte for byte.
  effort: z.enum(REASONING_EFFORTS).nullable().optional()
})

const attemptOutputs = z.strictObject({
  summary: markdown,
  artifacts: z.array(artifactRef).max(LIMITS.references).default([]),
  commits: z.array(z.string().max(200)).max(LIMITS.listItems).default([]),
  changedFiles: z.array(shortText).max(5_000).default([]),
  branch: z.string().max(255).nullable().default(null)
})

import { deliveryIntegration, deliveryMerge, sprintDeployment } from '../deliveryEvidenceSchema'

const commitId = z.string().regex(/^[0-9a-f]{7,64}$/)

/** DM-938: what a sprint learning card's submission records under `evidence.learning` (`LearningSubmissionEvidence`). */
const learningSubmissionEvidence = z.strictObject({
  snapshotHash: sha256,
  dispositions: z
    .array(
      z.strictObject({
        kind: z.enum(LEARNING_EVIDENCE_KINDS as [LearningSourceKind, ...LearningSourceKind[]]),
        sourceId: z.string().min(1).max(LEARNING_LIMITS.sourceIdChars),
        disposition: z.enum(LEARNING_DISPOSITIONS),
        reason: shortText
      })
    )
    .max(2_000),
  draftsHash: sha256,
  manifests: z
    .array(
      z.strictObject({
        repo: z.string().min(1).max(255).nullable(),
        base: commitId,
        branch: z.string().min(1).max(255),
        commit: commitId,
        passed: z.boolean(),
        checks: z.array(z.strictObject({ name: shortText, status: z.enum(['passed', 'failed', 'skipped']), detail: markdown })).max(LIMITS.listItems)
      })
    )
    .max(100)
})

const attemptEvidence = z.strictObject({
  standardsRevision: z.number().int().positive().optional(),
  merge: deliveryMerge.optional(),
  checks: z.array(checkResult).max(LIMITS.listItems).default([]),
  criteria: criterionResults.default([]),
  notes: markdown.default(''),
  // No default: evidence written before attachments existed must parse and re-export byte for byte.
  attachments: z.array(attachmentRef).max(LIMITS.attachmentsPerRecord).optional(),
  // No default either: only a sprint learning card's submission carries it.
  learning: learningSubmissionEvidence.optional()
})

const attemptFailure = z.strictObject({
  reason: shortText,
  details: markdown.default(''),
  retryable: z.boolean().default(false)
})

const attemptDecision = z.strictObject({
  standardsRevision: z.number().int().positive().optional(),
  integration: deliveryIntegration.optional(),
  outcome: z.enum(['accepted', 'rejected']),
  notes: markdown.default(''),
  reasons: textList.default([]),
  decidedBy: label.nullable().default(null),
  criteria: criterionResults.optional(),
  // No default: a decision written before acceptance nodes froze their Definition of Done keeps its bytes.
  requiredChecks: textList.optional()
})

/**
 * The server's verdict on the increment an acceptance node named: written with the submission (or the resubmission
 * through `reconcile_attempt`), or named later by `name_sprint_increment` when the standing attempt stored none or
 * stored a failed verdict (a passing one is never replaced). `repo` (no default) names the child repository in a
 * folder of repositories, first as the server writes it.
 */
const sprintIncrementRecord = z.strictObject({
  repo: repositoryName.optional(),
  branch: epicBranch.shape.name,
  commit: commitHash,
  parent: commitHash.nullable(),
  base: z.strictObject({ kind: z.enum(['previous_increment', 'epic_start', 'none']), commit: commitHash.nullable() }),
  passed: z.boolean(),
  reasons: textList,
  checks: z.array(checkResult).max(LIMITS.listItems),
  verifiedAt: isoTime
})

const attemptRecord = z.strictObject({
  id: idOf('attempt'),
  ticketId: idOf('ticket'),
  number: z.number().int().min(0),
  kind: z.enum(['work', 'carry_forward']),
  state: z.enum(ATTEMPT_STATES),
  fencingToken: z.number().int().min(0),
  worker: workerInfo,
  revisionId: idOf('revision'),
  ticketContentHash: opaqueHash,
  outputs: attemptOutputs.nullable(),
  evidence: attemptEvidence.nullable(),
  failure: attemptFailure.nullable(),
  decision: attemptDecision.nullable(),
  // No default: run history written before increments existed must parse and re-export byte for byte.
  increment: sprintIncrementRecord.optional(),
  // A folder of repositories' node: one verdict per touched repository, each with its `repo`. No default either.
  increments: z.array(sprintIncrementRecord.extend({ repo: repositoryName })).max(LIMITS.listItems).optional(),
  createdAt: isoTime,
  updatedAt: isoTime,
  submittedAt: isoTime.nullable(),
  decidedAt: isoTime.nullable(),
  reconciledAt: isoTime.nullable(),
  supersededAt: isoTime.nullable()
})
  .refine((attempt) => attempt.increment === undefined || attempt.increments === undefined, {
    message: 'An attempt names either increment or increments, not both'
  })

/**
 * A sprint report's retro as stored: every list present, every ticket a stable id. `experiments` appears only with at
 * least one experiment (no default, so a retro written before experiments parses and re-exports byte for byte; an
 * empty list, which the server never writes, is refused).
 */
const retroContent = z.strictObject({
  delivered: z
    .array(z.strictObject({ ticket: idOf('ticket'), demo: markdown, evidence: markdown }))
    .max(LIMITS.listItems),
  wentWell: textList,
  wentPoorly: textList,
  actions: textList,
  discoveries: z
    .array(z.strictObject({ title: z.string().min(1).max(LIMITS.title), body: markdown, ticket: idOf('ticket').nullable() }))
    .max(LIMITS.listItems),
  leftovers: z.array(z.strictObject({ ticket: idOf('ticket'), reason: markdown })).max(LIMITS.listItems),
  tierFit: z
    .array(z.strictObject({ ticket: idOf('ticket'), verdict: z.enum(TIER_VERDICTS), note: markdown }))
    .max(LIMITS.listItems),
  experiments: retroExperimentsSchema.optional(),
  // A complete bounded log may exceed ordinary agent prose-list limits; the server owns its rows.
  yoloUsage: z.array(z.string()).optional()
})

const reportContent = z.strictObject({
  deployment: sprintDeployment.optional(),
  epicVerification: markdown.optional(),
  standardsVerification: markdown.optional(),
  summary: markdown,
  accepted: textList.default([]),
  failed: textList.default([]),
  blocked: textList.default([]),
  changes: z
    .strictObject({ files: z.array(shortText).max(5_000), commits: textList })
    .default({ files: [], commits: [] }),
  checks: z.array(checkResult).max(LIMITS.listItems).default([]),
  risks: textList.default([]),
  followUps: z
    .array(z.strictObject({ title: z.string().min(1).max(LIMITS.title), body: markdown.default('') }))
    .max(LIMITS.listItems)
    .default([]),
  exitCriteria: criterionResults.default([]),
  epicOutcome: z.strictObject({ summary: markdown, successCriteria: criterionResults }).nullable().default(null),
  // No default: a report saved before retros existed must parse and re-export byte for byte (a default of null
  // would add the key to it and change the run history's tracked hash). The service reads an absent retro as null.
  retro: retroContent.nullable().optional()
})

/**
 * A report revision's frozen scorecard is its own record (`history/<runId>/scorecards/<reportId>.json`, see
 * `scorecardRecord`); the report names it by id and seal, so the run history stays small however many revisions a
 * sprint has, and an import refuses a report whose named scorecard file is missing or differs.
 */
const reportScorecardRef = z.strictObject({ snapshotId: idOf('assessment'), snapshotHash: opaqueHash })

const reportRecord = z.strictObject({
  id: idOf('report'),
  sprintId: idOf('sprint'),
  reportRevision: positiveInt,
  contentHash: opaqueHash,
  content: reportContent,
  // No default: a report saved before scorecards existed must parse and re-export byte for byte.
  scorecard: reportScorecardRef.optional(),
  submittedBy: label.nullable(),
  createdAt: isoTime
})

/**
 * One immutable file per report revision's scorecard: the snapshot exactly as frozen, checked against its schema, its
 * seal, its own identity and pools, and regraded (every stored result must follow from its stored input under its
 * stored policy). Which run, epic, sprint, report revision and plan revision it belongs to is checked on import
 * against the run history that names it.
 */
export const scorecardRecord = z.custom<ScorecardSnapshot>().superRefine((value, ctx) => {
  try {
    parseScorecardSnapshot(value)
  } catch (error: unknown) {
    ctx.addIssue({ code: 'custom', message: error instanceof Error ? error.message : 'Invalid scorecard snapshot' })
  }
})

const checkpointRecord = z.strictObject({
  id: idOf('checkpoint'),
  sprintId: idOf('sprint'),
  reportId: idOf('report'),
  outcome: z.enum(['advanced', 'completed']),
  policy: z.enum(['human', 'auto']),
  decidedBy: label.nullable(),
  decidedAt: isoTime
})

/** The orchestrator's check of one dependency row of a sprint; `number` orders a run's checks as recorded. */
const rowCheckRecord = z.strictObject({
  id: idOf('rowCheck'),
  number: positiveInt,
  sprintId: idOf('sprint'),
  row: positiveInt,
  commit: commitHash,
  checks: rowCheckEntries,
  recordedBy: label.nullable(),
  createdAt: isoTime
})

/** A check's stored verdict: its named entries, why it failed, and the release and installed versions it saw. */
const deliveryCheckVerdict = z.strictObject({
  checks: z.array(checkResult).max(LIMITS.listItems),
  reasons: textList,
  releaseVersion: label.nullable(),
  installedVersion: label.nullable()
})

/** A person's waiver of a delivery check: why they waived it. */
const deliveryWaiverVerdict = z.strictObject({ reason: shortText })

const deliveryCheckFields = {
  id: idOf('deliveryCheck'),
  number: positiveInt,
  sprintId: idOf('sprint'),
  commit: commitHash.nullable(),
  releaseTag: label.nullable(),
  recordedBy: label.nullable(),
  createdAt: isoTime
}

/** The server's sprint delivery check or a person's waiver of it; `number` orders a run's records as recorded. */
const deliveryCheckRecord = z.discriminatedUnion('kind', [
  z.strictObject({ ...deliveryCheckFields, kind: z.literal('check'), verdict: deliveryCheckVerdict }),
  z.strictObject({ ...deliveryCheckFields, kind: z.literal('waiver'), verdict: deliveryWaiverVerdict })
])

const runHistoryShape = z.strictObject({
  format: z.literal('darkmechanicus.run'),
  formatVersion: z.literal(1),
  runId: idOf('run'),
  epicId: idOf('epic'),
  number: positiveInt,
  revisionId: idOf('revision'),
  state: z.enum(RUN_STATES),
  activeSprintId: idOf('sprint').nullable(),
  host: z.strictObject({ label, type: label, catalogId: anyStableId.nullable().optional() }).nullable(),
  hostCatalogId: idOf('hostCatalog').nullable(),
  skillVersion: z.string().max(50).nullable(),
  ownerMachineId: idOf('machine'),
  pauseReason: shortText.nullable(),
  createdAt: isoTime,
  startedAt: isoTime.nullable(),
  updatedAt: isoTime,
  endedAt: isoTime.nullable(),
  attempts: z.array(attemptRecord).max(MAX_ATTEMPTS),
  reports: z.array(reportRecord).max(MAX_REPORTS),
  checkpoints: z.array(checkpointRecord).max(MAX_CHECKPOINTS),
  // No default: run history written before row checks existed must parse and re-export byte for byte.
  rowChecks: z.array(rowCheckRecord).max(MAX_ROW_CHECKS).optional(),
  // No default: run history written before delivery checks existed must parse and re-export byte for byte.
  deliveryChecks: z.array(deliveryCheckRecord).max(MAX_DELIVERY_CHECKS).optional(),
  // Later statuses and results of the reports' experiments, never inside a report. Left out when the run has none,
  // so run history written before experiments keeps its bytes.
  experimentEvents: z.array(experimentEventSchema).max(MAX_EXPERIMENT_EVENTS).optional()
})
type RunHistoryShape = z.infer<typeof runHistoryShape>

function firstDuplicate(values: string[]): string | undefined {
  const seen = new Set<string>()
  return values.find((value) => {
    if (seen.has(value)) {
      return true
    }
    seen.add(value)
    return false
  })
}

/** Row invariants the database enforces with unique indexes, checked before anything is applied. */
const RUN_UNIQUENESS: { what: string; path: string; keys: (record: RunHistoryShape) => string[] }[] = [
  { what: 'attempt id', path: 'attempts', keys: (record) => record.attempts.map((item) => item.id) },
  {
    what: 'attempt number for a ticket',
    path: 'attempts',
    keys: (record) => record.attempts.map((item) => `${item.ticketId}#${item.number}`)
  },
  {
    what: 'open attempt for a ticket',
    path: 'attempts',
    keys: (record) =>
      record.attempts.filter((item) => OPEN_ATTEMPT_STATES.includes(item.state)).map((item) => item.ticketId)
  },
  { what: 'report id', path: 'reports', keys: (record) => record.reports.map((item) => item.id) },
  {
    what: 'report revision for a sprint',
    path: 'reports',
    keys: (record) => record.reports.map((item) => `${item.sprintId}#${item.reportRevision}`)
  },
  { what: 'checkpoint id', path: 'checkpoints', keys: (record) => record.checkpoints.map((item) => item.id) },
  { what: 'row check id', path: 'rowChecks', keys: (record) => (record.rowChecks ?? []).map((item) => item.id) },
  { what: 'row check number', path: 'rowChecks', keys: (record) => (record.rowChecks ?? []).map((item) => String(item.number)) },
  {
    what: 'delivery check id',
    path: 'deliveryChecks',
    keys: (record) => (record.deliveryChecks ?? []).map((item) => item.id)
  },
  {
    what: 'delivery check number',
    path: 'deliveryChecks',
    keys: (record) => (record.deliveryChecks ?? []).map((item) => String(item.number))
  },
  { what: 'experiment event id', path: 'experimentEvents', keys: (record) => (record.experimentEvents ?? []).map((item) => item.id) },
  {
    what: 'experiment event number',
    path: 'experimentEvents',
    keys: (record) => (record.experimentEvents ?? []).map((item) => `${item.experimentId}#${item.number}`)
  }
]

const SESSION_ROLES = ['desktop', 'planner', 'orchestrator', 'worker', 'reviewer'] as const satisfies readonly SessionRole[]

/**
 * One immutable file per comment (`epics/<epicId>/comments/<commentId>.json`), so concurrent writers
 * on different machines never edit the same file and merges stay trivial.
 */
export const commentRecord = z.strictObject({
  format: z.literal('darkmechanicus.comment'),
  formatVersion: z.literal(1),
  id: idOf('comment'),
  epicId: idOf('epic'),
  // Plan bundles accept any stable id for a ticket, so a comment's ticket reference does too.
  ticketId: anyStableId.nullable(),
  body: commentBody,
  author: z.strictObject({ role: z.enum(SESSION_ROLES), label }),
  createdAt: isoTime,
  /** The images the comment carries, by metadata; the files sit in the epic's `attachments/` folder. Omitted when none. */
  attachments: z.array(attachmentRef).max(LIMITS.attachmentsPerRecord).optional()
})
export type CommentRecord = z.infer<typeof commentRecord>

/**
 * A named capability profile. The local save revision is not tracked: it is each database's own
 * optimistic-concurrency counter, and imports bump it.
 */
export const profileRecord = z.strictObject({
  format: z.literal('darkmechanicus.profile'),
  formatVersion: z.literal(1),
  name: profileName,
  description: z.string().max(LIMITS.profileDescription),
  capability: capabilityProfile,
  createdAt: isoTime,
  updatedAt: isoTime
})
export type ProfileRecord = z.infer<typeof profileRecord>

/** Who made a card transition. A reader's board read can expire a lapsed lease, so every role is one. */
const KANBAN_ACTOR_ROLES = [...SESSION_ROLES, 'reader'] as const satisfies readonly SessionRole[]
const kanbanActor = z.strictObject({ role: z.enum(KANBAN_ACTOR_ROLES), label })

/**
 * Who staged an image and when, kept as `attachments/<attachmentId>.json` beside the image file (named by id, because
 * two ids can share bytes). The image's own record names its metadata only; this is what import restores `createdBy` from.
 */
export const attachmentSidecar = z.strictObject({
  id: idOf('attachment'),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdBy: z.strictObject({ role: z.enum(KANBAN_ACTOR_ROLES), label }),
  createdAt: isoTime
})

/**
 * A Kanban card's definition (`kanban/<cardId>/card.json`): what an edit can change, the key it was created with and its
 * author. Only a create or an edit rewrites it, at the next `generation`; where the card is (lane, attempts, summary)
 * and the key it holds now (after any `rekeyed` events, `kanbanKeys.ts`) are rebuilt from its events. The local edit
 * revision is not tracked: the events carry it.
 */
export const kanbanCardRecord = z.strictObject({
  format: z.literal('darkmechanicus.kanban-card'),
  standards: appliedStandards.optional(),
  formatVersion: z.literal(1),
  id: idOf('kanbanCard'),
  key: ticketKey,
  title: z.string().min(1).max(LIMITS.title),
  body: markdown,
  acceptanceCriteria: z.array(criterion).max(LIMITS.criteria),
  expectedArtifacts: z.array(label).max(LIMITS.references),
  references: z.array(ticketReference).max(LIMITS.references),
  priority: z.enum(TICKET_PRIORITIES),
  size: z.enum(TICKET_SIZES).nullable(),
  /** The reference images the card carries, by metadata; the files sit in the card's `attachments/` folder. Omitted when none. */
  attachments: z.array(attachmentRef).max(LIMITS.attachmentsPerRecord).optional(),
  createdBy: kanbanActor,
  createdAt: isoTime,
  updatedAt: isoTime,
  generation: positiveInt
})
export type KanbanCardRecord = z.infer<typeof kanbanCardRecord>

const kanbanEventBase = {
  format: z.literal('darkmechanicus.kanban-event'),
  formatVersion: z.literal(1),
  id: idOf('kanbanEvent'),
  cardId: idOf('kanbanCard'),
  actor: kanbanActor,
  createdAt: isoTime
}

/** A transition of the card itself, which names no attempt. */
function cardEvent<K extends string, P extends z.ZodType>(kind: K, payload: P) {
  return z.strictObject({ ...kanbanEventBase, kind: z.literal(kind), attemptId: z.null(), payload })
}

/** A transition of one attempt, whose payload carries the attempt's number. */
function attemptEvent<K extends string, P extends z.ZodRawShape>(kind: K, payload: P) {
  return z.strictObject({
    ...kanbanEventBase,
    kind: z.literal(kind),
    attemptId: idOf('kanbanAttempt'),
    payload: z.strictObject({ number: positiveInt, ...payload })
  })
}

const kanbanDoneSummary = z.strictObject({
  outcome: z.string().max(280),
  commits: z.array(z.string().max(200)).max(LIMITS.listItems),
  completedAt: isoTime,
  approvedBy: label
})

/**
 * One immutable file per card transition (`kanban/<cardId>/events/<eventId>.json`), so machines never edit the same
 * file. The payload is strict per kind and carries what an import needs to rebuild the card: the claim's machine and
 * lease, the outputs and evidence, the failure reason, the kick-back comment and the Done summary; never a claim secret.
 */
export const kanbanEventRecord = z.discriminatedUnion('kind', [
  cardEvent('created', z.strictObject({ revision: positiveInt })),
  cardEvent('updated', z.strictObject({ revision: positiveInt, fields: z.array(z.enum(KANBAN_EDITABLE_FIELDS)).max(KANBAN_EDITABLE_FIELDS.length) })),
  cardEvent('played', z.strictObject({})),
  /** A key collision moved the card from one key to another (`kanbanKeys.ts`). */
  cardEvent('rekeyed', z.strictObject({ from: ticketKey, to: ticketKey })),
  cardEvent('migration_restarted', z.strictObject({ reason: shortText })),
  cardEvent(
    'message',
    z.strictObject({
      body: commentBody,
      attachments: z.array(attachmentRef).max(LIMITS.attachmentsPerRecord)
    })
  ),
  attemptEvent('claimed', { machineId: idOf('machine'), leaseExpiresAt: isoTime, learningKey: ticketKey.optional() }),
  attemptEvent('running', {}),
  attemptEvent('submitted', { outputs: attemptOutputs, evidence: attemptEvidence }),
  attemptEvent('failed', { reason: shortText }),
  attemptEvent('lease_expired', { leaseExpiresAt: isoTime }),
  attemptEvent('approved', { summary: kanbanDoneSummary }),
  attemptEvent('kicked_back', { comment: commentBody })
])
export type KanbanEventRecord = z.infer<typeof kanbanEventRecord>

/**
 * One immutable file per metric observation: `epics/<epicId>/observations/<observationId>.json`, or
 * `observations/<observationId>.json` for a project-level one. It holds the SPACE contract observation exactly as the
 * ledger stored it, server `recordedAt` included. The ledger's storage rules apply to it too, so a file carrying a
 * claim or grant token, a credential, a machine-local path or chat text is rejected, and a newer format is refused.
 */
export const metricObservationRecord = z
  .strictObject({
    format: z.literal('darkmechanicus.metric-observation'),
    formatVersion: z.literal(1),
    observation: metricObservationSchema
  })
  .superRefine((record, ctx) => {
    const problem = ledgerProblem(record.observation)
    if (problem !== null) {
      ctx.addIssue({ code: 'custom', path: ['observation', ...problem.path.split('.')], message: problem.message })
    }
  })
type MetricObservationRecord = z.infer<typeof metricObservationRecord>

type HistoryReport = RunHistoryShape['reports'][number]

/** An experiment id belongs to one sprint and keeps its source assessment across the run's report revisions. */
function restatementProblems(reports: HistoryReport[]): string[] {
  const problems: string[] = []
  const defined = new Map<string, { sprintId: string; source: string }>()
  for (const report of reports) {
    for (const experiment of report.content.retro?.experiments ?? []) {
      const source = `${experiment.source.reportId}#${experiment.source.assessmentId}`
      const first = defined.get(experiment.id)
      if (first !== undefined && (first.sprintId !== report.sprintId || first.source !== source)) {
        problems.push(`Experiment ${experiment.id} is restated with another sprint or source`)
      }
      defined.set(experiment.id, first ?? { sprintId: report.sprintId, source })
    }
  }
  return problems
}

/**
 * What is wrong with one event, or null: it must belong to this run and name a report of the run whose retro holds the
 * very experiment definition it cites (by content hash), and a result must be in that experiment's baseline unit. The
 * importer also checks every event it already stores against an incoming run history with this.
 */
export function eventProblem(event: ExperimentEvent, runId: string, reports: ReadonlyMap<string, HistoryReport>): string | null {
  if (event.runId !== runId) return `belongs to run ${event.runId}`
  const experiment = reports.get(event.source.reportId)?.content.retro?.experiments?.find((item) => item.id === event.experimentId)
  if (experiment === undefined) return `names experiment ${event.experimentId}, which report ${event.source.reportId} of this run does not hold`
  if (experimentHash(experiment) !== event.source.experimentHash) {
    return `cites another definition of experiment ${event.experimentId} than report ${event.source.reportId} holds`
  }
  return event.kind === 'result' && event.result.unit !== experiment.baseline.unit
    ? `reports a result in ${event.result.unit}, not the baseline's ${experiment.baseline.unit}`
    : null
}

/** Each experiment's events are numbered 1, 2, … n with none missing: dropping one from the middle is refused. */
function sequenceProblems(events: ExperimentEvent[]): string[] {
  const numbers = new Map<string, number[]>()
  for (const event of events) numbers.set(event.experimentId, [...(numbers.get(event.experimentId) ?? []), event.number])
  return [...numbers].flatMap(([experimentId, list]) =>
    [...list].sort((a, b) => a - b).every((number, index) => number === index + 1) ? [] : [`Experiment ${experimentId}'s events are not numbered 1 to ${list.length}`]
  )
}

/**
 * What the run's experiments and their events must agree on (see `restatementProblems`, `eventProblem` and
 * `sequenceProblems`). A hand-edited event therefore can never attach to an experiment the reports do not hold.
 */
function experimentProblems(record: RunHistoryShape): { message: string; path: string }[] {
  const reports = new Map(record.reports.map((report) => [report.id, report]))
  const events = record.experimentEvents ?? []
  const eventProblems = events.flatMap((event) => {
    const problem = eventProblem(event, record.runId, reports)
    return problem === null ? [] : [`Experiment event ${event.id} ${problem}`]
  })
  return [
    ...restatementProblems(record.reports).map((message) => ({ message, path: 'reports' })),
    ...[...eventProblems, ...sequenceProblems(events)].map((message) => ({ message, path: 'experimentEvents' }))
  ]
}

export const runHistoryRecord = runHistoryShape.superRefine((record, ctx) => {
  for (const rule of RUN_UNIQUENESS) {
    const duplicate = firstDuplicate(rule.keys(record))
    if (duplicate !== undefined) {
      ctx.addIssue({ code: 'custom', message: `Duplicate ${rule.what}: ${duplicate}`, path: [rule.path] })
    }
  }
  for (const problem of experimentProblems(record)) {
    ctx.addIssue({ code: 'custom', message: problem.message, path: [problem.path] })
  }
})
export type RunHistoryRecord = z.infer<typeof runHistoryRecord>

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0]
  const where = issue !== undefined && issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)'
  return `${where}: ${issue?.message ?? 'invalid'}`
}

function reject(path: string, reason: string): never {
  return fail('import_rejected', `${path} ${reason}.`, { path })
}

/**
 * Parses untrusted record text. Rejects (`import_rejected`, naming `path`) oversized text,
 * unresolved merge markers, invalid JSON, and schema violations (naming the first issue).
 */
export function parseRecord<T>(schema: z.ZodType<T>, text: string, path: string): T {
  if (Buffer.byteLength(text, 'utf8') > MAX_RECORD_BYTES) {
    reject(path, 'is larger than the 8 MiB record limit')
  }
  if (MERGE_MARKER_PATTERN.test(text)) {
    reject(path, 'contains unresolved merge conflict markers')
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    reject(path, 'is not valid JSON')
  }
  const result = schema.safeParse(value)
  if (!result.success) {
    reject(path, `is not a valid record: ${describeIssue(result.error)}`)
  }
  return result.data
}

interface RecordEnv {
  layout: RepoLayout
  fs: FsAdapter
}

/**
 * Reads an owned record file as untrusted text after the containment check. Returns null when the
 * file is missing; rejects empty (including FIFOs and devices) and oversized files unread.
 */
export function readOwnedText(env: RecordEnv, path: string): string | null {
  assertContained(env.layout, env.fs, path)
  const size = env.fs.fileSize(path)
  if (size < 0) {
    return null
  }
  const shown = displayPath(env.layout, path)
  if (size === 0) {
    reject(shown, 'is empty')
  }
  if (size > MAX_RECORD_BYTES) {
    reject(shown, 'is larger than the 8 MiB record limit')
  }
  return env.fs.readFile(path)
}

export function readOwnedRecord<T>(env: RecordEnv, schema: z.ZodType<T>, path: string): T | null {
  const text = readOwnedText(env, path)
  return text === null ? null : parseRecord(schema, text, displayPath(env.layout, path))
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n')
}

/** Change-detection hash of an epic's tracked pointer + state texts (CRLF-insensitive for checkouts with autocrlf). */
export function trackedEpicHash(pointerText: string, stateText: string): string {
  return contentHash([normalizeNewlines(pointerText), normalizeNewlines(stateText)])
}

/** Change-detection hash of a run history file's text. */
export function trackedRunHash(text: string): string {
  return contentHash([normalizeNewlines(text)])
}

/** Change-detection hash of one comment file's text. */
export function trackedCommentHash(text: string): string {
  return contentHash(['comment', normalizeNewlines(text)])
}

/** Change-detection hash of a profile record's text (CRLF-insensitive, like the others). */
export function trackedProfileHash(text: string): string {
  return contentHash([normalizeNewlines(text)])
}

/** Change-detection hash of a Kanban card record's text. */
export function trackedKanbanCardHash(text: string): string {
  return contentHash(['kanban-card', normalizeNewlines(text)])
}

/** Change-detection hash of one Kanban event file's text. */
export function trackedKanbanEventHash(text: string): string {
  return contentHash(['kanban-event', normalizeNewlines(text)])
}

/** Change-detection hash of one metric observation file's text. */
export function trackedObservationHash(text: string): string {
  return contentHash(['metric-observation', normalizeNewlines(text)])
}

function exportable<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    fail('internal', `Cannot export ${what}: ${describeIssue(result.error)}`)
  }
  return result.data
}

interface RevisionRow {
  id: string
  epic_id: string
  number: number
  base_revision_id: string | null
  content_hash: string
  bundle_json: string
  created_at: string
  saved_at: string | null
}

export function buildSnapshotRecord(db: Db, revisionId: string): SnapshotRecord {
  const row = db.get<RevisionRow>('SELECT * FROM plan_revisions WHERE id = ?', revisionId)
  if (row === undefined) {
    fail('not_found', `Revision ${revisionId} does not exist.`)
  }
  const record = {
    format: 'darkmechanicus.plan-snapshot',
    formatVersion: 1,
    epicId: row.epic_id,
    revisionId: row.id,
    number: row.number,
    baseRevisionId: row.base_revision_id,
    contentHash: row.content_hash,
    createdAt: row.created_at,
    // A pending revision is dated by its Save request, so a retried flush writes identical bytes.
    savedAt: row.saved_at ?? row.created_at,
    bundle: parseJson<unknown>(row.bundle_json, null)
  }
  return exportable(snapshotRecord, record, `snapshot ${revisionId}`)
}

interface EpicRow {
  standards_json: string | null
  id: string
  title: string
  status: string
  branch_json: string | null
  repository_branches_json: string | null
  provenance_json: string | null
  outcome_json: string | null
  created_at: string
  completed_at: string | null
}

/**
 * What completing a save changes in its epic's state record, worked out before it runs: the epic's title, the tickets
 * it adds (in `backlog`), and the standards it pins (undefined: unchanged). The finalizer stages a save's state from it.
 */
export interface SavedRevisionPreview {
  title: string
  ticketIds: readonly string[]
  standardsJson?: string
}

export function buildEpicStateRecord(
  db: Db,
  epicId: string,
  meta: { generation: number; updatedAt: string },
  preview?: SavedRevisionPreview
): EpicStateRecord {
  const row = db.get<EpicRow>('SELECT * FROM epics WHERE id = ?', epicId)
  if (row === undefined) {
    fail('not_found', `Epic ${epicId} does not exist.`)
  }
  const epic = preview === undefined ? row : { ...row, title: preview.title, standards_json: preview.standardsJson ?? row.standards_json }
  const statuses = db.all<{ ticket_id: string; status: string }>(
    'SELECT ticket_id, status FROM ticket_status WHERE epic_id = ? ORDER BY ticket_id',
    epicId
  )
  const added = (preview?.ticketIds ?? []).map((ticketId) => ({ ticket_id: ticketId, status: 'backlog' }))
  // A ticket that already has a status keeps it, as the save's INSERT OR IGNORE does.
  const ticketStatuses = Object.fromEntries([...added, ...statuses].map((status) => [status.ticket_id, status.status]))
  const record = {
    format: 'darkmechanicus.epic-state',
    ...(epic.standards_json ? { standards: encodeStandards(readStandards(epic.standards_json)) } : {}),
    formatVersion: 1,
    epicId: epic.id,
    title: epic.title,
    status: epic.status,
    branch: parseJson<unknown>(epic.branch_json, null),
    ...(epic.repository_branches_json === null
      ? {}
      : { repositoryBranches: parseJson<unknown>(epic.repository_branches_json, null) }),
    provenance: parseJson<unknown>(epic.provenance_json, null),
    outcome: parseJson<unknown>(epic.outcome_json, null),
    createdAt: epic.created_at,
    completedAt: epic.completed_at,
    ticketStatuses,
    generation: meta.generation,
    updatedAt: meta.updatedAt
  }
  return exportable(epicStateRecord, record, `epic state ${epicId}`)
}

/** The pointer to `snapshot`, written last so it only ever names a complete, verified snapshot. */
export function buildEpicPointerRecord(
  snapshot: SnapshotRecord,
  meta: { generation: number; updatedAt: string }
): EpicPointerRecord {
  const record = {
    format: 'darkmechanicus.epic-pointer',
    formatVersion: 1,
    epicId: snapshot.epicId,
    revisionId: snapshot.revisionId,
    revisionNumber: snapshot.number,
    contentHash: snapshot.contentHash,
    generation: meta.generation,
    updatedAt: meta.updatedAt
  }
  return exportable(epicPointerRecord, record, `pointer for ${snapshot.epicId}`)
}

interface RunRow {
  id: string
  epic_id: string
  number: number
  revision_id: string
  state: string
  active_sprint_id: string | null
  host_json: string | null
  host_catalog_id: string | null
  skill_version: string | null
  owner_machine_id: string
  pause_reason: string | null
  created_at: string
  started_at: string | null
  updated_at: string
  ended_at: string | null
}

interface AttemptRow {
  id: string
  ticket_id: string
  number: number
  kind: string
  state: string
  fencing_token: number
  worker_json: string
  revision_id: string
  ticket_content_hash: string
  outputs_json: string | null
  evidence_json: string | null
  failure_json: string | null
  decision_json: string | null
  increment_json: string | null
  created_at: string
  updated_at: string
  submitted_at: string | null
  decided_at: string | null
  reconciled_at: string | null
  superseded_at: string | null
}

interface ReportRow {
  id: string
  sprint_id: string
  report_revision: number
  content_json: string
  content_hash: string
  /** The frozen scorecard's id and seal, read from its stored JSON; null for a report from before scorecards. */
  scorecard_id: string | null
  scorecard_hash: string | null
  submitted_by: string | null
  created_at: string
}

interface CheckpointRow {
  id: string
  sprint_id: string
  report_id: string
  outcome: string
  policy: string
  decided_by: string | null
  decided_at: string
}

interface RowCheckRow {
  id: string
  number: number
  sprint_id: string
  row_no: number
  commit_ref: string
  checks_json: string
  recorded_by: string | null
  created_at: string
}

interface DeliveryCheckRow {
  id: string
  number: number
  sprint_id: string
  kind: string
  commit_ref: string | null
  release_tag: string | null
  verdict_json: string
  recorded_by: string | null
  created_at: string
}

function runFields(run: RunRow): Record<string, unknown> {
  return {
    format: 'darkmechanicus.run',
    formatVersion: 1,
    runId: run.id,
    epicId: run.epic_id,
    number: run.number,
    revisionId: run.revision_id,
    state: run.state,
    activeSprintId: run.active_sprint_id,
    host: parseJson<unknown>(run.host_json, null),
    hostCatalogId: run.host_catalog_id,
    skillVersion: run.skill_version,
    ownerMachineId: run.owner_machine_id,
    pauseReason: run.pause_reason,
    createdAt: run.created_at,
    startedAt: run.started_at,
    updatedAt: run.updated_at,
    endedAt: run.ended_at
  }
}

/** The record field for an attempt's stored verdict: `increments` for a folder of repositories' array, else `increment`. */
function incrementFields(stored: unknown): Record<string, unknown> {
  if (stored === null) {
    return {}
  }
  return Array.isArray(stored) ? { increments: stored } : { increment: stored }
}

/** Claim secrets, leases, and heartbeats are machine-local and never leave the database. */
function attemptEntry(row: AttemptRow): Record<string, unknown> {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    number: row.number,
    kind: row.kind,
    state: row.state,
    fencingToken: row.fencing_token,
    // Session ids are machine-local; the worker's label/model identity is history.
    worker: { ...parseJson<Record<string, unknown>>(row.worker_json, {}), sessionId: null },
    revisionId: row.revision_id,
    ticketContentHash: row.ticket_content_hash,
    outputs: parseJson<unknown>(row.outputs_json, null),
    evidence: parseJson<unknown>(row.evidence_json, null),
    failure: parseJson<unknown>(row.failure_json, null),
    decision: parseJson<unknown>(row.decision_json, null),
    // Left out when the attempt named no increment, so a record without one keeps its bytes. A folder of
    // repositories' node stored an array of verdicts, which goes under `increments`.
    ...incrementFields(parseJson<unknown>(row.increment_json, null)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    decidedAt: row.decided_at,
    reconciledAt: row.reconciled_at,
    supersededAt: row.superseded_at
  }
}

/** The scorecard reference is left out when the report has none, so a report from before scorecards keeps its bytes. */
function reportEntry(row: ReportRow): Record<string, unknown> {
  return {
    id: row.id,
    sprintId: row.sprint_id,
    reportRevision: row.report_revision,
    contentHash: row.content_hash,
    content: parseJson<unknown>(row.content_json, null),
    ...(row.scorecard_id === null || row.scorecard_hash === null ? {} : { scorecard: { snapshotId: row.scorecard_id, snapshotHash: row.scorecard_hash } }),
    submittedBy: row.submitted_by,
    createdAt: row.created_at
  }
}

/** Approval grants are local authority: the checkpoint record keeps the decision, not the grant. */
function checkpointEntry(row: CheckpointRow): Record<string, unknown> {
  return {
    id: row.id,
    sprintId: row.sprint_id,
    reportId: row.report_id,
    outcome: row.outcome,
    policy: row.policy,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at
  }
}

/** Row checks in the order they were recorded; the record leaves the key out when a run has none. */
function rowCheckEntry(row: RowCheckRow): Record<string, unknown> {
  return {
    id: row.id,
    number: row.number,
    sprintId: row.sprint_id,
    row: row.row_no,
    commit: row.commit_ref,
    checks: parseJson<unknown>(row.checks_json, null),
    recordedBy: row.recorded_by,
    createdAt: row.created_at
  }
}

/** Delivery checks and waivers in the order they were recorded; the record leaves the key out when a run has none. */
function deliveryCheckEntry(row: DeliveryCheckRow): Record<string, unknown> {
  return {
    id: row.id,
    number: row.number,
    sprintId: row.sprint_id,
    kind: row.kind,
    commit: row.commit_ref,
    releaseTag: row.release_tag,
    verdict: parseJson<unknown>(row.verdict_json, null),
    recordedBy: row.recorded_by,
    createdAt: row.created_at
  }
}

export function buildRunHistoryRecord(db: Db, runId: string): RunHistoryRecord {
  const run = db.get<RunRow>('SELECT * FROM runs WHERE id = ?', runId)
  if (run === undefined) {
    fail('not_found', `Run ${runId} does not exist.`)
  }
  const rowChecks = db.all<RowCheckRow>('SELECT * FROM row_checks WHERE run_id = ? ORDER BY number', runId).map(rowCheckEntry)
  const deliveryChecks = db
    .all<DeliveryCheckRow>('SELECT * FROM delivery_checks WHERE run_id = ? ORDER BY number', runId)
    .map(deliveryCheckEntry)
  const experimentEvents = db
    .all<{ event_json: string }>('SELECT event_json FROM experiment_events WHERE run_id = ? ORDER BY experiment_id, number', runId)
    .map((row) => parseJson<unknown>(row.event_json, null))
  const reports = db.all<ReportRow>(
    `SELECT id, sprint_id, report_revision, content_json, content_hash, submitted_by, created_at,
       json_extract(scorecard_json, '$.snapshotId') AS scorecard_id, json_extract(scorecard_json, '$.snapshotHash') AS scorecard_hash
     FROM sprint_reports WHERE run_id = ? ORDER BY id`,
    runId
  )
  const record = {
    ...runFields(run),
    attempts: db.all<AttemptRow>('SELECT * FROM attempts WHERE run_id = ? ORDER BY id', runId).map(attemptEntry),
    reports: reports.map(reportEntry),
    checkpoints: db.all<CheckpointRow>('SELECT * FROM checkpoints WHERE run_id = ? ORDER BY id', runId).map(checkpointEntry),
    ...(rowChecks.length > 0 ? { rowChecks } : {}),
    ...(deliveryChecks.length > 0 ? { deliveryChecks } : {}),
    ...(experimentEvents.length > 0 ? { experimentEvents } : {})
  }
  const exported = exportable(runHistoryRecord, record, `run history ${runId}`)
  // A report's content is exported exactly as stored, which is as it was written: validating it fills the defaults a
  // report written by an earlier build left out, and its content hash binds the content without them.
  const written = new Map(reports.map((row) => [row.id, parseJson<unknown>(row.content_json, null) as ReportContent]))
  return { ...exported, reports: exported.reports.map((report) => ({ ...report, content: written.get(report.id) ?? report.content })) }
}

type ReportContent = RunHistoryRecord['reports'][number]['content']

/**
 * A stored report's content with every default filled in, for readers. The database keeps a report's content as it was
 * written (its content hash binds that form; an imported report written by an earlier build may lack later keys, at the
 * top or nested, such as `followUps` or a follow-up's `body`); reading fills them as the record schema does.
 */
export function filledReportContent(stored: unknown): ReportContent {
  return reportContent.parse(stored)
}

/**
 * The record text of each frozen scorecard of a run's reports, by report id: the stored snapshot (canonical JSON)
 * written with sorted keys, so every machine writes the same bytes. Reports from before scorecards have none.
 */
export function scorecardRecordTexts(db: Db, runId: string): { reportId: string; text: string }[] {
  return db
    .all<{ id: string; scorecard_json: string }>('SELECT id, scorecard_json FROM sprint_reports WHERE run_id = ? AND scorecard_json IS NOT NULL ORDER BY id', runId)
    .map((row) => ({ reportId: row.id, text: prettyJson(JSON.parse(row.scorecard_json)) }))
}

interface CommentRow {
  id: string
  epic_id: string
  ticket_id: string | null
  body: string
  author_role: string
  author_label: string
  created_at: string
}

/** A comment row in its record shape, not validated (the importer compares tracked files with it); null when absent. */
export function readCommentRecord(db: Db, commentId: string): Record<string, unknown> | null {
  const row = db.get<CommentRow>('SELECT * FROM comments WHERE id = ?', commentId)
  if (row === undefined) {
    return null
  }
  const attachments = listAttachmentRefs(db, { kind: 'comment', id: row.id })
  return {
    format: 'darkmechanicus.comment',
    formatVersion: 1,
    id: row.id,
    epicId: row.epic_id,
    ticketId: row.ticket_id,
    body: row.body,
    author: { role: row.author_role, label: row.author_label },
    createdAt: row.created_at,
    ...(attachments.length > 0 ? { attachments } : {})
  }
}

export function buildCommentRecord(db: Db, commentId: string): CommentRecord {
  const record = readCommentRecord(db, commentId) ?? fail('not_found', `Comment ${commentId} does not exist.`)
  return exportable(commentRecord, record, `comment ${commentId}`)
}

interface ProfileRow {
  name: string
  description: string
  capability_json: string
  created_at: string
  updated_at: string
}

export function buildProfileRecord(db: Db, name: string): ProfileRecord {
  const row = db.get<ProfileRow>('SELECT * FROM profiles WHERE name = ?', name)
  if (row === undefined) {
    fail('not_found', `Profile ${name} does not exist.`)
  }
  const record = {
    format: 'darkmechanicus.profile',
    formatVersion: 1,
    name: row.name,
    description: row.description,
    capability: parseJson<unknown>(row.capability_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
  return exportable(profileRecord, record, `profile ${name}`)
}

interface KanbanCardRow {
  standards_json: string | null
  id: string
  key: string
  title: string
  body: string
  acceptance_criteria_json: string
  expected_artifacts_json: string
  references_json: string
  priority: string
  size: string | null
  created_by_role: string
  created_by_label: string
  created_at: string
}

/**
 * A card's definition as a record; `updatedAt` is when the definition last changed (its latest create or edit event),
 * and `key` the key it was created with, which its `rekeyed` events move from.
 */
export function buildKanbanCardRecord(db: Db, cardId: string, meta: { generation: number }): KanbanCardRecord {
  const row = db.get<KanbanCardRow>('SELECT * FROM kanban_cards WHERE id = ?', cardId) ?? fail('not_found', `Kanban card ${cardId} does not exist.`)
  const edited = db.get<{ at: string | null }>(
    "SELECT MAX(created_at) AS at FROM kanban_events WHERE card_id = ? AND kind IN ('created', 'updated')",
    cardId
  )
  const attachments = listAttachmentRefs(db, { kind: 'kanban_card', id: cardId })
  const record = {
    format: 'darkmechanicus.kanban-card',
    ...(row.standards_json ? { standards: encodeStandards(readStandards(row.standards_json)) } : {}),
    formatVersion: 1,
    id: row.id,
    key: createdKey(row.key, storedMoves(db, cardId)),
    title: row.title,
    body: row.body,
    acceptanceCriteria: parseJson<unknown>(row.acceptance_criteria_json, []),
    expectedArtifacts: parseJson<unknown>(row.expected_artifacts_json, []),
    references: parseJson<unknown>(row.references_json, []),
    priority: row.priority,
    size: row.size,
    ...(attachments.length > 0 ? { attachments } : {}),
    createdBy: { role: row.created_by_role, label: row.created_by_label },
    createdAt: row.created_at,
    updatedAt: edited?.at ?? row.created_at,
    generation: meta.generation
  }
  return exportable(kanbanCardRecord, record, `Kanban card ${cardId}`)
}

interface KanbanEventRow {
  id: string
  card_id: string
  kind: string
  attempt_id: string | null
  actor_role: string
  actor_label: string
  payload_json: string
  created_at: string
}

/**
 * A copy of `value` with every claim secret of `secrets`, and any whole claim token, masked in its strings. The
 * services mask reports already; this keeps a secret that reached a payload some other way out of the record file.
 */
function withoutClaimSecrets(value: unknown, secrets: string[]): unknown {
  return JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
    typeof item === 'string'
      ? maskWholeClaimTokens(secrets.reduce((text, secret) => text.split(secret).join(CLAIM_TOKEN_MASK), item))
      : item
  )
}

/** A Kanban event row in its record shape, not validated (the importer compares tracked files with it); null when absent. */
export function readKanbanEventRecord(db: Db, eventId: string): Record<string, unknown> | null {
  const row = db.get<KanbanEventRow>('SELECT * FROM kanban_events WHERE id = ?', eventId)
  if (row === undefined) {
    return null
  }
  const secrets = db
    .all<{ claim_secret: string }>('SELECT claim_secret FROM kanban_attempts WHERE card_id = ?', row.card_id)
    .map((attempt) => attempt.claim_secret)
    .filter((secret) => secret !== '')
  return {
    format: 'darkmechanicus.kanban-event',
    formatVersion: 1,
    id: row.id,
    cardId: row.card_id,
    kind: row.kind,
    attemptId: row.attempt_id,
    actor: { role: row.actor_role, label: row.actor_label },
    payload: withoutClaimSecrets(parseJson<unknown>(row.payload_json, null), secrets),
    createdAt: row.created_at
  }
}

export function buildKanbanEventRecord(db: Db, eventId: string): KanbanEventRecord {
  const record = readKanbanEventRecord(db, eventId) ?? fail('not_found', `Kanban event ${eventId} does not exist.`)
  return exportable(kanbanEventRecord, record, `Kanban event ${eventId}`)
}

/** An observation row in its record shape, not validated (the importer compares tracked files with it); null when absent. */
function readObservationRecord(db: Db, observationId: string): Record<string, unknown> | null {
  const row = db.get<{ observation_json: string }>('SELECT observation_json FROM metric_observations WHERE id = ?', observationId)
  if (row === undefined) {
    return null
  }
  return { format: 'darkmechanicus.metric-observation', formatVersion: 1, observation: parseJson<unknown>(row.observation_json, null) }
}

export function buildObservationRecord(db: Db, observationId: string): MetricObservationRecord {
  const record = readObservationRecord(db, observationId) ?? fail('not_found', `Metric observation ${observationId} does not exist.`)
  return exportable(metricObservationRecord, record, `metric observation ${observationId}`)
}

// ─── DM-935: learning records and learning integration recovery manifests ──────────────────────────────────────────
//
// `learnings/records/<learningId>.json` holds one published learning: its immutable definition and source, its current
// lifecycle, the revision management names, and its whole append-only history. `learnings/integrations/<id>.json`
// holds one integration's recovery manifest and state. Neither file grants anything: importing a manifest never
// creates a learning, and only a record file (published by an approved card on some machine) brings one in.

/** A learning file is a few kilobytes; even a long history stays far below this. */
export const MAX_LEARNING_RECORD_BYTES = 1024 * 1024

const learningHistoryEntry = z.strictObject({
  kind: z.enum(LEARNING_HISTORY_KINDS),
  relatedId: idOf('learningRecord').nullable(),
  reason: shortText.min(1),
  revision: positiveInt,
  actor: kanbanActor,
  at: isoTime
})
type LearningHistoryEntry = z.infer<typeof learningHistoryEntry>

/** The draft fields of a record: what `definitionHash` is the content hash of. */
export function learningDefinition(learning: LearningRecord): LearningDraft {
  const { title, rule, check, applicability, evidence, replaces } = learning
  return { title, rule, check, applicability, evidence, replaces }
}

const RETIRING_KINDS: readonly LearningHistoryEntry['kind'][] = ['retired', 'replaced']
const LINKED_KINDS: readonly LearningHistoryEntry['kind'][] = ['replaced', 'created_by_replacement']

/** The rules a learning file's history must keep with its record; an empty list means it is consistent. */
function learningFileProblems(file: { learning: LearningRecord; definitionHash: string; revision: number; history: LearningHistoryEntry[] }): string[] {
  const { learning, history } = file
  const [first] = history
  const last = history.at(-1)
  const retiring = history.filter((entry) => RETIRING_KINDS.includes(entry.kind))
  const rules: [broken: boolean, message: string][] = [
    [contentHash(learningDefinition(learning)) !== file.definitionHash, 'definitionHash is not the content hash of the definition'],
    [first === undefined || first.revision !== 1 || !['published', 'created_by_replacement'].includes(first.kind), 'history must begin with the publication at revision 1'],
    [history.some((entry, index) => index > 0 && entry.revision < (history[index - 1]?.revision ?? 0)), 'history revisions must not decrease'],
    [last?.revision !== file.revision, 'revision must be the revision of the last history entry'],
    [history.some((entry) => LINKED_KINDS.includes(entry.kind) !== (entry.relatedId !== null)), 'only replacement history entries name a related learning'],
    [history.some((entry, index) => index > 0 && entry.kind === 'created_by_replacement'), 'only the first history entry can create a learning'],
    [history.some((entry) => entry.kind === 'created_by_replacement' && entry.relatedId !== learning.replaces), 'a replacement must name the learning it replaces'],
    [learning.state === 'active' && retiring.length > 0, 'an active learning has no retirement in its history'],
    [learning.state === 'retired' && (retiring.length !== 1 || !RETIRING_KINDS.includes(last?.kind ?? 'published')), 'a retired learning ends its history with one retirement'],
    [retiring.some((entry) => entry.relatedId !== learning.replacedBy), 'the retirement must name the learning that replaced it']
  ]
  return rules.filter(([broken]) => broken).map(([, message]) => message)
}

export const learningRecordFile = z
  .strictObject({
    format: z.literal('darkmechanicus.learning'),
    formatVersion: z.literal(1),
    learning: learningRecordSchema,
    /** Content hash of the definition (the draft fields): the same on every machine, whatever the file's formatting. */
    definitionHash: sha256,
    /** The revision a retirement or replacement names; the revision of the last history entry. */
    revision: positiveInt,
    history: z.array(learningHistoryEntry).min(1).max(1_000)
  })
  .superRefine((file, ctx) => {
    for (const message of learningFileProblems(file)) ctx.addIssue({ code: 'custom', path: ['history'], message })
  })
export type LearningRecordFile = z.infer<typeof learningRecordFile>

const LEARNING_FAILED_STATES: readonly string[] = ['conflicted', 'aborted']

export const learningIntegrationRecord = z
  .strictObject({
    format: z.literal('darkmechanicus.learning-integration'),
    formatVersion: z.literal(1),
    id: idOf('learningIntegration'),
    cardId: idOf('kanbanCard'),
    attemptId: idOf('kanbanAttempt'),
    state: z.enum(LEARNING_INTEGRATION_STATES),
    manifest: learningIntegrationManifestSchema,
    manifestHash: sha256,
    failure: learningIntegrationFailureSchema.nullable(),
    revision: positiveInt,
    createdAt: isoTime,
    updatedAt: isoTime
  })
  .superRefine((record, ctx) => {
    if (contentHash(record.manifest) !== record.manifestHash) {
      ctx.addIssue({ code: 'custom', path: ['manifestHash'], message: 'manifestHash is not the content hash of the manifest' })
    }
    if (record.manifest.cardId !== record.cardId || record.manifest.attemptId !== record.attemptId) {
      ctx.addIssue({ code: 'custom', path: ['manifest'], message: 'The manifest names another card or attempt' })
    }
    if (record.failure !== null && !LEARNING_FAILED_STATES.includes(record.state)) {
      ctx.addIssue({ code: 'custom', path: ['failure'], message: 'Only a conflicted or aborted integration records a failure' })
    }
  })
export type LearningIntegrationRecord = z.infer<typeof learningIntegrationRecord>

/** Change-detection hash of one learning record file's text. */
export function trackedLearningRecordHash(text: string): string {
  return contentHash(['learning-record', normalizeNewlines(text)])
}

/** Change-detection hash of one learning integration file's text. */
export function trackedLearningIntegrationHash(text: string): string {
  return contentHash(['learning-integration', normalizeNewlines(text)])
}

interface LearningEventRow {
  kind: LearningHistoryEntry['kind']
  related_id: string | null
  reason: string
  revision: number
  actor_role: string
  actor_label: string
  at: string
}

/** A stored learning's history in its record shape, oldest first. */
export function storedLearningHistory(db: Db, learningId: string): LearningHistoryEntry[] {
  return db
    .all<LearningEventRow>('SELECT kind, related_id, reason, revision, actor_role, actor_label, at FROM learning_events WHERE learning_id = ? ORDER BY seq', learningId)
    .map((row) => ({
      kind: row.kind,
      relatedId: row.related_id,
      reason: row.reason,
      revision: row.revision,
      actor: { role: row.actor_role, label: row.actor_label } as LearningHistoryEntry['actor'],
      at: row.at
    }))
}

export function buildLearningRecordFile(db: Db, learningId: string): LearningRecordFile {
  const { revision, definitionHash, ...learning } = toLearningView(loadLearningRow(db, learningId))
  const record = { format: 'darkmechanicus.learning', formatVersion: 1, learning, definitionHash, revision, history: storedLearningHistory(db, learningId) }
  return exportable(learningRecordFile, record, `learning ${learningId}`)
}

interface LearningIntegrationRow {
  id: string
  card_id: string
  attempt_id: string
  state: string
  manifest_json: string
  manifest_hash: string
  failure_json: string | null
  revision: number
  created_at: string
  updated_at: string
}

/** An integration row in its record shape, not validated; null when absent. */
export function readLearningIntegrationRecord(db: Db, integrationId: string): Record<string, unknown> | null {
  const row = db.get<LearningIntegrationRow>('SELECT * FROM learning_integrations WHERE id = ?', integrationId)
  if (row === undefined) {
    return null
  }
  return {
    format: 'darkmechanicus.learning-integration',
    formatVersion: 1,
    id: row.id,
    cardId: row.card_id,
    attemptId: row.attempt_id,
    state: row.state,
    manifest: parseJson<unknown>(row.manifest_json, null),
    manifestHash: row.manifest_hash,
    failure: parseJson<unknown>(row.failure_json, null),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function buildLearningIntegrationRecord(db: Db, integrationId: string): LearningIntegrationRecord {
  const record = readLearningIntegrationRecord(db, integrationId) ?? fail('not_found', `Learning integration ${integrationId} does not exist.`)
  return exportable(learningIntegrationRecord, record, `learning integration ${integrationId}`)
}
// ─── End DM-935 ───
