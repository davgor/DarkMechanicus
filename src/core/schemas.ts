import { z } from 'zod'
import {
  BUDGET_BASES,
  CHECKPOINT_MODES,
  MODALITIES,
  PLAN_FORMAT_VERSION,
  REASONING_EFFORTS,
  REASONING_LEVELS,
  REFERENCE_KINDS,
  RELATION_KINDS,
  TICKET_FAILURE_POLICIES,
  TICKET_KINDS,
  TICKET_PRIORITIES,
  TICKET_SIZES,
  TOOL_CAPABILITIES,
  WORK_TYPES
} from '../shared/domain/bundle'
import { epicBranchName } from '../shared/domain/branchName'
import {
  EXPERIMENT_CHANGE_UNITS,
  EXPERIMENT_DIRECTIONS,
  EXPERIMENT_MEASURE_NAMES,
  EXPERIMENT_STATUSES,
  EXPERIMENT_UNITS,
  EXPERIMENT_WINDOW_BASES,
  IMPROVEMENT_CONCERNS,
  GUARDRAIL_COMPARATORS
} from '../shared/domain/experiments'
import { TIER_VERDICTS } from '../shared/domain/retro'
import { EVIDENCE_KINDS, GRADE_SUBJECT_LEVELS } from '../shared/domain/space'
import { WORK_STATUSES } from '../shared/domain/status'
import { DomainError } from './errors'
import { isStableId, STABLE_ID_PATTERN } from './ids'
import { CRITERION_ID_PATTERN } from './plan/normalize'
import { checkNameKey } from './definitionOfDone'
import { isProfileName, PROFILE_NAME_RULE } from './profileNames'

/** The shortest reason a run's revision adoption may give, trimmed: enough to say what failed and what it changes. */
export const ADOPTION_REASON_MIN = 20

/** Size limits applied to every untrusted input: tool calls, IPC payloads, and imported records. */
export const LIMITS = {
  title: 300,
  shortText: 2_000,
  markdown: 100_000,
  label: 200,
  criteria: 100,
  tags: 50,
  tag: 64,
  references: 100,
  tickets: 1_000,
  sprints: 100,
  edges: 10_000,
  relations: 5_000,
  opsPerRequest: 500,
  listItems: 500,
  models: 200,
  /** Characters in one comment's Markdown body. */
  comment: 20_000,
  /** Image attachments one record may hold. */
  attachmentsPerRecord: 20,
  /** Bytes in one image attachment (10 MiB). */
  attachmentBytes: 10 * 1024 * 1024,
  /** Pixels along each side of one image attachment. */
  attachmentSide: 8_000,
  /** Comments one epic may hold (the importer reads at most this many per epic). */
  commentsPerEpic: 10_000,
  profileDescription: 500,
  /** Checks in a project's Definition of Done. */
  definitionOfDone: 50,
  /** Characters in one heartbeat progress note. */
  progressNote: 280,
  /** Characters in the step label of a heartbeat progress note. */
  progressStep: 64,
  /** Characters in a session grant's label, the name the person sees in the folder's grant list. */
  grantLabel: 120
} as const

/** Unexpected items a whole read-back may hold beyond the packet's limit for a list, so the comparison can report them. */
const READBACK_UNEXPECTED_ITEMS = 100

/**
 * Size limits on a Linear transfer's read-back: the JSON of one `submitTransferReadback` part, the JSON of all the
 * parts once merged, and the distinct items they may hold, each list at the packet's limit plus
 * `READBACK_UNEXPECTED_ITEMS`.
 */
export const READBACK_LIMITS = {
  /** Characters in the JSON of one read-back part. */
  partChars: 8_000_000,
  /**
   * Characters in the JSON of the merged read-back. A typical issue reads back in about 3,000 characters, so a
   * 1,000-ticket plan (the largest) needs about 3,000,000; this leaves its issues room to average just under
   * 100,000 each, about thirty times typical. A plan with a full `LIMITS.markdown` body on every ticket does not
   * fit. The stored JSON stays far below the engine's longest string (about 536,000,000) and, even at three UTF-8
   * bytes a character, SQLite's longest value (1,000,000,000 bytes).
   */
  totalChars: 100_000_000,
  milestones: LIMITS.sprints + READBACK_UNEXPECTED_ITEMS,
  issues: LIMITS.tickets + READBACK_UNEXPECTED_ITEMS,
  relations: LIMITS.edges + LIMITS.relations + READBACK_UNEXPECTED_ITEMS
} as const

export const stableId = z.string().regex(STABLE_ID_PATTERN, 'Expected a stable id such as tk_…')
/** A stable id, a ticket key, or a client-local ref declared in the same request. */
export const entityRef = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.:-]+$/)
export const idempotencyKey = z.string().min(1).max(200).optional()
/** A named capability profile's name, which doubles as its portable file name. */
export const profileName = z.string().refine(isProfileName, { message: PROFILE_NAME_RULE })

/** A comment's Markdown: not blank, at most `LIMITS.comment` characters, whitespace kept as written. */
export const commentBody = z
  .string()
  .max(LIMITS.comment, `A comment is at most ${LIMITS.comment} characters`)
  .refine((body) => body.trim() !== '', 'A comment needs some text')

/** Why an image or document is attached: as evidence of an attempt's work, or as a reference to build from. */
export const attachmentPurpose = z.enum(['evidence', 'reference'])
/** The types the store accepts: PNG and JPEG images, PDF and Markdown documents. */
const attachmentMime = z.enum(['image/png', 'image/jpeg', 'application/pdf', 'text/markdown'])
const attachmentSide = z.number().int().min(1).max(LIMITS.attachmentSide)

/**
 * The metadata a record keeps about one image or document: never the bytes, which stay in the store. An image ref has
 * a width and a height and keeps exactly its earlier shape (saved plan hashes depend on it); a document ref has neither.
 */
export const attachmentRef = z
  .strictObject({
    id: stableId.refine((id) => isStableId(id, 'attachment'), 'Expected an attachment id such as im_…'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Expected a lowercase SHA-256 hex digest'),
    mime: attachmentMime,
    bytes: z.number().int().min(1).max(LIMITS.attachmentBytes),
    width: attachmentSide.optional(),
    height: attachmentSide.optional(),
    label: z.string().max(LIMITS.label),
    purpose: attachmentPurpose
  })
  .refine(
    (ref) => (ref.mime.startsWith('image/') ? ref.width !== undefined && ref.height !== undefined : ref.width === undefined && ref.height === undefined),
    { message: 'An image reference has a width and a height; a document reference has neither.', path: ['width'] }
  )

const title = z.string().max(LIMITS.title)
const markdown = z.string().max(LIMITS.markdown)
const shortText = z.string().max(LIMITS.shortText)
const textList = z.array(shortText).max(LIMITS.listItems)

export const criterion = z.strictObject({
  id: z.string().regex(CRITERION_ID_PATTERN),
  text: shortText
})

export const criterionInput = z.union([
  shortText,
  z.strictObject({ id: z.string().regex(CRITERION_ID_PATTERN).optional(), text: shortText })
])
const criterionInputs = z.array(criterionInput).max(LIMITS.criteria)

/**
 * A ticket's criterion. Only a ticket carries `covers` (the ticket an acceptance node's criterion
 * verifies), so epic and sprint criteria stay strict. No default: criteria saved before it existed
 * parse unchanged and keep their hash.
 */
const ticketCriterion = criterion.extend({ covers: stableId.optional() })

/** `covers` is a reference (id, key or client ref) resolved when the draft op is applied; null clears it. */
const ticketCriterionInput = z.union([
  shortText,
  z.strictObject({
    id: z.string().regex(CRITERION_ID_PATTERN).optional(),
    text: shortText,
    covers: entityRef.nullable().optional()
  })
])
const ticketCriterionInputs = z.array(ticketCriterionInput).max(LIMITS.criteria)

const tags = z.array(z.string().max(LIMITS.tag)).max(LIMITS.tags)

export const capabilityProfile = z.strictObject({
  workType: z.enum(WORK_TYPES),
  // `effort` carries no default: plans saved before it existed must parse unchanged and keep their hash.
  reasoning: z.strictObject({
    level: z.enum(REASONING_LEVELS),
    rationale: shortText,
    effort: z.enum(REASONING_EFFORTS).optional()
  }),
  skills: tags,
  modalities: z.array(z.enum(MODALITIES)).max(MODALITIES.length),
  tools: z.array(z.enum(TOOL_CAPABILITIES)).max(TOOL_CAPABILITIES.length),
  context: z.strictObject({
    estimatedInputTokens: z.number().int().min(0).max(100_000_000).nullable(),
    requiredArtifacts: z.array(z.string().max(LIMITS.label)).max(LIMITS.references)
  }),
  constraints: z.strictObject({
    environments: z.array(z.string().max(LIMITS.label)).max(LIMITS.tags),
    dataLocation: z.string().max(LIMITS.label).nullable(),
    maxDurationMinutes: z.number().int().min(1).max(100_000).nullable(),
    maxCostUsd: z.number().min(0).max(1_000_000).nullable()
  }),
  preferences: z.strictObject({
    quality: z.enum(['standard', 'high']).nullable(),
    latency: z.enum(['low', 'normal']).nullable(),
    cost: z.enum(['low', 'normal']).nullable(),
    autonomy: z.enum(['supervised', 'autonomous']).nullable(),
    modelOverride: z.string().max(LIMITS.label).nullable()
  })
})

export const capabilityPatch = z.strictObject({
  workType: capabilityProfile.shape.workType.optional(),
  // `effort: null` clears an effort; a stored profile never holds null (see capabilityProfile).
  reasoning: capabilityProfile.shape.reasoning
    .partial()
    .extend({ effort: z.enum(REASONING_EFFORTS).nullable().optional() })
    .optional(),
  skills: tags.optional(),
  modalities: capabilityProfile.shape.modalities.optional(),
  tools: capabilityProfile.shape.tools.optional(),
  context: capabilityProfile.shape.context.partial().optional(),
  constraints: capabilityProfile.shape.constraints.partial().optional(),
  preferences: capabilityProfile.shape.preferences.partial().optional()
})

export const ticketReference = z.strictObject({
  kind: z.enum(REFERENCE_KINDS),
  label: z.string().max(LIMITS.label),
  location: z.string().max(LIMITS.shortText),
  hash: z.string().max(200).nullable(),
  remoteOnly: z.boolean()
})

/** One planned budget amount: a whole number of its unit, at least one (a budget below one unit compares as zero). */
const budgetAmount = z.number().int().min(1).max(1_000_000_000_000)

/** A ticket's planned budget: tokens and/or active milliseconds, at least one of them, and where they came from. */
export const ticketBudget = z
  .strictObject({
    tokens: budgetAmount.optional().describe('Planned tokens for the whole ticket, all attempts and overhead included.'),
    activeMs: budgetAmount.optional().describe('Planned active execution time in milliseconds (not elapsed or waiting time).'),
    basis: z
      .enum(BUDGET_BASES)
      .optional()
      .describe('Where the numbers came from: a person’s estimate, the planner’s estimate, or similar earlier tickets. A label only; never graded.')
  })
  .refine((budget) => budget.tokens !== undefined || budget.activeMs !== undefined, 'A budget sets tokens, activeMs or both')

const verificationText = z.string().trim().min(1).max(LIMITS.shortText)
export const plannedTestCases = z.array(z.strictObject({
  startingCondition: verificationText,
  action: verificationText,
  expectedResult: verificationText,
  verificationMethod: verificationText
})).max(LIMITS.criteria).optional()

export const ticketInput = z.strictObject({
  testCases: plannedTestCases,
  title: title.min(1),
  // `work` is the default and is never stored; see ticketContent.
  kind: z.enum(TICKET_KINDS).optional(),
  body: markdown.optional(),
  acceptanceCriteria: ticketCriterionInputs.optional(),
  tags: tags.optional(),
  priority: z.enum(TICKET_PRIORITIES).optional(),
  // `null` in a patch clears the size; saved ticket content never holds null (see ticketContent).
  size: z.enum(TICKET_SIZES).nullable().optional(),
  // The repository a ticket in a folder of repositories targets; `null` in a patch clears it. Checked against the
  // project's repositories when the ticket is added or updated, never here.
  repo: z.string().min(1).max(255).nullable().optional(),
  capability: capabilityPatch.optional(),
  references: z.array(ticketReference).max(LIMITS.references).optional(),
  expectedArtifacts: z.array(z.string().max(LIMITS.label)).max(LIMITS.references).optional(),
  optional: z.boolean().optional(),
  // `null` in a patch clears the budget; a given budget replaces the whole one. Saving freezes it as a new version.
  budget: ticketBudget
    .nullable()
    .optional()
    .describe(
      'Planned token and active-time budget, frozen as a new version when the plan is saved. A run applies the version saved before the ticket was first dispatched, so later edits are prospective. null clears it.'
    ),
  // Staged image ids to show on the ticket as references; the draft stores their refs and `[]` removes them all.
  attachments: z
    .array(attachmentRef.shape.id)
    .max(LIMITS.attachmentsPerRecord)
    .optional()
    .describe(
      "Staged image ids (from add_attachment, purpose reference) to show on the ticket as reference images, at most 20. On an update the list replaces the ticket's; [] removes them all."
    )
})

const concurrencyCap = z.number().int().min(1).max(1_000).nullable()

/** A sprint's structured delivery; the refine sits on this object alone so `sprintInput.partial()` still works. */
export const sprintDelivery = z
  .strictObject({ target: epicBranchName, release: z.boolean(), verifyInstalled: z.boolean() })
  .refine((delivery) => delivery.release || !delivery.verifyInstalled, 'verifyInstalled needs release')

export const sprintInput = z.strictObject({
  deploymentVerification: verificationText.optional(),
  goal: shortText,
  entryCriteria: criterionInputs.optional(),
  exitCriteria: criterionInputs.optional(),
  concurrencyCap: concurrencyCap.optional(),
  checkpoint: z.strictObject({ mode: z.enum(CHECKPOINT_MODES) }).optional(),
  delivery: sprintDelivery
    .nullable()
    .optional()
    .describe(
      "Structured delivery after this sprint's checkpoint approval: target branch (e.g. main), whether a Deploy release must contain it, and whether the installed app must run that release before the next sprint's first claim (verifyInstalled needs release). null clears it."
    )
})

/** DM-999: minutes a live claim may report no worktree diff before the run view flags it (a day at most). */
const noDiffAlertMinutes = z.number().int().min(1).max(1440)

export const policiesPatch = z.strictObject({
  maxConcurrency: concurrencyCap.optional(),
  retryLimit: z.number().int().min(1).max(100).optional(),
  onTicketFailure: z.enum(TICKET_FAILURE_POLICIES).optional(),
  leaseSeconds: z.number().int().min(30).max(86_400).optional(),
  autoRetryLimit: z.number().int().min(0).max(100).optional(),
  noDiffAlertMinutes: noDiffAlertMinutes.optional()
})

const clientRef = z.string().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/).optional()
const position = z.number().int().min(0).max(LIMITS.tickets).optional()

export const draftOp = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('set_epic'),
    title: title.min(1).optional(),
    intent: markdown.optional(),
    successCriteria: criterionInputs.optional(),
    ownerRole: z.string().max(LIMITS.label).nullable().optional()
  }),
  z.strictObject({ op: z.literal('add_sprint'), ref: clientRef, sprint: sprintInput, position }),
  z.strictObject({ op: z.literal('update_sprint'), sprint: entityRef, patch: sprintInput.partial() }),
  z.strictObject({ op: z.literal('remove_sprint'), sprint: entityRef }),
  z.strictObject({ op: z.literal('add_ticket'), ref: clientRef, sprint: entityRef, ticket: ticketInput }),
  z.strictObject({ op: z.literal('update_ticket'), ticket: entityRef, patch: ticketInput.partial() }),
  z.strictObject({ op: z.literal('remove_ticket'), ticket: entityRef }),
  z.strictObject({ op: z.literal('move_ticket'), ticket: entityRef, toSprint: entityRef, position }),
  z.strictObject({ op: z.literal('add_dependency'), from: entityRef, to: entityRef }),
  z.strictObject({ op: z.literal('remove_dependency'), from: entityRef, to: entityRef }),
  z.strictObject({ op: z.literal('add_relation'), kind: z.enum(RELATION_KINDS), from: entityRef, to: entityRef }),
  z.strictObject({ op: z.literal('remove_relation'), kind: z.enum(RELATION_KINDS), from: entityRef, to: entityRef }),
  z.strictObject({ op: z.literal('set_policies'), patch: policiesPatch }),
  z.strictObject({ op: z.literal('set_rationale'), rationale: markdown })
])

export const draftOps = z.array(draftOp).min(1).max(LIMITS.opsPerRequest)

export const ticketKey = z.string().min(1).max(40).regex(/^[A-Za-z0-9]{1,12}-\d{1,9}$/)

export const ticketContent = z.strictObject({
  testCases: plannedTestCases,
  id: stableId,
  key: ticketKey,
  // No default, like `size`: a ticket without a kind is a work ticket and keeps its saved shape and hash.
  kind: z.enum(TICKET_KINDS).optional(),
  title: title.min(1),
  body: markdown,
  acceptanceCriteria: z.array(ticketCriterion).max(LIMITS.criteria),
  tags,
  priority: z.enum(TICKET_PRIORITIES),
  // No default, like `capability.reasoning.effort`: an unsized ticket keeps its saved shape and hash.
  size: z.enum(TICKET_SIZES).optional(),
  // No default, like `size`: a ticket without a repository keeps its saved shape and hash.
  repo: z.string().min(1).max(255).optional(),
  capability: capabilityProfile,
  references: z.array(ticketReference).max(LIMITS.references),
  expectedArtifacts: z.array(z.string().max(LIMITS.label)).max(LIMITS.references),
  optional: z.boolean(),
  // No default, like `size`: a ticket without reference images keeps its saved shape and hash.
  attachments: z.array(attachmentRef).max(LIMITS.attachmentsPerRecord).optional(),
  // No default, like `size`: a ticket without a planned budget keeps its saved shape and hash.
  budget: ticketBudget.optional()
})

export const sprintDef = z.strictObject({
  deploymentVerification: verificationText.optional(),
  id: stableId,
  ordinal: z.number().int().min(1).max(LIMITS.sprints),
  goal: shortText,
  ticketIds: z.array(stableId).max(LIMITS.tickets),
  entryCriteria: z.array(criterion).max(LIMITS.criteria),
  exitCriteria: z.array(criterion).max(LIMITS.criteria),
  concurrencyCap,
  checkpoint: z.strictObject({ mode: z.enum(CHECKPOINT_MODES) }),
  // No default, like `budget`: a sprint without a delivery keeps its saved shape and hash.
  delivery: sprintDelivery.optional()
})

const edge = z.strictObject({ from: stableId, to: stableId })

/** Full plan bundle as stored in drafts, snapshots, and Git-tracked records. */
export const planBundle = z.strictObject({
  formatVersion: z.literal(PLAN_FORMAT_VERSION),
  epic: z.strictObject({
    title: title.min(1),
    intent: markdown,
    successCriteria: z.array(criterion).max(LIMITS.criteria),
    ownerRole: z.string().max(LIMITS.label).nullable()
  }),
  tickets: z.array(ticketContent).max(LIMITS.tickets),
  sprints: z.array(sprintDef).min(1).max(LIMITS.sprints),
  edges: z.array(edge).max(LIMITS.edges),
  relations: z
    .array(z.strictObject({ kind: z.enum(RELATION_KINDS), from: stableId, to: stableId }))
    .max(LIMITS.relations),
  policies: z.strictObject({
    maxConcurrency: concurrencyCap,
    retryLimit: z.number().int().min(1).max(100),
    onTicketFailure: z.enum(TICKET_FAILURE_POLICIES),
    leaseSeconds: z.number().int().min(30).max(86_400),
    // No default, like a ticket's `size`: a plan saved without it keeps its shape and hash (`autoRetryLimitOf`).
    autoRetryLimit: z.number().int().min(0).max(100).optional(),
    // DM-999: no default stored either (`noDiffAlertMinutesOf`).
    noDiffAlertMinutes: noDiffAlertMinutes.optional()
  }),
  rationale: markdown
})

export const epicBranch = z.strictObject({
  repository: z.string().max(LIMITS.shortText).nullable(),
  name: epicBranchName,
  startCommit: z.string().regex(/^[0-9a-f]{7,64}$/).nullable()
})

export const workStatus = z.enum(WORK_STATUSES)

export const criterionResult = z.strictObject({
  criterionId: z.string().regex(CRITERION_ID_PATTERN),
  met: z.boolean(),
  note: shortText.default('')
})

export const checkResult = z.strictObject({
  name: z.string().max(LIMITS.label),
  status: z.enum(['passed', 'failed', 'skipped']),
  detail: shortText.default('')
})

/**
 * One check of a project's Definition of Done. Names and commands are trimmed; the description may be left
 * out. Evidence is matched to a check by name, so `definitionOfDoneChecks` keeps names unique.
 */
const definitionOfDoneCheck = z.strictObject({
  name: z.string().trim().min(1).max(LIMITS.label),
  command: z.string().trim().min(1).max(LIMITS.shortText),
  description: shortText.default('')
})

/** A project's Definition of Done: ordered checks whose names are unique ignoring case and surrounding spaces. */
export const definitionOfDoneChecks = z
  .array(definitionOfDoneCheck)
  .max(LIMITS.definitionOfDone)
  .superRefine((checks, context) => {
    const seen = new Map<string, string>()
    for (const [index, item] of checks.entries()) {
      const key = checkNameKey(item.name)
      const earlier = seen.get(key)
      if (earlier === undefined) {
        seen.set(key, item.name)
      } else {
        context.addIssue({
          code: 'custom',
          path: [index, 'name'],
          message: `Definition of Done check names must be unique, ignoring case: "${item.name}" repeats "${earlier}"`
        })
      }
    }
  })

/** The commit a row check was made at: a hash of 7 to 64 hex digits (an abbreviation or a full SHA-1 or SHA-256 id). */
export const commitHash = z.string().regex(/^[0-9a-fA-F]{7,64}$/, 'Expected a commit hash of 7 to 64 hex digits')

/** A row check's entries: at least one, because a check that lists nothing verified nothing. */
export const rowCheckEntries = z.array(checkResult).min(1).max(LIMITS.listItems)

/**
 * The increment a sprint's acceptance node names: the epic branch and the commit that landed the sprint on
 * it. The branch follows the same naming rules as an epic's; the server compares it with the epic's own. In a
 * folder of repositories `repo` names the child repository (checked against the sprint's touched repositories
 * when the submission arrives, like a ticket's `repo`).
 */
export const incrementRef = z.strictObject({
  branch: epicBranch.shape.name,
  commit: commitHash,
  repo: z.string().min(1).max(255).optional()
})

/** One increment per repository a sprint touched, for an acceptance node of a folder of repositories. */
export const incrementRefs = z.array(incrementRef).max(100)

export const artifactRef = z.strictObject({
  label: z.string().max(LIMITS.label),
  location: z.string().max(LIMITS.shortText),
  hash: z.string().max(200).nullable().default(null),
  remoteOnly: z.boolean().default(false)
})

export const attemptOutputsInput = z.strictObject({
  summary: markdown,
  artifacts: z.array(artifactRef).max(LIMITS.references).optional(),
  commits: z.array(z.string().max(200)).max(LIMITS.listItems).optional(),
  changedFiles: z.array(z.string().max(LIMITS.shortText)).max(5_000).optional(),
  branch: z.string().max(255).nullable().optional()
})

/** A short note a worker attaches to a heartbeat; local working data, never exported with the run history. */
export const heartbeatProgress = z.strictObject({
  note: z.string().max(LIMITS.progressNote),
  step: z.string().max(LIMITS.progressStep).optional()
})

/**
 * DM-999: the size of a worker's worktree diff against the commit its claim started from (committed, uncommitted and
 * untracked changes), as counts only: never paths or file contents.
 */
export const worktreeDiffReport = z.strictObject({
  changedFiles: z.number().int().min(0).max(1_000_000),
  changedLines: z.number().int().min(0).max(100_000_000)
})

import { deliveryMerge, sprintDeployment } from './deliveryEvidenceSchema'

export const attemptEvidenceInput = z.strictObject({
  merge: deliveryMerge.optional(),
  checks: z.array(checkResult).max(LIMITS.listItems).optional(),
  criteria: z.array(criterionResult).max(LIMITS.criteria).optional(),
  notes: markdown.optional(),
  /** Staged image ids to claim as this submission's evidence; stored as their `attachmentRef`s. */
  attachments: z.array(attachmentRef.shape.id).max(LIMITS.attachmentsPerRecord).optional()
})

/** Text an experiment cannot leave blank: whitespace alone says nothing. */
const statedText = (max: number, what: string) => z.string().max(max).refine((text) => text.trim() !== '', `${what} needs some text`)
/** No Dark Mechanicus measure nears 10^15 tokens or milliseconds. */
const experimentQuantity = z.number().min(0).max(1e15)

/** A cited record as written; the server checks the id against the kind (`evidenceRefSchema`). */
const evidenceInput = z.strictObject({
  kind: z.enum(EVIDENCE_KINDS),
  id: z.string().min(1).max(64),
  detail: z.string().max(LIMITS.label).nullable().optional()
})

/** A grade of an earlier report revision's frozen scorecard: that revision's id and the grade's assessment id (`as_…`). */
const sealedAssessmentInput = z.strictObject({ reportId: stableId, assessmentId: stableId })

/**
 * Where an experiment was drawn from: a grade of the scorecard frozen with the report being submitted, named by its
 * subject (the sprint, the run, the epic or one of the sprint's tickets), or a grade of an earlier revision's scorecard.
 */
const experimentAssessmentInput = z.union(
  [z.strictObject({ subject: z.strictObject({ level: z.enum(GRADE_SUBJECT_LEVELS), id: stableId }) }), sealedAssessmentInput],
  {
    error:
      "An experiment's source is { subject: { level, id } } (a grade of this report's own scorecard) or { reportId, assessmentId } (a grade of an earlier revision's scorecard)"
  }
)

const experimentMeasureFields = { measure: z.enum(EXPERIMENT_MEASURE_NAMES), unit: z.enum(EXPERIMENT_UNITS) }

/**
 * A structured improvement experiment as a reporter writes it. Every planning field is required: the source assessment,
 * the observed issue with at least one piece of evidence, the hypothesis, the destination, at least one piece of
 * proposed work, the baseline measure, the expected change, at least one guardrail and the measurement window. `id` is
 * only given to restate an experiment of an earlier revision of the same sprint's report; the server mints new ones.
 */
export const retroExperimentInput = z.strictObject(
  {
    id: stableId.optional(),
    source: experimentAssessmentInput,
    concern: z.enum(IMPROVEMENT_CONCERNS),
    issue: z.strictObject({
      summary: statedText(LIMITS.shortText, 'The observed issue'),
      evidence: z.array(evidenceInput).min(1, 'An observed issue cites at least one piece of evidence').max(LIMITS.listItems)
    }),
    hypothesis: statedText(LIMITS.markdown, 'The hypothesis'),
    destination: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('source_repository'), repository: z.string().min(1).max(100).nullable().optional() }),
      z.strictObject({ kind: z.literal('darkmechanicus_source') })
    ]),
    proposedWork: z
      .array(
        z.strictObject({
          title: statedText(LIMITS.title, 'A proposed work item'),
          body: markdown.default(''),
          size: z.enum(TICKET_SIZES).optional()
        })
      )
      .min(1, 'An experiment proposes at least one piece of work')
      .max(LIMITS.listItems),
    baseline: z.strictObject(experimentMeasureFields),
    expectedChange: z.strictObject({
      direction: z.enum(EXPERIMENT_DIRECTIONS),
      amount: experimentQuantity.positive('An expected change is greater than zero'),
      unit: z.enum(EXPERIMENT_CHANGE_UNITS)
    }),
    guardrails: z
      .array(z.strictObject({ ...experimentMeasureFields, comparator: z.enum(GUARDRAIL_COMPARATORS), threshold: experimentQuantity }))
      .min(1, 'An experiment holds at least one guardrail')
      .max(20),
    window: z.strictObject({ basis: z.enum(EXPERIMENT_WINDOW_BASES), count: z.number().int().min(1).max(100) })
  },
  {
    // An experiment written as a prose line: say where prose goes rather than a bare type error.
    error: (issue) =>
      issue.code === 'invalid_type' ? 'An experiment is a structured object (source, concern, issue, hypothesis, …); write a prose proposal in retro.actions instead' : undefined
  }
)

/** The experiments of one retro, as written: an empty list is accepted and left out of the stored retro. */
const retroExperimentInputs = z.array(retroExperimentInput).max(50)

/** A later status or result of an experiment (`recordExperimentEvent`). */
export const experimentEventInput = z.strictObject({
  experimentId: stableId,
  event: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('status'),
      status: z.enum(EXPERIMENT_STATUSES).exclude(['proposed']),
      note: markdown.optional()
    }),
    z.strictObject({
      kind: z.literal('result'),
      result: z.strictObject({
        assessment: sealedAssessmentInput.nullable().optional(),
        value: experimentQuantity.nullable().optional(),
        unit: z.enum(EXPERIMENT_UNITS),
        evidence: z.array(evidenceInput).max(LIMITS.listItems).optional()
      }),
      note: markdown.optional()
    })
  ]),
  idempotencyKey
})

/** One proposed work item of a selected experiment. */
const correctionWorkRef = { experimentId: stableId, index: z.number().int().min(0).max(LIMITS.listItems) }

/** The person's edits to generated corrective tickets, each naming one work item of a selected experiment. */
const correctionEdits = z
  .array(
    z.strictObject({
      ...correctionWorkRef,
      title: title.min(1).optional(),
      body: markdown.optional(),
      acceptanceCriteria: z.array(shortText.min(1)).min(1).max(LIMITS.criteria).optional(),
      dependsOn: z
        .array(z.union([z.strictObject({ work: z.strictObject(correctionWorkRef) }), z.strictObject({ ticket: entityRef })]))
        .max(LIMITS.listItems)
        .optional()
    })
  )
  .max(LIMITS.listItems)

/** What corrective work is asked for (`previewCorrections`, and `createCorrections` with its draft revision). */
export const correctionsInput = z.strictObject({
  reportId: stableId,
  experimentIds: z.array(stableId).min(1).max(50),
  target: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('new_sprint') }),
      z.strictObject({ kind: z.literal('sprint'), sprintId: stableId }),
      z.strictObject({ kind: z.literal('follow_up_epic'), title: title.min(1).optional() })
    ])
    .optional(),
  edits: correctionEdits.optional(),
  fireguard: z.boolean().optional()
})

/** `expectedDraftRevision` is the draft revision the preview read; null (the preview found no draft) expects none. */
export const createCorrectionsInput = correctionsInput.extend({ expectedDraftRevision: z.number().int().min(1).nullable().optional() })

/** One experiment's corrective work for the Dark Mechanicus source, as the desktop broker previews it. */
export const crossRepoCorrectionInput = z.strictObject({
  reportId: stableId,
  experimentId: stableId,
  title: title.min(1).optional(),
  edits: correctionEdits.optional(),
  fireguard: z.boolean().optional()
})

/**
 * Creating it. `expectedTargetProjectId` is the target the preview showed and is required: another chosen checkout now is
 * a `conflict`. `recreate` makes a new epic when the target no longer holds the one this request reached before.
 */
export const createCrossRepoCorrectionInput = crossRepoCorrectionInput.extend({ expectedTargetProjectId: stableId, recreate: z.boolean().optional() })

/** Retrying a pending receipt by its key (`<assessment report>/<experiment>/from:<source project>/to:<target project>`). */
export const crossRepoCorrectionKeyInput = z.strictObject({ key: z.string().min(1).max(200) })

/** Withdrawing a pending request; `confirmUnverified` withdraws it although its target could not be checked. */
export const crossRepoWithdrawInput = z.strictObject({ key: z.string().min(1).max(200), confirmUnverified: z.boolean().optional() })

/** Listing receipts, optionally of one report revision's experiments or of one experiment. */
export const crossRepoCorrectionListInput = z.strictObject({ reportId: stableId.optional(), experimentId: stableId.optional() })

/**
 * The retro of a sprint report as a reporter writes it. A `ticket` is a stable id or a display key; the server
 * resolves it against the run's plan and refuses one the plan does not have. Every list is optional.
 */
const sprintRetroInput = z.strictObject({
  delivered: z
    .array(z.strictObject({ ticket: entityRef, demo: markdown, evidence: markdown }))
    .max(LIMITS.listItems)
    .optional(),
  wentWell: textList.optional(),
  wentPoorly: textList.optional(),
  actions: z
    .array(
      z.string({
        error: (issue) =>
          issue.code === 'invalid_type' ? 'An action is one line of prose; write a structured experiment in retro.experiments instead' : undefined
      }).max(LIMITS.shortText)
    )
    .max(LIMITS.listItems)
    .optional(),
  discoveries: z
    .array(z.strictObject({ title: title.min(1), body: markdown.default(''), ticket: entityRef.nullable().optional() }))
    .max(LIMITS.listItems)
    .optional(),
  leftovers: z.array(z.strictObject({ ticket: entityRef, reason: markdown })).max(LIMITS.listItems).optional(),
  tierFit: z
    .array(z.strictObject({ ticket: entityRef, verdict: z.enum(TIER_VERDICTS), note: markdown.default('') }))
    .max(LIMITS.listItems)
    .optional(),
  experiments: retroExperimentInputs.optional()
})

export const sprintReportInput = z.strictObject({
  deployment: sprintDeployment.optional(),
  epicVerification: markdown.optional(),
  standardsVerification: markdown.optional(),
  summary: markdown,
  accepted: textList.optional(),
  failed: textList.optional(),
  blocked: textList.optional(),
  changes: z
    .strictObject({ files: z.array(z.string().max(LIMITS.shortText)).max(5_000), commits: textList })
    .optional(),
  checks: z.array(checkResult).max(LIMITS.listItems).optional(),
  risks: textList.optional(),
  followUps: z
    .array(z.strictObject({ title: title.min(1), body: markdown.default('') }))
    .max(LIMITS.listItems)
    .optional(),
  exitCriteria: z.array(criterionResult).max(LIMITS.criteria).optional(),
  epicOutcome: z
    .strictObject({ summary: markdown, successCriteria: z.array(criterionResult).max(LIMITS.criteria) })
    .nullable()
    .optional(),
  retro: sprintRetroInput.nullable().optional()
})

export const hostCatalog = z.strictObject({
  hostId: z.string().min(1).max(LIMITS.label),
  hostType: z.string().min(1).max(LIMITS.label),
  catalogRevision: z.string().min(1).max(LIMITS.label),
  // The names ticket capability profiles require: a tool listed by any other name could never match one.
  tools: z.array(z.enum(TOOL_CAPABILITIES)).max(TOOL_CAPABILITIES.length),
  canSelectWorkerModel: z.boolean(),
  models: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(LIMITS.label),
        label: z.string().max(LIMITS.label).default(''),
        reasoningLevels: z.array(z.enum(REASONING_LEVELS)).max(REASONING_LEVELS.length),
        /** Efforts the host can run this model at; absent means it declares none, so any effort is accepted. */
        efforts: z.array(z.enum(REASONING_EFFORTS)).max(REASONING_EFFORTS.length).optional(),
        modalities: z.array(z.enum(MODALITIES)).max(MODALITIES.length),
        contextWindowTokens: z.number().int().min(1).nullable().default(null),
        skills: tags.default([]),
        costTier: z.enum(['low', 'normal', 'high']).nullable().default(null),
        latencyTier: z.enum(['low', 'normal', 'high']).nullable().default(null)
      })
    )
    .max(LIMITS.models)
})

/** A Linear id, as the agent's Linear tools report it. */
export const linearId = z.string().min(1).max(LIMITS.label)
/** A Linear URL, bounded like the transfer outcome's `projectUrl`. */
export const linearUrl = z.string().min(1).max(LIMITS.shortText)
/** A Linear issue identifier such as `ENG-12`; the read-back comparison reports one that names no team. */
export const linearIdentifier = z.string().min(1).max(LIMITS.label)
/** A transfer packet ref: `project`, a sprint or ticket id, or `rel:` / `see:` followed by two ticket ids. */
export const transferRef = z.string().min(1).max(LIMITS.label).regex(/^[A-Za-z0-9_.:-]+$/)

/** A read-back name or title. The packet's longest is a milestone's `Sprint N: ` and a sprint goal line. */
const readbackName = z.string().max(LIMITS.shortText + LIMITS.label)
/**
 * A read-back description. The packet's join a Markdown body with up to `LIMITS.criteria` criteria of
 * `LIMITS.shortText`, the references and the marker, so a faithful copy can exceed `LIMITS.markdown`.
 */
const readbackText = z.string().max(5 * LIMITS.markdown)

/**
 * One part of what an agent read back from Linear. Every field of an item is required (only an issue's sortOrder
 * is optional), and each list is bounded by the most a packet can hold, so a larger project is sent in parts.
 */
const linearReadback = z.strictObject({
  project: z
    .strictObject({ linearId, url: linearUrl, name: readbackName, summary: shortText, content: readbackText })
    .optional(),
  milestones: z
    .array(z.strictObject({ linearId, name: readbackName, description: readbackText }))
    .max(LIMITS.sprints)
    .optional(),
  issues: z
    .array(
      z.strictObject({
        linearId,
        identifier: linearIdentifier,
        milestoneId: linearId.nullable(),
        title: readbackName,
        description: readbackText,
        priority: z.number().int().min(0).max(4),
        labels: z.array(z.string().max(LIMITS.label)).max(LIMITS.tags),
        stateType: z.string().max(LIMITS.label),
        sortOrder: z.number().optional()
      })
    )
    .max(LIMITS.tickets)
    .optional(),
  relations: z
    .array(z.strictObject({ kind: z.string().min(1).max(LIMITS.label), fromId: linearId, toId: linearId }))
    .max(LIMITS.edges + LIMITS.relations)
    .optional()
})

/**
 * Whether `JSON.stringify(value)` would be longer than `max` characters, counted without building that string, so
 * an oversized value is refused without first being copied whole. A value JSON cannot hold counts as `null`: it
 * reaches here only beside another problem that refuses the value anyway.
 */
export function jsonLongerThan(value: unknown, max: number): boolean {
  let length = 0
  const exceeds = (item: unknown): boolean => {
    if (Array.isArray(item)) {
      length += Math.max(2, item.length + 1)
      return length > max || item.some(exceeds)
    }
    if (item !== null && typeof item === 'object') {
      const entries = Object.entries(item).filter(([, entry]) => entry !== undefined)
      length += Math.max(2, entries.length + 1)
      return (
        length > max ||
        entries.some(([key, entry]) => {
          length += JSON.stringify(key).length + 1
          return length > max || exceeds(entry)
        })
      )
    }
    const plain = typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
    length += plain ? JSON.stringify(item).length : 'null'.length
    return length > max
  }
  return exceeds(value)
}

/** One `submitTransferReadback` part: a `linearReadback` whose JSON is at most `READBACK_LIMITS.partChars` long. */
export const linearReadbackPart = linearReadback.refine(
  (part) => !jsonLongerThan(part, READBACK_LIMITS.partChars),
  `A read-back part is at most ${READBACK_LIMITS.partChars} characters of JSON. Send the read-back in more, smaller parts.`
)

/** Parses untrusted input or throws a structured `invalid_input` error naming the first problem. */
export function parseInput<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value)
  if (result.success) {
    return result.data
  }
  const issue = result.error.issues[0]
  const path = issue && issue.path.length > 0 ? ` at ${issue.path.join('.')}` : ''
  throw new DomainError('invalid_input', `Invalid ${what}${path}: ${issue?.message ?? 'malformed input'}`)
}
